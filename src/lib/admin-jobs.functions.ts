import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  asJobReviewStatus,
  JOB_REVIEW_STATUSES,
  MAX_REVIEW_NOTE,
  type JobReviewStatus,
} from "@/lib/job-review";

/**
 * Admin view of posted jobs: read them, approve or reject them, close them.
 * A job is hidden from firms until an admin approves it (see job-review.ts).
 * Everything here is admin-only and runs on the server.
 */
const SITE = "https://tradesmanfinder.org";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The review columns are newer than the generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

async function adminDb(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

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

export type AdminJob = {
  id: string;
  reference: string;
  title: string;
  description: string;
  trade_slug: string;
  trade: string;
  postcode: string;
  timing: string;
  budget_band: string;
  contact_name: string;
  contact_email: string;
  status: string;
  review_status: JobReviewStatus;
  review_note: string | null;
  reviewed_at: string | null;
  reviewed_by_email: string | null;
  created_at: string;
  has_account: boolean;
  photos: string[];
  interest_count: number;
};

const COLUMNS =
  "id, reference, title, description, trade_slug, postcode, timing, budget_band, contact_name, contact_email, status, review_status, review_note, reviewed_at, reviewed_by_email, created_at, user_id, photos";

export type AdminJobFilter = JobReviewStatus | "all";

/** Jobs for the admin page, newest first, with how many are waiting. */
export const listAdminJobs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { filter?: AdminJobFilter }) => ({
    filter:
      input.filter === "all" || JOB_REVIEW_STATUSES.includes(input.filter as JobReviewStatus)
        ? (input.filter as AdminJobFilter)
        : ("pending" as AdminJobFilter),
  }))
  .handler(async ({ data, context }): Promise<{ jobs: AdminJob[]; waiting: number }> => {
    await assertAdmin(context as never);
    const db = await adminDb();
    let query = db
      .from("jobs")
      .select(COLUMNS)
      .order("created_at", { ascending: false })
      .limit(200);
    if (data.filter !== "all") query = query.eq("review_status", data.filter);
    const { data: rows, error } = await query;
    if (error) {
      console.error("[admin-jobs] list failed", error);
      throw new Error("Could not load jobs.");
    }
    const { count } = await db
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .eq("review_status", "pending");

    const list = (rows ?? []) as Array<Record<string, unknown>>;
    const ids = list.map((row) => row["id"] as string);
    const interest = new Map<string, number>();
    if (ids.length) {
      const { data: interestRows } = await db
        .from("job_interest")
        .select("job_id")
        .in("job_id", ids);
      for (const row of (interestRows ?? []) as { job_id: string }[])
        interest.set(row.job_id, (interest.get(row.job_id) ?? 0) + 1);
    }
    const { data: trades } = await db.from("trades").select("slug, name");
    const tradeNames = new Map(
      ((trades ?? []) as { slug: string; name: string }[]).map((t) => [t.slug, t.name]),
    );
    const { signJobPhotos } = await import("@/lib/job-photos.server");

    const jobs: AdminJob[] = [];
    for (const row of list) {
      const id = row["id"] as string;
      const tradeSlug = row["trade_slug"] as string;
      jobs.push({
        id,
        reference: row["reference"] as string,
        title: row["title"] as string,
        description: row["description"] as string,
        trade_slug: tradeSlug,
        trade: tradeNames.get(tradeSlug) ?? tradeSlug,
        postcode: row["postcode"] as string,
        timing: row["timing"] as string,
        budget_band: row["budget_band"] as string,
        contact_name: row["contact_name"] as string,
        contact_email: row["contact_email"] as string,
        status: row["status"] as string,
        review_status: asJobReviewStatus(row["review_status"]),
        review_note: (row["review_note"] as string | null) ?? null,
        reviewed_at: (row["reviewed_at"] as string | null) ?? null,
        reviewed_by_email: (row["reviewed_by_email"] as string | null) ?? null,
        created_at: row["created_at"] as string,
        has_account: Boolean(row["user_id"]),
        photos: await signJobPhotos(id, (row["photos"] as string[] | null) ?? []),
        interest_count: interest.get(id) ?? 0,
      });
    }
    return { jobs, waiting: count ?? 0 };
  });

/** Approve a job so firms can see it, or reject it with a reason for the homeowner. */
export const reviewJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      jobId: string;
      decision: "approved" | "rejected";
      note?: string;
      notify?: boolean;
    }) => {
      const jobId = (input.jobId ?? "").trim();
      if (!UUID.test(jobId)) throw new Error("That job could not be found.");
      if (input.decision !== "approved" && input.decision !== "rejected")
        throw new Error("Choose approve or reject.");
      const note = (input.note ?? "").trim();
      if (note.length > MAX_REVIEW_NOTE)
        throw new Error(`Keep the reason to ${MAX_REVIEW_NOTE} characters or fewer.`);
      if (input.decision === "rejected" && note.length < 10)
        throw new Error("Give the homeowner a short reason (at least 10 characters).");
      return { jobId, decision: input.decision, note, notify: input.notify !== false };
    },
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const db = await adminDb();
    const { data: job, error: loadError } = await db
      .from("jobs")
      .select("id, reference, contact_name, contact_email, review_status")
      .eq("id", data.jobId)
      .maybeSingle();
    if (loadError || !job) throw new Error("That job could not be found.");

    const email =
      ((context.claims as Record<string, unknown> | undefined)?.["email"] as string | undefined) ??
      null;
    const { error } = await db
      .from("jobs")
      .update({
        review_status: data.decision,
        review_note: data.decision === "rejected" ? data.note : null,
        reviewed_at: new Date().toISOString(),
        reviewed_by_email: email,
      })
      .eq("id", data.jobId);
    if (error) {
      console.error("[admin-jobs] review failed", error);
      throw new Error("We couldn't save that decision. Please try again.");
    }

    // Tell the homeowner once per decision. A failed email does not undo the decision.
    let emailed = false;
    if (data.notify && job.review_status !== data.decision && job.contact_email) {
      try {
        const { jobLinkToken } = await import("@/lib/signed-links.server");
        const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
        const result = await sendTemplateEmail("job-reviewed", job.contact_email as string, {
          templateData: {
            contactName: ((job.contact_name as string | null) ?? "").trim().split(/\s+/)[0] ?? "",
            reference: job.reference,
            approved: data.decision === "approved",
            reason: data.decision === "rejected" ? data.note : "",
            jobUrl: `${SITE}/job-status?t=${encodeURIComponent(jobLinkToken(job.id as string))}`,
          },
          replyTo: "hello@tradesmanfinder.org",
          idempotencyKey: `job-reviewed:${job.id}:${data.decision}:${Date.now()}`,
        });
        emailed = result.sent;
      } catch (emailError) {
        console.error("[admin-jobs] decision email failed", emailError);
      }
    }
    return { reviewStatus: data.decision, emailed };
  });

/** Close a job so no more firms can respond, or open it again. */
export const setJobOpen = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { jobId: string; open: boolean }) => {
    const jobId = (input.jobId ?? "").trim();
    if (!UUID.test(jobId)) throw new Error("That job could not be found.");
    return { jobId, open: input.open === true };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const db = await adminDb();
    const { error } = await db
      .from("jobs")
      .update({ status: data.open ? "open" : "closed" })
      .eq("id", data.jobId);
    if (error) throw new Error("We couldn't save that. Please try again.");
    return { status: data.open ? "open" : "closed" };
  });
