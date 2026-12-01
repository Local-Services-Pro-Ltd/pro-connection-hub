import { queryOptions, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import pro1 from "@/assets/pro-1.jpg";
import pro2 from "@/assets/pro-2.jpg";
import pro3 from "@/assets/pro-3.jpg";

const stock: Record<number, string> = { 1: pro1, 2: pro2, 3: pro3 };

/** Public address of an uploaded profile photo. */
export function proPhotoUrl(path: string) {
  return supabase.storage.from("pro-photos").getPublicUrl(path).data.publicUrl;
}

/**
 * Uploaded profile photos by firm id. Kept apart from the listing queries so a
 * failure here only costs the photo, never the listing.
 */
export const proPhotosQuery = queryOptions({
  queryKey: ["pros", "photos"],
  queryFn: async (): Promise<Record<string, string>> => {
    // `photo_path` is newer than the generated database types.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any)
      .from("pros")
      .select("id, photo_path")
      .eq("published", true)
      .not("photo_path", "is", null)
      .limit(2000);
    if (error) return {};
    const map: Record<string, string> = {};
    for (const row of (data ?? []) as { id: string; photo_path: string | null }[]) {
      if (row.photo_path) map[row.id] = row.photo_path;
    }
    return map;
  },
  staleTime: 5 * 60_000,
});

function initials(company: string) {
  const words = company
    .replace(/[^\p{L}\p{N}\s&]/gu, " ")
    .split(/\s+/)
    .filter((word) => word && word !== "&");
  const letters = words.slice(0, 2).map((word) => word[0]?.toUpperCase() ?? "");
  return letters.join("") || "TF";
}

type Props = {
  proId: string;
  company: string;
  /** Stock portrait number, only ever shown on example listings. */
  photo?: number | null;
  isDemo?: boolean | null;
  alt: string;
  className?: string;
  eager?: boolean;
  /** Use a path already known, for example straight after an upload. */
  path?: string | null;
};

/**
 * A firm's picture. Shows the photo or logo an admin uploaded. A real firm
 * without one gets its initials, never a stock portrait of someone else.
 */
export function ProPhoto({ proId, company, photo, isDemo, alt, className, eager, path }: Props) {
  const { data: paths, isPending } = useQuery({ ...proPhotosQuery, enabled: path === undefined });
  const uploaded = path === undefined ? paths?.[proId] : path;

  if (uploaded) {
    return (
      <img
        src={proPhotoUrl(uploaded)}
        alt={alt}
        width={800}
        height={800}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        {...(eager ? { fetchPriority: "high" as const } : {})}
        className={`object-cover ${className ?? ""}`}
      />
    );
  }
  if (isDemo) {
    return (
      <img
        src={stock[photo ?? 1] ?? pro1}
        alt={alt}
        width={800}
        height={800}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        className={`object-cover object-top ${className ?? ""}`}
      />
    );
  }
  return (
    <div
      role="img"
      aria-label={alt}
      className={`grid place-items-center bg-muted ${className ?? ""}`}
    >
      {path === undefined && isPending ? null : (
        <span className="font-display text-4xl font-semibold tracking-wide text-muted-foreground">
          {initials(company)}
        </span>
      )}
    </div>
  );
}
