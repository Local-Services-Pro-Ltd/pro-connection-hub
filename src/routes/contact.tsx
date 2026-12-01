import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, Mail } from "lucide-react";
import { Section, SectionHead } from "@/components/layout-bits";
import { breadcrumbSchema, ldScript } from "@/lib/structured-data";
import { sendContactMessage, type ContactTopic } from "@/lib/contact.functions";

const SITE = "https://tradesmanfinder.org";

export const Route = createFileRoute("/contact")({
  head: () => {
    const title = "Contact us | TradesmanFinder";
    const description =
      "Send TradesmanFinder a message. Questions from homeowners and trades are read by a person and answered by email.";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:url", content: `${SITE}/contact` },
        { name: "twitter:card", content: "summary" },
      ],
      links: [{ rel: "canonical", href: `${SITE}/contact` }],
      scripts: [
        ldScript(
          breadcrumbSchema([
            { name: "Home", path: "/" },
            { name: "Contact us", path: "/contact" },
          ]),
        ),
      ],
    };
  },
  component: Contact,
});

const field = "mt-2 w-full rounded-sm border border-border-strong bg-background px-4 py-3 text-sm";

const topics: { value: ContactTopic; label: string }[] = [
  { value: "homeowner", label: "I'm a homeowner" },
  { value: "trade", label: "I'm a tradesperson or firm" },
  { value: "press", label: "Press or partnership" },
  { value: "other", label: "Something else" },
];

function Contact() {
  const [form, setForm] = useState({
    name: "",
    email: "",
    topic: "homeowner" as ContactTopic,
    message: "",
    website: "",
  });
  const set = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const send = useMutation({
    mutationFn: () => sendContactMessage({ data: form }),
  });

  return (
    <Section>
      <SectionHead
        eyebrow="Contact"
        title="Send us a message."
        sub="A person at TradesmanFinder reads every message and replies by email."
      />

      <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_320px]">
        {send.isSuccess ? (
          <div role="status" className="rounded-md border border-border bg-card p-8">
            <Check className="h-6 w-6 text-primary" aria-hidden="true" />
            <h2 className="mt-4 text-xl">Thanks, your message has been sent.</h2>
            <p className="mt-3 text-muted-foreground">
              We'll reply to {form.email}. If it's about a job you've posted, the link in your
              confirmation email takes you straight to it.
            </p>
          </div>
        ) : (
          <form
            className="space-y-5 rounded-md border border-border bg-card p-6 sm:p-8"
            onSubmit={(event) => {
              event.preventDefault();
              send.mutate();
            }}
          >
            <div className="grid gap-5 sm:grid-cols-2">
              <label htmlFor="contact-name">
                <span className="eyebrow">Your name</span>
                <input
                  id="contact-name"
                  required
                  minLength={2}
                  maxLength={100}
                  autoComplete="name"
                  className={field}
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                />
              </label>
              <label htmlFor="contact-email">
                <span className="eyebrow">Email address</span>
                <input
                  id="contact-email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  className={field}
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                />
              </label>
            </div>

            <label htmlFor="contact-topic" className="block">
              <span className="eyebrow">What is it about?</span>
              <select
                id="contact-topic"
                className={field}
                value={form.topic}
                onChange={(e) => set("topic", e.target.value)}
              >
                {topics.map((topic) => (
                  <option key={topic.value} value={topic.value}>
                    {topic.label}
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor="contact-message" className="block">
              <span className="eyebrow">Your message</span>
              <textarea
                id="contact-message"
                required
                minLength={10}
                maxLength={4000}
                rows={7}
                className={field}
                value={form.message}
                onChange={(e) => set("message", e.target.value)}
              />
            </label>

            {/* Hidden from people; automated form-fillers complete it and are ignored. */}
            <div aria-hidden="true" className="hidden">
              <label htmlFor="contact-website">Website</label>
              <input
                id="contact-website"
                tabIndex={-1}
                autoComplete="off"
                value={form.website}
                onChange={(e) => set("website", e.target.value)}
              />
            </div>

            {send.isError && (
              <p role="alert" className="text-sm text-destructive">
                {send.error.message}
              </p>
            )}

            <p className="text-sm text-muted-foreground">
              We use your name and email address only to reply to this message. See our{" "}
              <Link to="/privacy" className="text-primary underline underline-offset-4">
                privacy policy
              </Link>
              .
            </p>

            <button
              type="submit"
              disabled={send.isPending}
              className="inline-flex rounded-sm bg-primary px-6 py-3 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110 disabled:opacity-60"
            >
              {send.isPending ? "Sending…" : "Send message"}
            </button>
          </form>
        )}

        <aside className="space-y-6 text-sm">
          <div className="rounded-md border border-border bg-card p-6">
            <Mail className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 className="mt-3 text-base">Prefer email?</h2>
            <a
              href="mailto:hello@tradesmanfinder.org"
              className="mt-2 inline-block text-primary underline underline-offset-4"
            >
              hello@tradesmanfinder.org
            </a>
          </div>
          <div className="rounded-md border border-border bg-card p-6">
            <h2 className="text-base">A problem with a job?</h2>
            <p className="mt-2 text-muted-foreground">
              Report it from your job page so it reaches us with the job details attached.
            </p>
            <Link
              to="/complaints"
              className="mt-3 inline-block text-primary underline underline-offset-4"
            >
              If something goes wrong
            </Link>
          </div>
          <div className="rounded-md border border-border bg-card p-6">
            <h2 className="text-base">Quick answers</h2>
            <p className="mt-2 text-muted-foreground">
              Costs, checks, reviews and how matching works.
            </p>
            <Link to="/faq" className="mt-3 inline-block text-primary underline underline-offset-4">
              Read the questions and answers
            </Link>
          </div>
        </aside>
      </div>
    </Section>
  );
}
