/**
 * YouTube transcripts through Apify (optional, paid), the free watch page
 * description, and the daily Apify counter. Every call goes to an injected
 * fetch, so no test touches the network.
 */

import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  apifyRunInput,
  createYouTubeFetcher,
  parseShortDescription,
  transcriptFromApifyItem,
} from "../../src/sources/youtube.js";
import { openDb } from "../../src/db/db.js";
import { readDailyCount, takeDailyUnit } from "../../src/guard/dailyCounter.js";

const VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const TITLE = "Quick update";
const LONG_TITLE = "How Solana settlement finality really works in practice";
const APIFY_TEXT = "bitcoin will be above one hundred thousand dollars by friday";
const CAPTION_TEXT = "solana settles in about four hundred milliseconds";
const DESCRIPTION = "In this video I explain why bitcoin goes up.\nLinks below.";
const TOKEN = "test-apify-token";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function watchPage(opts: { captions?: boolean; description?: string } = {}): string {
  const player: Record<string, unknown> = { captions: {} };
  if (opts.captions) {
    player.captions = {
      playerCaptionsTracklistRenderer: {
        captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=x&lang=en", languageCode: "en" }],
      },
    };
  }
  if (opts.description !== undefined) player.videoDetails = { videoId: VIDEO_ID, shortDescription: opts.description };
  return `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script></html>`;
}

interface Routes {
  title?: string;
  apify?: (init?: RequestInit) => Promise<Response> | Response;
  watch?: string | null;
}

function mockFetch(routes: Routes = {}) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://www.youtube.com/oembed")) {
      return jsonResponse({ title: routes.title ?? TITLE, author_name: "Example Channel" });
    }
    if (url.startsWith("https://api.apify.com/")) {
      if (!routes.apify) throw new Error("apify was not expected");
      return routes.apify(init);
    }
    if (url.startsWith("https://www.youtube.com/watch")) {
      if (routes.watch === null) return new Response("blocked", { status: 429 });
      return new Response(routes.watch ?? watchPage(), { status: 200 });
    }
    if (url.includes("/api/timedtext")) {
      return jsonResponse({ events: [{ segs: [{ utf8: CAPTION_TEXT }] }] });
    }
    if (url.startsWith("https://www.googleapis.com/youtube/v3/videos")) {
      return jsonResponse({
        items: [{ id: VIDEO_ID, snippet: { title: LONG_TITLE, description: "API description text here", channelTitle: "Chan" } }],
      });
    }
    throw new Error(`unexpected url in test: ${url}`);
  });
}

function budget(allowed: boolean[]) {
  let i = 0;
  return vi.fn(async () => allowed[Math.min(i++, allowed.length - 1)] ?? false);
}

