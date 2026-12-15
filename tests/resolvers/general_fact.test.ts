import { describe, expect, it } from "vitest";

import { createEvidenceQuoteResolver } from "../../src/resolvers/generalFact.js";
import type { ClaimForResolve, Resolution } from "../../src/core/types.js";

const DEADLINE = "2026-12-15T12:00:00Z";
const BEFORE = new Date("2026-12-15T11:00:00Z");
const AFTER = new Date("2026-12-15T12:05:00Z");

const URL_A = "https://example.com/a";
const URL_B = "https://example.com/b";

function rule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    statement: "The example page says the exact words.",
    evidence: [{ url: URL_A, must_contain: ["the exact words"] }],
    deadline: DEADLINE,
    ...overrides,
  };
}

function claim(ruleValue: unknown): ClaimForResolve {
  return {
    id: "claim-1",
    kind: "general_fact",
    rule: ruleValue,
    opensAt: "2026-12-15T10:00:00Z",
    closesAt: DEADLINE,
    endAt: DEADLINE,
  };
}

type Page = { status?: number; body?: string; throws?: boolean };

/** A fetch stand in that answers from a table of urls and never uses the network. */
function fakeFetch(pages: Record<string, Page>): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const page = pages[url];
    if (page === undefined || page.throws === true) throw new TypeError("network down");
    return new Response(page.body ?? "", { status: page.status ?? 200 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function finalOf(resolution: Resolution): Extract<Resolution, { status: "final" }> {
  if (resolution.status !== "final") throw new Error("expected a final resolution");
  return resolution;
}

describe("evidence-quote general fact resolver", () => {
  it("stays pending before the deadline and does not fetch", async () => {
    const { fetchImpl, calls } = fakeFetch({ [URL_A]: { body: "the exact words" } });
    const resolver = createEvidenceQuoteResolver({ fetchImpl });

    const resolution = await resolver.resolve(claim(rule()), BEFORE);

    expect(resolution).toEqual({ status: "pending" });
    expect(calls).toEqual([]);
  });

  it("is right when every string is present in every evidence page", async () => {
    const { fetchImpl } = fakeFetch({
      [URL_A]: { body: "<p>the exact words</p>" },
      [URL_B]: { body: "<div>the exact words</div>" },
    });
    const resolver = createEvidenceQuoteResolver({ fetchImpl });
    const ruleValue = rule({
      evidence: [
        { url: URL_A, must_contain: ["the exact words"] },
        { url: URL_B, must_contain: ["the exact words"] },
      ],
    });

    const resolution = finalOf(await resolver.resolve(claim(ruleValue), AFTER));

    expect(resolution.outcome).toBe("right");
    expect(resolution.decidedAt).toBe("2026-12-15T12:05:00Z");
    expect(resolution.decisiveAt).toBe(DEADLINE);
    const evidence = resolution.evidence as {
      items: Array<{ url: string; status: number; missing: string[]; text_sha256: string }>;
      strings_required: string[];
    };
    expect(evidence.items).toHaveLength(2);
    expect(evidence.items.every((item) => item.missing.length === 0)).toBe(true);
    expect(evidence.items.every((item) => item.text_sha256.length === 64)).toBe(true);
    expect(evidence.strings_required).toEqual(["the exact words"]);
  });

  it("is wrong when one required string is missing", async () => {
    const { fetchImpl } = fakeFetch({ [URL_A]: { body: "the exact words are gone" } });
    const resolver = createEvidenceQuoteResolver({ fetchImpl });
    const ruleValue = rule({
      evidence: [{ url: URL_A, must_contain: ["the exact words", "and this phrase"] }],
    });

    const resolution = finalOf(await resolver.resolve(claim(ruleValue), AFTER));

    expect(resolution.outcome).toBe("wrong");
    const evidence = resolution.evidence as { items: Array<{ missing: string[] }> };
    expect(evidence.items[0]?.missing).toEqual(["and this phrase"]);
  });

  it("is case sensitive and matches across whitespace", async () => {
    const { fetchImpl } = fakeFetch({ [URL_A]: { body: "<p>The\n   Exact Words</p>" } });
    const resolver = createEvidenceQuoteResolver({ fetchImpl });

    const resolution = finalOf(await resolver.resolve(claim(rule()), AFTER));

    expect(resolution.outcome).toBe("wrong");
  });

  it("voids, naming the url, when a page returns 404", async () => {
    const { fetchImpl } = fakeFetch({
      [URL_A]: { body: "the exact words" },
      [URL_B]: { status: 404, body: "not found" },
    });
    const resolver = createEvidenceQuoteResolver({ fetchImpl });
    const ruleValue = rule({
      evidence: [
        { url: URL_A, must_contain: ["the exact words"] },
        { url: URL_B, must_contain: ["the exact words"] },
      ],
    });

    const resolution = finalOf(await resolver.resolve(claim(ruleValue), AFTER));

    expect(resolution.outcome).toBe("void");
    expect(resolution.reason).toContain(URL_B);
    expect(resolution.reason).toContain("404");
  });

  it("voids, naming the url, when a page cannot be reached", async () => {
    const { fetchImpl } = fakeFetch({ [URL_A]: { throws: true } });
    const resolver = createEvidenceQuoteResolver({ fetchImpl });

    const resolution = finalOf(await resolver.resolve(claim(rule()), AFTER));

    expect(resolution.outcome).toBe("void");
    expect(resolution.reason).toContain(URL_A);
  });

  it("rejects a bad rule with validateRule", () => {
    const resolver = createEvidenceQuoteResolver({ fetchImpl: fakeFetch({}).fetchImpl });

    expect(() => resolver.validateRule(rule({ evidence: [] }))).toThrow();
    expect(() => resolver.validateRule(rule({ evidence: [{ url: "http://example.com", must_contain: ["x"] }] }))).toThrow();
    expect(() => resolver.validateRule(rule({ deadline: "not a date" }))).toThrow();
    expect(() => resolver.validateRule(rule({ statement: "" }))).toThrow();
    expect(() => resolver.validateRule(rule())).not.toThrow();
  });

  it("describes the rule in one plain English sentence", () => {
    const resolver = createEvidenceQuoteResolver({ fetchImpl: fakeFetch({}).fetchImpl });
    const ruleValue = rule({
      evidence: [{ url: URL_A, must_contain: ["the exact words", "a second phrase"] }],
    });

    expect(resolver.describe(ruleValue)).toBe(
      'This claim is right only if https://example.com/a still contains "the exact words" and "a second phrase" when the deadline passes.',
    );
  });
});
