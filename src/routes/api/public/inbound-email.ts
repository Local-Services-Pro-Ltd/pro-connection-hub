import { createFileRoute } from "@tanstack/react-router";
import { guardPublicRequest, logApiDenial } from "@/lib/api-guard.server";
import { inboundEnabled, verifyWebhookSignature } from "@/lib/application-inbound";

/**
 * Webhook Resend calls when an email arrives at reply.tradesmanfinder.org.
 *
 * Every call must carry a valid Resend signature; anything else is refused.
 * The call only tells us an email arrived. Its text is fetched from Resend
 * afterwards, so nothing in the request body is trusted as email content.
 */

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function handler({ request }: { request: Request }): Promise<Response> {
  const blocked = await guardPublicRequest(request, {
    bucket: "api:inbound-email",
    limit: 120,
    windowSeconds: 300,
    methods: ["POST"],
  });
  if (blocked) return blocked;

  // Not set up yet: say so, and Resend will retry later.
  if (!inboundEnabled()) return json({ error: "not_configured" }, 503);

  const payload = await request.text();
  const valid = verifyWebhookSignature({
    payload,
    id: request.headers.get("svix-id"),
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
    secret: process.env["RESEND_WEBHOOK_SECRET"],
  });
  if (!valid) {
    await logApiDenial(request, {
      bucket: "api:inbound-email",
      outcome: "unauthorized",
      status: 401,
      detail: "invalid or missing webhook signature",
    });
    return json({ error: "unauthorized" }, 401);
  }

  let event: { type?: string; data?: Record<string, unknown> };
  try {
    event = JSON.parse(payload) as typeof event;
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  // Other event types are acknowledged and ignored.
  if (event.type !== "email.received") return json({ ok: true, ignored: true });

  const emailId = typeof event.data?.["email_id"] === "string" ? event.data["email_id"] : "";
  if (!emailId) return json({ error: "bad_request" }, 400);

  // Whatever goes wrong from here is written to the access log with its
  // reason, so a failed delivery can be diagnosed without guesswork.
  const fail = async (reason: string) => {
    console.error("[inbound] could not store reply", reason);
    await logApiDenial(request, {
      bucket: "api:inbound-email",
      outcome: "bad_request",
      status: 500,
      detail: `store failed: ${reason}`.slice(0, 400),
    });
    // A 500 makes Resend try again later.
    return json({ error: "store_failed", detail: reason.slice(0, 200) }, 500);
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { storeReceivedEmail } = await import("@/lib/application-inbound.server");
    const result = await storeReceivedEmail(supabaseAdmin, {
      email_id: emailId,
      from: typeof event.data?.["from"] === "string" ? event.data["from"] : undefined,
      to: Array.isArray(event.data?.["to"]) ? (event.data["to"] as string[]) : undefined,
      subject: typeof event.data?.["subject"] === "string" ? event.data["subject"] : undefined,
      attachments: Array.isArray(event.data?.["attachments"])
        ? (event.data["attachments"] as Array<{ filename?: string; content_type?: string }>)
        : undefined,
    });
    if (!result.stored && !result.duplicate) return await fail(result.error);
    return json({ ok: true, duplicate: result.duplicate });
  } catch (error) {
    return await fail(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

export const Route = createFileRoute("/api/public/inbound-email")({
  server: {
    handlers: {
      POST: handler,
    },
  },
});
