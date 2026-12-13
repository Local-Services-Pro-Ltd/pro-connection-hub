import { describe, expect, it } from "vitest";
import { quoteBlockers } from "@/lib/registers";

const today = "2026-12-13";
const insurance = { kind: "insurance", verified: true, expires_on: "2027-06-01" };
const identity = { kind: "identity", verified: true, expires_on: null };

describe("a firm can quote only after its ID and insurance checks", () => {
  it("allows a firm with verified photo ID and current insurance", () => {
    expect(quoteBlockers([insurance, identity], today)).toEqual([]);
  });

  it("blocks a firm whose ID has not been checked or was not accepted", () => {
    expect(quoteBlockers([insurance], today)).toEqual(["identity"]);
    expect(quoteBlockers([insurance, { ...identity, verified: false }], today)).toEqual([
      "identity",
    ]);
  });

  it("blocks a firm whose insurance is missing, unverified or expired", () => {
    expect(quoteBlockers([identity], today)).toEqual(["insurance"]);
    expect(quoteBlockers([identity, { ...insurance, expires_on: "2026-12-12" }], today)).toEqual([
      "insurance",
    ]);
  });

  it("blocks a firm with nothing on record", () => {
    expect(quoteBlockers([], today)).toEqual(["insurance", "identity"]);
  });
});
