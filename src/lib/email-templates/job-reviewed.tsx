import * as React from "react";
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Text,
} from "@react-email/components";
import { BrandFooter, BrandHeader } from "./brand";
import type { TemplateEntry } from "./registry";

/**
 * Tells a homeowner the result of the staff check on their job: either firms
 * can now see it, or it has not been listed and why.
 */
interface Props {
  contactName?: string;
  reference?: string;
  approved?: boolean;
  reason?: string;
  jobUrl?: string;
}

const Email = ({ contactName, reference, approved, reason, jobUrl }: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>
      {approved
        ? `Your job ${reference ?? ""} can now be seen by local firms`
        : `About your job ${reference ?? ""}`}
    </Preview>
    <Body style={main}>
      <Container style={container}>
        <BrandHeader />
        <Heading style={heading}>
          {approved ? "Your job is now listed" : "We have not listed your job"}
        </Heading>
        <Text style={text}>{contactName ? `Hello ${contactName},` : "Hello,"}</Text>
        {approved ? (
          <Text style={text}>
            A member of our team has checked your job (reference {reference}). Firms that cover your
            trade and area can now see it and say if they are interested.
          </Text>
        ) : (
          <>
            <Text style={text}>
              A member of our team has checked your job (reference {reference}) and it has not been
              listed, so firms cannot see it.
            </Text>
            {reason ? <Text style={text}>Reason: {reason}</Text> : null}
            <Text style={text}>
              If you think this is a mistake, reply to this email and we will look again.
            </Text>
          </>
        )}
        {jobUrl ? (
          <Button style={button} href={jobUrl}>
            See your job
          </Button>
        ) : null}
        <Hr style={rule} />
        <Text style={small}>
          Firms never see your name, email address or full postcode unless you choose to contact
          them.
        </Text>
        <BrandFooter />
      </Container>
    </Body>
  </Html>
);

export const template = {
  component: Email,
  subject: (data: Record<string, unknown>) =>
    data["approved"]
      ? `Your job ${(data["reference"] as string) ?? ""} is now listed`.trim()
      : `About your job ${(data["reference"] as string) ?? ""}`.trim(),
  displayName: "Job — result of the staff check",
  previewData: {
    contactName: "Sam",
    reference: "C7BC5A0E",
    approved: false,
    reason: "The description does not say what work is needed.",
    jobUrl: "https://tradesmanfinder.org/job-status?t=example",
  },
} satisfies TemplateEntry;

const main = { backgroundColor: "#ffffff", fontFamily: "Arial, sans-serif" };
const container = { padding: "28px 26px", maxWidth: "560px" };
const heading = { fontSize: "22px", color: "#111827", margin: "0 0 18px" };
const text = { fontSize: "15px", lineHeight: "24px", color: "#374151" };
const small = { fontSize: "13px", lineHeight: "21px", color: "#6b7280" };
const rule = { borderColor: "#e5e7eb", margin: "24px 0" };
const button = {
  backgroundColor: "#c2410c",
  color: "#ffffff",
  borderRadius: "6px",
  padding: "12px 20px",
  fontSize: "14px",
  fontWeight: 600,
  textDecoration: "none",
  display: "inline-block",
  margin: "18px 0",
};
