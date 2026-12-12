import { describe, expect, it } from "vitest";
import { sortAttachments } from "@/lib/application-inbound";
import {
  ALLOWED_DOCUMENT_TYPES,
  EMAILED_DOCUMENT_KIND,
  MAX_DOCUMENT_BYTES,
  applicantCheckStatus,
  collapseRepeatedEvents,
  documentProgress,
  isStaffOnlyHistoryAction,
} from "@/lib/application-verification";
import { normaliseAssistantOutput } from "@/lib/application-assistant";

const limits = { maxBytes: MAX_DOCUMENT_BYTES, allowedTypes: ALLOWED_DOCUMENT_TYPES };
const file = (over: Record<string, unknown>) => ({
  id: "att_1",
  filename: "insurance.pdf",
  size: 200_000,
  content_type: "application/pdf",
  download_url: "https://example.test/file",
  ...over,
});

describe("files sent by email", () => {
  it("keeps PDFs and photos and leaves out everything else", () => {
    const { keep, skipped } = sortAttachments(
      [
        file({}),
        file({ id: "att_2", filename: "licence.JPG", content_type: "application/octet-stream" }),
        file({ id: "att_3", filename: "invoice.docx", content_type: "application/msword" }),
        file({ id: "att_4", filename: "huge.pdf", size: MAX_DOCUMENT_BYTES + 1 }),
        file({
          id: "att_5",
          filename: "image001.png",
          content_type: "image/png",
          size: 4_000,
          content_id: "img001",
        }),
        file({ id: "att_6", filename: "run.exe", content_type: "application/x-msdownload" }),
      ],
      limits,
    );
    expect(keep.map((k) => [k.fileName, k.mimeType])).toEqual([
      ["insurance.pdf", "application/pdf"],
      ["licence.JPG", "image/jpeg"],
    ]);
    expect(skipped.map((s) => s.fileName)).toEqual([
      "invoice.docx",
      "huge.pdf",
      "image001.png",
      "run.exe",
    ]);
  });

  it("keeps no more than six files from one email and strips path characters", () => {
    const many = Array.from({ length: 9 }, (_, i) => file({ id: `a${i}`, filename: `f${i}.pdf` }));
    expect(sortAttachments(many, limits).keep).toHaveLength(6);
    const [odd] = sortAttachments([file({ filename: "../../etc/passwd.pdf" })], limits).keep;
    expect(odd?.fileName).not.toMatch(/[\\/]/);
  });

  it("does not count an unsorted emailed file as a required document", () => {
    const docs = [
      {
        id: "1",
        kind: EMAILED_DOCUMENT_KIND,
        file_name: "scan.pdf",
        size_bytes: 1,
        status: "uploaded",
        reviewer_note: null,
        created_at: "2026-12-12T00:00:00Z",
      },
    ];
    expect(documentProgress(docs, "sole_trader").sent).toBe(0);
  });

  it("stops the assistant drafting a chaser while emailed files are unsorted", () => {
    const result = normaliseAssistantOutput(
      {
        recommendation: "ask_for_more",
        summary: "Insurance is missing.",
        draft_subject: "Documents needed",
        draft_body: "Please send your public liability insurance certificate and your photo ID.",
      },
      [],
      {
        businessType: "sole_trader",
        kindsOnFile: [EMAILED_DOCUMENT_KIND],
        unreadDocumentIds: [],
        checksOverall: "warn",
        insuranceExpiry: null,
        today: "2026-12-12",
      },
    );
    expect(result.recommendation).toBe("needs_closer_look");
    expect(result.draft_body).toBeNull();
    expect(result.flags[0]).toMatch(/sent files by email/);
  });

  it("keeps the record of staff sorting a file off the firm's page", () => {
    expect(isStaffOnlyHistoryAction("internal_document_sorted")).toBe(true);
  });
});

describe("what a firm sees on its status page", () => {
  it("says waiting, not failed, when the firm has simply not sent something", () => {
    for (const detail of [
      "No insurer or expiry date supplied.",
      "No company registration number supplied.",
      "0 documents on file.",
      "Still needed: Public liability insurance, Photo ID.",
    ]) {
      expect(applicantCheckStatus({ outcome: "fail", detail }).label).toBe("Waiting for you");
    }
    expect(
      applicantCheckStatus({ outcome: "fail", detail: "Insurance expired on 2026-01-01." }).label,
    ).toBe("Failed");
    expect(applicantCheckStatus({ outcome: "pass", detail: "Fine." }).label).toBe("Passed");
  });

  it("shows one resubmission once, keeping the firm's message", () => {
    const at = "2026-12-10T03:33:40.480Z";
    const events = collapseRepeatedEvents([
      { action: "resubmitted", created_at: at, reviewer_note: null },
      { action: "resubmitted", created_at: at, reviewer_note: "I will send it tomorrow." },
      { action: "emailed", created_at: at, reviewer_note: "x" },
      { action: "resubmitted", created_at: "2026-12-11T00:00:00Z", reviewer_note: null },
    ]);
    expect(events).toHaveLength(3);
    expect(events[0]?.reviewer_note).toBe("I will send it tomorrow.");
  });
});
