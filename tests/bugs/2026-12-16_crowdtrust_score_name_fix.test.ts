import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { aboutPage } from "../../src/web/views/pages.js";
import { layout } from "../../src/web/views/layout.js";

// The public name of the number is "CrowdTrust Score". "Trust ID" is the account it belongs to.
describe("the score is called CrowdTrust Score on the site", () => {
  it("about page and footer use the name", () => {
    expect(aboutPage()).toContain("About the CrowdTrust Score");
    expect(aboutPage()).not.toContain("no sign-in yet");
    expect(layout({ title: "x", body: "" })).toContain("The CrowdTrust Score is a rating, not money");
  });

  it("no page text uses the old names for the number", () => {
    const src = readFileSync("src/web/views/pages.ts", "utf8") + readFileSync("src/web/views/layout.ts", "utf8");
    for (const old of ["basic score)", "your credibility", "Your credibility", "<th>Score</th>", "your Trust ID starts"]) {
      expect(src).not.toContain(old);
    }
  });
});
