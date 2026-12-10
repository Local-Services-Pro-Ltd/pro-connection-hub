import { createHmac } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/integrations/supabase/types";
import { storeReceivedEmail } from "@/lib/application-inbound.server";
import {
  bareAddress,
  htmlToText,
  inboundEnabled,
  referenceFromRecipients,
  replyAddressFor,
  replyBody,
  verifyWebhookSignature,
} from "@/lib/application-inbound";

const secretBytes = Buffer.from("a-test-signing-secret-of-some-length");
const secret = `whsec_${secretBytes.toString("base64")}`;
const sign = (id: string, timestamp: string, payload: string) =>
  `v1,${createHmac("sha256", secretBytes).update(`${id}.${timestamp}.${payload}`).digest("base64")}`;

describe("replies to application emails", () => {
  it("builds a reply address that names the application, and reads it back", () => {
    expect(replyAddressFor("TFC-5DD2786C")).toBe(
      "applications+TFC-5DD2786C@reply.tradesmanfinder.org",
    );
    expect(replyAddressFor(null)).toBe("applications@reply.tradesmanfinder.org");
    expect(replyAddressFor("TFC-1 <x>@evil")).toBe(
      "applications+TFC-1xevil@reply.tradesmanfinder.org",
    );
    expect(
      referenceFromRecipients([
        "TradesmanFinder <Applications+tfc-5dd2786c@Reply.TradesmanFinder.org>",
      ]),
    ).toBe("TFC-5DD2786C");
    expect(referenceFromRecipients(["applications@reply.tradesmanfinder.org"])).toBeNull();
    expect(referenceFromRecipients(["applications+TFC-1234@elsewhere.org"])).toBeNull();
    expect(bareAddress("Sam Smith <Sam@Example.com>")).toBe("sam@example.com");
  });

  it("accepts a correctly signed webhook call", () => {
    const payload = JSON.stringify({ type: "email.received", data: { email_id: "abc" } });
    const now = 1_797_000_000_000;
    const timestamp = String(now / 1000);
    expect(
      verifyWebhookSignature({
        payload,
        id: "msg_1",
        timestamp,
        signature: sign("msg_1", timestamp, payload),
        secret,
        now,
      }),
    ).toBe(true);
    // Several signatures in one header: any valid one is enough.
    expect(
      verifyWebhookSignature({
        payload,
        id: "msg_1",
        timestamp,
        signature: `v1,AAAA ${sign("msg_1", timestamp, payload)}`,
        secret,
        now,
      }),
    ).toBe(true);
  });

  it("refuses forged, altered, stale or unsigned calls", () => {
    const payload = JSON.stringify({ type: "email.received", data: { email_id: "abc" } });
    const now = 1_797_000_000_000;
    const timestamp = String(now / 1000);
    const good = sign("msg_1", timestamp, payload);
    const base = { payload, id: "msg_1", timestamp, signature: good, secret, now };
    expect(verifyWebhookSignature({ ...base, payload: payload.replace("abc", "xyz") })).toBe(false);
    expect(verifyWebhookSignature({ ...base, id: "msg_2" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: "v1,bm90LXRoZS1zaWduYXR1cmU=" })).toBe(
      false,
    );
    expect(verifyWebhookSignature({ ...base, signature: null })).toBe(false);
    expect(verifyWebhookSignature({ ...base, secret: undefined })).toBe(false);
    expect(verifyWebhookSignature({ ...base, secret: "whsec_d3Jvbmctc2VjcmV0" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, now: now + 6 * 60 * 1000 })).toBe(false);
    expect(verifyWebhookSignature({ ...base, timestamp: "not-a-number" })).toBe(false);
  });

  it("is switched off until both secrets are present", () => {
    expect(inboundEnabled({})).toBe(false);
    expect(inboundEnabled({ RESEND_WEBHOOK_SECRET: "whsec_x" })).toBe(false);
    expect(inboundEnabled({ RESEND_API_KEY: "re_x" })).toBe(false);
    expect(inboundEnabled({ RESEND_WEBHOOK_SECRET: "whsec_x", RESEND_API_KEY: "re_x" })).toBe(true);
    expect(
      inboundEnabled({ RESEND_WEBHOOK_SECRET: "whsec_x", RESEND_INBOUND_API_KEY: "re_y" }),
    ).toBe(true);
  });

  it("keeps the firm's own words and drops the quoted copy of our email", () => {
    const reply = [
      "Hi, I uploaded the insurance certificate this morning.",
      "",
      "Is photo ID really needed?",
      "",
      "On Thu, 10 Dec 2026 at 01:11, TradesmanFinder <no-reply@tradesmanfinder.org> wrote:",
      "> Thank you for applying to join TradesmanFinder.",
      "> Please provide a copy of your certificate.",
    ].join("\r\n");
    expect(replyBody(reply)).toBe(
      "Hi, I uploaded the insurance certificate this morning.\n\nIs photo ID really needed?",
    );
    // Nothing but a quote: keep everything rather than show an empty reply.
    expect(replyBody("> quoted only")).toBe("> quoted only");
    expect(
      htmlToText("<p>Hello<br>there</p><style>p{}</style><div>Sam &amp; Co</div>").trim(),
    ).toBe("Hello\nthere\nSam & Co");
  });
});

