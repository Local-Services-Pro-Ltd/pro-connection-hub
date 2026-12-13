import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * A firm's profile photo or logo.
 *
 * The browser shrinks the image, then uploads it with a one-off link issued
 * here. The listing only points at the file once the server has confirmed it
 * arrived in that firm's own folder. Firms cannot set the path themselves
 * (migrations 0062 and 0066).
 *
 * An admin can set the photo directly. A firm can send one too, but it waits
 * as "pending" and only shows on the listing after an admin approves it, so
 * every public photo has been seen by an admin.
 */

export const PRO_PHOTO_BUCKET = "pro-photos";
const PRO_ID = /^[a-z0-9-]{1,120}$/;
const PHOTO_PATH = /^[a-z0-9-]{1,120}\/[a-f0-9-]{36}\.webp$/;

async function adminDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // `photo_path` and the audit `detail` column are newer than the generated types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return supabaseAdmin as any;
}

type AdminContext = {
  userId: string;
  supabase: {
    rpc: (
      fn: "has_role",
      args: { _user_id: string; _role: "admin" },
    ) => PromiseLike<{
      data: boolean | null;
    }>;
  };
};

async function requireAdmin(context: AdminContext) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (!isAdmin) throw new Error("Forbidden");
}

function cleanProId(value: unknown) {
  const proId = String(value ?? "").trim();
  if (!PRO_ID.test(proId)) throw new Error("Choose a firm.");
  return proId;
}

type FirmRow = {
  id: string;
  company: string;
  photo_path: string | null;
  photo_pending_path?: string | null;
  published: boolean;
};

async function loadFirm(proId: string): Promise<FirmRow> {
  const db = await adminDb();
  const { data, error } = await db
    .from("pros")
    .select("id, company, photo_path, photo_pending_path, published, featured")
    .eq("id", proId)
    .maybeSingle();
  if (error) throw new Error("Could not load that firm.");
  if (!data) throw new Error("We couldn't find that firm.");
  return data as FirmRow;
}

async function recordPhotoChange(firm: FirmRow, userId: string, detail: string) {
  try {
    const db = await adminDb();
    const [{ data: account }, { count }] = await Promise.all([
      db.auth.admin.getUserById(userId),
      db
        .from("pro_credentials")
        .select("id", { count: "exact", head: true })
        .eq("pro_id", firm.id)
        .eq("verified", true),
    ]);
    const featured = Boolean((firm as FirmRow & { featured?: boolean }).featured);
    await db.from("pro_feature_audit").insert({
      pro_id: firm.id,
      pro_name: firm.company,
      action: "edited",
      was_featured: featured,
      is_featured: featured,
      published: firm.published,
      verified_credentials: count ?? 0,
      changed_by: userId,
      changed_by_email: account?.user?.email ?? null,
      detail,
    });
  } catch (error) {
    // The photo change already happened; a missing log row must not undo it.
    console.error("[pro-photo] audit row failed", error);
  }
}

/** Admin: a one-off upload link for a firm's new profile photo. */
export const adminCreateProPhotoUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { proId: string }) => ({ proId: cleanProId(input.proId) }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const firm = await loadFirm(data.proId);
    const db = await adminDb();
    const path = `${firm.id}/${crypto.randomUUID()}.webp`;
    const { data: signed, error } = await db.storage
      .from(PRO_PHOTO_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !signed?.token) {
      console.error("[pro-photo] upload link failed", error);
      throw new Error("We couldn't prepare the upload. Please try again.");
    }
    return { path, token: signed.token as string };
  });

/** Admin: point the listing at the photo that was just uploaded. */
export const adminSaveProPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { proId: string; path: string }) => {
    const proId = cleanProId(input.proId);
    const path = String(input.path ?? "").trim();
    if (!PHOTO_PATH.test(path) || !path.startsWith(`${proId}/`))
      throw new Error("That photo doesn't belong to this firm.");
    return { proId, path };
  })
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const firm = await loadFirm(data.proId);
    const db = await adminDb();

    const fileName = data.path.slice(firm.id.length + 1);
    const { data: found, error: listError } = await db.storage
      .from(PRO_PHOTO_BUCKET)
      .list(firm.id, { search: fileName, limit: 1 });
    if (listError || !(found ?? []).some((file: { name: string }) => file.name === fileName))
      throw new Error("The photo didn't arrive. Please upload it again.");

    const { error } = await db.from("pros").update({ photo_path: data.path }).eq("id", firm.id);
    if (error) {
      console.error("[pro-photo] save failed", error);
      throw new Error("We couldn't save the photo. Please try again.");
    }
    if (firm.photo_path && firm.photo_path !== data.path)
      await db.storage.from(PRO_PHOTO_BUCKET).remove([firm.photo_path]);
    await recordPhotoChange(firm, context.userId, "profile photo");
    return { proId: firm.id, path: data.path };
  });

