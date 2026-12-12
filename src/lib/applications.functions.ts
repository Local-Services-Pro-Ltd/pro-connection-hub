import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getRequestHeader } from "@tanstack/react-start/server";
import { createHash } from "crypto";
import {
  ALLOWED_DOCUMENT_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_KIND_LABEL,
  MAX_DOCUMENT_BYTES,
  REQUESTABLE_FIELD_LABEL,
  validateDocumentFile,
  type ApplicationDocument,
  type VerificationResult,
} from "@/lib/application-verification";

/**
 * Certification applications from firms that want a TradesmanFinder listing.
 *
 * Anonymous firms submit through `submitProApplication`, which runs the same
 * spam gate as the waiting list (honeypot + signed human check + rate limit)
 * and writes through a SECURITY DEFINER function that the browser cannot call.
 * Reading and reviewing applications is admin-only.
 */

export type ProApplicationInput = {
  company: string;
  contactName: string;
  email: string;
  postcode: string;
  tradeSlug?: string;
  phone?: string;
  years?: number;
  website?: string;
  companiesHouse?: string;
  insuranceProvider?: string;
  insuranceExpiry?: string;
  accreditations?: string;
  about?: string;
  /** sole_trader | partnership | limited_company */
  businessType?: string;
  /** Required on /join; the legacy /claim form omits it. */
  consent?: boolean;
  /** Which form sent this — "join" enforces the newer required fields. */
  source?: "join" | "claim";
  checkToken: string;
  checkAnswer: string;
  /** Honeypot — must stay empty. */
  hp?: string;
};

const SITE = "https://tradesmanfinder.org";

