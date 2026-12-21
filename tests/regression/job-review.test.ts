import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { asJobReviewStatus, jobVisibleToFirms } from "@/lib/job-review";

describe("jobs are checked before firms can see them", () => {
  it("shows a job to firms only when it is open and approved", () => {
    expect(jobVisibleToFirms({ status: "open", review_status: "approved" })).toBe(true);
    expect(jobVisibleToFirms({ status: "open", review_status: "pending" })).toBe(false);
    expect(jobVisibleToFirms({ status: "open", review_status: "rejected" })).toBe(false);
    expect(jobVisibleToFirms({ status: "closed", review_status: "approved" })).toBe(false);
    expect(jobVisibleToFirms({ status: "matched", review_status: "approved" })).toBe(false);
  });

  it("treats a missing or unknown review state as not approved", () => {
    expect(jobVisibleToFirms({ status: "open" })).toBe(false);
    expect(jobVisibleToFirms({ status: "open", review_status: null })).toBe(false);
    expect(jobVisibleToFirms({ status: "open", review_status: "APPROVED" })).toBe(false);
    expect(asJobReviewStatus("nonsense")).toBe("pending");
  });

  it("applies the rule wherever firms reach a job", () => {
    const interest = readFileSync("src/lib/job-interest.functions.ts", "utf8");
    expect(interest).toContain('.eq("review_status", "approved")');
    expect(interest).toContain("jobVisibleToFirms(job)");
    const quotes = readFileSync("src/lib/quotes.functions.ts", "utf8");
    expect(quotes).toContain("!jobVisibleToFirms(job)");
  });

  it("stops whoever posts a job from approving it themselves", () => {
    const sql = readFileSync("drizzle/migrations/0067_job_review.sql", "utf8");
    expect(sql).toContain("NEW.review_status := 'pending'");
    expect(sql).toContain("NEW.review_status := OLD.review_status");
    expect(sql).toContain("BEFORE INSERT OR UPDATE ON public.jobs");
    // Visitors who are not signed in may not call has_role; the check must
    // never be what stops them posting a job.
    expect(sql).toContain("IF auth.uid() IS NOT NULL THEN");
    expect(sql).toContain("EXCEPTION WHEN insufficient_privilege THEN");
  });
});
