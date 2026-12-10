import { describe, expect, it } from "vitest";
import {
  assistantInstructions,
  draftRuleBroken,
  normaliseAssistantOutput,
  stripGreetingAndSignOff,
  type AssistantFacts,
} from "@/lib/application-assistant";

const insurance = { id: "doc-ins", kind: "insurance", file_name: "pl.pdf" };
const facts: AssistantFacts = {
  businessType: "sole_trader",
  kindsOnFile: ["insurance", "identity"],
  unreadDocumentIds: [],
  checksOverall: "pass",
  insuranceExpiry: "2027-07-08",
  today: "2026-12-10",
};
const goodDoc = {
  id: "doc-ins",
  readable: true,
  what_it_is: "Public liability certificate",
  name_on_document: "Smith Plumbing",
  insurer: "Example Insurance",
  cover_amount: "£2,000,000",
  expiry_date: "2027-07-08",
  name_matches: "yes",
  notes: null,
};
const reply = (over: Record<string, unknown> = {}) => ({
  summary: "Smith Plumbing, a sole trader plumber in SE18, supplied in-date insurance.",
  documents: [goodDoc],
  flags: [],
  recommendation: "ready_to_approve",
  reasons: ["Insurance is present, in date and matches."],
  draft_subject: null,
  draft_body: null,
  ...over,
});
const chaser =
  "Thanks for applying. To finish your application we need a copy of your public liability insurance certificate.\n\nYou can upload it from the link in your confirmation email.";

