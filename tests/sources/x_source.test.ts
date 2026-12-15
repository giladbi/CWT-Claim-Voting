import { describe, expect, it, vi } from "vitest";

import { createXFetcher } from "../../src/sources/x.js";
import { SourceFetchError } from "../../src/sources/types.js";

const TWEET_ID = "1234567890123456789";
const HANDLE = "example";
const CANONICAL = `https://x.com/${HANDLE}/status/${TWEET_ID}`;

const TWEET_TEXT =
  "SOL will close above 300 dollars this Friday, and I am not selling a single coin.";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Test fixture shaped like a real publish.twitter.com oEmbed payload. It is
 * built here on purpose; it is not a claim about any live post.
 */
function oembedBody(paragraphInnerHtml: string): unknown {
  const dateLink = `<a href="https://twitter.com/${HANDLE}/status/${TWEET_ID}">January 2, 2024</a>`;
  const credit = `&mdash; Example Trader (@${HANDLE})`;
  const html =
    `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">` +
    `${paragraphInnerHtml} <a href="https://t.co/abc">pic.twitter.com/abc</a>${credit} ${dateLink}` +
    `</p>${credit} ${dateLink}</blockquote>`;
  return {
    url: `https://twitter.com/${HANDLE}/status/${TWEET_ID}`,
    author_name: "Example Trader",
    author_url: `https://twitter.com/${HANDLE}`,
    html,
    type: "rich",
    version: "1.0",
  };
}

function apiBody(overrides: Record<string, unknown> = {}): unknown {
  return {
    data: {
      id: TWEET_ID,
      text: TWEET_TEXT,
      created_at: "2024-01-02T12:00:00.000Z",
      author_id: "42",
      ...overrides,
    },
    includes: { users: [{ id: "42", username: HANDLE, name: "Example Trader" }] },
  };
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

describe("canHandle", () => {
  const fetcher = createXFetcher({ fetchImpl: vi.fn() });

  it("accepts status links on the supported hosts", () => {
    for (const host of ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]) {
      for (const suffix of ["", "?s=20", "/photo/1"]) {
        const url = `https://${host}/${HANDLE}/status/${TWEET_ID}${suffix}`;
        expect(fetcher.canHandle(url), url).toBe(true);
      }
    }
  });

  it("rejects other hosts, schemes, paths and ids", () => {
    for (const url of [
      `http://x.com/${HANDLE}/status/${TWEET_ID}`,
      `https://example.com/${HANDLE}/status/${TWEET_ID}`,
      `https://vxtwitter.com/${HANDLE}/status/${TWEET_ID}`,
      `https://fxtwitter.com/${HANDLE}/status/${TWEET_ID}`,
      `https://x.com/${HANDLE}`,
      `https://x.com/${HANDLE}/status/not-a-number`,
      "https://x.com/status/123",
      "not a url",
      "",
    ]) {
      expect(fetcher.canHandle(url), url).toBe(false);
    }
  });
});

describe("mode B: oEmbed (no token)", () => {
  it("normalises the URL and reads the paragraph as the tweet text", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(oembedBody(TWEET_TEXT)));
    const fetcher = createXFetcher({ fetchImpl });

    const source = await fetcher.fetch(
      `https://mobile.twitter.com/${HANDLE}/status/${TWEET_ID}?ref_src=twsrc`,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe(
      `https://publish.twitter.com/oembed?url=${encodeURIComponent(CANONICAL)}&omit_script=1&dnt=1`,
    );
    const init = fetchImpl.mock.calls[0]![1] as RequestInit | undefined;
    expect(init?.headers).toEqual({ accept: "application/json" });
    expect(source).toMatchObject({
      kind: "x",
      url: CANONICAL,
      externalId: TWEET_ID,
      authorHandle: HANDLE,
      postedAt: "2020-03-02T19:54:56.824Z",
      text: TWEET_TEXT,
      textOrigin: "post_text",
    });
    expect(Number.isNaN(Date.parse(source.fetchedAt))).toBe(false);
  });

  it("keeps a tweet that genuinely ends with a dash", async () => {
    const text = "Here is the full plan for the week and the levels I am watching -";
    const fetchImpl = vi.fn(async () => jsonResponse(oembedBody(text)));
    const fetcher = createXFetcher({ fetchImpl });

    const source = await fetcher.fetch(CANONICAL);
    expect(source.text).toBe(text);
  });
});