/** A pretend database: one application, and a record of what gets inserted. */
function fakeClient(options: { existing?: boolean } = {}) {
  const inserted: Record<string, Array<Record<string, unknown>>> = {};
  const application = {
    id: "app-1",
    email: "sam@example.com",
    company: "Smith Plumbing",
    reference: "TFC-12345678",
    status: "changes_requested",
  };
  const from = (table: string) => {
    const filters: Record<string, string> = {};
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "order", "limit"]) chain[method] = () => chain;
    for (const method of ["eq", "ilike"])
      chain[method] = (column: string, value: string) => {
        filters[column] = String(value).toLowerCase();
        return chain;
      };
    chain["maybeSingle"] = () => {
      if (table === "application_messages")
        return Promise.resolve({ data: options.existing ? { id: "m" } : null, error: null });
      if (table === "pro_applications") {
        const hit =
          filters["reference"] === application.reference.toLowerCase() ||
          filters["email"] === application.email;
        return Promise.resolve({ data: hit ? application : null, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    };
    chain["insert"] = (row: Record<string, unknown>) => {
      (inserted[table] ??= []).push(row);
      return Promise.resolve({ data: null, error: null });
    };
    return chain;
  };
  return { client: { from } as unknown as SupabaseClient<Database>, inserted };
}

const resendEmail = (body: Record<string, unknown>) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

describe("storing a received reply", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("files a reply against the application named in the reply address", async () => {
    vi.stubEnv("RESEND_INBOUND_API_KEY", "re_test");
    vi.stubEnv("ADMIN_ALERT_EMAILS", "");
    const fetchMock = resendEmail({
      from: "Sam Smith <sam@example.com>",
      to: ["applications+TFC-12345678@reply.tradesmanfinder.org"],
      subject: "Re: Your application",
      text: "I have uploaded it.\n\nOn Thu wrote:\n> earlier",
    });
    vi.stubGlobal("fetch", fetchMock);
    const { client, inserted } = fakeClient();
    const result = await storeReceivedEmail(client, { email_id: "em_1" });
    expect(result).toMatchObject({ stored: true, applicationId: "app-1" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails/receiving/em_1");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer re_test");
    expect(inserted["application_messages"]?.[0]).toMatchObject({
      application_id: "app-1",
      provider_email_id: "em_1",
      from_address: "sam@example.com",
      matched_by: "address",
      sender_matches: true,
    });
    expect(inserted["pro_application_audit"]?.[0]).toMatchObject({ action: "reply_received" });
  });

  it("flags a reply sent from a different address, and keeps one that matches nothing", async () => {
    vi.stubEnv("RESEND_INBOUND_API_KEY", "re_test");
    vi.stubGlobal(
      "fetch",
      resendEmail({
        from: "someone@else.com",
        to: ["applications+TFC-12345678@reply.tradesmanfinder.org"],
        subject: "Hi",
        text: "Hello",
      }),
    );
    const first = fakeClient();
    await storeReceivedEmail(first.client, { email_id: "em_2" });
    expect(first.inserted["application_messages"]?.[0]).toMatchObject({
      application_id: "app-1",
      sender_matches: false,
    });

    vi.stubGlobal(
      "fetch",
      resendEmail({
        from: "stranger@nowhere.com",
        to: ["applications@reply.tradesmanfinder.org"],
        subject: "Hi",
        text: "Hello",
      }),
    );
    const second = fakeClient();
    const result = await storeReceivedEmail(second.client, { email_id: "em_3" });
    expect(result).toMatchObject({ stored: true, applicationId: null });
    expect(second.inserted["application_messages"]?.[0]).toMatchObject({
      application_id: null,
      matched_by: null,
    });
    expect(second.inserted["pro_application_audit"]).toBeUndefined();
  });

  it("does nothing the second time the same email is delivered", async () => {
    vi.stubEnv("RESEND_INBOUND_API_KEY", "re_test");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { client, inserted } = fakeClient({ existing: true });
    expect(await storeReceivedEmail(client, { email_id: "em_1" })).toEqual({
      stored: false,
      duplicate: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inserted["application_messages"]).toBeUndefined();
  });
});
