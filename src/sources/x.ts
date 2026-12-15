/**
 * X (Twitter) source fetcher (PRD F4, F16).
 *
 * Two ways to read a tweet:
 * - Mode A: the official v2 API, used when a bearer token is configured. It
 *   gives the post text, its creation time and the author handle directly.
 * - Mode B: the public oEmbed endpoint, which needs no key. It returns a small
 *   HTML block; we take the first paragraph as the tweet text and drop the
 *   footer that oEmbed adds (the image link, the author credit and the date).
 *
 * Neither mode invents text. When the real words cannot be read, the fetcher
 * throws SourceFetchError and no claim is created.
 */

import {
  SourceFetchError,
  clampText,
  toPlainText,
  type FetchedSource,
  type SourceFetcher,
} from "./types.js";

export interface XFetcherOptions {
  /** v2 API bearer token. When set, Mode A is used. When absent, Mode B. */
  bearerToken?: string;
  fetchImpl?: typeof fetch;
  /** Test hook. Defaults to a real timer of the given milliseconds. */
  sleep?: (ms: number) => Promise<void>;
}

const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);
const HANDLE_PATTERN = /^[A-Za-z0-9_]{1,15}$/;
const STATUS_PATH = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)(?:\/.*)?$/;
const TWEET_API_BASE = "https://api.twitter.com/2/tweets";
const OEMBED_URL = "https://publish.twitter.com/oembed";
const RETRY_WAIT_MS = 500;
const MIN_TEXT_LENGTH = 20;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface ParsedTweetUrl {
  handle: string;
  id: string;
}

/** Cheap, offline check used by the app before it calls fetch. */
function parseTweetUrl(raw: string): ParsedTweetUrl | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!X_HOSTS.has(url.hostname.toLowerCase())) return null;
  const match = STATUS_PATH.exec(url.pathname);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  if (!HANDLE_PATTERN.test(match[1])) return null;
  return { handle: match[1], id: match[2] };
}

/** X ids are snowflakes: the top bits are ms since the X epoch (2010-11-04). */
const X_EPOCH_MS = 1288834974657n;

/**
 * Post time read from a status id, as an ISO string. Returns null when the id
 * is not a usable snowflake (too small, or a time outside a sane range).
 */
export function postedAtFromStatusId(id: string): string | null {
  if (!/^\d{1,20}$/.test(id)) return null;
  const ms = Number((BigInt(id) >> 22n) + X_EPOCH_MS);
  // Snowflakes started in Nov 2010; ids before that carry no time.
  if (!Number.isFinite(ms) || ms <= Number(X_EPOCH_MS) || ms > Date.now() + 86_400_000) return null;
  return new Date(ms).toISOString();
}

function canonicalUrl(parsed: ParsedTweetUrl): string {
  return `https://x.com/${parsed.handle}/status/${parsed.id}`;
}