export const BUSINESS_TYPES = ["sole_trader", "partnership", "limited_company"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export type ApplicationStatusEvent = {
  action: string;
  from_status: string | null;
  to_status: string;
  reviewer_note?: string | null;
  created_at: string;
};

export type ApplicationStatus = {
  reference: string;
  company: string;
  trade_slug: string | null;
  postcode: string;
  status: string;
  reviewer_note: string | null;
  submitted_at: string;
  updated_at: string;
  reviewed_at: string | null;
  due_at: string | null;
  requested_fields: string[];
  verification: VerificationResult | Record<string, never>;
  verified_at: string | null;
  documents: ApplicationDocument[];
  reminder_prefs?: Record<string, boolean>;
  timeline: ApplicationStatusEvent[];
  /** Added by the server after the lookup; decides which documents are required. */
  business_type?: string | null;
};

/**
 * Reply address for an email about one application, so the firm's reply comes
 * back to the application. Empty until receiving replies is set up.
 */
async function applicationReplyTo(
  reference: string | null | undefined,
): Promise<{ replyTo?: string }> {
  const { inboundEnabled, replyAddressFor } = await import("@/lib/application-inbound");
  return inboundEnabled() && reference ? { replyTo: replyAddressFor(reference) } : {};
}

function clean(value: string | undefined, max: number) {
  const trimmed = (value ?? "").trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export const submitProApplication = createServerFn({ method: "POST" })
  .inputValidator((input: ProApplicationInput) => {
    const company = (input.company ?? "").trim();
    const contactName = (input.contactName ?? "").trim();
    const email = (input.email ?? "").trim().toLowerCase();
    const postcode = (input.postcode ?? "").trim().toUpperCase();
    if (company.length < 2) throw new Error("Please enter your company name.");
    if (contactName.length < 2) throw new Error("Please enter the main contact's name.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
      throw new Error("Please enter a valid email address.");
    if (postcode.length < 2) throw new Error("Please enter the postcode you work from.");
    const businessType = clean(input.businessType, 30);
    if (businessType && !BUSINESS_TYPES.includes(businessType as BusinessType))
      throw new Error("Please choose how your business is set up.");
    if (input.source === "join") {
      if (!businessType) throw new Error("Please choose how your business is set up.");
      if (!clean(input.tradeSlug, 60)) throw new Error("Please choose your main trade.");
      if ((clean(input.about, 2000) ?? "").length < 10)
        throw new Error("Please tell us a little about the work you do.");
      if (input.consent !== true) throw new Error("Please confirm the declaration before sending.");
    }
    const expiry = clean(input.insuranceExpiry, 10);
    if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry))
      throw new Error("Insurance expiry must be a valid date.");
    return {
      company: company.slice(0, 120),
      contactName: contactName.slice(0, 120),
      email,
      postcode,
      tradeSlug: clean(input.tradeSlug, 60),
      phone: clean(input.phone, 40),
      years: Math.max(0, Math.min(Number(input.years ?? 0) || 0, 80)),
      website: clean(input.website, 200),
      companiesHouse: clean(input.companiesHouse, 40),
      insuranceProvider: clean(input.insuranceProvider, 120),
      insuranceExpiry: expiry,
      accreditations: clean(input.accreditations, 500),
      about: clean(input.about, 2000) ?? "",
      businessType: businessType as BusinessType | undefined,
      checkToken: (input.checkToken ?? "").trim(),
      checkAnswer: (input.checkAnswer ?? "").trim(),
      hp: (input.hp ?? "").trim(),
    };
  })
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const logBlock = async (reason: string) => {
      try {
        await supabaseAdmin.rpc("log_form_block", {
          p_form: "pro_application",
          p_reason: reason,
        });
      } catch (error) {
        console.error("[applications] block logging failed", error);
      }
    };

    if (data.hp) {
      await logBlock("honeypot");
      throw new Error("Something went wrong. Please try again.");
    }

    const { verifyChallenge } = await import("@/lib/human-check.server");
    try {
      verifyChallenge(data.checkToken, data.checkAnswer);
    } catch (error) {
      await logBlock("human_check");
      throw error;
    }

    const forwarded = getRequestHeader("x-forwarded-for") ?? "";
    const ip = (forwarded.split(",")[0] ?? "").trim() || "unknown";
    const ipKey = createHash("sha256").update(ip).digest("hex").slice(0, 32);
    const limits: Array<[string, number, number]> = [
      [`app:ip:${ipKey}`, 4, 900],
      [`app:email:${data.email}`, 3, 86_400],
    ];
    for (const [bucket, limit, windowSeconds] of limits) {
      const { data: allowed, error } = await supabaseAdmin.rpc("hit_rate_limit", {
        p_bucket: bucket,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      });
      if (!error && allowed === false) {
        await logBlock("rate_limit");
        throw new Error(
          "That's a few applications in a short space of time. Please try again shortly.",
        );
      }
    }

    const { data: id, error } = await supabaseAdmin.rpc("submit_pro_application", {
      p_company: data.company,
      p_contact_name: data.contactName,
      p_email: data.email,
      p_postcode: data.postcode,
      ...(data.tradeSlug ? { p_trade_slug: data.tradeSlug } : {}),
      ...(data.phone ? { p_phone: data.phone } : {}),
      p_years: data.years,
      ...(data.website ? { p_website: data.website } : {}),
      ...(data.companiesHouse ? { p_companies_house: data.companiesHouse } : {}),
      ...(data.insuranceProvider ? { p_insurance_provider: data.insuranceProvider } : {}),
      ...(data.insuranceExpiry ? { p_insurance_expiry: data.insuranceExpiry } : {}),
      ...(data.accreditations ? { p_accreditations: data.accreditations } : {}),
      p_about: data.about,
    });

    if (error) {
      const message = error.message ?? "";
      if (message.includes("invalid_email")) throw new Error("Please enter a valid email address.");
      if (message.includes("invalid_postcode"))
        throw new Error("Please enter a valid UK postcode.");
      console.error("[applications] insert failed", error);
      throw new Error("Something went wrong. Please try again.");
    }

    const applicationId = String(id ?? "");

    if (data.businessType) {
      const { error: typeError } = await supabaseAdmin
        .from("pro_applications")
        .update({ business_type: data.businessType })
        .eq("id", applicationId);
      if (typeError) console.error("[applications] business type save failed", typeError);
    }

    const { data: row } = await supabaseAdmin
      .from("pro_applications")
      .select("reference, tracking_token, contact_name, company")
      .eq("id", applicationId)
      .maybeSingle();

    const reference = row?.reference ?? "";
    const trackingToken = row?.tracking_token ?? "";
    const statusUrl = trackingToken
      ? `${SITE}/application-status?token=${trackingToken}`
      : `${SITE}/application-status`;

    try {
      const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
      await sendTemplateEmail("pro-application-status", data.email, {
        ...(await applicationReplyTo(reference)),
        templateData: {
          company: data.company,
          contactName: data.contactName,
          reference,
          status: "submitted",
          statusUrl,
        },
        idempotencyKey: `application-submitted-${applicationId}`,
      });
    } catch (emailError) {
      console.error("[applications] submission email failed", emailError);
    }

    const { notifyAdmins } = await import("@/lib/admin-alerts.server");
    await notifyAdmins({
      subject: `New firm application: ${data.company}`,
      intro: "A firm has applied to join and is waiting for review.",
      lines: [`Contact: ${data.contactName}`, `Reference: ${reference}`],
      path: "/admin/applications",
      actionLabel: "Review applications",
      dedupeKey: `application:${applicationId}`,
    });

    return { id: applicationId, reference, trackingToken, statusUrl };
  });

/**
 * Token-gated status lookup for the firm that applied. Anonymous, rate limited,
 * and served through a SECURITY DEFINER function so no table access is exposed.
 */
