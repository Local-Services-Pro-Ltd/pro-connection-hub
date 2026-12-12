import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "crypto";
import type { Database } from "@/integrations/supabase/types";
import { guardPublicRequest } from "@/lib/api-guard.server";
import {
  EMAILED_DOCUMENT_KIND,
  requiredDocumentKinds,
  DOCUMENT_KIND_LABEL,
  daysUntil,
  normaliseReminderPrefs,
} from "@/lib/application-verification";

/**
 * Scheduled certification maintenance.
 *
 * Re-runs the Companies House / insurance / paperwork checks for a bounded
 * batch of open applications and emails the firm when paperwork is missing,
 * a document was rejected, or insurance is expiring. Every reminder is
 * recorded in `application_reminders` before it is sent, so a re-run never
 * emails the same firm twice for the same thing.
 *
 * Authenticated with the database-held scheduler secret (never leaves
 * Postgres) or the SECURITY_SCAN_TOKEN env secret.
 */

const JOB = "application-maintenance";
const BATCH = 20;
const LEASE_SECONDS = 600;
const SITE = "https://tradesmanfinder.org";

const OPEN = ["pending", "in_review", "changes_requested", "resubmitted"];

/** Retry backoff in minutes, indexed by attempt count. */
const BACKOFF_MINUTES = [10, 60, 360, 1440];
const MAX_ATTEMPTS = 5;

type ReminderPlan = {
  kind: string;
  dedupeKey: string;
  detail: string;
};

