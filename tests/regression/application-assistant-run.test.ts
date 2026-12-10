import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/integrations/supabase/types";
import { runAssistantForApplication } from "@/lib/application-assistant.server";

/**
 * Runs the whole review against a pretend database and a pretend AI service,
 * to pin down what is sent out and what is stored.
 */

const APP = {
  id: "11111111-1111-1111-1111-111111111111",
  company: "Smith Plumbing",
  contact_name: "Sam Smith",
  business_type: "sole_trader",
  trade_slug: "plumber",
  postcode: "SE18 7JH",
  years: 6,
  companies_house: null,
  insurance_provider: "Example Insurance",
  insurance_expiry: "2027-07-08",
  accreditations: null,
  about: "Local plumber.",
  status: "pending",
  reference: "TFC-12345678",
  verification: {
    overall: "pass",
    checks: [{ label: "Insurance", outcome: "pass", detail: "ok" }],
  },
  // Present on the real row, but must never be sent to the AI service.
  reviewer_note: "Thanks for applying, Sam. We need your photo ID and insurance certificate.",
  requested_fields: ["document_insurance", "document_identity"],
  changes_requested_at: "2026-11-22T10:00:00Z",
  resubmitted_at: null,
  applicant_message: null,
  email: "sam@example.com",
  phone: "07000000000",
  tracking_token: "secret-token",
};
const DOCS = [
  {
    id: "doc-id",
    kind: "identity",
    file_path: "a/identity.jpg",
    file_name: "passport.jpg",
    mime_type: "image/jpeg",
    size_bytes: 1000,
    status: "pending",
    created_at: "2026-12-09T10:00:00Z",
  },
  {
    id: "doc-ins",
    kind: "insurance",
    file_path: "a/insurance.pdf",
    file_name: "pl.pdf",
    mime_type: "application/pdf",
    size_bytes: 2000,
    status: "pending",
    created_at: "2026-12-09T09:00:00Z",
  },
];

const THREAD = [
  { action: "submitted", reviewer_note: null, created_at: "2026-11-21T09:00:00Z" },
  {
    action: "emailed",
    reviewer_note:
      "Subject: Your application\n\nPlease note that public liability insurance and photo ID is required for all listed firms.",
    created_at: "2026-12-10T01:11:00Z",
  },
];

function fakeClient() {
  const inserted: Record<string, Array<Record<string, unknown>>> = {};
  const downloads: string[] = [];
  const builder = (table: string) => {
    const result =
      table === "pro_applications"
        ? { data: APP, error: null }
        : table === "pro_application_documents"
          ? { data: DOCS, error: null }
          : table === "pro_application_audit"
            ? { data: THREAD, error: null }
            : { data: null, error: null };
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "neq", "in", "order", "limit"])
      chain[method] = () => chain;
    chain["maybeSingle"] = () => Promise.resolve(result);
    chain["then"] = (resolve: (value: unknown) => unknown) => resolve(result);
    chain["insert"] = (row: Record<string, unknown>) => {
      (inserted[table] ??= []).push(row);
      const after: Record<string, unknown> = {
        select: () => ({
          single: () =>
            Promise.resolve({
              data: { id: "run-1", created_at: "2026-12-10T00:00:00Z", ...row },
              error: null,
            }),
        }),
        then: (resolve: (value: unknown) => unknown) => resolve({ data: null, error: null }),
      };
      return after;
    };
    return chain;
  };
  const client = {
    from: builder,
    storage: {
      from: () => ({
        download: (path: string) => {
          downloads.push(path);
          return Promise.resolve({ data: new Blob(["PDFBYTES"]), error: null });
        },
      }),
    },
  } as unknown as SupabaseClient<Database>;
  return { client, inserted, downloads };
}

const aiReply = (body: unknown) =>
  new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(body) }] } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("applications assistant: a full review", () => {
  it("sends the insurance document but never photo ID or contact details, and stores the result", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubEnv("GEMINI_MODEL", "gemini-test");
    const fetchMock = vi.fn(async () =>
      aiReply({
        summary: "Smith Plumbing, a sole trader plumber, supplied in-date insurance.",
        documents: [
          {
            id: "doc-ins",
            readable: true,
            what_it_is: "Public liability certificate",
            name_on_document: "Smith Plumbing",
            insurer: "Example Insurance",
            cover_amount: "£2,000,000",
            expiry_date: "2027-07-08",
            name_matches: "yes",
            notes: null,
          },
        ],
        flags: [],
        recommendation: "ready_to_approve",
        reasons: ["Insurance present and in date."],
        draft_subject: null,
        draft_body: null,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { client, inserted, downloads } = fakeClient();

    const run = await runAssistantForApplication(client, APP.id, "admin-user");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent",
    );
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
    const sentBody = String(init.body);
    expect(sentBody).toContain("application/pdf");
    expect(sentBody).not.toContain("image/jpeg");
    expect(sentBody).not.toContain("sam@example.com");
    expect(sentBody).not.toContain("07000000000");
    expect(sentBody).not.toContain("secret-token");
    // The conversation so far goes with it, so a draft can follow the thread.
    expect(sentBody).toContain("photo ID is required for all listed firms");
    expect(sentBody).toContain("Asked on 2026-11-22 for: document_insurance, document_identity");
    expect(sentBody).toContain("We need your photo ID and insurance certificate");
    expect(downloads).toEqual(["a/insurance.pdf"]);

    expect(run.outcome).toBe("ok");
    expect(run.recommendation).toBe("ready_to_approve");
    const stored = inserted["application_assistant_runs"]?.[0];
    expect(stored).toMatchObject({ outcome: "ok", documents_seen: 2, triggered_by: "admin-user" });
    const docs = stored?.["documents"] as Array<Record<string, unknown>>;
    expect(docs.find((d) => d["id"] === "doc-id")).toMatchObject({
      read: false,
      not_read_reason: "Photo ID is not given to the assistant. Check it yourself.",
    });
    expect(inserted["pro_application_audit"]?.[0]).toMatchObject({
      action: "assistant_review",
      to_status: "pending",
    });
    // The review never touches the application itself.
    expect(inserted["pro_applications"]).toBeUndefined();
  });

  it("records a failed run, and no history entry, when the AI service errors", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("quota", { status: 429 })),
    );
    const { client, inserted } = fakeClient();
    const run = await runAssistantForApplication(client, APP.id, "admin-user");
    expect(run.outcome).toBe("failed");
    expect(run.error).toMatch(/429/);
    expect(inserted["pro_application_audit"]).toBeUndefined();
  });

  it("records a failed run when no AI service is configured, without calling out", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("LOVABLE_API_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { client } = fakeClient();
    const run = await runAssistantForApplication(client, APP.id, "admin-user");
    expect(run.outcome).toBe("failed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