export const getApplicationStatus = createServerFn({ method: "POST" })
  .inputValidator((input: { token: string }) => {
    const token = (input.token ?? "").trim();
    if (token.length < 8) throw new Error("That tracking link isn't valid.");
    return { token: token.slice(0, 120) };
  })
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const forwarded = getRequestHeader("x-forwarded-for") ?? "";
    const ip = (forwarded.split(",")[0] ?? "").trim() || "unknown";
    const ipKey = createHash("sha256").update(ip).digest("hex").slice(0, 32);
    const { data: allowed } = await supabaseAdmin.rpc("hit_rate_limit", {
      p_bucket: `appstatus:ip:${ipKey}`,
      p_limit: 40,
      p_window_seconds: 600,
    });
    if (allowed === false) throw new Error("Too many lookups. Please try again shortly.");

    const { data: status, error } = await supabaseAdmin.rpc("pro_application_status", {
      p_token: data.token,
    });
    if (error) {
      console.error("[applications] status lookup failed", error);
      throw new Error("Something went wrong. Please try again.");
    }
    if (!status) throw new Error("We couldn't find an application for that link.");
    const result = status as ApplicationStatus;

    // Staff-only history entries (the assistant's reviews, notes about emails
    // that could not be sent) are removed before anything reaches the firm.
    const { isStaffOnlyHistoryAction } = await import("@/lib/application-verification");
    result.timeline = (result.timeline ?? []).filter(
      (event) => !isStaffOnlyHistoryAction(String(event.action ?? "")),
    );

    const { data: extra } = await supabaseAdmin
      .from("pro_applications")
      .select("business_type")
      .eq("tracking_token", data.token)
      .maybeSingle();
    result.business_type = (extra?.business_type as string | null) ?? null;
    return result;
  });

export type ProApplication = {
  id: string;
  company: string;
  contact_name: string;
  email: string;
  phone: string | null;
  trade_slug: string | null;
  postcode: string;
  years: number;
  website: string | null;
  companies_house: string | null;
  business_type: string | null;
  kind: string;
  claim_pro_id: string | null;
  claimant_user_id: string | null;
  insurance_provider: string | null;
  insurance_expiry: string | null;
  accreditations: string | null;
  about: string;
  status: string;
  reviewer_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  reference: string | null;
  tracking_token: string | null;
  requested_fields: string[];
  changes_requested_at: string | null;
  resubmitted_at: string | null;
  applicant_message: string | null;
  escalated_at: string | null;
  escalation_note: string | null;
  priority: string;
  due_at: string | null;
  first_reviewed_at: string | null;
  verification: VerificationResult | Record<string, never>;
  verified_at: string | null;
};

async function assertAdmin(context: {
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => unknown };
  userId: string;
}) {
  const { data, error } = (await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  })) as { data: boolean | null; error: unknown };
  if (error || !data) throw new Error("Admins only.");
}

/** Every application, newest first. Admin-only. */
export const listProApplications = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { data, error } = await context.supabase
      .from("pro_applications")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as ProApplication[];
  });

/** Move an application through the vetting pipeline. Admin-only. */
export const reviewProApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; status: string; note?: string; notify?: boolean }) => {
    const allowed = [
      "pending",
      "in_review",
      "changes_requested",
      "resubmitted",
      "approved",
      "rejected",
    ];
    if (!allowed.includes(input.status)) throw new Error("Unknown status.");
    if (!input.id) throw new Error("Missing application.");
    return {
      id: input.id,
      status: input.status,
      note: (input.note ?? "").trim().slice(0, 500),
      notify: input.notify !== false,
    };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { error } = await context.supabase
      .from("pro_applications")
      .update({
        status: data.status,
        reviewer_note: data.note || null,
        reviewed_by: context.userId,
        reviewed_at: new Date().toISOString(),
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);

    const { data: row } = await context.supabase
      .from("pro_applications")
      .select("company, contact_name, email, reference, tracking_token, status, kind, claim_pro_id")
      .eq("id", data.id)
      .maybeSingle();

    let notified = false;
    if (data.notify !== false && row?.email && data.status !== "pending") {
      try {
        const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
        const result = await sendTemplateEmail(
          row.kind === "claim" ? "pro-claim-status" : "pro-application-status",
          row.email as string,
          {
            ...(await applicationReplyTo(row.reference as string | null)),
            templateData: {
              company: row.company,
              contactName: row.contact_name,
              reference: row.reference,
              status: data.status,
              reviewerNote: data.note || undefined,
              statusUrl: row.tracking_token
                ? `${SITE}/application-status?token=${row.tracking_token}`
                : `${SITE}/application-status`,
              actionUrl:
                row.kind === "claim" && data.status === "rejected"
                  ? `${SITE}/join#find`
                  : undefined,
            },
            idempotencyKey: `application-${data.status}-${data.id}-${Date.now()}`,
          },
        );
        notified = result.sent;
      } catch (emailError) {
        console.error("[applications] decision email failed", emailError);
      }
    }

    return { ok: true, notified };
  });

export type ProApplicationAudit = {
  id: string;
  application_id: string;
  reference: string | null;
  company: string;
  action: string;
  from_status: string | null;
  to_status: string;
  reviewer_note: string | null;
  changed_by_email: string | null;
  created_at: string;
};

/** Audit trail of application changes and reviewer actions. Admin-only. */
export const listProApplicationAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { applicationId?: string; limit?: number } = {}) => ({
    applicationId: (input.applicationId ?? "").trim() || undefined,
    limit: Math.min(Math.max(Number(input.limit ?? 200) || 200, 1), 1000),
  }))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    let query = context.supabase
      .from("pro_application_audit")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(data.limit);
    if (data.applicationId) query = query.eq("application_id", data.applicationId);
    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);
    return (rows ?? []) as ProApplicationAudit[];
  });

