import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Admin-only reads of the conversation with a firm: emails sent to them from
 * the applications page, and replies they sent to the reply address.
 */

async function assertAdmin(context: {
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => unknown };
  userId: string;
}) {
  const { data, error } = (await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  })) as { data: boolean | null; error: unknown };
  if (error || !data) throw new Error("Admins only.");
}

export type ConversationEntry = {
  id: string;
  direction: "sent" | "received";
  at: string;
  /** Who sent it: the admin's email, or the firm's address. */
  who: string | null;
  subject: string | null;
  body: string;
  /** Received only: false when the sender is not the address on the application. */
  senderMatches: boolean;
  attachments: string[];
};

export type UnmatchedReply = {
  id: string;
  from: string;
  subject: string | null;
  body: string;
  at: string;
  attachments: string[];
};

/** File names, each marked with whether it was kept on the application. */
const attachmentNames = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((a) => {
          const item = a as { filename?: string; saved?: boolean; reason?: string };
          const name = String(item.filename ?? "file");
          if (item.saved === true) return `${name} (saved)`;
          if (item.saved === false) return `${name} (not saved: ${item.reason ?? "unknown"})`;
          return `${name} (not saved)`;
        })
        .slice(0, 20)
    : [];

/** Emails sent and replies received for one application, oldest first. */
export const listApplicationConversation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string }) => {
    if (!input?.id || !/^[0-9a-f-]{36}$/i.test(input.id)) throw new Error("Missing application.");
    return { id: input.id };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { inboundEnabled } = await import("@/lib/application-inbound");
    const [{ data: sent }, { data: received }] = await Promise.all([
      supabaseAdmin
        .from("pro_application_audit")
        .select("id, reviewer_note, created_at, changed_by_email")
        .eq("application_id", data.id)
        .eq("action", "emailed")
        .order("created_at", { ascending: true })
        .limit(200),
      supabaseAdmin
        .from("application_messages")
        .select("id, from_address, subject, body_text, attachments, sender_matches, received_at")
        .eq("application_id", data.id)
        .order("received_at", { ascending: true })
        .limit(200),
    ]);

    const entries: ConversationEntry[] = [];
    for (const row of sent ?? []) {
      const note = String(row.reviewer_note ?? "");
      const split = /^Subject: (.*)\n\n([\s\S]*)$/.exec(note);
      entries.push({
        id: `sent-${row.id}`,
        direction: "sent",
        at: String(row.created_at),
        who: (row.changed_by_email as string | null) ?? null,
        subject: split ? split[1]! : null,
        body: split ? split[2]! : note,
        senderMatches: true,
        attachments: [],
      });
    }
    for (const row of received ?? []) {
      entries.push({
        id: `received-${row.id}`,
        direction: "received",
        at: String(row.received_at),
        who: row.from_address,
        subject: row.subject,
        body: row.body_text,
        senderMatches: row.sender_matches,
        attachments: attachmentNames(row.attachments),
      });
    }
    entries.sort((a, b) => a.at.localeCompare(b.at));
    return { entries, repliesArriveHere: inboundEnabled() };
  });

/** Which applications have replies, and replies that matched no application. */
export const listReplyOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("application_messages")
      .select("id, application_id, from_address, subject, body_text, attachments, received_at")
      .order("received_at", { ascending: false })
      .limit(500);

    const perApplication: Record<string, { count: number; latest: string }> = {};
    const unmatched: UnmatchedReply[] = [];
    for (const row of rows ?? []) {
      if (row.application_id) {
        const current = perApplication[row.application_id];
        if (current) current.count += 1;
        else perApplication[row.application_id] = { count: 1, latest: String(row.received_at) };
      } else if (unmatched.length < 50) {
        unmatched.push({
          id: row.id,
          from: row.from_address,
          subject: row.subject,
          body: row.body_text,
          at: String(row.received_at),
          attachments: attachmentNames(row.attachments),
        });
      }
    }
    return { perApplication, unmatched };
  });
