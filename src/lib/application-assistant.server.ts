import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { aiApiKey, aiAuthHeaders, aiChatUrl, aiModel, aiProvider } from "@/lib/ai-provider";
import {
  assistantInstructions,
  normaliseAssistantOutput,
  RECOMMENDATION_LABEL,
  type AssistantDocument,
  type AssistantFacts,
  type AssistantRun,
} from "@/lib/application-assistant";
import { DOCUMENT_KIND_LABEL, EMAILED_DOCUMENT_KIND } from "@/lib/application-verification";

/**
 * Applications assistant (stage 1), server side: gather what is on file for
 * one application, ask the AI service to read it, check the answer, and store
 * the result for the admin.
 *
 * It changes nothing about the application and sends nothing to the firm.
 *
 * What goes to the AI service: the application's business details, the results
 * of the automatic checks, and the uploaded insurance, company registration,
 * accreditation and "other" documents. Photo ID is never sent, and neither are
 * the applicant's email address, phone number or tracking link.
 */

type Client = SupabaseClient<Database>;

const DOCS_BUCKET = "application-docs";
// Photo ID is never given to the assistant. A file that arrived by email has
// not been sorted yet and could be a photo ID, so it is held back as well.
const NEVER_SENT_KINDS = new Set(["identity", EMAILED_DOCUMENT_KIND]);
const READABLE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const MAX_DOCUMENTS = 6;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

const GEMINI_GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

type DocumentRow = {
  id: string;
  kind: string;
  file_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  status: string;
  created_at: string;
};

type LoadedDocument = { row: DocumentRow; base64: string };

function toBase64(bytes: ArrayBuffer): string {
  return Buffer.from(bytes).toString("base64");
}

/** Text block describing the application. No contact details are included. */
function applicationBrief(
  app: Record<string, unknown>,
  documents: DocumentRow[],
  sentIds: Set<string>,
  thread: ThreadEntry[],
): string {
  const verification = (app["verification"] ?? null) as {
    overall?: string;
    checks?: Array<{ label?: string; outcome?: string; detail?: string }>;
  } | null;
  const lines = [
    "APPLICATION",
    `Company or trading name: ${String(app["company"] ?? "")}`,
    `Contact name: ${String(app["contact_name"] ?? "")}`,
    `Business type: ${String(app["business_type"] ?? "not given")}`,
    `Trade: ${String(app["trade_slug"] ?? "not given")}`,
    `Postcode: ${String(app["postcode"] ?? "")}`,
    `Years trading: ${String(app["years"] ?? "")}`,
    `Companies House number given: ${String(app["companies_house"] ?? "") || "none"}`,
    `Insurer given: ${String(app["insurance_provider"] ?? "") || "none"}`,
    `Insurance expiry given: ${String(app["insurance_expiry"] ?? "") || "none"}`,
    `Accreditations listed: ${String(app["accreditations"] ?? "") || "none"}`,
    `About the firm (their words): ${String(app["about"] ?? "").slice(0, 1200)}`,
    `Current status: ${String(app["status"] ?? "")}`,
    `Today's date: ${new Date().toISOString().slice(0, 10)}`,
    "",
    "WHAT STAFF HAVE ALREADY ASKED FOR",
    app["changes_requested_at"]
      ? `Asked on ${String(app["changes_requested_at"]).slice(0, 10)} for: ${
          ((app["requested_fields"] as string[] | null) ?? []).join(", ") || "not itemised"
        }`
      : "No formal change request has been made.",
    app["reviewer_note"]
      ? `Staff note sent with it: ${String(app["reviewer_note"]).slice(0, 1500)}`
      : "",
    app["resubmitted_at"]
      ? `The firm resubmitted on ${String(app["resubmitted_at"]).slice(0, 10)}${
          app["applicant_message"]
            ? `, saying: ${String(app["applicant_message"]).slice(0, 800)}`
            : ""
        }`
      : "The firm has not resubmitted through the site.",
    "",
    "CONVERSATION SO FAR (oldest first)",
    thread.length === 0
      ? "Nothing has been sent to or received from the firm through the site yet."
      : thread.map((entry) => `[${entry.at.slice(0, 10)}] ${entry.what}`).join("\n\n"),
    "",
    "AUTOMATIC CHECKS",
    verification?.checks?.length
      ? verification.checks
          .map((c) => `- ${c.label ?? "Check"}: ${c.outcome ?? "?"}. ${c.detail ?? ""}`)
          .join("\n")
      : "No automatic checks have run yet.",
    "",
    "DOCUMENTS ON FILE",
    documents.length === 0
      ? "None uploaded."
      : documents
          .map((d) => {
            const label = DOCUMENT_KIND_LABEL[d.kind] ?? d.kind;
            const given = sentIds.has(d.id)
              ? "attached below"
              : NEVER_SENT_KINDS.has(d.kind)
                ? d.kind === EMAILED_DOCUMENT_KIND
                  ? "sent by email, not given to you (staff have not sorted it yet, so do not ask for a document this might be without saying so)"
                  : "uploaded, not given to you (staff check photo ID)"
                : "uploaded, not attached";
            return `- id ${d.id}: ${label}, file "${d.file_name}", staff status ${d.status}, ${given}`;
          })
          .join("\n"),
  ];
  return lines.join("\n");
}

