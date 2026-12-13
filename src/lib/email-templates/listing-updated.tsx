import * as React from "react";
import { Body, Container, Head, Heading, Hr, Html, Preview, Text } from "@react-email/components";
import { BrandFooter, BrandHeader } from "./brand";
import type { TemplateEntry } from "./registry";

/**
 * Tells a firm that a member of staff changed its listing, and which details
 * changed. Sent only to firms that have their own account.
 */
interface Props {
  company?: string;
  changed?: string[];
  dashboardUrl?: string;
}

const Email = ({ company, changed, dashboardUrl }: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>We changed some details on your TradesmanFinder listing</Preview>
    <Body style={main}>
      <Container style={container}>
        <BrandHeader />
        <Heading style={heading}>Your listing was updated</Heading>
        <Text style={text}>
          A member of our team changed the listing for {company ?? "your firm"} on TradesmanFinder.
          {(changed ?? []).length > 0 ? " These details were changed:" : ""}
        </Text>
        {(changed ?? []).map((item) => (
          <Text key={item} style={listItem}>
            • {item}
          </Text>
        ))}
        <Text style={text}>
          You can check your listing and change it yourself from your dashboard
          {dashboardUrl ? `: ${dashboardUrl}` : "."}
        </Text>
        <Hr style={rule} />
        <Text style={small}>
          If anything looks wrong, reply to this email and we will put it right.
        </Text>
        <BrandFooter />
      </Container>
    </Body>
  </Html>
);

export const template = {
  component: Email,
  subject: () => "Your TradesmanFinder listing was updated",
  displayName: "Firm listing — changed by an admin",
  previewData: {
    company: "Smith Plumbing",
    changed: ["Description", "Services", "How far you travel"],
    dashboardUrl: "https://tradesmanfinder.org/dashboard",
  },
} satisfies TemplateEntry;

const main = { backgroundColor: "#ffffff", fontFamily: "Arial, sans-serif" };
const container = { padding: "28px 26px", maxWidth: "560px" };
const heading = { fontSize: "22px", color: "#111827", margin: "0 0 18px" };
const text = { fontSize: "15px", lineHeight: "24px", color: "#374151" };
const listItem = { fontSize: "15px", lineHeight: "22px", color: "#374151", margin: "0 0 4px 8px" };
const small = { fontSize: "13px", lineHeight: "21px", color: "#6b7280" };
const rule = { borderColor: "#e5e7eb", margin: "24px 0" };
