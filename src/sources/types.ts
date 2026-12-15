/**
 * Source fetchers: turn a URL from outside (X, YouTube, Telegram) into a saved
 * text snapshot that the AI checker can read and that quote verification can
 * compare against (PRD F4, F16).
 *
 * A fetcher never invents text. If the network, a key, or the page layout stops
 * it from getting the real words, it throws SourceFetchError and the claim is
 * not created.
 */

import type { Source } from "../core/types.js";

export type SourceKind = Source["kind"];

export interface FetchedSource {
  /** Which outside service the text came from. */
  kind: SourceKind;
  /** Canonical URL, after any normalisation the fetcher applies. */
  url: string;
  /** The service's own id for this item, when it has one. */
  externalId: string | null;
  authorHandle: string | null;
  /** ISO timestamp of the original post, when the service reports it. */
  postedAt: string | null;
  /** Plain text only. HTML, scripts and markup are stripped. */
  text: string;
  /** Where the words came from, so a reader can judge them. */
  textOrigin: Source["textOrigin"];
  /** Raw response digest inputs, kept for the evidence trail. */
  fetchedAt: string;
  /** Human readable notes about what could and could not be read. */
  notes?: string[];
}

export interface SourceFetcher {
  id: string;
  /** True when this fetcher recognises the URL. Must be cheap and offline. */
  canHandle(url: string): boolean;
  fetch(url: string, options?: { signal?: AbortSignal }): Promise<FetchedSource>;
}

export class SourceFetchError extends Error {
  constructor(
    public code:
      | "unsupported_url"
      | "missing_key"
      | "not_found"
      | "private"
      | "rate_limited"
      | "empty_text"
      | "network"
      | "bad_response",
    message: string,
    public status = 422,
  ) {
    super(message);
    this.name = "SourceFetchError";
  }
}

/** Strips markup, entities and repeated whitespace. Shared by all fetchers. */
export function toPlainText(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** Fetched sources may be long: a video transcript runs to tens of thousands of
 * characters, and the checker needs the whole thing to find claims inside it. */
export const MAX_SOURCE_TEXT = 60000;

export function clampText(text: string): string {
  return text.length > MAX_SOURCE_TEXT ? text.slice(0, MAX_SOURCE_TEXT) : text;
}
