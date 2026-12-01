import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { areasQuery, type Pro } from "@/lib/queries";
import { formatProLocation } from "@/lib/pro-location";
import { SaveProButton } from "@/components/save-pro-button";
import { ProPhoto } from "@/components/pro-photo";

export function ProCard({ pro }: { pro: Pro }) {
  const hasReviews = pro.review_count > 0;
  const { data: areas = [] } = useQuery(areasQuery);
  const location = formatProLocation(pro, areas);

  return (
    <Link
      to="/pro/$id"
      params={{ id: pro.id }}
      className="lift group block overflow-hidden rounded-md border border-border bg-card"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-muted">
        <ProPhoto
          proId={pro.id}
          company={pro.company}
          photo={pro.photo}
          isDemo={pro.is_demo}
          alt={`${pro.company}, ${pro.trade_slug.replace("-", " ")} in ${location}`}
          className="h-full w-full transition-transform duration-700 group-hover:scale-[1.04]"
        />
        <span className="absolute left-3 top-3 rounded-sm bg-background/85 px-2 py-1 font-display text-[11px] font-semibold uppercase tracking-widest text-primary capitalize backdrop-blur">
          {pro.trade_slug.replace("-", " ")}
        </span>
        <SaveProButton proId={pro.id} company={pro.company} className="absolute bottom-3 right-3" />
        <span className="absolute right-3 top-3 rounded-sm bg-muted px-2 py-1 font-display text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          {pro.is_demo ? "Example listing" : "Vetting in progress"}
        </span>
      </div>
      <div className="p-5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="truncate text-base">{pro.company}</h3>
          {hasReviews ? (
            <span className="flex shrink-0 items-center gap-1 text-sm">
              <Star className="h-3.5 w-3.5 fill-accent text-accent" />
              {pro.rating}
            </span>
          ) : (
            <span className="shrink-0 text-sm text-muted-foreground">New</span>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {pro.name} · {location}
          {hasReviews ? ` · ${pro.review_count} review${pro.review_count === 1 ? "" : "s"}` : ""}
        </p>
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
          ID and insurance checks must be completed before this firm can quote.
        </p>
      </div>
    </Link>
  );
}
