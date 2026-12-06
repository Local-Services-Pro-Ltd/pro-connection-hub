import * as React from "react";
import { Body, Container, Head, Heading, Hr, Html, Preview, Text } from "@react-email/components";
import { BrandFooter, BrandHeader } from "./brand";
import type { TemplateEntry } from "./registry";

/**
 * A message written by an admin to a firm that applied to join. The admin
 * types the subject and the message on the applications page; nothing here is
 * automatic wording apart from the greeting and the footer.
 */
interface Props {
  subject?: string;
  contactName?: string;
  message?: string;
  reference?: string;
}

const Email = ({ subject, contactName, message, reference }: Props) => {
  const paragraphs = (message ?? "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>{subject ?? "A message from TradesmanFinder"}</Preview>
      <Body style={main}>
        <Container style={container}>
          <BrandHeader />
          <Heading style={heading}>{subject ?? "A message from TradesmanFinder"}</Heading>
          {contactName ? <Text style={text}>Hello {contactName},</Text> : null}
          {paragraphs.map((paragraph, index) => (
            <Text key={index} style={{ ...text, whiteSpace: "pre-line" }}>
              {paragraph}
            </Text>
          ))}
          <Hr style={rule} />
          <Text style={small}>
            This message is about your application to join TradesmanFinder
            {reference ? ` (reference ${reference})` : ""}. To answer, reply to this email or write
            to hello@tradesmanfinder.org.
          </Text>
          <BrandFooter />
        </Container>
      </Body>
    </Html>
  );
};

export const template = {
  component: Email,
  subject: (data: Record<string, unknown>) =>
    (data["subject"] as string) || "A message from TradesmanFinder",
  displayName: "Firm application — message from an admin",
  previewData: {
    subject: "TradesmanFinder certification (TFC-12345678)",
    contactName: "Sam",
    message:
      "Thanks for applying. To finish your application we need a copy of your public liability insurance certificate.\n\nYou can upload it from the link in your confirmation email.",
    reference: "TFC-12345678",
  },
} satisfies TemplateEntry;

const main = { backgroundColor: "#ffffff", fontFamily: "Arial, sans-serif" };
const container = { padding: "28px 26px", maxWidth: "560px" };
const heading = { fontSize: "22px", color: "#111827", margin: "0 0 18px" };
const text = { fontSize: "15px", lineHeight: "24px", color: "#374151" };
const small = { fontSize: "13px", lineHeight: "21px", color: "#6b7280" };
const rule = { borderColor: "#e5e7eb", margin: "24px 0" };
