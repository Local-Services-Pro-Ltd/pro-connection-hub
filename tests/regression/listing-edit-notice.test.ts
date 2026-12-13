import { describe, expect, it } from "vitest";
import { changedListingFields } from "@/lib/admin-firms.functions";

describe("telling a firm what an admin changed", () => {
  const before = {
    company: "Smith Plumbing",
    bio: "Old",
    services: ["Boilers", "Leaks"],
    postcode: null,
    travel_miles: null,
    contact_email: "a@example.test",
    rating: 4,
  };

  it("names only the details whose value changed", () => {
    expect(
      changedListingFields(before, {
        ...before,
        bio: "New",
        travel_miles: 15,
        services: ["Boilers", "Leaks"],
      }),
    ).toEqual(["Description", "How far you travel"]);
  });

  it("treats an empty value and a missing value as the same", () => {
    expect(changedListingFields(before, { ...before, postcode: undefined })).toEqual([]);
  });

  it("never reports fields that are not part of the editable listing", () => {
    expect(changedListingFields(before, { ...before, rating: 1 })).toEqual([]);
  });
});