describe("Apify transcript path", () => {
  it("uses Apify first, with the token in the header and not in the URL", async () => {
    const fetchImpl = mockFetch({
      apify: () => jsonResponse([{ videoId: VIDEO_ID, transcript_only_text: APIFY_TEXT }]),
      watch: watchPage({ captions: true, description: DESCRIPTION }),
    });
    const takeBudget = budget([true]);
    const fetcher = createYouTubeFetcher({ fetchImpl, apify: { token: TOKEN, takeBudget } });

    const source = await fetcher.fetch(CANONICAL);

    expect(takeBudget).toHaveBeenCalledTimes(1);
    expect(source.text).toBe(`${TITLE}\n\n${DESCRIPTION}\n\n${APIFY_TEXT}`);
    expect(source.notes?.[0]).toContain("through Apify");
    expect(source.notes?.join(" ")).toContain("What was read: title, description (YouTube watch page), transcript (Apify).");

    const apifyCall = fetchImpl.mock.calls.find((c) => String(c[0]).startsWith("https://api.apify.com/"))!;
    const url = String(apifyCall[0]);
    expect(url).toBe(
      "https://api.apify.com/v2/acts/L57jETyu9qT6J7bs5/run-sync-get-dataset-items?timeout=60&format=json&clean=true",
    );
    expect(url).not.toContain(TOKEN);
    const init = apifyCall[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(init.body))).toEqual({ videoUrls: [CANONICAL], bulkProcess: true, includeTimestamps: true });
    // The free caption track was not needed.
    expect(fetchImpl.mock.calls.some((c) => String(c[0]).includes("/api/timedtext"))).toBe(false);
  });

  it("skips Apify when the daily cap is reached and falls back to free captions", async () => {
    const fetchImpl = mockFetch({ watch: watchPage({ captions: true }) });
    const fetcher = createYouTubeFetcher({ fetchImpl, apify: { token: TOKEN, takeBudget: budget([false]) } });

    const source = await fetcher.fetch(CANONICAL);

    expect(fetchImpl.mock.calls.some((c) => String(c[0]).startsWith("https://api.apify.com/"))).toBe(false);
    expect(source.text).toBe(`${TITLE}\n\n${CAPTION_TEXT}`);
    expect(source.notes?.[0]).toContain("through YouTube captions");
    expect(source.notes?.join(" ")).toContain("reached this site's daily limit");
  });

  it("falls back to the free path when Apify fails, and says so", async () => {
    const fetchImpl = mockFetch({
      apify: () => jsonResponse({ error: { message: "not enough credit" } }, 402),
      watch: watchPage({ captions: true }),
    });
    const fetcher = createYouTubeFetcher({ fetchImpl, apify: { token: TOKEN, takeBudget: budget([true]) } });

    const source = await fetcher.fetch(CANONICAL);

    expect(source.text).toBe(`${TITLE}\n\n${CAPTION_TEXT}`);
    expect(source.notes?.join(" ")).toContain("Apify) did not work: Apify returned status 402");
    expect(source.notes?.join(" ")).not.toContain(TOKEN);
  });

  it("stops waiting for Apify after the hard time limit", async () => {
    const fetchImpl = mockFetch({
      apify: (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
      watch: watchPage({ captions: true }),
    });
    const fetcher = createYouTubeFetcher({
      fetchImpl,
      apify: { token: TOKEN, timeoutMs: 30, takeBudget: budget([true]) },
    });

    const started = Date.now();
    const source = await fetcher.fetch(CANONICAL);

    expect(Date.now() - started).toBeLessThan(2000);
    expect(source.text).toBe(`${TITLE}\n\n${CAPTION_TEXT}`);
    expect(source.notes?.join(" ")).toContain("no answer within the 1 second limit");
  });

  it("uses title only when Apify finds nothing and YouTube blocks the watch page", async () => {
    const fetchImpl = mockFetch({ title: LONG_TITLE, apify: () => jsonResponse([]), watch: null });
    const fetcher = createYouTubeFetcher({ fetchImpl, apify: { token: TOKEN, takeBudget: budget([true]) } });

    const source = await fetcher.fetch(CANONICAL);

    expect(source.text).toBe(LONG_TITLE);
    expect(source.notes?.[0]).toContain("no captions");
    expect(source.notes?.join(" ")).toContain("found no transcript");
    expect(source.notes?.join(" ")).toContain("What was read: title.");
  });

  it("is off with an empty token: no budget is taken and no Apify call is made", async () => {
    const fetchImpl = mockFetch({ title: LONG_TITLE, watch: watchPage() });
    const takeBudget = budget([true]);
    const fetcher = createYouTubeFetcher({ fetchImpl, apify: { token: "  ", takeBudget } });

    await fetcher.fetch(CANONICAL);

    expect(takeBudget).not.toHaveBeenCalled();
  });

  it("sends the backup actor's input shape and a ~ for a user/name actor id", async () => {
    expect(apifyRunInput("DbEvJZcuWFIZVIfVU", CANONICAL)).toEqual({ urls: [CANONICAL], includeTimestamps: true });
    const fetchImpl = mockFetch({ apify: () => jsonResponse([{ text: APIFY_TEXT }]) });
    const fetcher = createYouTubeFetcher({
      fetchImpl,
      apify: { token: TOKEN, actorId: "someone/yt-transcripts", takeBudget: budget([true]) },
    });
    await fetcher.fetch(CANONICAL);
    const url = String(fetchImpl.mock.calls.find((c) => String(c[0]).startsWith("https://api.apify.com/"))![0]);
    expect(url).toContain("/acts/someone~yt-transcripts/");
  });

  it("reads the transcript from the item shapes the actors return", () => {
    expect(transcriptFromApifyItem({ transcript_only_text: "a b" })).toBe("a b");
    expect(transcriptFromApifyItem({ transcript: [{ text: "one" }, { text: "two" }] })).toBe("one two");
    expect(transcriptFromApifyItem({ transcript: { segments: [{ text: "x" }, { text: "y" }] } })).toBe("x y");
    expect(transcriptFromApifyItem({ segments: [{ text: "s1" }] })).toBe("s1");
    expect(transcriptFromApifyItem({ error: "no captions" })).toBe("");
  });
});

describe("free description from the watch page", () => {
  it("reads videoDetails.shortDescription with no API key", async () => {
    const fetchImpl = mockFetch({ watch: watchPage({ description: DESCRIPTION }) });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const source = await fetcher.fetch(CANONICAL);

    expect(source.text).toBe(`${TITLE}\n\n${DESCRIPTION}`);
    expect(source.notes?.[0]).toContain("no captions");
    expect(source.notes?.join(" ")).toContain("What was read: title, description (YouTube watch page).");
  });

  it("uses the API description when there is a key", async () => {
    const fetchImpl = mockFetch({ watch: watchPage({ description: DESCRIPTION }) });
    const fetcher = createYouTubeFetcher({ fetchImpl, apiKey: "test-key" });

    const source = await fetcher.fetch(CANONICAL);

    expect(source.text).toBe(`${LONG_TITLE}\n\nAPI description text here`);
    expect(source.notes?.join(" ")).toContain("description (YouTube Data API)");
  });

  it("parses escapes and returns empty when there is no description", () => {
    expect(parseShortDescription('{"shortDescription":"line one\\nline \\"two\\""}')).toBe('line one\nline "two"');
    expect(parseShortDescription("<html></html>")).toBe("");
  });
});

describe("daily counter in the database", () => {
  it("stops at the cap and keeps the count across a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cwt-counter-"));
    const path = join(dir, "app.db");
    const now = new Date("2026-12-15T10:00:00Z");
    try {
      const first = await openDb({ client: "sqlite", path });
      expect(await takeDailyUnit(first, "apify_yt", 2, now)).toBe(true);
      expect(await takeDailyUnit(first, "apify_yt", 2, now)).toBe(true);
      expect(await takeDailyUnit(first, "apify_yt", 2, now)).toBe(false);
      await first.close();

      const second = await openDb({ client: "sqlite", path });
      expect(await readDailyCount(second, "apify_yt", now)).toBe(2);
      expect(await takeDailyUnit(second, "apify_yt", 2, now)).toBe(false);
      // A new UTC day starts a new count.
      expect(await takeDailyUnit(second, "apify_yt", 2, new Date("2026-12-16T00:00:01Z"))).toBe(true);
      await second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
