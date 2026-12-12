import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  bareAddress,
  htmlToText,
  inboundApiKey,
  referenceFromRecipients,
  replyBody,
  sortAttachments,
  type InboundAttachment,
} from "@/lib/application-inbound";
import {
  ALLOWED_DOCUMENT_TYPES,
  EMAILED_DOCUMENT_KIND,
  MAX_DOCUMENT_BYTES,
} from "@/lib/application-verification";

const DOCS_BUCKET = "application-docs";

/**
 * Store one reply received from Resend: fetch its text, work out which
 * application it belongs to, save it, note it in that application's history
 * and alert the admins. Safe to call twice for the same email.
 */

type Client = SupabaseClient<Database>;

export type ReceivedEvent = {
  email_id: string;
  from?: string | undefined;
  to?: string[] | undefined;
  subject?: string | undefined;
  attachments?: Array<{ filename?: string; content_type?: string }> | undefined;
};

export type StoreResult =
  | { stored: true; applicationId: string | null; duplicate: false }
  | { stored: false; duplicate: true }
  | { stored: false; duplicate: false; error: string };

async function fetchReceivedEmail(emailId: string, key: string) {
  const response = await fetch(
    `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
    { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) },
  );
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).replace(/\s+/g, " ").slice(0, 160);
    } catch {
      // Ignore an unreadable error body.
    }
    throw new Error(`Resend answered ${response.status} when fetching the reply. ${detail}`.trim());
  }
  return (await response.json()) as {
    from?: string;
    to?: string[];
    subject?: string;
    text?: string | null;
    html?: string | null;
  };
}

type StoredAttachment = {
  filename: string;
  content_type: string;
  /** True when the file was kept as a document on the application. */
  saved?: boolean;
  /** Why it was not kept, in plain words. */
  reason?: string;
};

/**
 * Keep an email's PDFs and photos as documents on the application, marked
 * "sent by email" for staff to sort. Never throws: a file that cannot be kept
 * is reported with its reason and the reply itself is still stored.
 */
async function saveAttachments(
  client: Client,
  emailId: string,
  key: string,
  applicationId: string,
): Promise<StoredAttachment[] | null> {
  let list: InboundAttachment[];
  try {
    const response = await fetch(
      `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments?limit=50`,
      { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) },
    );
    if (!response.ok) throw new Error(`Resend answered ${response.status}`);
    const body = (await response.json()) as { data?: InboundAttachment[] };
    list = Array.isArray(body.data) ? body.data : [];
  } catch (error) {
    console.error("[inbound] attachment list failed", error);
    return null;
  }

  const { keep, skipped } = sortAttachments(list, {
    maxBytes: MAX_DOCUMENT_BYTES,
    allowedTypes: ALLOWED_DOCUMENT_TYPES,
  });
  const results: StoredAttachment[] = skipped.map((s) => ({
    filename: s.fileName,
    content_type: "",
    saved: false,
    reason: s.reason,
  }));

  for (const [index, file] of keep.entries()) {
    const failed = (reason: string) =>
      results.push({ filename: file.fileName, content_type: file.mimeType, saved: false, reason });
    try {
      const download = await fetch(file.url, { signal: AbortSignal.timeout(30_000) });
      if (!download.ok) {
        failed("could not be fetched");
        continue;
      }
      const bytes = new Uint8Array(await download.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOCUMENT_BYTES) {
        failed(bytes.byteLength === 0 ? "empty file" : "too large");
        continue;
      }
      const extension = ALLOWED_DOCUMENT_TYPES[file.mimeType] ?? "bin";
      const path = `${applicationId}/${EMAILED_DOCUMENT_KIND}-${Date.now()}-${index}.${extension}`;
      const { error: uploadError } = await client.storage
        .from(DOCS_BUCKET)
        .upload(path, bytes, { contentType: file.mimeType, upsert: false });
      if (uploadError) {
        console.error("[inbound] attachment upload failed", uploadError);
        failed("could not be stored");
        continue;
      }
      const { error: rowError } = await client.from("pro_application_documents").insert({
        application_id: applicationId,
        kind: EMAILED_DOCUMENT_KIND,
        file_path: path,
        file_name: file.fileName,
        mime_type: file.mimeType,
        size_bytes: bytes.byteLength,
      });
      if (rowError) {
        console.error("[inbound] attachment row failed", rowError);
        failed("could not be recorded");
        continue;
      }
      await client.from("pro_application_audit").insert({
        application_id: applicationId,
        company: "",
        action: "document_uploaded",
        to_status: "document",
        reviewer_note: `Sent by email: ${file.fileName}`,
      });
      results.push({ filename: file.fileName, content_type: file.mimeType, saved: true });
    } catch (error) {
      console.error("[inbound] attachment save failed", error);
      failed("could not be fetched");
    }
  }
  return results;
}

export async function storeReceivedEmail(
  client: Client,
  event: ReceivedEvent,
): Promise<StoreResult> {
  const key = inboundApiKey();
  if (!key) return { stored: false, duplicate: false, error: "No key to fetch replies with." };

  const { data: existing } = await client
    .from("application_messages")
    .select("id")
    .eq("provider_email_id", event.email_id)
    .maybeSingle();
  if (existing) return { stored: false, duplicate: true };

  let email;
  try {
    email = await fetchReceivedEmail(event.email_id, key);
  } catch (error) {
    return { stored: false, duplicate: false, error: (error as Error).message };
  }

  const from = bareAddress(email.from ?? event.from);
  const recipients = [...(email.to ?? []), ...(event.to ?? [])];
  const subject = (email.subject ?? event.subject ?? "").slice(0, 300);
  const body = replyBody(email.text?.trim() ? email.text : htmlToText(email.html ?? ""));
  let attachments: StoredAttachment[] = (event.attachments ?? [])
    .map((a) => ({
      filename: String(a.filename ?? "file").slice(0, 160),
      content_type: String(a.content_type ?? "").slice(0, 80),
    }))
    .slice(0, 20);

  // 1. The reply address names the application. 2. Otherwise the sender's
  // address matches an application's email (the most recent one).
  let application: {
    id: string;
    email: string;
    company: string;
    reference: string | null;
    status: string;
  } | null = null;
  let matchedBy: "address" | "sender" | null = null;
  const reference = referenceFromRecipients(recipients);
  if (reference) {
    const { data } = await client
      .from("pro_applications")
      .select("id, email, company, reference, status")
      .ilike("reference", reference)
      .maybeSingle();
    if (data) {
      application = data;
      matchedBy = "address";
    }
  }
  if (!application && from) {
    const { data } = await client
      .from("pro_applications")
      .select("id, email, company, reference, status")
      .ilike("email", from)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data) {
      application = data;
      matchedBy = "sender";
    }
  }
  const senderMatches = Boolean(application && bareAddress(application.email) === from);

  const { error: insertError } = await client.from("application_messages").insert({
    application_id: application?.id ?? null,
    provider_email_id: event.email_id,
    from_address: from || "unknown",
    to_address: bareAddress(recipients[0]) || null,
    subject,
    body_text: body,
    attachments,
    matched_by: matchedBy,
    sender_matches: senderMatches,
  });
  if (insertError) {
    // A second delivery of the same email racing the first is not an error.
    if (insertError.code === "23505") return { stored: false, duplicate: true };
    return { stored: false, duplicate: false, error: insertError.message };
  }

  // Files are kept only when the reply came from the address on the
  // application, so a stranger cannot put files on someone else's application.
  // This runs after the reply is stored, so one email is never saved twice.
  let savedCount = 0;
  if (application && senderMatches && attachments.length > 0) {
    const saved = await saveAttachments(client, event.email_id, key, application.id);
    if (saved) {
      attachments = saved.slice(0, 20);
      savedCount = saved.filter((a) => a.saved).length;
      await client
        .from("application_messages")
        .update({ attachments })
        .eq("provider_email_id", event.email_id);
    }
  }

  if (application) {
    await client.from("pro_application_audit").insert({
      application_id: application.id,
      reference: application.reference,
      company: application.company ?? "",
      action: "reply_received",
      from_status: null,
      to_status: application.status ?? "",
      reviewer_note:
        `From ${from}${senderMatches ? "" : " (not the address on the application)"}: ${subject}`.slice(
          0,
          400,
        ),
    });
  }

  try {
    const { notifyAdmins } = await import("@/lib/admin-alerts.server");
    await notifyAdmins({
      subject: application
        ? `Reply from ${application.company || "a firm"} about their application`
        : "A reply arrived that could not be matched to an application",
      intro: application
        ? "A firm has replied to an email about their application. Open the application and choose Email firm to read it."
        : "Someone wrote to the applications reply address, but it did not match any application. It is listed under Unmatched replies.",
      lines: [
        ...(application?.reference ? [`Reference: ${application.reference}`] : []),
        `Subject: ${subject || "(none)"}`,
        ...(attachments.length
          ? [
              savedCount > 0
                ? `Attachments: ${savedCount} of ${attachments.length} saved under Checks & documents. Open each one and choose what it is.`
                : `Attachments: ${attachments.length}, none saved to the application.`,
            ]
          : []),
      ],
      path: "/admin/applications",
      actionLabel: "Open applications",
      dedupeKey: `application-reply:${event.email_id}`,
    });
  } catch (error) {
    console.error("[inbound] admin alert failed", error);
  }

  return { stored: true, applicationId: application?.id ?? null, duplicate: false };
}
