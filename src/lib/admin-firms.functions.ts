import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Admin editing of a firm's listing.
 *
 * The update runs as the signed-in admin, not as the server, so the database
 * knows who made the change and writes it to the vetting log (migration 0061).
 * Rating, review count, plan, featuring and publishing are not editable here:
 * reviews, billing and the vetting pages own those.
 */

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const POSTCODE = /^[A-Z]{1,2}[0-9][0-9A-Z]?( ?[0-9][A-Z]{2})?$/;
const AVAILABILITY = ["immediate", "within_week", "within_month", "booked"] as const;
type AvailabilityValue = (typeof AVAILABILITY)[number];

export type AdminFirmEdit = {
  proId: string;
  company: string;
  name: string;
  tradeSlug: string;
  areaSlug: string;
  area: string;
  postcode: string;
  bio: string;
  services: string[];
  years: number;
  responseMins: number;
  dayRate: number | null;
  minJobBudget: number;
  availability: AvailabilityValue;
  contactEmail: string;
  /** Miles the firm will travel from its base, or null when not stated. */
  travelMiles?: number | null;
  /** Email the firm about the change. Only firms with an account are emailed. */
  notifyFirm?: boolean;
};

/** Listing fields and the plain names a firm is told when one changes. */
const FIELD_LABELS: Array<[column: string, label: string]> = [
  ["company", "Business name"],
  ["name", "Contact name"],
  ["trade_slug", "Trade"],
  ["area_slug", "Coverage area"],
  ["area", "Town or district"],
  ["postcode", "Postcode"],
  ["bio", "Description"],
  ["services", "Services"],
  ["years", "Years trading"],
  ["response_mins", "Usual reply time"],
  ["day_rate", "Day rate"],
  ["min_job_budget", "Smallest job taken"],
  ["availability", "Availability"],
  ["contact_email", "Enquiry email address"],
  ["travel_miles", "How far you travel"],
];

/** Names of the fields whose value differs between two versions of a listing. */
export function changedListingFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return FIELD_LABELS.filter(([column]) => !same(before[column], after[column])).map(
    ([, label]) => label,
  );
}

function wholeNumber(value: unknown, label: string, min: number, max: number) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