describe("mode A: v2 API (bearer token)", () => {
  it("reads text, date and username with a bearer header", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(apiBody()));
    const fetcher = createXFetcher({ bearerToken: "test-token", fetchImpl });

    const source = await fetcher.fetch(`https://twitter.com/${HANDLE}/status/${TWEET_ID}`);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe(
      `https://api.twitter.com/2/tweets/${TWEET_ID}` +
        "?tweet.fields=created_at,author_id,text&expansions=author_id&user.fields=username",
    );
    const init = fetchImpl.mock.calls[0]![1] as RequestInit | undefined;
    expect(init?.headers).toMatchObject({ authorization: "Bearer test-token" });
    expect(source).toMatchObject({
      kind: "x",
      url: CANONICAL,
      externalId: TWEET_ID,
      authorHandle: HANDLE,
      postedAt: "2024-01-02T12:00:00.000Z",
      text: TWEET_TEXT,
      textOrigin: "post_text",
    });
  });
});

describe("errors", () => {
  it("maps a 404 from the API to not_found", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ errors: [] }, 404));
    const fetcher = createXFetcher({ bearerToken: "test-token", fetchImpl });

    const err = await expectSourceError(fetcher.fetch(CANONICAL), "not_found");
    expect(err.status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("maps an oEmbed 404 with Not Found to private", async () => {
    const fetchImpl = vi.fn(async () => new Response("Not Found", { status: 404 }));
    const fetcher = createXFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "private");
  });

  it("retries a 429 once, waits 500ms, then reports rate_limited", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 429));
    const sleep = vi.fn(async () => undefined);
    const fetcher = createXFetcher({ fetchImpl, sleep });

    const err = await expectSourceError(fetcher.fetch(CANONICAL), "rate_limited");
    expect(err.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it("honours Retry-After on a 429 and succeeds on the retry", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("{}", { status: 429, headers: { "retry-after": "2" } }),
      )
      .mockResolvedValueOnce(jsonResponse(oembedBody(TWEET_TEXT)));
    const sleep = vi.fn(async () => undefined);
    const fetcher = createXFetcher({ fetchImpl, sleep });

    const source = await fetcher.fetch(CANONICAL);
    expect(source.text).toBe(TWEET_TEXT);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("throws empty_text when the stripped text is under 20 characters", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        url: `https://twitter.com/${HANDLE}/status/${TWEET_ID}`,
        html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Too short.</p></blockquote>',
      }),
    );
    const fetcher = createXFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "empty_text");
  });

  it("throws bad_response on malformed JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("this is not json", { status: 200 }));
    const fetcher = createXFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "bad_response");
  });

  it("throws bad_response when the oEmbed HTML has no paragraph", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        url: `https://twitter.com/${HANDLE}/status/${TWEET_ID}`,
        html: `<blockquote class="twitter-tweet"><div>${TWEET_TEXT}</div></blockquote>`,
      }),
    );
    const fetcher = createXFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "bad_response");
  });

  it("throws bad_response when the API omits the text", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ data: { id: TWEET_ID } }));
    const fetcher = createXFetcher({ bearerToken: "test-token", fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "bad_response");
  });

  it("throws network when fetch rejects", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("connection reset");
    });
    const fetcher = createXFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch(CANONICAL), "network");
  });

  it("throws unsupported_url for a URL it does not recognise", async () => {
    const fetcher = createXFetcher({ fetchImpl: vi.fn() });
    await expectSourceError(fetcher.fetch("https://example.com/foo"), "unsupported_url");
  });
});