type ThreadEntry = { at: string; what: string };

/**
 * Everything exchanged with the firm through the site, oldest first: emails
 * staff sent (in full), automatic reminders, documents the firm uploaded and
 * resubmissions. Email replies from the firm go to the shared mailbox and are
 * not visible to the site.
 */
async function loadThread(client: Client, applicationId: string): Promise<ThreadEntry[]> {
  const { data } = await client
    .from("pro_application_audit")
    .select("action, reviewer_note, created_at")
    .eq("application_id", applicationId)
    .in("action", [
      "submitted",
      "emailed",
      "changes_requested",
      "reminder_sent",
      "document_uploaded",
      "resubmitted",
    ])
    .order("created_at", { ascending: true })
    .limit(60);
  const entries: ThreadEntry[] = [];
  for (const row of data ?? []) {
    const note = String(row.reviewer_note ?? "").slice(0, 4500);
    const at = String(row.created_at);
    if (row.action === "submitted") entries.push({ at, what: "The firm applied." });
    else if (row.action === "emailed")
      entries.push({ at, what: `Staff emailed the firm:\n${note}` });
    else if (row.action === "changes_requested")
      entries.push({ at, what: `Staff asked the firm for changes, with this note: ${note}` });
    else if (row.action === "reminder_sent")
      entries.push({ at, what: `An automatic reminder email was sent to the firm. ${note}` });
    else if (row.action === "document_uploaded")
      entries.push({ at, what: `The firm uploaded a document (${note}).` });
    else entries.push({ at, what: `The firm resubmitted the application. ${note}` });
  }
  // Replies the firm sent to the applications reply address.
  const { data: replies } = await client
    .from("application_messages")
    .select("from_address, subject, body_text, attachments, sender_matches, received_at")
    .eq("application_id", applicationId)
    .order("received_at", { ascending: true })
    .limit(40);
  for (const reply of replies ?? []) {
    const attached = Array.isArray(reply.attachments)
      ? (reply.attachments as Array<{ saved?: boolean }>)
      : [];
    const files = attached.length;
    const kept = attached.filter((a) => a.saved === true).length;
    entries.push({
      at: String(reply.received_at),
      what: [
        `The firm replied by email${reply.sender_matches ? "" : " (from an address that is NOT the one on the application)"}.`,
        `Subject: ${reply.subject ?? ""}`,
        String(reply.body_text ?? "").slice(0, 3000),
        files > 0
          ? kept > 0
            ? `They attached ${files} file${files === 1 ? "" : "s"} to the email. ${kept} ${kept === 1 ? "is" : "are"} on file as "sent by email" for staff to sort. You cannot see them, so do not say what they are or ask again for something they may be.`
            : `They attached ${files} file${files === 1 ? "" : "s"} to the email. None could be kept on file and you cannot see them.`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }
  entries.sort((a, b) => a.at.localeCompare(b.at));
  return entries;
}

class AssistantCallError extends Error {}

async function postJson(url: string, headers: Record<string, string>, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 300);
    } catch {
      // Ignore an unreadable error body.
    }
    throw new AssistantCallError(`AI service answered ${response.status}. ${detail}`.trim());
  }
  return (await response.json()) as unknown;
}