function clean(input: AdminFirmEdit): AdminFirmEdit {
  const proId = String(input.proId ?? "").trim();
  if (!proId || proId.length > 120) throw new Error("Choose a firm to edit.");

  const company = String(input.company ?? "").trim();
  if (company.length < 2 || company.length > 120)
    throw new Error("The business name must be 2 to 120 characters.");
  const name = String(input.name ?? "").trim();
  if (name.length < 1 || name.length > 120)
    throw new Error("The contact name must be 1 to 120 characters.");

  const tradeSlug = String(input.tradeSlug ?? "").trim();
  if (!/^[a-z0-9-]{2,60}$/.test(tradeSlug)) throw new Error("Choose a trade.");
  const areaSlug = String(input.areaSlug ?? "").trim();
  if (!/^[a-z0-9-]{2,60}$/.test(areaSlug)) throw new Error("Choose a coverage area.");
  const area = String(input.area ?? "").trim();
  if (area.length < 2 || area.length > 80)
    throw new Error("The town or district must be 2 to 80 characters.");

  const postcode = String(input.postcode ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
  if (postcode && !POSTCODE.test(postcode))
    throw new Error("Enter a UK postcode, or just its first half, for example ME14 or ME14 1XX.");

  const bio = String(input.bio ?? "").trim();
  if (bio.length > 4000) throw new Error("The description must be 4,000 characters or fewer.");

  const services = [
    ...new Set(
      (Array.isArray(input.services) ? input.services : [])
        .map((item) => String(item ?? "").trim())
        .filter(Boolean),
    ),
  ];
  if (services.length > 20) throw new Error("List 20 services or fewer.");
  if (services.some((item) => item.length > 60))
    throw new Error("Each service must be 60 characters or fewer.");

  const dayRateRaw = input.dayRate;
  const dayRate =
    dayRateRaw === null || dayRateRaw === undefined || (dayRateRaw as unknown) === ""
      ? null
      : wholeNumber(dayRateRaw, "The day rate", 0, 5000);

  if (!AVAILABILITY.includes(input.availability)) throw new Error("Choose an availability.");

  const contactEmail = String(input.contactEmail ?? "")
    .trim()
    .toLowerCase();
  if (contactEmail && (!EMAIL.test(contactEmail) || contactEmail.length > 254))
    throw new Error("Enter a valid enquiry email address, or leave it empty.");

  return {
    proId,
    company,
    name,
    tradeSlug,
    areaSlug,
    area,
    postcode,
    bio,
    services,
    years: wholeNumber(input.years, "Years trading", 0, 150),
    responseMins: wholeNumber(input.responseMins, "The reply time", 5, 10080),
    dayRate,
    minJobBudget: wholeNumber(input.minJobBudget, "The smallest job", 0, 1_000_000),
    availability: input.availability,
    contactEmail,
    travelMiles:
      input.travelMiles === null ||
      input.travelMiles === undefined ||
      (input.travelMiles as unknown) === ""
        ? null
        : wholeNumber(input.travelMiles, "The travel distance", 1, 200),
    notifyFirm: input.notifyFirm !== false,
  };
}

/** Admin: change a firm's profile, trade and area. */
export const adminUpdateFirm = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: AdminFirmEdit) => clean(input))
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (!isAdmin) throw new Error("Forbidden");

    const [trade, area] = await Promise.all([
      context.supabase.from("trades").select("slug").eq("slug", data.tradeSlug).maybeSingle(),
      context.supabase.from("areas").select("slug").eq("slug", data.areaSlug).maybeSingle(),
    ]);
    if (!trade.data) throw new Error("That trade doesn't exist.");
    if (!area.data) throw new Error("That coverage area doesn't exist.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: before } = await supabaseAdmin
      .from("pros")
      .select("*")
      .eq("id", data.proId)
      .maybeSingle();

    const values = {
      company: data.company,
      name: data.name,
      trade_slug: data.tradeSlug,
      area_slug: data.areaSlug,
      area: data.area,
      postcode: data.postcode || null,
      bio: data.bio,
      services: data.services,
      years: data.years,
      response_mins: data.responseMins,
      day_rate: data.dayRate,
      min_job_budget: data.minJobBudget,
      availability: data.availability,
      contact_email: data.contactEmail || null,
      travel_miles: data.travelMiles ?? null,
    };

    const { data: saved, error } = await context.supabase
      .from("pros")
      .update(values)
      .eq("id", data.proId)
      .select("id, company");
    if (error) {
      console.error("[admin-firms] update failed", error);
      throw new Error("We couldn't save those changes. Please try again.");
    }
    const row = (saved ?? [])[0];
    if (!row) throw new Error("We couldn't find that firm.");

    // Tell the firm what changed. Only a firm with its own account is emailed,
    // at the address it already had before this edit: a listing nobody has
    // claimed has no one to tell, and must not receive unexpected email.
    let notified = false;
    const changed = before ? changedListingFields(before, values) : [];
    if (data.notifyFirm && before?.user_id && !before.is_demo && changed.length > 0) {
      try {
        let to = (before.contact_email ?? "").trim();
        if (!to) {
          const { data: account } = await supabaseAdmin.auth.admin.getUserById(before.user_id);
          to = account?.user?.email ?? "";
        }
        if (to) {
          const { sendTemplateEmail } = await import("@/lib/email-templates/send-email");
          await sendTemplateEmail("listing-updated", to, {
            templateData: {
              company: data.company,
              changed,
              dashboardUrl: "https://tradesmanfinder.org/dashboard",
            },
            replyTo: "hello@tradesmanfinder.org",
          });
          notified = true;
        }
      } catch (notifyError) {
        // The edit is saved; a failed email must not undo it.
        console.error("[admin-firms] change email failed", notifyError);
      }
    }
    return { proId: row.id, company: row.company, notified, changed };
  });