function presentedToken(request: Request): string {
  return (
    request.headers.get("x-security-scan-token") ??
    (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  );
}

function matchesEnvToken(provided: string): boolean {
  const expected = process.env["SECURITY_SCAN_TOKEN"];
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function weekBucket(date = new Date()) {
  return Math.floor(date.getTime() / (7 * 86_400_000)).toString();
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type ReminderRow = {
  id: string;
  kind: string;
  detail: string | null;
  attempts: number;
  application: Record<string, unknown>;
};

/**
 * Sends one queued reminder. Failures are retried with exponential backoff and
 * dead-lettered after MAX_ATTEMPTS so an admin can see and requeue them.
 */
async function deliverReminder(
  supabaseAdmin: SupabaseClient<Database>,
  row: ReminderRow,
): Promise<{ sent: boolean; dead?: boolean; error?: string }> {
  const app = row.application;
  const email = app["email"] as string | undefined;
  const attempts = row.attempts + 1;

  const fail = async (message: string) => {
    const dead = attempts >= MAX_ATTEMPTS;
    const backoff = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)] ?? 1440;
    await supabaseAdmin
      .from("application_reminders")
      .update({
        attempts,
        last_error: message.slice(0, 500),
        delivery_status: dead ? "dead" : "pending",
        dead_at: dead ? new Date().toISOString() : null,
        next_attempt_at: new Date(Date.now() + backoff * 60_000).toISOString(),
      })
      .eq("id", row.id);
    return { sent: false, dead, error: message };
  };

  if (!email) return fail("No contact email on the application.");

  try {
    const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
    const { inboundEnabled, replyAddressFor } = await import("@/lib/application-inbound");
    await sendTemplateEmail("application-reminder", email, {
      // Replies to a reminder come back to the application, once receiving is set up.
      ...(inboundEnabled() && app["reference"]
        ? { replyTo: replyAddressFor(String(app["reference"])) }
        : {}),
      templateData: {
        company: app["company"],
        contactName: app["contact_name"],
        reference: app["reference"],
        kind: row.kind,
        detail: row.detail,
        statusUrl: app["tracking_token"]
          ? `${SITE}/application-status?token=${app["tracking_token"]}`
          : `${SITE}/application-status`,
      },
      idempotencyKey: `app-reminder-${row.id}`,
    });
  } catch (emailError) {
    return fail((emailError as Error).message);
  }

  await supabaseAdmin
    .from("application_reminders")
    .update({
      attempts,
      delivery_status: "delivered",
      delivered_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("id", row.id);

  await supabaseAdmin.from("pro_application_audit").insert({
    application_id: app["id"] as string,
    reference: (app["reference"] as string) ?? null,
    company: (app["company"] as string) ?? "",
    action: "reminder_sent",
    from_status: app["status"] as string,
    to_status: app["status"] as string,
    reviewer_note: row.detail,
  });

  return { sent: true };
}

async function run(request: Request): Promise<Response> {
  const blocked = await guardPublicRequest(request, {
    bucket: "api:application-maintenance",
    limit: 10,
    windowSeconds: 300,
    methods: ["GET", "POST"],
  });
  if (blocked) return blocked;

  const token = presentedToken(request);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  let allowed = matchesEnvToken(token);
  if (!allowed && token) {
    const { data } = await supabaseAdmin.rpc("security_scan_token_matches", {
      p_token: token,
    });
    allowed = data === true;
  }
  if (!allowed) {
    const { logApiDenial } = await import("@/lib/api-guard.server");
    await logApiDenial(request, {
      bucket: "api:application-maintenance",
      outcome: "unauthorized",
      status: 401,
      detail: "invalid or missing maintenance token",
    });
    return json({ error: "unauthorized" }, 401);
  }

  // Paused-state guard: a paused job does no work until an admin resumes it.
  const { data: jobRow } = await supabaseAdmin
    .from("background_jobs")
    .select("paused_reason")
    .eq("name", JOB)
    .maybeSingle();
  if (jobRow?.paused_reason) {
    return json({ skipped: "paused", reason: jobRow.paused_reason });
  }

  // Single-flight lease.
  const { data: leased } = await supabaseAdmin.rpc("acquire_job_lease", {
    p_name: JOB,
    p_seconds: LEASE_SECONDS,
  });
  if (leased !== true) return json({ skipped: "locked" });

  let checked = 0;
  let reminders = 0;
  let retried = 0;
  let dead = 0;
  let failed = 0;
  let lastError: string | null = null;
  let credentials = {
    processed: 0,
    expired_unverified: 0,
    companies_house_checked: 0,
    companies_house_unverified: 0,
    warnings: 0,
    failures: 0,
  };

  try {
    // Phase 1 — retry queue: anything left pending from an earlier run.
    const { data: queued } = await supabaseAdmin
      .from("application_reminders")
      .select(
        "id, kind, detail, attempts, application_id, pro_applications(id, company, contact_name, email, reference, status, tracking_token)",
      )
      .eq("delivery_status", "pending")
      .lte("next_attempt_at", new Date().toISOString())
      .order("next_attempt_at", { ascending: true })
      .limit(50);

    for (const item of queued ?? []) {
      const app = (item as Record<string, unknown>)["pro_applications"] as Record<
        string,
        unknown
      > | null;
      if (!app) continue;
      const result = await deliverReminder(supabaseAdmin, {
        id: item.id as string,
        kind: item.kind as string,
        detail: (item.detail as string | null) ?? null,
        attempts: Number(item.attempts ?? 0),
        application: app,
      });
      if (result.sent) retried += 1;
      else {
        failed += 1;
        if (result.dead) dead += 1;
        lastError = result.error ?? lastError;
      }
    }

    const { data: rows, error } = await supabaseAdmin
      .from("pro_applications")
      .select(
        "id, company, contact_name, email, reference, status, tracking_token, insurance_expiry, created_at, reminder_prefs, business_type",
      )
      .in("status", OPEN)
      .order("updated_at", { ascending: true })
      .limit(BATCH);
    if (error) throw new Error(error.message);

    const { runVerificationForApplication, maintainProCredentials } =
      await import("@/lib/application-checks.server");
    for (const row of rows ?? []) {
      try {
        await runVerificationForApplication(supabaseAdmin, row.id as string, {
          source: "scheduled",
        });
        checked += 1;
      } catch (verifyError) {
        failed += 1;
        lastError = (verifyError as Error).message;
      }

      const plans: ReminderPlan[] = [];

      const { data: docs } = await supabaseAdmin
        .from("pro_application_documents")
        .select("id, kind, status, file_name")
        .eq("application_id", row.id as string);

      const missing = requiredDocumentKinds((row.business_type as string | null) ?? null).filter(
        (d) => !(docs ?? []).some((doc) => doc.kind === d.key && doc.status !== "rejected"),
      );
      const ageDays = (Date.now() - new Date(row.created_at as string).getTime()) / 86_400_000;
      // Files the firm emailed are waiting for staff to sort. Chasing the firm
      // for paperwork it may already have sent would be wrong.
      const unsorted = (docs ?? []).some((doc) => doc.kind === EMAILED_DOCUMENT_KIND);
      if (missing.length > 0 && ageDays >= 2 && !unsorted) {
        plans.push({
          kind: "documents_pending",
          dedupeKey: `${weekBucket()}:${missing.map((m) => m.key).join(",")}`,
          detail: `Still missing: ${missing.map((m) => m.label).join(", ")}.`,
        });
      }

      for (const doc of (docs ?? []).filter((d) => d.status === "rejected")) {
        plans.push({
          kind: "document_rejected",
          dedupeKey: doc.id as string,
          detail: `${DOCUMENT_KIND_LABEL[doc.kind as string] ?? doc.kind} — "${doc.file_name}" couldn't be accepted. Please upload a replacement.`,
        });
      }

      const expiry = row.insurance_expiry as string | null;
      if (expiry) {
        const days = daysUntil(expiry);
        if (days < 0) {
          plans.push({
            kind: "insurance_expired",
            dedupeKey: `${expiry}:${weekBucket()}`,
            detail: `Cover expired on ${expiry}.`,
          });
        } else if (days <= 30) {
          plans.push({
            kind: "insurance_expiring",
            dedupeKey: `${expiry}:${days <= 7 ? "7" : "30"}`,
            detail: `Cover expires on ${expiry} — ${days} day${days === 1 ? "" : "s"} left.`,
          });
        }
      }

      const prefs = normaliseReminderPrefs(row.reminder_prefs);

      for (const plan of plans) {
        // The firm can opt out of each reminder type.
        if (prefs[plan.kind as keyof typeof prefs] === false) continue;

        // Claim the reminder first: the unique index makes the send idempotent.
        const { data: claimed, error: claimError } = await supabaseAdmin
          .from("application_reminders")
          .insert({
            application_id: row.id as string,
            kind: plan.kind,
            dedupe_key: plan.dedupeKey,
            detail: plan.detail,
            delivery_status: "pending",
            next_attempt_at: new Date().toISOString(),
          })
          .select("id")
          .maybeSingle();
        if (claimError || !claimed) continue; // already queued or sent

        const result = await deliverReminder(supabaseAdmin, {
          id: claimed.id as string,
          kind: plan.kind,
          detail: plan.detail,
          attempts: 0,
          application: row,
        });
        if (result.sent) reminders += 1;
        else {
          failed += 1;
          lastError = result.error ?? lastError;
        }
      }
    }

    credentials = await maintainProCredentials(supabaseAdmin);
    failed += credentials.failures;
    if (credentials.failures > 0) {
      lastError = `${credentials.failures} credential maintenance update${credentials.failures === 1 ? "" : "s"} failed.`;
    }

    // Warn firms before a checked document expires, and when it has.
    let credentialReminders = 0;
    try {
      const { sendCredentialExpiryReminders } = await import("@/lib/credential-reminders.server");
      const result = await sendCredentialExpiryReminders();
      credentialReminders = result.sent;
      failed += result.failed;
    } catch (reminderError) {
      failed += 1;
      lastError =
        reminderError instanceof Error ? reminderError.message : "Credential reminders failed";
    }

    // Ask homeowners whether the work is finished, and for a review once it is.
    let jobNudges = 0;
    try {
      const { sendJobNudges } = await import("@/lib/job-nudges.server");
      const result = await sendJobNudges();
      jobNudges = result.sent;
      failed += result.failed;
    } catch (nudgeError) {
      failed += 1;
      lastError = nudgeError instanceof Error ? nudgeError.message : "Job nudges failed";
    }

    // Quotes past their valid-until date can no longer be accepted.
    const { error: quoteExpiryError } = await (
      supabaseAdmin as unknown as {
        from: (table: string) => {
          update: (values: Record<string, unknown>) => {
            eq: (
              column: string,
              value: string,
            ) => {
              lt: (column: string, value: string) => Promise<{ error: { message: string } | null }>;
            };
          };
        };
      }
    )
      .from("quotes")
      .update({ status: "expired", updated_at: new Date().toISOString() })
      .eq("status", "sent")
      .lt("expires_on", new Date().toISOString().slice(0, 10));
    if (quoteExpiryError) {
      failed += 1;
      lastError = `Quote expiry failed: ${quoteExpiryError.message}`;
    }

    // One email a day to the admins listing anything still waiting for them.
    const { sendDailyAdminSummary } = await import("@/lib/admin-alerts.server");
    const adminSummary = await sendDailyAdminSummary();

    await supabaseAdmin.rpc("release_job_lease", {
      p_name: JOB,
      p_result: {
        checked,
        reminders,
        retried,
        dead,
        failed,
        credentials,
        adminSummary,
        credentialReminders,
        jobNudges,
        at: new Date().toISOString(),
      },
      ...(lastError ? { p_error: lastError } : {}),
    });

    return json({ ok: true, checked, reminders, retried, dead, failed, credentials, adminSummary });
  } catch (runError) {
    await supabaseAdmin.rpc("release_job_lease", {
      p_name: JOB,
      p_result: { checked, reminders, retried, dead, failed, credentials },
      p_error: (runError as Error).message,
    });
    return json({ error: (runError as Error).message }, 500);
  }
}

export const Route = createFileRoute("/api/public/application-maintenance")({
  server: {
    handlers: {
      GET: ({ request }) => run(request),
      POST: ({ request }) => run(request),
    },
  },
});
