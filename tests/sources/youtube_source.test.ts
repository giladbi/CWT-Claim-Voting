import { describe, expect, it, vi } from "vitest";

import {
  createYouTubeFetcher,
  extractYouTubeId,
  parseCaptionTracks,
  pickCaptionTrack,
} from "../../src/sources/youtube.js";
import { SourceFetchError } from "../../src/sources/types.js";

const VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const LONG_TITLE = "How Solana settlement finality really works in practice";
const SHORT_TITLE = "Quick update";
const TRANSCRIPT = "solana settles in about four hundred milliseconds on a good day";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function oembedBody(title: string, author = "Example Channel"): unknown {
  return { title, author_name: author, provider_name: "YouTube" };
}

function videosBody(overrides: Record<string, unknown> = {}): unknown {
  return {
    items: [
      {
        id: VIDEO_ID,
        snippet: {
          title: LONG_TITLE,
          description: "A full description of the video with enough text to check a claim against.",
          channelTitle: "Example Channel",
          publishedAt: "2026-12-01T10:00:00Z",
          ...overrides,
        },
      },
    ],
  };
}

/** A watch page carrying one English caption track. */
function watchPageWithCaptions(): string {
  const tracks = [
    { baseUrl: "https://www.youtube.com/api/timedtext?v=x&lang=en", languageCode: "en" },
  ];
  return `<html><script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":${JSON.stringify(tracks)}}}};</script></html>`;
}

/** A watch page for a video with no captions at all. */
function watchPageWithoutCaptions(): string {
  return `<html><script>var ytInitialPlayerResponse = {"captions":{}};</script></html>`;
}

interface Routes {
  oembed?: () => Response;
  videos?: () => Response;
  watch?: string;
  captions?: () => Response;
  onUnexpected?: (url: string) => never;
}

function mockFetch(routes: Routes = {}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("https://www.youtube.com/oembed")) {
      return routes.oembed ? routes.oembed() : jsonResponse(oembedBody(LONG_TITLE));
    }
    if (url.startsWith("https://www.googleapis.com/youtube/v3/videos")) {
      return routes.videos ? routes.videos() : jsonResponse(videosBody());
    }
    if (url.startsWith("https://www.youtube.com/watch")) {
      return new Response(routes.watch ?? watchPageWithoutCaptions(), { status: 200 });
    }
    if (url.includes("/api/timedtext")) {
      if (routes.captions) return routes.captions();
      return jsonResponse({
        events: [{ segs: [{ utf8: "solana settles in about" }] }, { segs: [{ utf8: " four hundred milliseconds on a good day" }] }],
      });
    }
    if (routes.onUnexpected) routes.onUnexpected(url);
    throw new Error(`unexpected url in test: ${url}`);
  });
}

async function expectSourceError(promise: Promise<unknown>, code: string): Promise<SourceFetchError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(SourceFetchError);
    const sourceError = err as SourceFetchError;
    expect(sourceError.code).toBe(code);
    return sourceError;
  }
  throw new Error(`expected SourceFetchError ${code}, but the call succeeded`);
}

describe("canHandle and id extraction", () => {
  const fetcher = createYouTubeFetcher({ fetchImpl: vi.fn() });

  it("accepts watch URLs with www and m hosts", () => {
    for (const url of [
      `https://www.youtube.com/watch?v=${VIDEO_ID}`,
      `https://youtube.com/watch?v=${VIDEO_ID}&t=42s`,
      `http://m.youtube.com/watch?v=${VIDEO_ID}`,
      `https://m.youtube.com/watch?v=${VIDEO_ID}&feature=share`,
    ]) {
      expect(fetcher.canHandle(url), url).toBe(true);
      expect(extractYouTubeId(url), url).toBe(VIDEO_ID);
    }
  });

  it("accepts youtu.be short links", () => {
    for (const url of [`https://youtu.be/${VIDEO_ID}`, `https://youtu.be/${VIDEO_ID}?si=abc123`]) {
      expect(fetcher.canHandle(url), url).toBe(true);
      expect(extractYouTubeId(url), url).toBe(VIDEO_ID);
    }
  });

  it("accepts shorts links", () => {
    const url = `https://www.youtube.com/shorts/${VIDEO_ID}`;
    expect(fetcher.canHandle(url)).toBe(true);
    expect(extractYouTubeId(url)).toBe(VIDEO_ID);
  });

  it("rejects other hosts, other paths and bad ids", () => {
    for (const url of [
      "https://vimeo.com/123456789",
      `https://www.youtube.com/channel/${VIDEO_ID}`,
      "https://www.youtube.com/watch?v=tooshort",
      "not a url at all",
      "",
    ]) {
      expect(fetcher.canHandle(url), url).toBe(false);
      expect(extractYouTubeId(url), url).toBeNull();
    }
  });
});