/** Google Gemini, called directly: reads images and PDFs. */
async function askGemini(brief: string, files: LoadedDocument[], model: string, key: string) {
  const parts: unknown[] = [{ text: brief }];
  for (const file of files) {
    parts.push({
      text: `Document id ${file.row.id} (${file.row.kind}), file "${file.row.file_name}":`,
    });
    parts.push({ inline_data: { mime_type: file.row.mime_type, data: file.base64 } });
  }
  const json = (await postJson(
    `${GEMINI_GENERATE_URL}/${encodeURIComponent(model)}:generateContent`,
    { "x-goog-api-key": key },
    {
      system_instruction: { parts: [{ text: assistantInstructions() }] },
      contents: [{ role: "user", parts }],
      generationConfig: { response_mime_type: "application/json" },
    },
  )) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return (json.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? "").join("");
}

/** OpenAI-style chat endpoint (the Lovable gateway used in preview): images only. */
async function askChat(brief: string, files: LoadedDocument[], model: string, key: string) {
  const content: unknown[] = [{ type: "text", text: brief }];
  for (const file of files) {
    content.push({
      type: "text",
      text: `Document id ${file.row.id} (${file.row.kind}), file "${file.row.file_name}":`,
    });
    content.push({
      type: "image_url",
      image_url: { url: `data:${file.row.mime_type};base64,${file.base64}` },
    });
  }
  const json = (await postJson(aiChatUrl(), aiAuthHeaders(key), {
    model,
    messages: [
      { role: "system", content: assistantInstructions() },
      { role: "user", content },
    ],
    response_format: { type: "json_object" },
  })) as { choices?: Array<{ message?: { content?: string | null } }> };
  return json.choices?.[0]?.message?.content ?? "";
}

function parseJson(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    return null;
  }
}

function rowToRun(row: Record<string, unknown>): AssistantRun {
  return {
    id: String(row["id"]),
    application_id: String(row["application_id"]),
    outcome: row["outcome"] === "ok" ? "ok" : "failed",
    recommendation: (row["recommendation"] as AssistantRun["recommendation"]) ?? null,
    summary: (row["summary"] as string | null) ?? null,
    reasons: (row["reasons"] as string[] | null) ?? [],
    flags: (row["flags"] as string[] | null) ?? [],
    documents: (row["documents"] as AssistantDocument[] | null) ?? [],
    draft_subject: (row["draft_subject"] as string | null) ?? null,
    draft_body: (row["draft_body"] as string | null) ?? null,
    error: (row["error"] as string | null) ?? null,
    model: (row["model"] as string | null) ?? null,
    created_at: String(row["created_at"]),
  };
}

export type AssistantState = {
  run: AssistantRun | null;
  /** True when documents or the application changed after the latest run. */
  stale: boolean;
  /** False when no AI service is set up for this deployment. */
  available: boolean;
};