/* ------------------------------------------------------------------ */
/* Document uploads (token-gated, anonymous applicants)                */
/* ------------------------------------------------------------------ */

const DOCS_BUCKET = "application-docs";

async function tokenApplicationId(token: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("pro_application_id_for_token", {
    p_token: token,
  });
  if (error) {
    console.error("[applications] token lookup failed", error);
    throw new Error("Something went wrong. Please try again.");
  }
  const id = (data as string | null) ?? "";
  if (!id) throw new Error("That tracking link isn't valid.");
  return id;
}

async function limitByIp(bucket: string, limit: number, windowSeconds: number) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const forwarded = getRequestHeader("x-forwarded-for") ?? "";
  const ip = (forwarded.split(",")[0] ?? "").trim() || "unknown";
  const ipKey = createHash("sha256").update(ip).digest("hex").slice(0, 32);
  const { data: allowed } = await supabaseAdmin.rpc("hit_rate_limit", {
    p_bucket: `${bucket}:${ipKey}`,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (allowed === false)
    throw new Error("That's a lot of requests in a short space of time. Please try again shortly.");
}

/** Applicant uploads one document against their tracking token. */
export const uploadApplicationDocument = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      token: string;
      kind: string;
      fileName: string;
      mimeType: string;
      dataBase64: string;
    }) => {
      const token = (input.token ?? "").trim();
      if (token.length < 8) throw new Error("That tracking link isn't valid.");
      const kind = (input.kind ?? "other").trim();
      if (!DOCUMENT_KINDS.some((d) => d.key === kind)) throw new Error("Unknown document type.");
      const fileName = (input.fileName ?? "").trim().slice(0, 160);
      const mimeType = (input.mimeType ?? "").trim();
      const dataBase64 = (input.dataBase64 ?? "").trim();
      if (!dataBase64) throw new Error("That file looks empty.");
      const approxBytes = Math.floor((dataBase64.length * 3) / 4);
      const problem = validateDocumentFile({
        name: fileName,
        size: approxBytes,
        type: mimeType,
      });
      if (problem) throw new Error(problem);
      return { token, kind, fileName, mimeType, dataBase64 };
    },
  )
  .handler(async ({ data }) => {
    await limitByIp("appdoc:ip", 30, 900);
    const applicationId = await tokenApplicationId(data.token);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const bytes = Buffer.from(data.dataBase64, "base64");
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new Error("That file is too large.");

    const ext = ALLOWED_DOCUMENT_TYPES[data.mimeType] ?? "bin";
    const path = `${applicationId}/${data.kind}-${Date.now()}.${ext}`;

    const { error: uploadError } = await supabaseAdmin.storage
      .from(DOCS_BUCKET)
      .upload(path, bytes, { contentType: data.mimeType, upsert: false });
    if (uploadError) {
      console.error("[applications] document upload failed", uploadError);
      throw new Error("We couldn't store that file. Please try again.");
    }

    const { data: row, error } = await supabaseAdmin
      .from("pro_application_documents")
      .insert({
        application_id: applicationId,
        kind: data.kind,
        file_path: path,
        file_name: data.fileName,
        mime_type: data.mimeType,
        size_bytes: bytes.byteLength,
      })
      .select("id, kind, file_name, size_bytes, status, reviewer_note, created_at")
      .single();
    if (error) {
      console.error("[applications] document row failed", error);
      throw new Error("We couldn't record that file. Please try again.");
    }

    await supabaseAdmin.from("pro_application_audit").insert({
      application_id: applicationId,
      company: "",
      action: "document_uploaded",
      to_status: "document",
      reviewer_note: `${data.kind}: ${data.fileName}`,
    });

    return row as ApplicationDocument;
  });

/** Applicant answers a change request and resubmits. */
export const resubmitApplication = createServerFn({ method: "POST" })
  .inputValidator((input: { token: string; updates: Record<string, string>; message?: string }) => {
    const token = (input.token ?? "").trim();
    if (token.length < 8) throw new Error("That tracking link isn't valid.");
    const allowed = [
      "contact_name",
      "phone",
      "website",
      "companies_house",
      "insurance_provider",
      "insurance_expiry",
      "accreditations",
      "about",
    ];
    const updates: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.updates ?? {})) {
      if (!allowed.includes(key)) continue;
      const trimmed = String(value ?? "").trim();
      if (!trimmed) continue;
      if (key === "insurance_expiry" && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed))
        throw new Error("Insurance expiry must be a valid date.");
      updates[key] = trimmed.slice(0, 2000);
    }
    return {
      token,
      updates,
      message: (input.message ?? "").trim().slice(0, 1000),
    };
  })
  .handler(async ({ data }) => {
    await limitByIp("appresubmit:ip", 10, 900);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: result, error } = await supabaseAdmin.rpc("pro_application_resubmit", {
      p_token: data.token,
      p_updates: data.updates,
      ...(data.message ? { p_message: data.message } : {}),
    });
    if (error) {
      const message = error.message ?? "";
      if (message.includes("not_found"))
        throw new Error("We couldn't find an application for that link.");
      if (message.includes("not_editable"))
        throw new Error("This application isn't open for changes right now.");
      console.error("[applications] resubmit failed", error);
      throw new Error("Something went wrong. Please try again.");
    }
    return result as { ok: boolean; reference: string };
  });

