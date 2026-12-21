import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { MatchedPros } from "@/components/matched-pros";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { Section } from "@/components/layout-bits";
import { PageBanner } from "@/components/page-banner";
import { tradesQuery, areasQuery, budgetBands } from "@/lib/queries";
import { getRequestOrigin } from "@/lib/origin.functions";
import { isLiveArea } from "@/lib/postcode-gate";
import { useServerFn } from "@tanstack/react-start";
import { confirmJobPosted } from "@/lib/job-link.functions";
import { JobPhotoPicker } from "@/components/job-photos";
import { uploadJobPhotos } from "@/lib/job-photo-upload";
import { submitWaitingList } from "@/lib/waiting-list.functions";
import { HumanCheck, useHumanCheck } from "@/components/human-check";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { JobHelper } from "@/components/job-helper";
import type { JobSuggestion } from "@/lib/job-helper.types";

type Search = { trade?: string; pro?: string };

export const Route = createFileRoute("/post-job")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(typeof search["trade"] === "string" && search["trade"] ? { trade: search["trade"] } : {}),
    ...(typeof search["pro"] === "string" && search["pro"] ? { pro: search["pro"] } : {}),
  }),
  loader: async ({ context }) => {
    const [, origin] = await Promise.all([
      context.queryClient.ensureQueryData(tradesQuery),
      getRequestOrigin(),
      context.queryClient.ensureQueryData(areasQuery),
    ]);
    return { origin };
  },
  head: ({ loaderData }) => {
    const title = "Post a job free | TradesmanFinder";
    const description =
      "Describe your job in two minutes. We show you the local firms available, and only the ones you choose get your details.";
    const base = loaderData?.origin ?? "";
    const image = loaderData?.origin ? `${loaderData.origin}/og/post-job.jpg` : undefined;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: "Post a job free — TradesmanFinder" },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:url", content: `${base}/post-job` },
        { name: "twitter:card", content: "summary_large_image" },
        {
          name: "twitter:title",
          content: "Post a job free — TradesmanFinder",
        },
        { name: "twitter:description", content: description },
        ...(image
          ? [
              { property: "og:image", content: image },
              {
                property: "og:image:alt",
                content: "A homeowner's kitchen mid-renovation",
              },
              { name: "twitter:image", content: image },
            ]
          : []),
      ],
      links: [{ rel: "canonical", href: `${base}/post-job` }],
    };
  },

  errorComponent: ({ error }) => (
    <Section>
      <p role="alert" className="text-muted-foreground">
        {error.message}
      </p>
    </Section>
  ),
  notFoundComponent: () => (
    <Section>
      <p className="text-muted-foreground">Not found.</p>
    </Section>
  ),
  component: PostJob,
});

const field =
  "w-full rounded-sm border border-input bg-background px-4 py-3 text-sm text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-primary";

const timings = [
  "As soon as possible",
  "Within 2 weeks",
  "Within a month",
  "Flexible / planning ahead",
];

const ukPostcode = /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i;