/** Admin: take the photo off the listing and delete the file. */
export const adminRemoveProPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { proId: string }) => ({ proId: cleanProId(input.proId) }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const firm = await loadFirm(data.proId);
    if (!firm.photo_path) return { proId: firm.id };
    const db = await adminDb();
    const { error } = await db.from("pros").update({ photo_path: null }).eq("id", firm.id);
    if (error) {
      console.error("[pro-photo] remove failed", error);
      throw new Error("We couldn't remove the photo. Please try again.");
    }
    await db.storage.from(PRO_PHOTO_BUCKET).remove([firm.photo_path]);
    await recordPhotoChange(firm, context.userId, "profile photo removed");
    return { proId: firm.id };
  });

/* ------------------------------------------------------------------ */
/* A firm sends its own photo, which waits for an admin's approval      */
/* ------------------------------------------------------------------ */

async function myFirm(userId: string): Promise<FirmRow> {
  const db = await adminDb();
  const { data, error } = await db
    .from("pros")
    .select("id, company, photo_path, photo_pending_path, published, featured")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Could not load your listing.");
  if (!data) throw new Error("No firm is linked to this account.");
  return data as FirmRow;
}

async function fileArrived(firmId: string, path: string) {
  const db = await adminDb();
  const fileName = path.slice(firmId.length + 1);
  const { data: found, error } = await db.storage
    .from(PRO_PHOTO_BUCKET)
    .list(firmId, { search: fileName, limit: 1 });
  return !error && (found ?? []).some((file: { name: string }) => file.name === fileName);
}

/** Firm: where my profile photo stands. */
export const getMyProPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const firm = await myFirm(context.userId);
    return {
      proId: firm.id,
      company: firm.company,
      photoPath: firm.photo_path ?? null,
      pendingPath: firm.photo_pending_path ?? null,
    };
  });

/** Firm: a one-off upload link for a new profile photo. */
export const createMyProPhotoUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const firm = await myFirm(context.userId);
    const db = await adminDb();
    const path = `${firm.id}/${crypto.randomUUID()}.webp`;
    const { data: signed, error } = await db.storage
      .from(PRO_PHOTO_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !signed?.token) {
      console.error("[pro-photo] firm upload link failed", error);
      throw new Error("We couldn't prepare the upload. Please try again.");
    }
    return { path, token: signed.token as string };
  });

/** Firm: put the uploaded photo forward for approval. It is not shown yet. */
export const submitMyProPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { path: string }) => {
    const path = String(input.path ?? "").trim();
    if (!PHOTO_PATH.test(path)) throw new Error("That photo couldn't be read.");
    return { path };
  })
  .handler(async ({ data, context }) => {
    const firm = await myFirm(context.userId);
    if (!data.path.startsWith(`${firm.id}/`))
      throw new Error("That photo doesn't belong to your firm.");
    if (!(await fileArrived(firm.id, data.path)))
      throw new Error("The photo didn't arrive. Please upload it again.");

    const db = await adminDb();
    const { error } = await db
      .from("pros")
      .update({ photo_pending_path: data.path })
      .eq("id", firm.id);
    if (error) {
      console.error("[pro-photo] pending save failed", error);
      throw new Error("We couldn't save the photo. Please try again.");
    }
    // An earlier photo that was still waiting is replaced by this one.
    if (firm.photo_pending_path && firm.photo_pending_path !== data.path)
      await db.storage.from(PRO_PHOTO_BUCKET).remove([firm.photo_pending_path]);

    try {
      const { notifyAdmins } = await import("@/lib/admin-alerts.server");
      await notifyAdmins({
        subject: `${firm.company} sent a profile photo to approve`,
        intro:
          "A firm has uploaded a profile photo or logo. It is not shown on the listing until you approve it.",
        lines: [`Firm: ${firm.company}`],
        path: "/admin/firms",
        actionLabel: "Open firms",
        dedupeKey: `pro-photo-pending:${data.path}`,
      });
    } catch (alertError) {
      console.error("[pro-photo] admin alert failed", alertError);
    }
    return { pendingPath: data.path };
  });

/** Admin: approve or turn down the photo a firm sent. */
export const adminReviewProPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { proId: string; approve: boolean }) => ({
    proId: cleanProId(input.proId),
    approve: input.approve === true,
  }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const firm = await loadFirm(data.proId);
    const pending = firm.photo_pending_path ?? null;
    if (!pending) throw new Error("This firm has no photo waiting for approval.");
    const db = await adminDb();

    if (!data.approve) {
      const { error } = await db
        .from("pros")
        .update({ photo_pending_path: null })
        .eq("id", firm.id);
      if (error) throw new Error("We couldn't save that. Please try again.");
      await db.storage.from(PRO_PHOTO_BUCKET).remove([pending]);
      await recordPhotoChange(firm, context.userId, "firm's photo turned down");
      return { proId: firm.id, approved: false };
    }

    if (!pending.startsWith(`${firm.id}/`) || !(await fileArrived(firm.id, pending)))
      throw new Error("The photo file is missing. Ask the firm to upload it again.");
    const { error } = await db
      .from("pros")
      .update({ photo_path: pending, photo_pending_path: null })
      .eq("id", firm.id);
    if (error) throw new Error("We couldn't save that. Please try again.");
    if (firm.photo_path && firm.photo_path !== pending)
      await db.storage.from(PRO_PHOTO_BUCKET).remove([firm.photo_path]);
    await recordPhotoChange(firm, context.userId, "firm's photo approved");
    return { proId: firm.id, approved: true };
  });
