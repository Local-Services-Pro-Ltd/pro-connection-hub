import { describe, expect, it } from "vitest";
import { companiesHouseCheck } from "@/lib/application-checks.server";
import {
  documentProgress,
  isDocumentRequired,
  isStaffOnlyHistoryAction,
  requiredDocumentKinds,
} from "@/lib/application-verification";

const keys = (type: string | null) => requiredDocumentKinds(type).map((d) => d.key);

describe("which documents a firm must send", () => {
  it("asks everyone for insurance and photo ID, and only limited companies for registration", () => {
    expect(keys("sole_trader")).toEqual(["insurance", "identity"]);
    expect(keys("partnership")).toEqual(["insurance", "identity"]);
    expect(keys("limited_company")).toEqual(["insurance", "companies_house", "identity"]);
    expect(keys(null)).toEqual(["insurance", "identity"]);
    expect(isDocumentRequired("companies_house", "sole_trader")).toBe(false);
    expect(isDocumentRequired("identity", "sole_trader")).toBe(true);
  });

  it("tells a sole trader what is still missing without mentioning company registration", () => {
    const none = documentProgress([], "sole_trader");
    expect(none.missing).toEqual(["Public liability insurance", "Photo ID"]);
    expect(none.requiredTotal).toBe(2);
    const some = documentProgress(
      [
        {
          kind: "insurance",
          file_name: "pl.pdf",
          size_bytes: 1,
          status: "pending",
          reviewer_note: null,
          created_at: "2026-12-12T00:00:00Z",
        },
      ],
      "sole_trader",
    );
    expect(some.missing).toEqual(["Photo ID"]);
  });

  it("does not fail a sole trader or partnership for having no company number", async () => {
    expect(await companiesHouseCheck("Smith Plumbing", "", "sole_trader")).toMatchObject({
      outcome: "pass",
      detail: "Not needed for a sole trader.",
    });
    expect(await companiesHouseCheck("Smith & Jones", "", "partnership")).toMatchObject({
      outcome: "pass",
    });
    expect(await companiesHouseCheck("Smith Ltd", "", "limited_company")).toMatchObject({
      outcome: "fail",
    });
    // Unknown business type keeps the old, stricter behaviour.
    expect(await companiesHouseCheck("Smith", "", null)).toMatchObject({ outcome: "fail" });
  });
});

describe("what an applicant may see in their activity list", () => {
  it("hides the assistant's reviews and other staff-only entries", () => {
    for (const action of [
      "assistant_review",
      "assistant_note",
      "email_not_sent",
      "internal_flag",
    ]) {
      expect(isStaffOnlyHistoryAction(action), action).toBe(true);
    }
    for (const action of [
      "submitted",
      "emailed",
      "reply_received",
      "reminder_sent",
      "changes_requested",
      "resubmitted",
      "approved",
      "rejected",
      "document_uploaded",
    ]) {
      expect(isStaffOnlyHistoryAction(action), action).toBe(false);
    }
  });
});