/* ------------------------------------------------------------------ */
/* Admin: documents, verification, change requests, SLA                */
/* ------------------------------------------------------------------ */

export type AdminApplicationDocument = ApplicationDocument & {
  application_id: string;
  file_path: string;
  mime_type: string;
  reviewed_at: string | null;
};

/** Documents for one application, with short-lived signed download links. */
export const listApplicationDocuments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { applicationId: string }) => {
    if (!input.applicationId) throw new Error("Missing application.");
    return { applicationId: input.applicationId };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { data: rows, error } = await context.supabase
      .from("pro_application_documents")
      .select("*")
      .eq("application_id", data.applicationId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const withUrls = await Promise.all(
      (rows ?? []).map(async (row) => {
        const { data: signed } = await supabaseAdmin.storage
          .from(DOCS_BUCKET)
          .createSignedUrl(row.file_path as string, 300);
        return { ...row, url: signed?.signedUrl ?? null };
      }),
    );
    return withUrls as Array<AdminApplicationDocument & { url: string | null }>;
  });

/** Mark one uploaded document verified or rejected. */
export const reviewApplicationDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; status: string; note?: string }) => {
    if (!input.id) throw new Error("Missing document.");
    if (!["uploaded", "verified", "rejected"].includes(input.status))
      throw new Error("Unknown document status.");
    return {
      id: input.id,
      status: input.status,
      note: (input.note ?? "").trim().slice(0, 400),
    };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { error } = await context.supabase
      .from("pro_application_documents")
      .update({
        status: data.status,
        reviewer_note: data.note || null,
        reviewed_by: context.userId,
        reviewed_at: new Date().toISOString(),
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Say what a document is, e.g. sort a file that arrived by email. Admin-only. */
export const setApplicationDocumentKind = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; kind: string }) => {
    if (!input.id) throw new Error("Missing document.");
    if (!DOCUMENT_KINDS.some((d) => d.key === input.kind))
      throw new Error("Unknown document type.");
    return { id: input.id, kind: input.kind };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { data: before } = await context.supabase
      .from("pro_application_documents")
      .select("application_id, kind, file_name")
      .eq("id", data.id)
      .maybeSingle();
    if (!before) throw new Error("That document could not be found.");
    if (before.kind === data.kind) return { ok: true };
    const { error } = await context.supabase
      .from("pro_application_documents")
      .update({ kind: data.kind })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("pro_application_audit").insert({
      application_id: before.application_id,
      company: "",
      action: "internal_document_sorted",
      to_status: "document",
      reviewer_note: `${before.file_name}: ${DOCUMENT_KIND_LABEL[before.kind] ?? before.kind} → ${DOCUMENT_KIND_LABEL[data.kind] ?? data.kind}`,
      changed_by_email:
        ((context.claims as Record<string, unknown> | undefined)?.["email"] as
          string | undefined) ?? null,
    });
    return { ok: true };
  });

/**
 * Automated checks: Companies House registration (live lookup when an API key
 * is configured, format check otherwise) and insurance validity/expiry.
 */
export const runApplicationVerification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => {
    if (!input.id) throw new Error("Missing application.");
    return { id: input.id };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { runVerificationForApplication } = await import("@/lib/application-checks.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const email =
      ((context.claims as Record<string, unknown> | undefined)?.["email"] as string | undefined) ??
      null;
    return runVerificationForApplication(context.supabase, data.id, {
      source: "manual",
      triggeredBy: context.userId,
      triggeredByEmail: email,
      logClient: supabaseAdmin,
    });
  });

/** Ask the firm for specific missing fields and pause the clock. */
export const requestApplicationChanges = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; fields: string[]; note?: string; notify?: boolean }) => {
    if (!input.id) throw new Error("Missing application.");
    const fields = (input.fields ?? [])
      .map((f) => String(f).trim())
      .filter((f) => f in REQUESTABLE_FIELD_LABEL);
    if (fields.length === 0) throw new Error("Pick at least one thing to ask the firm for.");
    return {
      id: input.id,
      fields,
      note: (input.note ?? "").trim().slice(0, 500),
      notify: input.notify !== false,
    };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { error } = await context.supabase
      .from("pro_applications")
      .update({
        status: "changes_requested",
        requested_fields: data.fields,
        changes_requested_at: new Date().toISOString(),
        reviewer_note: data.note || null,
        reviewed_by: context.userId,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);

    const { data: row } = await context.supabase
      .from("pro_applications")
      .select("company, contact_name, email, reference, tracking_token")
      .eq("id", data.id)
      .maybeSingle();

    let notified = false;
    if (data.notify && row?.email) {
      try {
        const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
        const asked = data.fields.map((f) => REQUESTABLE_FIELD_LABEL[f]).join(", ");
        const result = await sendTemplateEmail("pro-application-status", row.email as string, {
          ...(await applicationReplyTo(row.reference as string | null)),
          templateData: {
            company: row.company,
            contactName: row.contact_name,
            reference: row.reference,
            status: "changes_requested",
            reviewerNote: `We need: ${asked}.${data.note ? ` ${data.note}` : ""}`,
            statusUrl: row.tracking_token
              ? `${SITE}/application-status?token=${row.tracking_token}`
              : `${SITE}/application-status`,
          },
          idempotencyKey: `application-changes-${data.id}-${Date.now()}`,
        });
        notified = result.sent;
      } catch (emailError) {
        console.error("[applications] change request email failed", emailError);
      }
    }

    return { ok: true, notified };
  });