/** Latest stored review for an application, and whether it is out of date. */
export async function loadAssistantState(
  client: Client,
  applicationId: string,
): Promise<AssistantState> {
  const [
    { data: runRow },
    { data: docs },
    { data: app },
    { data: lastEmail },
    { data: lastReply },
  ] = await Promise.all([
    client
      .from("application_assistant_runs")
      .select("*")
      .eq("application_id", applicationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    client
      .from("pro_application_documents")
      .select("id, created_at")
      .eq("application_id", applicationId)
      .neq("status", "rejected"),
    client.from("pro_applications").select("resubmitted_at").eq("id", applicationId).maybeSingle(),
    client
      .from("pro_application_audit")
      .select("created_at")
      .eq("application_id", applicationId)
      .eq("action", "emailed")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    client
      .from("application_messages")
      .select("received_at")
      .eq("application_id", applicationId)
      .order("received_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  const available = Boolean(aiApiKey());
  if (!runRow) return { run: null, stale: true, available };
  const row = runRow as Record<string, unknown>;
  const ranAt = String(row["created_at"]);
  const documents = docs ?? [];
  const newerDocument = documents.some((d) => String(d.created_at) > ranAt);
  const countChanged = documents.length !== Number(row["documents_seen"] ?? 0);
  const resubmitted = app?.resubmitted_at ? String(app.resubmitted_at) > ranAt : false;
  // An email sent after the review changes the conversation the draft follows.
  const emailedSince = lastEmail?.created_at ? String(lastEmail.created_at) > ranAt : false;
  const repliedSince = lastReply?.received_at ? String(lastReply.received_at) > ranAt : false;
  return {
    run: rowToRun(row),
    stale: newerDocument || countChanged || resubmitted || emailedSince || repliedSince,
    available,
  };
}

/**
 * Review one application and store the result. Always stores a row, including
 * when the AI service fails, so the admin sees what happened instead of an
 * empty panel.
 */
export async function runAssistantForApplication(
  client: Client,
  applicationId: string,
  triggeredBy: string | null,
  triggeredByEmail: string | null = null,
): Promise<AssistantRun> {
  const startedAt = Date.now();

  const { data: app, error: appError } = await client
    .from("pro_applications")
    .select(
      "id, company, contact_name, business_type, trade_slug, postcode, years, companies_house, insurance_provider, insurance_expiry, accreditations, about, status, reference, verification, reviewer_note, requested_fields, changes_requested_at, resubmitted_at, applicant_message",
    )
    .eq("id", applicationId)
    .maybeSingle();
  if (appError) throw new Error(appError.message);
  if (!app) throw new Error("Application not found.");

  const { data: docRows, error: docError } = await client
    .from("pro_application_documents")
    .select("id, kind, file_path, file_name, mime_type, size_bytes, status, created_at")
    .eq("application_id", applicationId)
    .neq("status", "rejected")
    .order("created_at", { ascending: false });
  if (docError) throw new Error(docError.message);
  const documents = (docRows ?? []) as DocumentRow[];

  const provider = aiProvider();
  const key = aiApiKey();
  const model = provider === "gemini" ? aiModel("google/gemini-2.5-flash") : "openai/gpt-5.6-sol";

  // Choose what to send: never photo ID, only file types the service can read,
  // newest first, within a size budget. On the chat endpoint PDFs are skipped.
  const notRead = new Map<string, string>();
  const toLoad: DocumentRow[] = [];
  let budget = MAX_TOTAL_BYTES;
  for (const doc of documents) {
    if (NEVER_SENT_KINDS.has(doc.kind)) continue;
    if (!READABLE_TYPES.has(doc.mime_type)) {
      notRead.set(doc.id, "This file type cannot be read by the assistant.");
    } else if (provider !== "gemini" && doc.mime_type === "application/pdf") {
      notRead.set(doc.id, "PDFs cannot be read by the assistant on this deployment.");
    } else if (toLoad.length >= MAX_DOCUMENTS || doc.size_bytes > budget) {
      notRead.set(doc.id, "Left out to keep the review within its size limit.");
    } else {
      toLoad.push(doc);
      budget -= doc.size_bytes;
    }
  }

  const loaded: LoadedDocument[] = [];
  for (const doc of toLoad) {
    const { data: blob, error } = await client.storage.from(DOCS_BUCKET).download(doc.file_path);
    if (error || !blob) {
      notRead.set(doc.id, "The stored file could not be opened.");
      continue;
    }
    loaded.push({ row: doc, base64: toBase64(await blob.arrayBuffer()) });
  }

  const sent = loaded.map(({ row }) => ({ id: row.id, kind: row.kind, file_name: row.file_name }));
  const verification = (app.verification ?? null) as { overall?: string } | null;
  const facts: AssistantFacts = {
    businessType: (app.business_type as string | null) ?? null,
    kindsOnFile: [...new Set(documents.map((d) => d.kind))],
    unreadDocumentIds: [...notRead.keys()],
    checksOverall: verification?.overall ?? null,
    insuranceExpiry: (app.insurance_expiry as string | null) ?? null,
    today: new Date().toISOString().slice(0, 10),
  };

  const base = {
    application_id: applicationId,
    documents_seen: documents.length,
    latest_document_at: documents[0]?.created_at ?? null,
    model: provider ? `${provider}:${model}` : null,
    triggered_by: triggeredBy,
  };

  const store = async (values: Record<string, unknown>): Promise<AssistantRun> => {
    const { data, error } = await client
      .from("application_assistant_runs")
      .insert({ ...base, ...values, duration_ms: Date.now() - startedAt } as never)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return rowToRun(data as Record<string, unknown>);
  };

  if (!provider || !key) {
    return store({ outcome: "failed", error: "No AI service is set up for this site." });
  }

  let output;
  try {
    const thread = await loadThread(client, applicationId);
    const brief = applicationBrief(
      app as Record<string, unknown>,
      documents,
      new Set(sent.map((d) => d.id)),
      thread,
    );
    const raw =
      provider === "gemini"
        ? await askGemini(brief, loaded, model, key)
        : await askChat(brief, loaded, model, key);
    output = normaliseAssistantOutput(parseJson(raw), sent, facts);
  } catch (error) {
    const message =
      error instanceof AssistantCallError
        ? error.message
        : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "The AI service took too long to answer."
          : "The AI service could not be reached.";
    console.error("[assistant] call failed", {
      provider,
      model,
      message: error instanceof Error ? error.message : String(error),
    });
    return store({ outcome: "failed", error: message.slice(0, 500) });
  }
  if (!output) {
    return store({
      outcome: "failed",
      error: "The AI service gave an answer the site could not use. Try Re-check.",
    });
  }

  // Add the documents the assistant was never given, so the panel lists
  // everything on file and says plainly what was and was not read.
  const others: AssistantDocument[] = documents
    .filter((doc) => !sent.some((s) => s.id === doc.id))
    .map((doc) => ({
      id: doc.id,
      kind: doc.kind,
      file_name: doc.file_name,
      read: false,
      not_read_reason: NEVER_SENT_KINDS.has(doc.kind)
        ? doc.kind === EMAILED_DOCUMENT_KIND
          ? "Sent by email and not sorted yet, so not given to the assistant. Open it and choose what it is."
          : "Photo ID is not given to the assistant. Check it yourself."
        : (notRead.get(doc.id) ?? "Not read."),
      what_it_is: null,
      name_on_document: null,
      insurer: null,
      cover_amount: null,
      expiry_date: null,
      name_matches: null,
      notes: null,
    }));

  const run = await store({
    outcome: "ok",
    recommendation: output.recommendation,
    summary: output.summary,
    reasons: output.reasons,
    flags: output.flags,
    documents: [...output.documents, ...others],
    draft_subject: output.draft_subject,
    draft_body: output.draft_body,
  });

  await client.from("pro_application_audit").insert({
    application_id: applicationId,
    reference: (app.reference as string | null) ?? null,
    company: String(app.company ?? ""),
    action: "assistant_review",
    from_status: null,
    to_status: String(app.status ?? ""),
    reviewer_note:
      `Assistant suggests: ${RECOMMENDATION_LABEL[output.recommendation]}. ${output.summary}`.slice(
        0,
        600,
      ),
    changed_by: triggeredBy,
    changed_by_email: triggeredByEmail,
  });

  return run;
}
