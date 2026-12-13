import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { proPhotoUrl } from "@/components/pro-photo";
import { compressPortfolioImage } from "@/lib/portfolio-image";
import { createMyProPhotoUpload, getMyProPhoto, submitMyProPhoto } from "@/lib/pro-photo.functions";

/**
 * A firm's own profile photo or logo. An upload is not shown on the listing
 * until a member of staff has approved it, and the firm is told so here.
 */
export function FirmPhotoUpload() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const state = useQuery({ queryKey: ["my-pro-photo"], queryFn: () => getMyProPhoto() });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const blob = await compressPortfolioImage(file);
      const link = await createMyProPhotoUpload();
      const { error } = await supabase.storage
        .from("pro-photos")
        .uploadToSignedUrl(link.path, link.token, blob, { contentType: "image/webp" });
      if (error) throw new Error("The photo couldn't be uploaded. Please try again.");
      return submitMyProPhoto({ data: { path: link.path } });
    },
    onSuccess: async () => {
      toast.success("Photo received. It will show once we have approved it.");
      await queryClient.invalidateQueries({ queryKey: ["my-pro-photo"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const current = state.data?.photoPath ?? null;
  const pending = state.data?.pendingPath ?? null;

  return (
    <div className="max-w-2xl rounded-md border border-border bg-card p-5">
      <p className="eyebrow">Profile photo or logo</p>
      <div className="mt-3 flex flex-wrap items-start gap-5">
        {current && (
          <figure>
            <img
              src={proPhotoUrl(current)}
              alt="The photo shown on your listing"
              className="h-24 w-24 rounded-md border border-border object-cover"
            />
            <figcaption className="mt-1 text-xs text-muted-foreground">On your listing</figcaption>
          </figure>
        )}
        {pending && (
          <figure>
            <img
              src={proPhotoUrl(pending)}
              alt="The photo you sent, waiting for approval"
              className="h-24 w-24 rounded-md border border-primary object-cover"
            />
            <figcaption className="mt-1 text-xs text-muted-foreground">
              Waiting for approval
            </figcaption>
          </figure>
        )}
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-sm leading-relaxed text-muted-foreground">
            {pending
              ? "We have your new photo. A member of staff checks every photo before it appears on your listing."
              : current
                ? "Send a new one to replace it. A member of staff checks every photo before it appears."
                : "Your listing shows your initials until you add a photo. A member of staff checks every photo before it appears."}{" "}
            Use a square JPEG, PNG or WebP that you own or have permission to use.
          </p>
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="Choose a profile photo or logo"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) upload.mutate(file);
            }}
          />
          <button
            type="button"
            disabled={upload.isPending || state.isLoading}
            onClick={() => input.current?.click()}
            className="mt-3 inline-flex items-center gap-2 rounded-sm border border-border-strong px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60"
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            {upload.isPending
              ? "Uploading…"
              : pending || current
                ? "Send a new photo"
                : "Add a photo"}
          </button>
        </div>
      </div>
    </div>
  );
}
