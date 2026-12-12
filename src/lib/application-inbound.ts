import { createHmac, timingSafeEqual } from "crypto";

/**
 * Replies from firms to application emails.
 *
 * Emails sent to a firm carry a reply address that names their application,
 * e.g. applications+TFC-5DD2786C@reply.tradesmanfinder.org. Resend receives
 * mail for that domain and calls our webhook; this file holds the pure parts:
 * building and reading that address, checking the webhook really came from
 * Resend, and tidying the reply text. Server-only (uses crypto).
 */

export const REPLY_DOMAIN = "reply.tradesmanfinder.org";
export const REPLY_MAILBOX = "applications";

type Env = Record<string, string | undefined>;
const envOf = (): Env => (globalThis as { process?: { env?: Env } }).process?.env ?? {};

/** The key used to fetch a received email's text from Resend. */
export function inboundApiKey(e: Env = envOf()): string | undefined {
  return e["RESEND_INBOUND_API_KEY"] || e["RESEND_API_KEY"] || undefined;
}

/**
 * Receiving replies is switched on only when the site can both verify and
 * fetch them. Until then emails keep their ordinary reply address.
 */
export function inboundEnabled(e: Env = envOf()): boolean {
  return Boolean(e["RESEND_WEBHOOK_SECRET"] && inboundApiKey(e));
}

/** Reply address for emails about one application. */
export function replyAddressFor(reference: string | null | undefined): string {
  const ref = (reference ?? "").trim().replace(/[^A-Za-z0-9-]/g, "");
  return ref ? `${REPLY_MAILBOX}+${ref}@${REPLY_DOMAIN}` : `${REPLY_MAILBOX}@${REPLY_DOMAIN}`;
}

/** "Sam Smith <sam@example.com>" or "sam@example.com" to "sam@example.com". */
export function bareAddress(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  const angled = /<([^<>\s]+@[^<>\s]+)>/.exec(raw);
  return (angled ? angled[1]! : raw).trim().toLowerCase();
}

/** The application reference named by any of the recipient addresses, if one is. */
export function referenceFromRecipients(
  recipients: Array<string | null | undefined>,
): string | null {
  for (const recipient of recipients) {
    const address = bareAddress(recipient);
    const match = new RegExp(
      `^${REPLY_MAILBOX}\\+([a-z0-9-]{4,40})@${REPLY_DOMAIN.replace(/\./g, "\\.")}$`,
    ).exec(address);
    if (match) return match[1]!.toUpperCase();
  }
  return null;
}

/**
 * Check a webhook call was signed by Resend (Svix scheme): the signature is an
 * HMAC-SHA256 of "<id>.<timestamp>.<raw body>" using the signing secret, and
 * the timestamp must be recent so an old call cannot be replayed.
 */
export function verifyWebhookSignature(input: {
  payload: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  secret: string | undefined;
  now?: number;
}): boolean {
  const { payload, id, timestamp, signature, secret } = input;
  if (!secret || !id || !timestamp || !signature) return false;
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds)) return false;
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  if (Math.abs(now - seconds) > 5 * 60) return false;

  let key: Buffer;
  try {
    key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  } catch {
    return false;
  }
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${payload}`).digest();

  // The header can carry several signatures: "v1,<base64> v1,<base64>".
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** Plain text from an HTML email, for replies that have no text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/**
 * The firm's own words: the reply with the quoted copy of our email removed
 * where it can be recognised, tidied and capped. If nothing is left, the whole
 * text is kept so a reply is never shown as empty.
 */
export function replyBody(text: string): string {
  const whole = text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  const lines = whole.split("\n");
  const cut = lines.findIndex(
    (line) =>
      /^On .{5,120} wrote:\s*$/i.test(line.trim()) ||
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim()) ||
      /^From: .*tradesmanfinder/i.test(line.trim()) ||
      /^_{10,}$/.test(line.trim()),
  );
  const kept = (cut > 0 ? lines.slice(0, cut) : lines)
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return (kept || whole).slice(0, 20_000);
}

/* ------------------------------------------------------------------ */
/* Attachments                                                         */
/* ------------------------------------------------------------------ */

export type InboundAttachment = {
  id?: string;
  filename?: string;
  size?: number;
  content_type?: string;
  content_disposition?: string | null;
  content_id?: string | null;
  download_url?: string;
};

const TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
};

/** At most this many files are kept from one email. */
export const MAX_SAVED_ATTACHMENTS = 6;

/**
 * Which of an email's attachments are kept as documents, and why the others
 * are not. Only PDFs and photos within the upload size limit are kept. Small
 * pictures placed inside the message itself (logos, signature images) are
 * left out.
 */
export function sortAttachments(
  list: InboundAttachment[],
  limits: { maxBytes: number; allowedTypes: Record<string, string> },
): {
  keep: Array<{ id: string; fileName: string; mimeType: string; url: string; size: number }>;
  skipped: Array<{ fileName: string; reason: string }>;
} {
  const keep: Array<{ id: string; fileName: string; mimeType: string; url: string; size: number }> =
    [];
  const skipped: Array<{ fileName: string; reason: string }> = [];
  for (const item of list) {
    const fileName =
      String(item.filename ?? "")
        .replace(/[\\/]+|\p{Cc}+/gu, " ")
        .trim()
        .slice(0, 160) || "file";
    const extension = /\.([a-z0-9]{2,5})$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
    const declared = String(item.content_type ?? "")
      .split(";")[0]!
      .trim()
      .toLowerCase();
    const mimeType = limits.allowedTypes[declared]
      ? declared
      : (TYPE_BY_EXTENSION[extension] ?? declared);
    const size = Number(item.size ?? 0);
    const inline =
      Boolean(item.content_id) ||
      String(item.content_disposition ?? "")
        .toLowerCase()
        .startsWith("inline");

    if (!limits.allowedTypes[mimeType]) {
      skipped.push({ fileName, reason: "not a PDF or photo" });
    } else if (size > limits.maxBytes) {
      skipped.push({ fileName, reason: "too large" });
    } else if (mimeType.startsWith("image/") && inline && size < 30_000) {
      skipped.push({ fileName, reason: "a small picture inside the message" });
    } else if (!item.id || !item.download_url) {
      skipped.push({ fileName, reason: "could not be fetched" });
    } else if (keep.length >= MAX_SAVED_ATTACHMENTS) {
      skipped.push({ fileName, reason: "more files than can be kept from one email" });
    } else {
      keep.push({ id: item.id, fileName, mimeType, url: item.download_url, size });
    }
  }
  return { keep, skipped };
}