/** Escalate a stuck application: raise priority, reset the SLA clock, log it. */
export const escalateApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: { id: string; note?: string; priority?: string; dueInHours?: number }) => {
      if (!input.id) throw new Error("Missing application.");
      const priority = ["normal", "high", "urgent"].includes(input.priority ?? "")
        ? (input.priority as string)
        : "high";
      const dueInHours = Math.min(Math.max(Number(input.dueInHours ?? 24) || 24, 1), 720);
      return {
        id: input.id,
        note: (input.note ?? "").trim().slice(0, 500),
        priority,
        dueInHours,
      };
    },
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const dueAt = new Date(Date.now() + data.dueInHours * 3_600_000).toISOString();
    const { error } = await context.supabase
      .from("pro_applications")
      .update({
        escalated_at: new Date().toISOString(),
        escalation_note: data.note || null,
        priority: data.priority,
        due_at: dueAt,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);

    const { data: row } = await context.supabase
      .from("pro_applications")
      .select("company, reference, status")
      .eq("id", data.id)
      .maybeSingle();

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("pro_application_audit").insert({
      application_id: data.id,
      reference: row?.reference ?? null,
      company: row?.company ?? "",
      action: "escalated",
      from_status: row?.status ?? null,
      to_status: row?.status ?? "escalated",
      reviewer_note: `${data.priority} priority, due ${new Date(dueAt).toLocaleString("en-GB")}${data.note ? ` — ${data.note}` : ""}`,
      changed_by: context.userId,
    });

    return { ok: true, dueAt };
  });

/**
 * Send a message written by an admin to the firm that applied, from the
 * TradesmanFinder address, and record it in the application's history.
 *
 * The message is the admin's own words: nothing is sent unless an admin types
 * it and presses Send. Replies go to hello@tradesmanfinder.org.
 */
export const emailApplicant = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; subject: string; message: string }) => {
    if (!input.id) throw new Error("Missing application.");
    const subject = (input.subject ?? "").replace(/\s+/g, " ").trim();
    const message = (input.message ?? "").replace(/\r\n/g, "\n").trim();
    if (subject.length < 3) throw new Error("Add a subject.");
    if (subject.length > 150) throw new Error("Keep the subject under 150 characters.");
    if (message.length < 10) throw new Error("Write a message first.");
    if (message.length > 4000) throw new Error("Keep the message under 4,000 characters.");
    return { id: input.id, subject, message };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { data: row, error } = await context.supabase
      .from("pro_applications")
      .select("company, contact_name, email, reference, status")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row?.email) throw new Error("This application has no email address.");

    const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
    const { inboundEnabled, replyAddressFor } = await import("@/lib/application-inbound");
    const result = await sendTemplateEmail("firm-message", row.email, {
      templateData: {
        subject: data.subject,
        contactName: (row.contact_name ?? "").trim().split(/\s+/)[0] || undefined,
        message: data.message,
        reference: row.reference ?? undefined,
      },
      // Replies come back to the site once receiving is set up; until then
      // they go to the shared mailbox as before.
      replyTo: inboundEnabled() ? replyAddressFor(row.reference) : "hello@tradesmanfinder.org",
    });

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // The whole email is kept, so staff (and the assistant) can read back
    // exactly what was sent. History shows a shortened line.
    const record = `Subject: ${data.subject}\n\n${data.message}`;
    const sender = (context as { claims?: { email?: string } }).claims?.email ?? null;
    await supabaseAdmin.from("pro_application_audit").insert({
      application_id: data.id,
      reference: row.reference ?? null,
      company: row.company ?? "",
      action: result.sent ? "emailed" : "email_not_sent",
      from_status: null,
      to_status: row.status ?? "",
      reviewer_note: result.sent
        ? record
        : `Not sent: this address has unsubscribed or bounced.\n\n${record}`,
      changed_by: context.userId,
      changed_by_email: sender,
    });

    return { sent: result.sent, to: row.email };
  });

export type ApplicationSla = {
  open_total: number;
  overdue: number;
  due_soon: number;
  escalated: number;
  awaiting_firm: number;
  approved_30d: number;
  rejected_30d: number;
  avg_first_response_hours: number | null;
  avg_decision_hours: number | null;
  insurance_expired: number;
  insurance_expiring_60d: number;
};

/** Aggregate SLA and throughput numbers for the admin dashboard. */
export const getApplicationSla = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { data, error } = await context.supabase.rpc("pro_application_sla");
    if (error) throw new Error(error.message);
    return data as ApplicationSla;
  });