/** A Retry-After header is either a number of seconds or an HTTP date. */
function parseRetryAfterMs(value: string | null): number | null {
  if (value === null) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

const MONTH_NAMES =
  "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec";

// oEmbed ends with a date link such as "January 2, 2024", sometimes preceded by
// a time and a separator ("3:45 PM · January 2, 2024").
const DATE_AT_END = new RegExp(
  `\\s*(?:\\d{1,2}:\\d{2}\\s*(?:AM|PM)\\s*[·-]\\s*)?(?:${MONTH_NAMES})\\s+\\d{1,2},\\s+\\d{4}\\s*$`,
  "i",
);
// The pic.twitter.com link sits just before the author credit, or at the very
// end when there is no credit. Only remove it in those positions.
// — is the em dash and – is the en dash. They are written as escapes
// so this file itself stays free of those characters.
const PIC_LINK_IN_FOOTER = /\s*pic\.twitter\.com\/[A-Za-z0-9_]+(?=\s*(?:&mdash;|—|–|$))/gi;
const DASH_GLOBAL = /&mdash;|—|–/gu;
const DASH_AT_END = /\s*(?:&mdash;|—|–)\s*$/u;
const AUTHOR_CREDIT_AT_END = /^[^()]*\(@[A-Za-z0-9_]{1,15}\)$/;

/**
 * Remove the footer that oEmbed appends after the real tweet text: the
 * pic.twitter.com link, the author credit ("Name (@handle)") and the date.
 * Only text that matches those known shapes is removed.
 */
function stripOEmbedFooter(plain: string): string {
  let text = plain;
  text = text.replace(DATE_AT_END, "").trim();
  text = text.replace(PIC_LINK_IN_FOOTER, "").trim();

  // The author credit sits after the last dash. Cut it only when what follows
  // is exactly "Name (@handle)", so real text ending in a dash is untouched.
  const dashes = [...text.matchAll(DASH_GLOBAL)];
  const lastDash = dashes[dashes.length - 1];
  if (lastDash !== undefined && lastDash.index !== undefined) {
    const tail = text.slice(lastDash.index + lastDash[0].length).trim();
    if (AUTHOR_CREDIT_AT_END.test(tail)) {
      text = text.slice(0, lastDash.index).trim();
    }
  }

  return text.replace(DASH_AT_END, "").trim();
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === "object" ? (value as JsonRecord) : {};
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function createXFetcher(options: XFetcherOptions = {}): SourceFetcher {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleep = options.sleep ?? defaultSleep;
  const token = typeof options.bearerToken === "string" && options.bearerToken.trim() !== ""
    ? options.bearerToken
    : null;

  /** One HTTP call. A thrown fetch becomes a network SourceFetchError. */
  async function call(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
    try {
      return await fetchImpl(url, signal === undefined ? { headers } : { headers, signal });
    } catch (err) {
      if (signal?.aborted === true) throw err;
      throw new SourceFetchError("network", `Could not reach X: ${String(err)}`);
    }
  }

  /**
   * Call with one retry on 429 or 5xx, waiting 500 ms or the Retry-After
   * value. Returns the last response; the caller maps the status to an error.
   */
  async function callWithRetry(
    url: string,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    let response = await call(url, headers, signal);
    if (response.ok) return response;
    if (response.status !== 429 && response.status < 500) return response;

    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    await sleep(retryAfterMs ?? RETRY_WAIT_MS);

    response = await call(url, headers, signal);
    return response;
  }

  async function readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new SourceFetchError("bad_response", "X returned a response that is not valid JSON.");
    }
  }

  function statusToError(status: number): SourceFetchError {
    if (status === 403) return new SourceFetchError("private", "This post is private or not available.", 403);
    if (status === 404) return new SourceFetchError("not_found", "This post was not found.", 404);
    if (status === 429) {
      return new SourceFetchError("rate_limited", "X is rate limiting requests. Try again shortly.", 429);
    }
    return new SourceFetchError("bad_response", `X request failed with status ${status}.`, status);
  }

  function finishText(rawText: string): string {
    const text = rawText.trim();
    if (text.length < MIN_TEXT_LENGTH) {
      throw new SourceFetchError("empty_text", "The post has no readable text.");
    }
    return clampText(text);
  }

  async function fetchViaApi(parsed: ParsedTweetUrl, signal?: AbortSignal): Promise<FetchedSource> {
    const url =
      `${TWEET_API_BASE}/${parsed.id}` +
      "?tweet.fields=created_at,author_id,text&expansions=author_id&user.fields=username";
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${token ?? ""}`,
    };

    const response = await callWithRetry(url, headers, signal);
    if (!response.ok) throw statusToError(response.status);

    const body = asRecord(await readJson(response));
    const data = asRecord(body.data);
    const text = asStringOrNull(data.text);
    if (text === null) {
      throw new SourceFetchError("bad_response", "X did not return the post text.");
    }

    const includes = asRecord(body.includes);
    const users = Array.isArray(includes.users) ? includes.users : [];
    const firstUser = asRecord(users[0]);
    const username = asStringOrNull(firstUser.username);
    const createdAt = asStringOrNull(data.created_at);
    const id = asStringOrNull(data.id) ?? parsed.id;

    return {
      kind: "x",
      url: canonicalUrl(parsed),
      externalId: id,
      authorHandle: username,
      postedAt: createdAt ?? postedAtFromStatusId(id),
      text: finishText(text),
      textOrigin: "post_text",
      fetchedAt: new Date().toISOString(),
    };
  }

  async function fetchViaOEmbed(parsed: ParsedTweetUrl, signal?: AbortSignal): Promise<FetchedSource> {
    const canonical = canonicalUrl(parsed);
    const url = `${OEMBED_URL}?url=${encodeURIComponent(canonical)}&omit_script=1&dnt=1`;
    const headers: Record<string, string> = { accept: "application/json" };

    const response = await callWithRetry(url, headers, signal);
    if (!response.ok) {
      if (response.status === 404) {
        let bodyText = "";
        try {
          bodyText = await response.text();
        } catch {
          bodyText = "";
        }
        if (/not\s*found/i.test(bodyText)) {
          throw new SourceFetchError("private", "This post is private, deleted or not available.", 404);
        }
        throw new SourceFetchError("not_found", "This post was not found.", 404);
      }
      throw statusToError(response.status);
    }

    const body = asRecord(await readJson(response));
    const html = asStringOrNull(body.html);
    if (html === null) {
      throw new SourceFetchError("bad_response", "X did not return the post HTML.");
    }

    const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html);
    if (paragraph === null || paragraph[1] === undefined) {
      throw new SourceFetchError("bad_response", "The post HTML had no paragraph to read.");
    }

    const text = stripOEmbedFooter(toPlainText(paragraph[1]));

    return {
      kind: "x",
      url: canonical,
      externalId: parsed.id,
      authorHandle: parsed.handle,
      postedAt: postedAtFromStatusId(parsed.id),
      text: finishText(text),
      textOrigin: "post_text",
      fetchedAt: new Date().toISOString(),
    };
  }

  return {
    id: "x",
    canHandle(url: string): boolean {
      return parseTweetUrl(url) !== null;
    },
    async fetch(rawUrl: string, fetchOptions?: { signal?: AbortSignal }): Promise<FetchedSource> {
      const parsed = parseTweetUrl(rawUrl);
      if (parsed === null) {
        throw new SourceFetchError("unsupported_url", "This is not a link to an X post.", 400);
      }
      return token !== null
        ? fetchViaApi(parsed, fetchOptions?.signal)
        : fetchViaOEmbed(parsed, fetchOptions?.signal);
    },
  };
}
