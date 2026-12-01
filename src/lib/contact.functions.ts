import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { createHash } from "crypto";

/**
 * The public contact form. A message is emailed to the site admins with the
 * sender's address as the reply-to, and is not stored in the database.
 * If no email could be sent the visitor is told, so a message is never
 * silently lost.
 */

const SITE = "https://tradesmanfinder.org";
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TOPICS = ["homeowner", "trade", "press", "other"] as const;
export type ContactTopic = (typeof TOPICS)[number];

const TOPIC_LABELS: Record<ContactTopic, string> = {
  homeowner: "A homeowner question",
  trade: "A question from a trade",
  press: "Press or partnership",
  other: "Something else",
};

export type ContactInput = {
  name: string;
  email: string;
  topic: ContactTopic;
  message: string;
  /** Hidden field. People leave it empty; automated form-fillers do not. */
  website?: string;
};

export const sendContactMessage = createServerFn({ method: "POST" })
  .inputValidator((input: ContactInput) => {
    const name = String(input.name ?? "")
      .replace(/[\r\n]+/g, " ")
      .trim();
    const email = String(input.email ?? "")
      .trim()
      .toLowerCase();
    const message = String(input.message ?? "").trim();
    const topic = TOPICS.includes(input.topic) ? input.topic : "other";
    if (name.length < 2 || name.length > 100) throw new Error("Please enter your name.");
    if (!EMAIL.test(email) || email.length > 254)
      throw new Error("Please enter a valid email address so we can reply.");
    if (message.length < 10) throw new Error("Please write a little more so we can help.");
    if (message.length > 4000) throw new Error("Please keep your message under 4,000 characters.");
    return { name, email, topic, message, website: String(input.website ?? "").trim() };
  })
  .handler(async ({ data }) => {
    // A filled hidden field means an automated sender. Answer as if it worked.
    if (data.website) return { sent: true };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const forwarded = getRequestHeader("x-forwarded-for") ?? "";
    const ip = (forwarded.split(",")[0] ?? "").trim() || "unknown";
    const ipKey = createHash("sha256").update(ip).digest("hex").slice(0, 32);
    const { data: allowed, error: limitError } = await supabaseAdmin.rpc("hit_rate_limit", {
      p_bucket: `contact:${ipKey}`,
      p_limit: 5,
      p_window_seconds: 3600,
    });
    if (!limitError && allowed === false)
      throw new Error("You've sent several messages in a short time. Please try again later.");

    const { adminRecipients } = await import("@/lib/admin-alerts.server");
    const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
    const messageKey = createHash("sha256")
      .update(`${data.email}|${data.message}`)
      .digest("hex")
      .slice(0, 24);

    let sent = 0;
    try {
      for (const to of await adminRecipients()) {
        try {
          const result = await sendTemplateEmail("admin-alert", to, {
            templateData: {
              subject: `Contact form: ${TOPIC_LABELS[data.topic]}`,
              intro: `${data.name} sent a message through the contact page. Reply to this email to answer them directly.`,
              lines: [`From: ${data.name}`, `Email: ${data.email}`, `Message: ${data.message}`],
              actionUrl: `${SITE}/admin`,
              actionLabel: "Open admin",
            },
            idempotencyKey: `contact:${messageKey}:${to}`,
            replyTo: data.email,
          });
          if (result.sent) sent += 1;
        } catch (error) {
          console.error("[contact] send failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      console.error("[contact] recipients failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    if (sent === 0)
      throw new Error(
        "We couldn't send your message just now. Please email hello@tradesmanfinder.org instead.",
      );
    return { sent: true };
  });
