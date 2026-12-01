import { createFileRoute, Link } from "@tanstack/react-router";
import { BadgeCheck, MessageSquareWarning, Scale, Star } from "lucide-react";
import { Section, SectionHead } from "@/components/layout-bits";
import { breadcrumbSchema, ldScript } from "@/lib/structured-data";

const SITE = "https://tradesmanfinder.org";

export const Route = createFileRoute("/about")({
  head: () => {
    const title = "About TradesmanFinder";
    const description =
      "TradesmanFinder helps UK homeowners find local trades whose checks they can see for themselves. Who runs it, what we do and what we don't.";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:url", content: `${SITE}/about` },
        { name: "twitter:card", content: "summary" },
      ],
      links: [{ rel: "canonical", href: `${SITE}/about` }],
      scripts: [
        ldScript(
          breadcrumbSchema([
            { name: "Home", path: "/" },
            { name: "About", path: "/about" },
          ]),
        ),
      ],
    };
  },
  component: About,
});

const principles = [
  {
    icon: BadgeCheck,
    title: "Checks you can see",
    body: "Each check we make on a firm appears on its profile with the date we made it. A firm still being checked is marked vetting in progress, and cannot quote until its ID and insurance checks are complete.",
    link: { to: "/verification", label: "How we check firms" },
  },
  {
    icon: Scale,
    title: "Matching that isn't for sale",
    body: "Firms are matched to your job by trade, location, completed checks, availability and reviews. A firm cannot pay to be matched ahead of another.",
    link: { to: "/how-it-works", label: "How it works" },
  },
  {
    icon: Star,
    title: "Reviews from real jobs",
    body: "A review can only be left by a customer whose job went through TradesmanFinder. We read each one before it is published, and the firm can reply.",
    link: { to: "/verification", label: "Our review rules" },
  },
  {
    icon: MessageSquareWarning,
    title: "A plain route if something goes wrong",
    body: "We say exactly what we will do when you report a problem, how long each step takes, and what we cannot do.",
    link: { to: "/complaints", label: "If something goes wrong" },
  },
] as const;

function About() {
  return (
    <>
      <Section>
        <SectionHead
          eyebrow="About"
          title="Find local trades. See what's been checked — and when."
          sub="TradesmanFinder introduces UK homeowners to local tradespeople and shows the evidence behind each firm, so you can choose on facts."
        />

        <div className="mt-10 max-w-3xl space-y-5 leading-relaxed text-muted-foreground">
          <p>
            Hiring a tradesperson usually means taking someone's word for it. We built
            TradesmanFinder to replace that with things you can check: who the firm is, whether its
            insurance is in date, which registrations it holds, and what past customers of the site
            said about it.
          </p>
          <p>
            We are new, and we are opening area by area. We would sooner show a short list of firms
            with visible checks than a long list we cannot stand behind.
          </p>
        </div>

        <div className="mt-12 grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2">
          {principles.map((item) => (
            <div key={item.title} className="bg-card p-8">
              <item.icon className="h-5 w-5 text-primary" aria-hidden="true" />
              <h2 className="mt-4 text-lg">{item.title}</h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{item.body}</p>
              <Link
                to={item.link.to}
                className="mt-4 inline-block text-sm font-medium text-primary underline underline-offset-4"
              >
                {item.link.label}
              </Link>
            </div>
          ))}
        </div>
      </Section>

      <Section className="border-t border-border bg-surface">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            <h2 className="text-2xl">What we are not</h2>
            <p className="mt-4 leading-relaxed text-muted-foreground">
              We introduce homeowners and firms. We don't carry out the work, and the contract for a
              job is between you and the firm you hire. Our checks reduce risk; they are not a
              guarantee of any firm's work.
            </p>
          </div>
          <div>
            <h2 className="text-2xl">Who runs it</h2>
            <p className="mt-4 leading-relaxed text-muted-foreground">
              TradesmanFinder is run by Local Services Pro Ltd, registered in England and Wales,
              company number 12126782.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                to="/contact"
                className="inline-flex rounded-sm bg-primary px-6 py-3 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110"
              >
                Contact us
              </Link>
              <Link
                to="/faq"
                className="inline-flex rounded-sm border border-border-strong px-6 py-3 font-display text-sm font-semibold hover:border-primary hover:text-primary"
              >
                Questions and answers
              </Link>
            </div>
          </div>
        </div>
      </Section>
    </>
  );
}
