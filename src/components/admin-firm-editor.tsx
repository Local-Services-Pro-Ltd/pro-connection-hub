import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { areasQuery, availabilityLabels, tradesQuery, type Availability } from "@/lib/queries";
import { adminUpdateFirm } from "@/lib/admin-firms.functions";
import type { AdminFirmRow } from "@/lib/invites.functions";

const field =
  "mt-2 w-full rounded-sm border border-border-strong bg-background px-4 py-2.5 text-sm";

/** Admin form for one firm's profile. Saves through `adminUpdateFirm`. */
export function AdminFirmEditor({ firm, onDone }: { firm: AdminFirmRow; onDone: () => void }) {
  const queryClient = useQueryClient();
  const { data: trades } = useQuery(tradesQuery);
  const { data: areas } = useQuery(areasQuery);
  const [form, setForm] = useState({
    company: firm.company,
    name: firm.name ?? "",
    tradeSlug: firm.trade_slug ?? "",
    areaSlug: firm.area_slug ?? "",
    area: firm.area ?? "",
    postcode: firm.postcode ?? "",
    bio: firm.bio,
    services: firm.services.join(", "),
    years: String(firm.years),
    responseMins: String(firm.response_mins),
    dayRate: firm.day_rate === null ? "" : String(firm.day_rate),
    minJobBudget: String(firm.min_job_budget),
    availability: firm.availability as Availability,
    contactEmail: firm.contact_email ?? "",
    travelMiles: firm.travel_miles === null ? "" : String(firm.travel_miles),
  });
  const [notifyFirm, setNotifyFirm] = useState(true);
  const set = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const save = useMutation({
    mutationFn: () =>
      adminUpdateFirm({
        data: {
          proId: firm.id,
          company: form.company,
          name: form.name,
          tradeSlug: form.tradeSlug,
          areaSlug: form.areaSlug,
          area: form.area,
          postcode: form.postcode,
          bio: form.bio,
          services: form.services.split(","),
          years: Number(form.years),
          responseMins: Number(form.responseMins),
          dayRate: form.dayRate.trim() === "" ? null : Number(form.dayRate),
          minJobBudget: Number(form.minJobBudget),
          availability: form.availability,
          contactEmail: form.contactEmail,
          travelMiles: form.travelMiles.trim() === "" ? null : Number(form.travelMiles),
          notifyFirm,
        },
      }),
    onSuccess: async (result) => {
      toast.success(
        result.notified
          ? `${result.company} updated. The firm has been emailed.`
          : `${result.company} updated`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin"] }),
        queryClient.invalidateQueries({ queryKey: ["pro", firm.id] }),
        queryClient.invalidateQueries({ queryKey: ["pros"] }),
      ]);
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const id = (name: string) => `firm-${firm.id}-${name}`;

  return (
    <form
      className="mt-5 space-y-5 border-t border-border pt-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <label htmlFor={id("company")}>
          <span className="eyebrow">Business name</span>
          <input
            id={id("company")}
            required
            maxLength={120}
            className={field}
            value={form.company}
            onChange={(e) => set("company", e.target.value)}
          />
        </label>
        <label htmlFor={id("name")}>
          <span className="eyebrow">Contact name</span>
          <input
            id={id("name")}
            required
            maxLength={120}
            className={field}
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
          />
        </label>
        <label htmlFor={id("trade")}>
          <span className="eyebrow">Trade</span>
          <select
            id={id("trade")}
            required
            className={field}
            value={form.tradeSlug}
            onChange={(e) => set("tradeSlug", e.target.value)}
          >
            {!(trades ?? []).some((trade) => trade.slug === form.tradeSlug) && (
              <option value={form.tradeSlug}>{form.tradeSlug || "Choose a trade"}</option>
            )}
            {(trades ?? []).map((trade) => (
              <option key={trade.slug} value={trade.slug}>
                {trade.name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={id("area-slug")}>
          <span className="eyebrow">Coverage area</span>
          <select
            id={id("area-slug")}
            required
            className={field}
            value={form.areaSlug}
            onChange={(e) => set("areaSlug", e.target.value)}
          >
            {!(areas ?? []).some((area) => area.slug === form.areaSlug) && (
              <option value={form.areaSlug}>{form.areaSlug || "Choose an area"}</option>
            )}
            {(areas ?? []).map((area) => (
              <option key={area.slug} value={area.slug}>
                {area.name}
                {area.status === "live" ? "" : " (not live yet)"}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={id("area")}>
          <span className="eyebrow">Town or district shown on the listing</span>
          <input
            id={id("area")}
            required
            maxLength={80}
            className={field}
            value={form.area}
            onChange={(e) => set("area", e.target.value)}
          />
        </label>
        <label htmlFor={id("postcode")}>
          <span className="eyebrow">Postcode</span>
          <input
            id={id("postcode")}
            maxLength={10}
            className={field}
            value={form.postcode}
            onChange={(e) => set("postcode", e.target.value)}
          />
        </label>
      </div>

      <label htmlFor={id("bio")} className="block">
        <span className="eyebrow">About the business</span>
        <textarea
          id={id("bio")}
          rows={5}
          maxLength={4000}
          className={field}
          value={form.bio}
          onChange={(e) => set("bio", e.target.value)}
        />
      </label>

      <label htmlFor={id("services")} className="block">
        <span className="eyebrow">Services (comma separated)</span>
        <input
          id={id("services")}
          className={field}
          value={form.services}
          onChange={(e) => set("services", e.target.value)}
        />
      </label>

      <div className="grid gap-5 sm:grid-cols-2">
        <label htmlFor={id("years")}>
          <span className="eyebrow">Years trading</span>
          <input
            id={id("years")}
            type="number"
            min={0}
            max={150}
            required
            className={field}
            value={form.years}
            onChange={(e) => set("years", e.target.value)}
          />
        </label>
        <label htmlFor={id("response")}>
          <span className="eyebrow">Typical reply time (minutes)</span>
          <input
            id={id("response")}
            type="number"
            min={5}
            max={10080}
            required
            className={field}
            value={form.responseMins}
            onChange={(e) => set("responseMins", e.target.value)}
          />
        </label>
        <label htmlFor={id("rate")}>
          <span className="eyebrow">Day rate (£, optional)</span>
          <input
            id={id("rate")}
            type="number"
            min={0}
            max={5000}
            className={field}
            value={form.dayRate}
            onChange={(e) => set("dayRate", e.target.value)}
          />
        </label>
        <label htmlFor={id("min")}>
          <span className="eyebrow">Smallest job taken (£)</span>
          <input
            id={id("min")}
            type="number"
            min={0}
            required
            className={field}
            value={form.minJobBudget}
            onChange={(e) => set("minJobBudget", e.target.value)}
          />
        </label>
        <label htmlFor={id("travel")}>
          <span className="eyebrow">Travels up to (miles)</span>
          <input
            id={id("travel")}
            type="number"
            min={1}
            max={200}
            placeholder="Leave empty if not known"
            className={field}
            value={form.travelMiles}
            onChange={(e) => set("travelMiles", e.target.value)}
          />
        </label>
        <label htmlFor={id("availability")}>
          <span className="eyebrow">Availability</span>
          <select
            id={id("availability")}
            className={field}
            value={form.availability}
            onChange={(e) => set("availability", e.target.value)}
          >
            {Object.entries(availabilityLabels).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={id("email")}>
          <span className="eyebrow">Enquiry email</span>
          <input
            id={id("email")}
            type="email"
            maxLength={254}
            className={field}
            value={form.contactEmail}
            onChange={(e) => set("contactEmail", e.target.value)}
          />
        </label>
      </div>

      <p className="text-sm text-muted-foreground">
        Changes show on the public listing straight away and are recorded in the vetting log with
        your name.{" "}
        {firm.has_account
          ? "This firm has an account and can also edit its own profile, so tell it what you changed."
          : ""}{" "}
        Rating, reviews, plan, featuring and checks are not edited here.
      </p>

      {firm.has_account ? (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={notifyFirm}
            onChange={(e) => setNotifyFirm(e.target.checked)}
          />
          <span>
            Email the firm to say which details were changed. The email lists the names of the
            changed details, not their values.
          </span>
        </label>
      ) : (
        <p className="text-sm text-muted-foreground">
          This firm has no account yet, so nobody is emailed about changes.
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-sm bg-primary px-6 py-2.5 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110 disabled:opacity-60"
        >
          {save.isPending ? "Saving…" : "Save changes"}
        </button>
        <button
          type="button"
          onClick={onDone}
          disabled={save.isPending}
          className="rounded-sm border border-border-strong px-6 py-2.5 text-sm font-semibold hover:bg-muted disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
