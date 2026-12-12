/**
 * Server-only certification checks shared by the admin "Run checks" action and
 * the scheduled re-verification job, so a manual run and a background run can
 * never drift apart.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  checkInsurance,
  isValidCompanyNumberFormat,
  normaliseCompanyNumber,
  overallOutcome,
  EMAILED_DOCUMENT_KIND,
  requiredDocumentKinds,
  type VerificationCheck,
  type VerificationResult,
} from "@/lib/application-verification";

type Client = SupabaseClient<Database>;

export async function companiesHouseCheck(
  company: string,
  chNumber: string,
  businessType?: string | null,
): Promise<VerificationCheck> {
  // Sole traders and partnerships are not on the Companies House register, so
  // a missing number is only a failure for a limited company.
  if (!chNumber && businessType && businessType !== "limited_company") {
    return {
      key: "companies_house",
      label: "Companies House",
      outcome: "pass",
      detail: `Not needed for a ${businessType === "partnership" ? "partnership" : "sole trader"}.`,
    };
  }
  if (!chNumber) {
    return {
      key: "companies_house",
      label: "Companies House",
      outcome: "fail",
      detail: "No company registration number supplied.",
    };
  }
  if (!isValidCompanyNumberFormat(chNumber)) {
    return {
      key: "companies_house",
      label: "Companies House",
      outcome: "fail",
      detail: `"${chNumber}" isn't a valid registration number (8 digits, or 2 letters and 6 digits).`,
    };
  }

  const normalised = normaliseCompanyNumber(chNumber);
  // Trimmed: a stray space or line break from pasting makes the register answer 401.
  const apiKey = process.env["COMPANIES_HOUSE_API_KEY"]?.trim();
  if (!apiKey) {
    return {
      key: "companies_house",
      label: "Companies House",
      outcome: "warn",
      detail: `${normalised} is a valid number format. Live register lookup is not configured, so confirm the company by hand.`,
    };
  }

  try {
    const response = await fetch(
      `https://api.company-information.service.gov.uk/company/${normalised}`,
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`,
        },
      },
    );
    if (response.status === 404) {
      return {
        key: "companies_house",
        label: "Companies House",
        outcome: "fail",
        detail: `No company found on the register for ${normalised}.`,
      };
    }
    if (!response.ok) {
      return {
        key: "companies_house",
        label: "Companies House",
        outcome: "warn",
        detail:
          response.status === 401
            ? "Companies House rejected our API key (HTTP 401). Check by hand, and ask an admin to check the key."
            : `Register lookup failed (HTTP ${response.status}). Check by hand.`,
      };
    }
    const found = (await response.json()) as {
      company_name?: string;
      company_status?: string;
    };
    const status = found.company_status ?? "unknown";
    const nameMatch =
      (found.company_name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "") ===
      company.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (status !== "active") {
      return {
        key: "companies_house",
        label: "Companies House",
        outcome: "fail",
        detail: `${found.company_name ?? normalised} is "${status}" on the register.`,
      };
    }
    return {
      key: "companies_house",
      label: "Companies House",
      outcome: nameMatch ? "pass" : "warn",
      detail: nameMatch
        ? `${found.company_name} is active on the register.`
        : `${normalised} is active as "${found.company_name}", which doesn't match the applied name "${company}".`,
    };
  } catch (lookupError) {
    console.error("[applications] CH lookup failed", lookupError);
    return {
      key: "companies_house",
      label: "Companies House",
      outcome: "warn",
      detail: "Register lookup couldn't be reached. Check by hand.",
    };
  }
}

export type VerificationRunOptions = {
  /** "manual" for an admin re-run, "scheduled" for the nightly job. */
  source?: string;
  triggeredBy?: string | null;
  triggeredByEmail?: string | null;
  /** Client used to write the run log (service role in both callers). */
  logClient?: Client;
};

/**
 * Runs every automated check for one application, stores the result, and
 * appends an entry to the verification run log so manual re-runs and
 * scheduled runs share one retry history.
 */
export async function runVerificationForApplication(
  client: Client,
  applicationId: string,
  options: VerificationRunOptions = {},
): Promise<VerificationResult> {
  const startedAt = Date.now();
  const log = async (outcome: string, error: string | null, checks: unknown) => {
    const logClient = options.logClient ?? client;
    try {
      await logClient.from("application_verification_runs").insert({
        application_id: applicationId,
        source: options.source ?? "manual",
        outcome,
        error,
        checks: (checks ?? []) as never,
        duration_ms: Date.now() - startedAt,
        triggered_by: options.triggeredBy ?? null,
        triggered_by_email: options.triggeredByEmail ?? null,
      } as never);
    } catch (logError) {
      console.error("[applications] run log failed", logError);
    }
  };

  try {
    return await runChecks(client, applicationId, log);
  } catch (runError) {
    await log("error", (runError as Error).message, []);
    throw runError;
  }
}

