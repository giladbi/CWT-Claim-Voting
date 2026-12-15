/**
 * Source intake wiring: a recognised URL is read before the checker runs, and a
 * fact claim with evidence gets the evidence-quote resolver.
 *
 * These are integration tests over the HTTP API, with a stub fetcher, so no
 * network is touched.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness, candidateFor } from "../helpers/harness.js";
import { registerResolver } from "../../src/resolvers/resolver.js";
import { createEvidenceQuoteResolver } from "../../src/resolvers/generalFact.js";
import { clearSourceFetchers, registerSourceFetcher } from "../../src/sources/registry.js";
import { SourceFetchError, type FetchedSource, type SourceFetcher } from "../../src/sources/types.js";

const TWEET = "https://x.com/alice/status/1234567890";
const TWEET_TEXT = "Solana will close above 300 dollars before the new year, I am certain of it.";

function stubFetcher(overrides: Partial<FetchedSource> = {}): SourceFetcher {
  return {
    id: "stub-x",
    canHandle: (url) => url.startsWith("https://x.com/"),
    fetch: async (url) => ({
      kind: "x",
      url,
      externalId: "1234567890",
      authorHandle: "alice",
      postedAt: "2026-12-15T10:00:00Z",
      text: TWEET_TEXT,
      textOrigin: "post_text",
      fetchedAt: "2026-12-15T12:00:00Z",
      ...overrides,
    }),
  };
}

describe("source intake wiring", () => {
  beforeEach(() => clearSourceFetchers());
  afterEach(() => clearSourceFetchers());

  it("reads the source URL and gives the checker the real words", async () => {
    const h = await makeHarness();
    registerSourceFetcher(stubFetcher());
    let seen = "";
    h.checkerOutput((text) => {
      seen = text;
      return [candidateFor({ statement: "Solana above 300", quote: TWEET_TEXT })];
    });
    const trust = await h.makeTrust("bob");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "some summary the submitter typed", source_url: TWEET });

    expect(res.status).toBe(201);
    expect(seen).toBe(TWEET_TEXT);

    const rows = await h.db.all<Record<string, unknown>>("SELECT * FROM sources");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("x");
    expect(rows[0]!.external_id).toBe("1234567890");
    expect(rows[0]!.snapshot_text).toBe(TWEET_TEXT);
    expect(rows[0]!.author_handle).toBe("alice");
  });

  it("turns a fetch refusal into a clear 422 and creates no draft", async () => {
    const h = await makeHarness();
    registerSourceFetcher({
      id: "stub-fail",
      canHandle: () => true,
      fetch: async () => {
        throw new SourceFetchError("private", "That post is private, so it cannot be checked.", 422);
      },
    });
    const trust = await h.makeTrust("bob");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "whatever", source_url: TWEET });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("private");
    const drafts = (await h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM drafts"))!;
    expect(drafts.n).toBe(0);
  });

  it("falls back to the pasted text when no fetcher knows the URL", async () => {
    const h = await makeHarness();
    let seen = "";
    h.checkerOutput((text) => {
      seen = text;
      return [candidateFor({ statement: "Solana above 300", quote: "Solana above 300" })];
    });
    const trust = await h.makeTrust("bob");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "Solana above 300 by 14:00", source_url: "https://example.com/post" });

    expect(res.status).toBe(201);
    expect(seen).toBe("Solana above 300 by 14:00");
  });

  it("gives a fact claim with evidence the evidence-quote resolver", async () => {
    const h = await makeHarness();
    registerResolver(createEvidenceQuoteResolver({ fetchImpl: async () => new Response("<p>x</p>") }));
    h.checkerOutput(() => [
      candidateFor({
        kind: "general_fact",
        statement: "The team said the launch is in March",
        quote: "the launch is in March",
        assetQuery: null,
        direction: null,
        comparator: null,
        targetUsd: null,
        endAt: "2026-12-15T14:00:00Z",
      }),
    ]);
    const trust = await h.makeTrust("bob");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({
        mode: "third_party",
        text: "The team said the launch is in March, according to the post.",
        source_author: "alice",
        evidence_urls: ["https://example.com/announcement"],
      });

    expect(res.status).toBe(201);
    const view = res.body.candidates[0];
    expect(view.kind).toBe("general_fact");
    expect(view.ruleText).toContain("example.com");
    expect(view.ruleText).toContain("the launch is in March");
  });
});