describe("caption track parsing", () => {
  it("reads the track list out of the watch page", () => {
    const tracks = parseCaptionTracks(watchPageWithCaptions());
    expect(tracks).toHaveLength(1);
    expect(tracks[0]!.languageCode).toBe("en");
    expect(tracks[0]!.baseUrl).toContain("/api/timedtext");
  });

  it("returns nothing when the page has no caption tracks", () => {
    expect(parseCaptionTracks(watchPageWithoutCaptions())).toEqual([]);
    expect(parseCaptionTracks("<html>nothing here</html>")).toEqual([]);
    expect(parseCaptionTracks('"captionTracks": [not json]')).toEqual([]);
  });

  it("prefers a human English track over an automatic one", () => {
    const tracks = [
      { baseUrl: "https://x/auto", languageCode: "en", kind: "asr" },
      { baseUrl: "https://x/human", languageCode: "en-GB" },
      { baseUrl: "https://x/fr", languageCode: "fr" },
    ];
    expect(pickCaptionTrack(tracks)?.baseUrl).toBe("https://x/human");
    expect(pickCaptionTrack([])).toBeNull();
  });
});

describe("keyless fetch", () => {
  it("reads the transcript, so spoken claims can be checked", async () => {
    const fetchImpl = mockFetch({ watch: watchPageWithCaptions() });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const source = await fetcher.fetch(`https://youtu.be/${VIDEO_ID}`);

    expect(source.text).toBe(`${LONG_TITLE}\n\n${TRANSCRIPT}`);
    expect(source.notes?.[0]).toContain("transcript");
    expect(source.kind).toBe("web");
    expect(source.externalId).toBe(VIDEO_ID);
    expect(source.authorHandle).toBe("Example Channel");
    expect(source.postedAt).toBeNull();
    expect(Number.isNaN(Date.parse(source.fetchedAt))).toBe(false);
  });

  it("uses the title when the video has no captions", async () => {
    const fetchImpl = mockFetch({ watch: watchPageWithoutCaptions() });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const source = await fetcher.fetch(CANONICAL);

    expect(source.text).toBe(LONG_TITLE);
    expect(source.notes?.[0]).toContain("no captions");
  });

  it("parses the older XML caption format too", async () => {
    const fetchImpl = mockFetch({
      watch: watchPageWithCaptions(),
      captions: () =>
        new Response("<transcript><text start=\"0\">hello &amp; welcome</text><text start=\"1\">to the show</text></transcript>"),
    });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const source = await fetcher.fetch(CANONICAL);

    expect(source.text).toBe(`${LONG_TITLE}\n\nhello & welcome to the show`);
  });

  it("throws missing_key when there is no caption and the title is short", async () => {
    const fetchImpl = mockFetch({
      oembed: () => jsonResponse(oembedBody(SHORT_TITLE)),
      watch: watchPageWithoutCaptions(),
    });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const err = await expectSourceError(fetcher.fetch(CANONICAL), "missing_key");
    expect(err.status).toBe(422);
  });
});

describe("keyed fetch", () => {
  it("returns title, description and transcript with snippet metadata", async () => {
    const fetchImpl = mockFetch({ watch: watchPageWithCaptions() });
    const fetcher = createYouTubeFetcher({ apiKey: "test-key", fetchImpl });

    const source = await fetcher.fetch(CANONICAL);

    expect(source).toMatchObject({
      kind: "web",
      url: CANONICAL,
      externalId: VIDEO_ID,
      authorHandle: "Example Channel",
      postedAt: "2026-12-01T10:00:00Z",
      text: `${LONG_TITLE}\n\nA full description of the video with enough text to check a claim against.\n\n${TRANSCRIPT}`,
      textOrigin: "post_text",
    });
    const urls = fetchImpl.mock.calls.map((call) => String(call[0]));
    expect(urls).toContain(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${VIDEO_ID}&key=test-key`);
  });
});

describe("errors", () => {
  it("maps a 404 from oEmbed to not_found", async () => {
    const fetchImpl = mockFetch({ oembed: () => jsonResponse({ error: "not found" }, 404) });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const err = await expectSourceError(fetcher.fetch(CANONICAL), "not_found");
    expect(err.status).toBe(404);
  });

  it("maps a 403 from the videos endpoint to private", async () => {
    const fetchImpl = mockFetch({ videos: () => jsonResponse({ error: "forbidden" }, 403) });
    const fetcher = createYouTubeFetcher({ apiKey: "test-key", fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "private");
  });

  it("throws bad_response on malformed JSON", async () => {
    const fetchImpl = mockFetch({ oembed: () => new Response("this is not json", { status: 200 }) });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "bad_response");
  });

  it("throws network when the request itself fails", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "network");
  });

  it("still works when the watch page is unreachable: no transcript, no failure", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://www.youtube.com/oembed")) {
        return jsonResponse(oembedBody(LONG_TITLE));
      }
      throw new TypeError("fetch failed");
    });
    const fetcher = createYouTubeFetcher({ fetchImpl });

    const source = await fetcher.fetch(CANONICAL);
    expect(source.text).toBe(LONG_TITLE);
    expect(source.notes?.[0]).toContain("no captions");
  });
});
