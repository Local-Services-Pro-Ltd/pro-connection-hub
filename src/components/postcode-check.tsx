import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { areasQuery } from "@/lib/queries";
import { LIVE_AREA_NAMES, liveAreasFor, outwardCode } from "@/lib/postcode-gate";

/**
 * "Are you open where I live?" Answers from the list of live areas already
 * loaded in the browser. The postcode is not sent anywhere or stored.
 */
export function PostcodeCheck() {
  const { data: areas = [] } = useQuery(areasQuery);
  const [postcode, setPostcode] = useState("");
  const [checked, setChecked] = useState<string | null>(null);

  const outward = checked ? outwardCode(checked) : "";
  const open = checked ? liveAreasFor(checked, areas) : [];
  const valid = /^[A-Z]{1,2}\d[A-Z\d]?(\s?\d[A-Z]{2})?$/i.test((checked ?? "").trim());

  return (
    <div>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(postcode.trim());
        }}
      >
        <label htmlFor="postcode-check" className="min-w-0 flex-1 basis-52">
          <span className="eyebrow">Your postcode</span>
          <span className="mt-2 flex items-center gap-2 rounded-sm border border-input bg-background px-3">
            <MapPin className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <input
              id="postcode-check"
              value={postcode}
              onChange={(event) => setPostcode(event.target.value.toUpperCase())}
              placeholder="e.g. ME14 or ME14 1XX"
              autoComplete="postal-code"
              maxLength={8}
              className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-muted-foreground"
            />
          </span>
        </label>
        <button
          type="submit"
          className="rounded-sm border border-border-strong px-5 py-2.5 font-display text-sm font-semibold hover:border-primary hover:text-primary"
        >
          Check my area
        </button>
      </form>

      <div aria-live="polite" className="mt-3 text-sm">
        {checked === null ? (
          <p className="text-muted-foreground">
            Checked in your browser. We don't store the postcode.
          </p>
        ) : !valid ? (
          <p className="text-destructive">
            Enter a UK postcode, or just its first half, for example ME14.
          </p>
        ) : open.length > 0 ? (
          <p>
            <strong>
              Yes, we're open in {open.map((area) => LIVE_AREA_NAMES[area]).join(" and ")}.
            </strong>{" "}
            <span className="text-muted-foreground">
              Firms are still joining, so the number in your trade may be small.
            </span>{" "}
            <Link
              to="/post-job"
              search={{}}
              className="font-medium text-primary underline underline-offset-4"
            >
              Post a job
            </Link>
          </p>
        ) : (
          <p>
            <strong>Not yet in {outward || "that postcode"}.</strong>{" "}
            <span className="text-muted-foreground">
              We open areas as firms join and pass their checks.
            </span>{" "}
            <Link
              to="/waiting-list"
              search={{}}
              className="font-medium text-primary underline underline-offset-4"
            >
              Join the waiting list
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