async function runChecks(
  client: Client,
  applicationId: string,
  log: (outcome: string, error: string | null, checks: unknown) => Promise<void>,
): Promise<VerificationResult> {
  const { data: row, error } = await client
    .from("pro_applications")
    .select("id, company, companies_house, business_type, insurance_provider, insurance_expiry")
    .eq("id", applicationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error("Application not found.");

  const checks: VerificationCheck[] = [];
  checks.push(
    await companiesHouseCheck(
      String(row.company),
      (row.companies_house as string | null) ?? "",
      (row.business_type as string | null) ?? null,
    ),
  );
  checks.push(
    checkInsurance(
      (row.insurance_provider as string | null) ?? null,
      (row.insurance_expiry as string | null) ?? null,
    ),
  );

  // Paperwork passes when every required document is on file.
  const { data: docRows } = await client
    .from("pro_application_documents")
    .select("kind")
    .eq("application_id", applicationId)
    .neq("status", "rejected");
  const onFile = new Set((docRows ?? []).map((d) => String(d.kind)));
  const unsorted = (docRows ?? []).filter((d) => d.kind === EMAILED_DOCUMENT_KIND).length;
  const required = requiredDocumentKinds((row.business_type as string | null) ?? null);
  const missing = required.filter((d) => !onFile.has(d.key));
  const docs = (docRows ?? []).length;
  checks.push({
    key: "documents",
    label: "Paperwork",
    outcome: missing.length === 0 ? "pass" : docs > 0 ? "warn" : "fail",
    detail:
      missing.length === 0
        ? `${docs} document${docs === 1 ? "" : "s"} on file, including everything required.`
        : unsorted > 0
          ? `${unsorted} file${unsorted === 1 ? "" : "s"} sent by email, waiting for staff to sort. Not yet matched: ${missing.map((d) => d.label).join(", ")}.`
          : `Still needed: ${missing.map((d) => d.label).join(", ")}.`,
  });

  const result: VerificationResult = {
    checked_at: new Date().toISOString(),
    overall: overallOutcome(checks),
    checks,
  };

  const { error: saveError } = await client
    .from("pro_applications")
    .update({ verification: result, verified_at: result.checked_at })
    .eq("id", applicationId);
  if (saveError) throw new Error(saveError.message);

  await log(result.overall, null, result.checks);

  return result;
}

export type CredentialMaintenanceCounts = {
  processed: number;
  expired_unverified: number;
  companies_house_checked: number;
  companies_house_unverified: number;
  warnings: number;
  failures: number;
};

type CompaniesHouseLookup = typeof companiesHouseCheck;

/** Nightly expiry and live-register maintenance, capped at 200 selected rows. */
export async function maintainProCredentials(
  client: Client,
  now = new Date(),
  lookup: CompaniesHouseLookup = companiesHouseCheck,
): Promise<CredentialMaintenanceCounts> {
  const today = now.toISOString().slice(0, 10);
  const counts: CredentialMaintenanceCounts = {
    processed: 0,
    expired_unverified: 0,
    companies_house_checked: 0,
    companies_house_unverified: 0,
    warnings: 0,
    failures: 0,
  };

  const { data: expiredRows, error: expiredError } = await client
    .from("pro_credentials")
    .select("id, pro_id, expires_on")
    .eq("verified", true)
    .not("expires_on", "is", null)
    .lt("expires_on", today)
    .order("expires_on", { ascending: true })
    .limit(200);
  if (expiredError) throw new Error(expiredError.message);

  counts.processed += (expiredRows ?? []).length;
  for (const row of expiredRows ?? []) {
    const { error } = await client
      .from("pro_credentials")
      .update({ verified: false })
      .eq("id", row.id)
      .eq("verified", true);
    if (error) {
      counts.failures += 1;
      console.error("[application-maintenance] credential expiry update failed", {
        credentialId: row.id,
        error: error.message,
      });
      continue;
    }
    counts.expired_unverified += 1;
    console.info("[application-maintenance] expired credential unverified", {
      credentialId: row.id,
      proId: row.pro_id,
      expiresOn: row.expires_on,
    });
  }

  const remaining = 200 - counts.processed;
  if (remaining === 0) return counts;

  const { data: companyRows, error: companyError } = await client
    .from("pro_credentials")
    .select("id, pro_id, reference, pros!inner(company, published)")
    .eq("verified", true)
    .eq("kind", "companies_house")
    .eq("pros.published", true)
    .order("created_at", { ascending: true })
    .limit(remaining);
  if (companyError) throw new Error(companyError.message);

  counts.processed += (companyRows ?? []).length;
  for (const row of companyRows ?? []) {
    const relation = row.pros as unknown as { company: string }[] | { company: string } | null;
    const firm = Array.isArray(relation) ? relation[0] : relation;
    let check: VerificationCheck;
    try {
      check = await lookup(firm?.company ?? "", row.reference ?? "");
    } catch (lookupError) {
      counts.failures += 1;
      console.error("[application-maintenance] Companies House credential check failed", {
        credentialId: row.id,
        error: (lookupError as Error).message,
      });
      continue;
    }

    counts.companies_house_checked += 1;
    if (check.outcome === "warn") {
      counts.warnings += 1;
      continue;
    }
    if (check.outcome !== "fail") continue;

    const { error } = await client
      .from("pro_credentials")
      .update({ verified: false })
      .eq("id", row.id)
      .eq("verified", true);
    if (error) {
      counts.failures += 1;
      console.error("[application-maintenance] Companies House update failed", {
        credentialId: row.id,
        error: error.message,
      });
      continue;
    }
    counts.companies_house_unverified += 1;
    console.info("[application-maintenance] failed Companies House credential unverified", {
      credentialId: row.id,
      proId: row.pro_id,
      outcome: check.detail,
    });
  }

  return counts;
}