/* ------------------------------------------------------------------ */
/* Evidence pack + background job state                                */
/* ------------------------------------------------------------------ */

export type EvidencePack = {
  application: {
    reference: string | null;
    company: string;
    contact_name: string;
    email: string;
    phone: string | null;
    trade_slug: string | null;
    postcode: string;
    years: number;
    website: string | null;
    companies_house: string | null;
    insurance_provider: string | null;
    insurance_expiry: string | null;
    accreditations: string | null;
    status: string;
    priority: string;
    created_at: string;
    reviewed_at: string | null;
    verified_at: string | null;
  };
  verification: VerificationResult | null;
  documents: Array<{
    kind: string;
    file_name: string;
    size_bytes: number;
    status: string;
    reviewer_note: string | null;
    created_at: string;
    reviewed_at: string | null;
    mime_type: string;
    /** Inline base64 data URI for image scans, so the printed pack is self-contained. */
    preview_data_url: string | null;
    /** Short-lived signed link for PDFs and oversized scans. */
    preview_url: string | null;
  }>;
  timeline: Array<{
    action: string;
    from_status: string | null;
    to_status: string;
    reviewer_note: string | null;
    changed_by_email: string | null;
    created_at: string;
  }>;
  verification_runs: Array<{
    source: string;
    outcome: string;
    error: string | null;
    duration_ms: number | null;
    triggered_by_email: string | null;
    created_at: string;
  }>;
  reminders: Array<{
    kind: string;
    detail: string | null;
    created_at: string;
    delivery_status: string;
    attempts: number;
    last_error: string | null;
    delivered_at: string | null;
  }>;

  generated_at: string;
};

/** Everything an admin needs to evidence one certification decision. */
export const getApplicationEvidencePack = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => {
    if (!input.id) throw new Error("Missing application.");
    return { id: input.id };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { data: app, error } = await context.supabase
      .from("pro_applications")
      .select("*")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!app) throw new Error("Application not found.");

    const [docs, audit, reminders, runs] = await Promise.all([
      context.supabase
        .from("pro_application_documents")
        .select(
          "kind, file_name, size_bytes, status, reviewer_note, created_at, reviewed_at, mime_type, file_path",
        )
        .eq("application_id", data.id)
        .order("created_at", { ascending: true }),
      context.supabase
        .from("pro_application_audit")
        .select("action, from_status, to_status, reviewer_note, changed_by_email, created_at")
        .eq("application_id", data.id)
        .order("created_at", { ascending: true }),
      context.supabase
        .from("application_reminders")
        .select("kind, detail, created_at, delivery_status, attempts, last_error, delivered_at")
        .eq("application_id", data.id)
        .order("created_at", { ascending: true }),
      context.supabase
        .from("application_verification_runs")
        .select("source, outcome, error, duration_ms, triggered_by_email, created_at")
        .eq("application_id", data.id)
        .order("created_at", { ascending: true }),
    ]);

    // Inline previews: images are embedded so the printed pack is
    // self-contained; PDFs and oversized scans get a short-lived link.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const MAX_INLINE = 2 * 1024 * 1024;
    const documents = await Promise.all(
      (docs.data ?? []).map(async (row) => {
        const path = row.file_path as string;
        const mime = (row.mime_type as string) ?? "";
        const size = Number(row.size_bytes ?? 0);
        let preview_data_url: string | null = null;
        if (mime.startsWith("image/") && size > 0 && size <= MAX_INLINE) {
          const { data: file } = await supabaseAdmin.storage.from(DOCS_BUCKET).download(path);
          if (file) {
            const buffer = Buffer.from(await file.arrayBuffer());
            preview_data_url = `data:${mime};base64,${buffer.toString("base64")}`;
          }
        }
        const { data: signed } = await supabaseAdmin.storage
          .from(DOCS_BUCKET)
          .createSignedUrl(path, 1800);
        const { file_path: _omit, ...rest } = row as Record<string, unknown> & {
          file_path: string;
        };
        return {
          ...rest,
          preview_data_url,
          preview_url: signed?.signedUrl ?? null,
        };
      }),
    );

    const verification = app.verification as unknown;

    return {
      application: {
        reference: app.reference,
        company: app.company,
        contact_name: app.contact_name,
        email: app.email,
        phone: app.phone,
        trade_slug: app.trade_slug,
        postcode: app.postcode,
        years: app.years,
        website: app.website,
        companies_house: app.companies_house,
        insurance_provider: app.insurance_provider,
        insurance_expiry: app.insurance_expiry,
        accreditations: app.accreditations,
        status: app.status,
        priority: app.priority,
        created_at: app.created_at,
        reviewed_at: app.reviewed_at,
        verified_at: app.verified_at,
      },
      verification:
        verification && typeof verification === "object" && "checks" in verification
          ? (verification as VerificationResult)
          : null,
      documents: documents as EvidencePack["documents"],
      timeline: (audit.data ?? []) as EvidencePack["timeline"],
      verification_runs: (runs.data ?? []) as EvidencePack["verification_runs"],
      reminders: (reminders.data ?? []) as EvidencePack["reminders"],

      generated_at: new Date().toISOString(),
    } satisfies EvidencePack;
  });