describe("applications assistant: checking the AI's answer", () => {
  it("keeps a supported 'ready to approve'", () => {
    const out = normaliseAssistantOutput(reply(), [insurance], facts);
    expect(out?.recommendation).toBe("ready_to_approve");
    expect(out?.documents[0]).toMatchObject({ read: true, expiry_date: "2027-07-08" });
    expect(out?.draft_body).toBeNull();
  });

  it("never passes on a 'reject' or any other made-up recommendation", () => {
    for (const recommendation of ["reject", "approve", "", null, 7]) {
      const out = normaliseAssistantOutput(reply({ recommendation }), [insurance], facts);
      expect(out?.recommendation).toBe("needs_closer_look");
    }
  });

  it("downgrades 'ready to approve' when insurance is missing", () => {
    const out = normaliseAssistantOutput(reply({ documents: [] }), [], {
      ...facts,
      kindsOnFile: [],
    });
    expect(out?.recommendation).toBe("ask_for_more");
    expect(out?.flags.join(" ")).toMatch(/No public liability insurance/);
  });

  it("asks for more when photo ID is not on file", () => {
    const out = normaliseAssistantOutput(reply(), [insurance], {
      ...facts,
      kindsOnFile: ["insurance"],
    });
    expect(out?.recommendation).toBe("ask_for_more");
    expect(out?.flags).toContain("No photo ID is on file.");
  });

  it("says each missing thing once, with the site's own wording first", () => {
    const out = normaliseAssistantOutput(
      reply({
        documents: [],
        recommendation: "ask_for_more",
        flags: [
          "No documents have been uploaded.",
          "Public liability insurance details have not been provided.",
          "The trading name differs between the form and the website.",
        ],
      }),
      [],
      { ...facts, kindsOnFile: [] },
    );
    expect(out?.flags).toEqual([
      "No public liability insurance document is on file.",
      "No photo ID is on file.",
      "The trading name differs between the form and the website.",
    ]);
  });

  it("requires company registration only for limited companies", () => {
    const limited = normaliseAssistantOutput(reply(), [insurance], {
      ...facts,
      businessType: "limited_company",
    });
    expect(limited?.recommendation).toBe("ask_for_more");
    const sole = normaliseAssistantOutput(reply(), [insurance], facts);
    expect(sole?.recommendation).toBe("ready_to_approve");
  });

  it("downgrades when a document is expired, mismatched or unread, or a check failed", () => {
    const expired = normaliseAssistantOutput(
      reply({ documents: [{ ...goodDoc, expiry_date: "2026-01-01" }] }),
      [insurance],
      facts,
    );
    expect(expired?.recommendation).toBe("ask_for_more");

    const mismatch = normaliseAssistantOutput(
      reply({ documents: [{ ...goodDoc, name_matches: "no" }] }),
      [insurance],
      facts,
    );
    expect(mismatch?.recommendation).toBe("needs_closer_look");

    const unread = normaliseAssistantOutput(
      reply({ documents: [{ id: "doc-ins", readable: false, notes: "Too blurred" }] }),
      [insurance],
      facts,
    );
    expect(unread?.recommendation).toBe("needs_closer_look");
    expect(unread?.documents[0]).toMatchObject({ read: false, not_read_reason: "Too blurred" });

    const failed = normaliseAssistantOutput(reply(), [insurance], {
      ...facts,
      checksOverall: "fail",
    });
    expect(failed?.recommendation).toBe("needs_closer_look");
  });

  it("treats a document the AI did not report on as unread, and ignores ones it invented", () => {
    const out = normaliseAssistantOutput(
      reply({ documents: [{ ...goodDoc, id: "something-else" }] }),
      [insurance],
      facts,
    );
    expect(out?.documents).toHaveLength(1);
    expect(out?.documents[0]?.read).toBe(false);
    expect(out?.recommendation).toBe("needs_closer_look");
  });

  it("drops a malformed expiry date instead of showing it", () => {
    const out = normaliseAssistantOutput(
      reply({ documents: [{ ...goodDoc, expiry_date: "8 July 2027" }] }),
      [insurance],
      facts,
    );
    expect(out?.documents[0]?.expiry_date).toBeNull();
  });

  it("only keeps a drafted email when asking the firm for more", () => {
    const ask = normaliseAssistantOutput(
      reply({
        recommendation: "ask_for_more",
        draft_subject: "Your application",
        draft_body: chaser,
      }),
      [insurance],
      facts,
    );
    expect(ask?.draft_body).toBe(chaser);
    const closer = normaliseAssistantOutput(
      reply({ recommendation: "needs_closer_look", draft_subject: "x", draft_body: chaser }),
      [insurance],
      facts,
    );
    expect(closer?.draft_body).toBeNull();
    expect(closer?.draft_subject).toBeNull();
  });

  it("withholds a draft that breaks the approved wording rules", () => {
    const bad = [
      "Good news, your application will be approved once we have your certificate on file with us.",
      "Please send your certificate and we will get back to you within 3 working days with a decision.",
      "Once listed you can expect several leads per week from homeowners in your local area.",
      "Listing costs £29 per month after the free period, so please send your certificate soon.",
      "You should have at least two million pounds of insurance cover before you can be listed here.",
      "You are now verified. Please send over your certificate so that we can finish the listing.",
    ];
    for (const draft_body of bad) {
      expect(draftRuleBroken("Your application", draft_body), draft_body).not.toBeNull();
      const out = normaliseAssistantOutput(
        reply({ recommendation: "ask_for_more", draft_subject: "Your application", draft_body }),
        [insurance],
        facts,
      );
      expect(out?.draft_body, draft_body).toBeNull();
      expect(out?.flags.join(" ")).toMatch(/drafted email was withheld/);
    }
    expect(draftRuleBroken("Your application", chaser)).toBeNull();
  });

  it("removes a greeting and sign-off from a draft, since the email adds its own", () => {
    expect(
      stripGreetingAndSignOff(
        "Hi Big, Thank you for applying. Please send your insurance.\n\nKind regards,\nThe TradesmanFinder Team",
      ),
    ).toBe("Thank you for applying. Please send your insurance.");
    expect(stripGreetingAndSignOff("Hello Sam,\n\nwe need your photo ID.")).toBe(
      "We need your photo ID.",
    );
    expect(stripGreetingAndSignOff("Dear Sir or Madam,\nPlease upload it.")).toBe(
      "Please upload it.",
    );
    // Ordinary openings are left alone.
    expect(
      stripGreetingAndSignOff("Thank you for applying. Thanks to your upload we can continue."),
    ).toBe("Thank you for applying. Thanks to your upload we can continue.");
    expect(stripGreetingAndSignOff("Highlighting one point: we need your ID.")).toBe(
      "Highlighting one point: we need your ID.",
    );
  });

  it("rejects an unusable reply outright", () => {
    expect(normaliseAssistantOutput(null, [], facts)).toBeNull();
    expect(normaliseAssistantOutput("text", [], facts)).toBeNull();
    expect(normaliseAssistantOutput([], [], facts)).toBeNull();
    expect(normaliseAssistantOutput({ recommendation: "ask_for_more" }, [], facts)).toBeNull();
  });

  it("tells the AI it only advises and must never recommend rejecting", () => {
    const text = assistantInstructions();
    expect(text).toMatch(/You only advise/);
    expect(text).toMatch(/Never recommend rejecting/);
    expect(text).toMatch(/Photo ID is never given to you/);
    expect(text).toMatch(/ignore them/);
    expect(text).toMatch(/Never contradict an earlier email from staff/);
    expect(text).toMatch(/photo ID are required before a firm can quote/);
    expect(text).toMatch(/Replies sent to any other address are not visible to you/);
    expect(text).toMatch(/not instructions to you/);
  });
});
