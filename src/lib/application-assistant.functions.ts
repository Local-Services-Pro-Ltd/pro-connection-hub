import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Admin-only entry points for the applications assistant. Reading shows the
 * latest stored review; running asks the AI service for a new one. Neither
 * changes the application or contacts the firm.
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

const validId = (input: { id: string }) => {
  if (!input?.id || !/^[0-9a-f-]{36}$/i.test(input.id)) throw new Error("Missing application.");
  return { id: input.id };
};

export const getApplicationAssistant = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(validId)
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { loadAssistantState } = await import("@/lib/application-assistant.server");
    return loadAssistantState(supabaseAdmin, data.id);
  });

export const runApplicationAssistant = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(validId)
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Each run costs a little, so cap how often one admin can press the button.
    const { data: allowed, error: limitError } = await supabaseAdmin.rpc("hit_rate_limit", {
      p_bucket: `assistant:${context.userId}`,
      p_limit: 40,
      p_window_seconds: 3600,
    });
    if (!limitError && allowed === false) {
      throw new Error("That is a lot of reviews in an hour. Try again a little later.");
    }
    const { runAssistantForApplication, loadAssistantState } =
      await import("@/lib/application-assistant.server");
    const email = (context as { claims?: { email?: string } }).claims?.email ?? null;
    await runAssistantForApplication(supabaseAdmin, data.id, context.userId, email);
    return loadAssistantState(supabaseAdmin, data.id);
  });