export type ReminderDelivery = {
  id: string;
  application_id: string;
  kind: string;
  detail: string | null;
  delivery_status: string;
  attempts: number;
  last_error: string | null;
  next_attempt_at: string;
  delivered_at: string | null;
  dead_at: string | null;
  created_at: string;
  company?: string | null;
  reference?: string | null;
};

export type MaintenanceJobState = {
  last_run_at: string | null;
  last_result: {
    checked?: number;
    reminders?: number;
    retried?: number;
    dead?: number;
    failed?: number;
    at?: string;
  };
  last_error: string | null;
  paused_reason: string | null;
  reminders_7d: number;
  pending_retries: number;
  dead_letters: ReminderDelivery[];
};

/** Health of the nightly re-verification and reminder job. */
export const getMaintenanceJobState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { data: job } = await context.supabase
      .from("background_jobs")
      .select("last_run_at, last_result, last_error, paused_reason")
      .eq("name", "application-maintenance")
      .maybeSingle();
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [delivered, pending, dead] = await Promise.all([
      context.supabase
        .from("application_reminders")
        .select("id", { count: "exact", head: true })
        .eq("delivery_status", "delivered")
        .gte("created_at", since),
      context.supabase
        .from("application_reminders")
        .select("id", { count: "exact", head: true })
        .eq("delivery_status", "pending"),
      context.supabase
        .from("application_reminders")
        .select(
          "id, application_id, kind, detail, delivery_status, attempts, last_error, next_attempt_at, delivered_at, dead_at, created_at, pro_applications(company, reference)",
        )
        .eq("delivery_status", "dead")
        .order("dead_at", { ascending: false })
        .limit(25),
    ]);

    const deadLetters = (dead.data ?? []).map((row) => {
      const { pro_applications: app, ...rest } = row as Record<string, unknown> & {
        pro_applications: { company?: string; reference?: string } | null;
      };
      return {
        ...rest,
        company: app?.company ?? null,
        reference: app?.reference ?? null,
      } as ReminderDelivery;
    });

    return {
      last_run_at: job?.last_run_at ?? null,
      last_result: (job?.last_result ?? {}) as MaintenanceJobState["last_result"],
      last_error: job?.last_error ?? null,
      paused_reason: job?.paused_reason ?? null,
      reminders_7d: delivered.count ?? 0,
      pending_retries: pending.count ?? 0,
      dead_letters: deadLetters,
    } satisfies MaintenanceJobState;
  });

/** Put a dead-lettered reminder back on the retry queue. Admin-only. */
export const requeueReminder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => {
    if (!input.id) throw new Error("Missing reminder.");
    return { id: input.id };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("application_reminders")
      .update({
        delivery_status: "pending",
        attempts: 0,
        next_attempt_at: new Date().toISOString(),
        dead_at: null,
        last_error: null,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/* ------------------------------------------------------------------ */
/* Verification run history + firm reminder preferences                */
/* ------------------------------------------------------------------ */

export type VerificationRun = {
  id: string;
  source: string;
  outcome: string;
  error: string | null;
  duration_ms: number | null;
  triggered_by_email: string | null;
  created_at: string;
};

/** Retry history for one application's automated checks. Admin-only. */
export const listVerificationRuns = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => {
    if (!input.id) throw new Error("Missing application.");
    return { id: input.id };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { data: rows, error } = await context.supabase
      .from("application_verification_runs")
      .select("id, source, outcome, error, duration_ms, triggered_by_email, created_at")
      .eq("application_id", data.id)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) throw new Error(error.message);
    return (rows ?? []) as VerificationRun[];
  });

/** Token-gated: the firm chooses which reminder emails it wants. */
export const setReminderPreferences = createServerFn({ method: "POST" })
  .inputValidator((input: { token: string; prefs: Record<string, boolean> }) => {
    const token = (input.token ?? "").trim();
    if (token.length < 8) throw new Error("That tracking link isn't valid.");
    return { token: token.slice(0, 120), prefs: input.prefs ?? {} };
  })
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const forwarded = getRequestHeader("x-forwarded-for") ?? "";
    const ip = (forwarded.split(",")[0] ?? "").trim() || "unknown";
    const ipKey = createHash("sha256").update(ip).digest("hex").slice(0, 32);
    const { data: allowed } = await supabaseAdmin.rpc("hit_rate_limit", {
      p_bucket: `appprefs:ip:${ipKey}`,
      p_limit: 20,
      p_window_seconds: 600,
    });
    if (allowed === false) throw new Error("Too many changes. Please try again shortly.");

    const { data: saved, error } = await supabaseAdmin.rpc("pro_application_set_reminder_prefs", {
      p_token: data.token,
      p_prefs: data.prefs as never,
    });
    if (error) {
      console.error("[applications] reminder prefs failed", error);
      throw new Error("We couldn't save your preferences. Please try again.");
    }
    if (!saved) throw new Error("We couldn't find an application for that link.");
    return saved as unknown as Record<string, boolean>;
  });
