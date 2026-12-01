import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ProPhoto } from "@/components/pro-photo";
import { compressPortfolioImage } from "@/lib/portfolio-image";
import {
  adminCreateProPhotoUpload,
  adminRemoveProPhoto,
  adminSaveProPhoto,
} from "@/lib/pro-photo.functions";
import type { AdminFirmRow } from "@/lib/invites.functions";

/** Admin control for a firm's profile photo or logo. */
export function AdminFirmPhoto({ firm }: { firm: AdminFirmRow }) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin"] }),
      queryClient.invalidateQueries({ queryKey: ["pros"] }),
    ]);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const blob = await compressPortfolioImage(file);
      const link = await adminCreateProPhotoUpload({ data: { proId: firm.id } });
      const { error } = await supabase.storage
        .from("pro-photos")
        .uploadToSignedUrl(link.path, link.token, blob, { contentType: "image/webp" });
      if (error) throw new Error("The photo couldn't be uploaded. Please try again.");
      return adminSaveProPhoto({ data: { proId: firm.id, path: link.path } });
    },
    onSuccess: async () => {
      toast.success("Profile photo updated");
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: () => adminRemoveProPhoto({ data: { proId: firm.id } }),
    onSuccess: async () => {
      toast.success("Profile photo removed");
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const busy = upload.isPending || remove.isPending;

  return (
    <div className="mt-5 flex flex-wrap items-center gap-5 border-t border-border pt-5">
      <ProPhoto
        proId={firm.id}
        company={firm.company}
        photo={firm.photo}
        isDemo={firm.is_demo}
        path={firm.photo_path}
        alt={`Profile photo for ${firm.company}`}
        className="h-28 w-28 shrink-0 rounded-md border border-border [&>span]:text-2xl"
      />
      <div className="min-w-0 flex-1 basis-64">
        <p className="eyebrow">Profile photo or logo</p>
        <p className="mt-2 text-sm text-muted-foreground">
          {firm.photo_path
            ? "This is the picture shown on the listing."
            : firm.is_demo
              ? "Example listings show a stock picture until you upload one."
              : "No picture yet, so the listing shows the firm's initials."}{" "}
          Use a square JPEG, PNG or WebP that the firm has given you permission to use.
        </p>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          aria-label={`Choose a profile photo for ${firm.company}`}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) upload.mutate(file);
          }}
        />
        <div className="mt-3 flex flex-wrap gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="inline-flex items-center gap-2 rounded-sm border border-border-strong px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60"
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            {upload.isPending
              ? "Uploading…"
              : firm.photo_path
                ? "Replace picture"
                : "Upload picture"}
          </button>
          {firm.photo_path && (
            <button
              type="button"
              disabled={busy}
              onClick={() => remove.mutate()}
              className="inline-flex items-center gap-2 rounded-sm border border-border-strong px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {remove.isPending ? "Removing…" : "Remove picture"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
