import { createFileRoute, Link } from "@tanstack/react-router";
import { Section, SectionHead } from "@/components/layout-bits";
import { breadcrumbSchema, ldScript } from "@/lib/structured-data";

const SITE = "https://tradesmanfinder.org";

type FaqLink =
  "/verification" | "/costs" | "/complaints" | "/areas" | "/for-tradesmen" | "/claim" | "/join";
type Faq = { q: string; a: string; link?: { to: FaqLink; label: string } };

const homeowners: Faq[] = [
  {
    q: "Is TradesmanFinder free for homeowners?",
    a: "Yes. Posting a job, comparing firms and reading reviews are free, and you're never obliged to hire anyone you're matched with.",
  },
  {
    q: "How many firms will I hear from?",
    a: "Up to three matched firms per job, and any local firm in your trade can say it's interested. You choose which, if any, to contact, and you can invite up to three to send a written quote.",
  },
  {
    q: "Who sees my contact details?",
    a: "Only the firms you choose. You stay anonymous until you decide to share your details with a firm.",
  },
  {
    q: "How do you check firms?",
    a: "Before a firm can quote we check its identity and company record, its public liability insurance and expiry date, and any registration its trade needs. Each check appears on the firm's profile with the date we made it. A firm still being checked is marked vetting in progress.",
    link: { to: "/verification", label: "How we check firms, in full" },
  },
  {
    q: "Can a firm pay to be listed or featured?",
    a: "No. Firms can be listed while their checks are underway and are clearly tagged vetting in progress. ID and insurance checks must be completed before they can quote.",
  },
  {
    q: "Where do the reviews come from?",
    a: "Only from customers whose job went through TradesmanFinder. Every review is read before it is published, and the firm can post one reply.",
    link: { to: "/verification", label: "Our review rules" },
  },
  {
    q: "Can I add photos to my job?",
    a: "Yes, up to four when you post. They are private: they are shown to firms who can see your job and are never published.",
  },
  {
    q: "How much should my job cost?",
    a: "Our cost guides give typical UK price ranges drawn from published price guides, with the sources named. They are estimates to help you judge a quote, not prices we set.",
    link: { to: "/costs", label: "See the cost guides" },
  },
  {
    q: "What if something goes wrong with a job?",
    a: "Tell us from your job page. We set out what we will do, how long it takes and what we cannot do. The contract for the work is between you and the firm; we are not a party to it.",
    link: { to: "/complaints", label: "If something goes wrong" },
  },
  {
    q: "Do you cover my area?",
    a: "We're opening area by area. If we're not in yours yet, you can join the waiting list and we'll email you when we are.",
    link: { to: "/areas", label: "Areas we cover" },
  },
];

const trades: Faq[] = [
  {
    q: "What does it cost to join?",
    a: "It's free while we onboard trades, with no card needed. The monthly prices that apply once charging starts are published on the trades page.",
    link: { to: "/for-tradesmen", label: "For trades" },
  },
  {
    q: "What do I need before I can quote?",
    a: "Your ID and public liability insurance checks must be complete, and your insurance must be in date. Where your trade needs a registration, we check that too.",
  },
  {
    q: "My firm is already listed. How do I take it over?",
    a: "Claim the listing and we'll check you are the firm before handing it over.",
    link: { to: "/claim", label: "Claim a listing" },
  },
  {
    q: "How do I get listed?",
    a: "Apply online. Our compliance and onboarding team aims to reply to every application within 2 working days.",
    link: { to: "/join", label: "Apply to join" },
  },
];

export const Route = createFileRoute("/faq")({
  head: () => {
    const title = "Questions and answers | TradesmanFinder";
    const description =
      "Answers for homeowners and trades: what TradesmanFinder costs, how firms are checked, where reviews come from, and what happens if something goes wrong.";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:url", content: `${SITE}/faq` },
        { name: "twitter:card", content: "summary" },
      ],
      links: [{ rel: "canonical", href: `${SITE}/faq` }],
      scripts: [
        ldScript(
          breadcrumbSchema([
            { name: "Home", path: "/" },
            { name: "Questions and answers", path: "/faq" },
          ]),
        ),
        ldScript({
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: [...homeowners, ...trades].map((item) => ({
            "@type": "Question",
            name: item.q,
            acceptedAnswer: { "@type": "Answer", text: item.a },
          })),
        }),
      ],
    };
  },
  component: FaqPage,
});

function FaqList({ items }: { items: Faq[] }) {
  return (
    <dl className="mt-8 grid gap-px overflow-hidden rounded-md border border-border bg-border">
      {items.map((item) => (
        <div key={item.q} className="bg-card p-6 sm:p-8">
          <dt className="font-display text-lg">{item.q}</dt>
          <dd className="mt-3 max-w-3xl leading-relaxed text-muted-foreground">
            {item.a}
            {item.link && (
              <>
                {" "}
                <Link
                  to={item.link.to}
                  className="whitespace-nowrap font-medium text-primary underline underline-offset-4"
                >
                  {item.link.label}
                </Link>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FaqPage() {
  return (
    <>
      <Section>
        <SectionHead
          eyebrow="Questions and answers"
          title="For homeowners."
          sub="What it costs, who sees your details, how firms are checked and where reviews come from."
        />
        <FaqList items={homeowners} />
      </Section>

      <Section className="border-t border-border bg-surface" id="trades">
        <SectionHead
          eyebrow="Questions and answers"
          title="For trades."
          sub="Joining, checks and taking over a listing."
        />
        <FaqList items={trades} />
        <p className="mt-8 text-muted-foreground">
          Can't find your answer?{" "}
          <Link to="/contact" className="font-medium text-primary underline underline-offset-4">
            Send us a message
          </Link>
          .
        </p>
      </Section>
    </>
  );
}
