import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PROJECT_BOARD_VISIBLE } from "@/lib/project-board";

const read = (path: string) => readFileSync(path, "utf8");

describe("the Project board is hidden behind one switch", () => {
  it("is switched off", () => {
    expect(PROJECT_BOARD_VISIBLE).toBe(false);
  });

  it("gates every way in to the board on that switch", () => {
    for (const file of [
      "src/components/site-chrome.tsx",
      "src/routes/admin.index.tsx",
      "src/routes/sitemap[.]xml.ts",
      "src/routes/account.tsx",
      "src/routes/dashboard.tsx",
    ]) {
      expect(read(file), file).toContain("PROJECT_BOARD_VISIBLE");
    }
  });

  it("asks search engines not to list the board's pages while hidden", () => {
    for (const file of ["src/routes/projects.index.tsx", "src/routes/projects.$id.tsx"]) {
      expect(read(file), file).toContain(
        '...(PROJECT_BOARD_VISIBLE ? [] : [{ name: "robots", content: "noindex" }])',
      );
    }
  });

  it("keeps Post a job in the sitemap", () => {
    expect(read("src/routes/sitemap[.]xml.ts")).toContain('path: "/post-job"');
  });
});
