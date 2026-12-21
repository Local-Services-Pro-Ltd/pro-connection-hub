/**
 * Every posted job is checked by a member of staff before firms can see it.
 * This file holds the shared words and the one rule everything else follows.
 */
export const JOB_REVIEW_STATUSES = ["pending", "approved", "rejected"] as const;
export type JobReviewStatus = (typeof JOB_REVIEW_STATUSES)[number];

export const JOB_REVIEW_LABEL: Record<JobReviewStatus, string> = {
  pending: "Waiting for review",
  approved: "Approved",
  rejected: "Not listed",
};

/** What the homeowner sees on their own job page. */
export const JOB_REVIEW_FOR_OWNER: Record<JobReviewStatus, string> = {
  pending: "Being checked by our team. Firms will be able to see it once it is approved.",
  approved: "",
  rejected: "We have not listed this job, so firms cannot see it.",
};

export function asJobReviewStatus(value: unknown): JobReviewStatus {
  return JOB_REVIEW_STATUSES.includes(value as JobReviewStatus)
    ? (value as JobReviewStatus)
    : "pending";
}

/**
 * The single rule: a firm may see, respond to or be invited to quote on a job
 * only when it is open and a member of staff has approved it. Anything not
 * clearly approved is treated as not approved.
 */
export function jobVisibleToFirms(job: { status: string; review_status?: string | null }): boolean {
  return job.status === "open" && job.review_status === "approved";
}

/** Longest reason an admin can give the homeowner when a job is not listed. */
export const MAX_REVIEW_NOTE = 600;