function PostJob() {
  const search = Route.useSearch();
  const { user } = useAuth();
  const { data: trades } = useSuspenseQuery(tradesQuery);
  const { data: areas } = useSuspenseQuery(areasQuery);
  const liveAreaNames = areas.filter((a) => a.status === "live").map((a) => a.name);
  const [reference, setReference] = useState<string | null>(null);
  const [emailed, setEmailed] = useState(false);
  const [photos, setPhotos] = useState<File[]>([]);
  // null = no photos chosen; a number = how many were attached; -1 = upload failed.
  const [photoResult, setPhotoResult] = useState<number | null>(null);
  const confirmJob = useServerFn(confirmJobPosted);

  const [form, setForm] = useState({
    trade_slug: search.trade ?? "",
    postcode: "",
    title: "",
    description: "",
    timing: timings[0]!,
    budget_band: "any",
    contact_name: "",
    contact_email: "",
  });

  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  // Postcode gate: we only take jobs in areas that have enough vetted trades
  // to answer them. Anything else is routed to the waiting list instead.
  const postcodeLooksValid = ukPostcode.test(form.postcode.trim());
  const postcodeIsCovered = isLiveArea(form.postcode, areas);
  const [outOfArea, setOutOfArea] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const errors: string[] = [];
      if (!form.trade_slug) errors.push("Choose a trade.");
      if (!ukPostcode.test(form.postcode.trim())) errors.push("Enter a valid UK postcode.");
      else if (!isLiveArea(form.postcode, areas))
        errors.push("We're not onboarding in that postcode yet.");

      if (form.title.trim().length < 6) errors.push("Give the job a clearer title.");
      if (form.description.trim().length < 25)
        errors.push("Describe the job in a little more detail (25+ chars).");
      if (!/^\S+@\S+\.\S+$/.test(form.contact_email.trim()))
        errors.push("Enter a valid email address.");
      if (form.contact_name.trim().length < 2) errors.push("Enter your name.");
      if (errors.length) throw new Error(errors[0]);

      // The browser picks the id so the server can find this job afterwards
      // and email the confirmation, including for guests who can't read it back.
      const id = crypto.randomUUID();
      const row = {
        id,
        trade_slug: form.trade_slug,
        postcode: form.postcode.trim().toUpperCase(),
        title: form.title.trim().slice(0, 140),
        description: form.description.trim().slice(0, 4000),
        timing: form.timing,
        budget_band: form.budget_band,
        contact_name: form.contact_name.trim().slice(0, 80),
        contact_email: form.contact_email.trim().toLowerCase(),
        user_id: user?.id ?? null,
      };

      // Guests can post but cannot read jobs back, so only signed-in
      // customers get the stored reference returned.
      let ref = "";
      if (user) {
        const { data, error } = await supabase
          .from("jobs")
          .insert(row)
          .select("reference")
          .single();
        if (error) throw error;
        ref = data.reference as string;
      } else {
        const { error } = await supabase.from("jobs").insert(row);
        if (error) throw error;
      }
      // The job is saved; a failed confirmation email must not look like a failed post.
      try {
        const result = await confirmJob({ data: { jobId: id } });
        setEmailed(result.sent);
      } catch {
        setEmailed(false);
      }
      if (photos.length) {
        try {
          setPhotoResult(await uploadJobPhotos(id, photos));
        } catch {
          setPhotoResult(-1);
        }
      } else {
        setPhotoResult(null);
      }
      return ref;
    },
    onSuccess: (ref) => {
      setReference(ref);
      toast.success("Job posted — matching local trades now");
    },
    onError: (e: Error) => {
      const map: Record<string, string> = {
        rate_limited: "You've sent several job requests recently — please try again in an hour.",
        invalid_email: "Enter a valid email address.",
        job_too_long: "Shorten the job title or description a little.",
      };
      const key = Object.keys(map).find((k) => e.message.includes(k));
      toast.error(key ? map[key]! : e.message);
    },
  });

  const useSuggestion = (suggestion: JobSuggestion) => {
    setForm((current) => ({
      ...current,
      trade_slug: suggestion.trade_slug ?? "",
      title: suggestion.title,
      description: suggestion.description,
    }));
    requestAnimationFrame(() => {
      document.getElementById("job-post-form")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  };

  return (
    <>
      <PageBanner
        eyebrow="Post a job"
        title="Tell us what needs doing."
        sub="Two minutes. Free. Local firms can see your job and say they're interested, but only the ones you choose get your details. We're new, so in some areas you may hear from fewer than three firms, or none yet."
        image="/images/pages/post-job.webp"
        imageAlt="A homeowner taking a photo of a leaking pipe on their phone"
      />

      <Section>
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_320px]">
          {reference !== null ? (
            <div className="rounded-md border border-border bg-card p-10">
              <div className="grid h-12 w-12 place-items-center rounded-sm bg-primary/15">
                <Check className="h-6 w-6 text-primary" />
              </div>
              <h2 className="mt-6 text-2xl">Job posted</h2>
              <p className="mt-3 max-w-md text-muted-foreground">
                {reference ? (
                  <>
                    Your reference is{" "}
                    <strong className="font-display text-foreground">{reference}</strong>.{" "}
                  </>
                ) : null}
                Local firms in your trade covering {form.postcode.toUpperCase()} can now see it.
                We'll email you when one says it's interested. You choose who gets your details.
              </p>
              {photoResult !== null ? (
                <p className="mt-3 max-w-md text-sm text-muted-foreground">
                  {photoResult > 0
                    ? `${photoResult} ${photoResult === 1 ? "photo" : "photos"} added to your job.`
                    : "Your job is posted, but the photos couldn't be uploaded. You can describe what they showed to firms that get in touch."}
                </p>
              ) : null}
              {emailed ? (
                <p className="mt-3 max-w-md text-sm text-muted-foreground">
                  We've emailed <strong className="text-foreground">{form.contact_email}</strong>{" "}
                  your reference and a private link to check on this job. No account needed.
                </p>
              ) : null}
              <MatchedPros
                trade={form.trade_slug}
                postcode={form.postcode}
                budget={form.budget_band}
              />

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  onClick={() => {
                    setReference(null);
                    setPhotos([]);
                    setPhotoResult(null);
                  }}
                  className="rounded-sm border border-border-strong px-5 py-2.5 font-display text-sm font-semibold hover:border-primary hover:text-primary"
                >
                  Post another job
                </button>
                {user ? (
                  <Link
                    to="/account"
                    className="rounded-sm bg-primary px-5 py-2.5 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110"
                  >
                    View my jobs
                  </Link>
                ) : (
                  <Link
                    to="/signin"
                    search={{}}
                    className="rounded-sm bg-primary px-5 py-2.5 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110"
                  >
                    Create an account to track it
                  </Link>
                )}
              </div>
            </div>
          ) : outOfArea ? (
            <OutOfAreaPanel
              postcode={outOfArea}
              prefillName={form.contact_name}
              prefillEmail={form.contact_email}
              prefillNote={
                form.title.trim()
                  ? `${form.title.trim()} — ${form.description.trim()}`.slice(0, 1000)
                  : ""
              }
              onReset={() => setOutOfArea(null)}
            />
          ) : (
            <div className="space-y-6">
              <JobHelper trades={trades} onUse={useSuggestion} />
              <form
                id="job-post-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (postcodeLooksValid && !postcodeIsCovered) {
                    setOutOfArea(form.postcode.trim());
                    return;
                  }
                  mutation.mutate();
                }}

                className="space-y-6 rounded-md border border-border bg-card p-6 lg:p-9"
              >
                <div className="grid gap-6 sm:grid-cols-2">
                  <label className="block">
                    <span className="eyebrow">Trade needed</span>
                    <select
                      required
                      value={form.trade_slug}
                      onChange={(e) => set("trade_slug")(e.target.value)}
                      className={`${field} mt-2`}
                    >
                      <option value="">Choose a trade</option>
                      {trades.map((t) => (
                        <option key={t.slug} value={t.slug}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="eyebrow">Postcode</span>
                    <input
                      required
                      value={form.postcode}
                      onChange={(e) => set("postcode")(e.target.value)}
                      placeholder="e.g. SE1 7PB"
                      aria-describedby="postcode-coverage"
                      className={`${field} mt-2`}
                    />
                    <span
                      id="postcode-coverage"
                      className="mt-2 block text-xs text-muted-foreground"
                    >
                      {postcodeLooksValid && !postcodeIsCovered
                        ? "We're not onboarding in this postcode yet — you can still join the waiting list."
                        : `We're onboarding trades in ${liveAreaNames.join(", ")}.`}
                    </span>
                  </label>
                </div>

                <label className="block">
                  <span className="eyebrow">Job title</span>
                  <input
                    required
                    value={form.title}
                    onChange={(e) => set("title")(e.target.value)}
                    maxLength={140}
                    placeholder="Replace leaking bathroom radiator"
                    className={`${field} mt-2`}
                  />
                </label>

                <label className="block">
                  <span className="eyebrow">Describe the job</span>
                  <textarea
                    required
                    rows={6}
                    value={form.description}
                    onChange={(e) => set("description")(e.target.value)}
                    maxLength={4000}
                    placeholder="What needs doing, access details, anything a trade should know before quoting."
                    className={`${field} mt-2 resize-y`}
                  />
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {form.description.trim().length}/4000
                  </span>
                  <span className="mt-2 block text-xs text-muted-foreground">
                    Local firms in this trade can read your job description, so please don't include
                    your phone number or address.
                  </span>
                </label>

                <JobPhotoPicker files={photos} onChange={setPhotos} />

                <div className="grid gap-6 sm:grid-cols-2">
                  <label className="block">
                    <span className="eyebrow">When</span>
                    <select
                      value={form.timing}
                      onChange={(e) => set("timing")(e.target.value)}
                      className={`${field} mt-2`}
                    >
                      {timings.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="eyebrow">Budget guide</span>
                    <select
                      value={form.budget_band}
                      onChange={(e) => set("budget_band")(e.target.value)}
                      className={`${field} mt-2`}
                    >
                      {budgetBands.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.value === "any" ? "Not sure yet" : b.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid gap-6 border-t border-border pt-6 sm:grid-cols-2">
                  <label className="block">
                    <span className="eyebrow">Your name</span>
                    <input
                      required
                      value={form.contact_name}
                      onChange={(e) => set("contact_name")(e.target.value)}
                      maxLength={80}
                      className={`${field} mt-2`}
                    />
                  </label>
                  <label className="block">
                    <span className="eyebrow">Email</span>
                    <input
                      required
                      type="email"
                      value={form.contact_email}
                      onChange={(e) => set("contact_email")(e.target.value)}
                      className={`${field} mt-2`}
                    />
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={mutation.isPending}
                  className="w-full rounded-sm bg-primary px-6 py-3.5 font-display font-semibold text-primary-foreground shadow-ember transition-all hover:brightness-110 disabled:opacity-60"
                >
                  {mutation.isPending ? "Posting…" : "Post job — free"}
                </button>
              </form>
            </div>
          )}

          <aside className="h-fit space-y-6 rounded-md border border-border bg-surface p-6 lg:sticky lg:top-24">
            <div>
              <p className="eyebrow">What happens next</p>
              <ol className="mt-4 space-y-4 text-sm text-muted-foreground">
                <li>
                  <strong className="text-foreground">1.</strong> A member of our team checks your
                  job. Once it is approved we show it to local firms in your trade and area, and
                  match you with up to three of them.
                </li>
                <li>
                  <strong className="text-foreground">2.</strong> Firms can say they're interested.
                  You see who they are, read their profiles and choose who to contact. Nobody gets
                  your details until you do.
                </li>
                <li>
                  <strong className="text-foreground">3.</strong> Only the firms you contact can
                  reply. No fee, no obligation.
                </li>
              </ol>
            </div>
            <div className="border-t border-border pt-6 text-sm text-muted-foreground">
              We never sell your details or pass them to firms you haven't chosen.
              {!user && (
                <>
                  {" "}
                  <Link
                    to="/signin"
                    search={{}}
                    className="font-medium text-primary underline underline-offset-2"
                  >
                    Sign in
                  </Link>{" "}
                  to track quotes in your account.
                </>
              )}
            </div>
          </aside>
        </div>
      </Section>
    </>
  );
}

/**
 * Shown when a homeowner's postcode falls outside our live areas. Rather than
 * a dead end, we explain why in plain English and take their details so we can
 * come back to them the day we open — the job details they already typed are
 * carried over as the note.
 */
function OutOfAreaPanel({
  postcode,
  prefillName,
  prefillEmail,
  prefillNote,
  onReset,
}: {
  postcode: string;
  prefillName: string;
  prefillEmail: string;
  prefillNote: string;
  onReset: () => void;
}) {
  const [name, setName] = useState(prefillName);
  const [email, setEmail] = useState(prefillEmail);
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState(prefillNote);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const submit = useServerFn(submitWaitingList);
  const check = useHumanCheck();

  const mutation = useMutation({
    mutationFn: async () =>
      submit({
        data: {
          email: email.trim(),
          postcode: postcode.trim(),
          role: "homeowner" as const,
          source: "post_job_gate",
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          checkToken: check.state.token,
          checkAnswer: check.state.answer,
          website: check.state.website,
        },
      }),
    onSuccess: (result) => {
      setDone(true);
      setPending(Boolean(result?.pending));
      setWaiting(Number(result?.waiting ?? 0));
      toast.success(
        result?.pending
          ? "Almost there — confirm the link we've emailed you"
          : "Thanks — you're on the list for this postcode",
      );
    },
    onError: (e: Error) => {
      toast.error(e.message);
      check.refresh();
    },
  });

  if (done) {
    return (
      <div className="rounded-md border border-border bg-card p-10">
        <div className="grid h-12 w-12 place-items-center rounded-sm bg-primary/15">
          <Check className="h-6 w-6 text-primary" />
        </div>
        <h2 className="mt-6 text-2xl">
          {pending
            ? "Check your inbox to finish."
            : `You're first in line for ${postcode.toUpperCase()}.`}
        </h2>
        <p className="mt-3 max-w-md text-muted-foreground">
          {pending
            ? `We've emailed you a confirmation link — click it and your place for ${postcode.toUpperCase()} is active. Your job details are saved with the request.`
            : "We've kept your job details with your request. When an approved trade joins your postcode, we'll email you and — if you left a number — give you a ring."}
        </p>

        {!pending && waiting > 1 && (
          <p className="mt-4 max-w-md text-muted-foreground">
            <strong className="text-foreground">{waiting} people</strong> are already waiting in
            this postcode area — the more sign-ups, the sooner we open it.
          </p>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          <button
            onClick={onReset}
            className="rounded-sm border border-border-strong px-5 py-2.5 font-display text-sm font-semibold hover:border-primary hover:text-primary"
          >
            Try another postcode
          </button>
          <Link
            to="/areas"
            className="rounded-sm bg-primary px-5 py-2.5 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110"
          >
            See onboarding areas
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-border bg-card p-6 lg:p-10">
      <h2 className="text-2xl">We're not in {postcode.toUpperCase()} just yet.</h2>
      <div className="mt-3 max-w-xl space-y-3 text-muted-foreground">
        <p>
          We're onboarding local trades area by area. We don't want to pass your job to firms a long
          way away or promise coverage we don't have.
        </p>
        <p>
          So we'd rather be straight with you. Leave your details below and we'll come back to you
          when an approved trade covers {postcode.toUpperCase()}. Nothing else, no spam, and you can
          ask us to delete it at any time.
        </p>
      </div>

      <form
        className="mt-8 space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <div className="grid gap-6 sm:grid-cols-2">
          <label className="block">
            <span className="eyebrow">Your name</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="Jane Okafor"
              className={`${field} mt-2`}
            />
          </label>
          <label className="block">
            <span className="eyebrow">Email</span>
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className={`${field} mt-2`}
            />
          </label>
          <label className="block">
            <span className="eyebrow">Phone (optional)</span>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={40}
              placeholder="07700 900123"
              className={`${field} mt-2`}
            />
          </label>
          <label className="block">
            <span className="eyebrow">Postcode</span>
            <input
              readOnly
              value={postcode.toUpperCase()}
              aria-label="Your postcode"
              className={`${field} mt-2 opacity-70`}
            />
          </label>
        </div>

        <label className="block">
          <span className="eyebrow">What you need doing</span>
          <textarea
            rows={4}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            placeholder="We've carried over what you typed — edit it if you like."
            className={`${field} mt-2`}
          />
        </label>

        <HumanCheck
          question={check.question}
          state={check.state}
          setState={check.setState}
          refresh={check.refresh}
          inputClassName={field}
        />

        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-sm bg-primary px-6 py-3 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110 disabled:opacity-60"
          >
            {mutation.isPending ? "Saving…" : "Tell me when you open here"}
          </button>
          <button
            type="button"
            onClick={onReset}
            className="rounded-sm border border-border-strong px-6 py-3 font-display text-sm font-semibold hover:border-primary hover:text-primary"
          >
            Try another postcode
          </button>
        </div>
      </form>
    </div>
  );
}
