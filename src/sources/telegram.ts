/**
 * Telegram public channel post fetcher.
 *
 * Telegram serves a server rendered preview of a public channel at
 * https://t.me/s/<channel>. Adding ?before=<id + 1> puts the post with that id
 * on the page. We read that HTML with cheerio, pull the exact post by its
 * data-post attribute, and keep only the plain words of the message.
 *
 * Nothing is guessed. If the page layout, the channel settings, or the network
 * stop us from reading the real text, we throw SourceFetchError instead.
 */

import * as cheerio from "cheerio";
import {
  clampText,
  SourceFetchError,
  toPlainText,
  type FetchedSource,
  type SourceFetcher,
} from "./types.js";

export interface TelegramFetcherOptions {
  fetchImpl?: typeof fetch;
}

/** Hosts that serve Telegram post links. */
const TELEGRAM_HOSTS = new Set(["t.me", "www.t.me", "telegram.me", "www.telegram.me"]);

/** Channel usernames start with a letter, then letters, digits or underscore. */
const CHANNEL_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const MIN_TEXT_LENGTH = 20;
const RETRY_DELAY_MS = 500;
const MAX_ATTEMPTS = 2;

const REQUEST_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml",
  "user-agent": "CWT-source-fetcher/1.0",
};

interface TelegramTarget {
  channel: string;
  /** The post id, or null when the link points at a channel preview. */
  postId: number | null;
  /** True for the /s/<channel> preview form. */
  preview: boolean;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read a Telegram URL without touching the network. Returns null when the URL
 * is not a Telegram channel or post link at all.
 */
function parseTelegramUrl(raw: string): TelegramTarget | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!TELEGRAM_HOSTS.has(url.hostname.toLowerCase())) return null;

  let parts: string[];
  try {
    parts = url.pathname
      .split("/")
      .filter((part) => part.length > 0)
      .map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }

  if (parts.length === 0) return null;

  const preview = parts[0] === "s";
  const channel = preview ? parts[1] : parts[0];
  if (channel === undefined || !CHANNEL_RE.test(channel)) return null;

  const idPart = preview ? parts[2] : parts[1];
  if (idPart === undefined) {
    // A channel link with no post id. Only the preview form is handled by us,
    // and only so fetch can explain that a single post link is needed.
    return preview ? { channel, postId: null, preview } : null;
  }
  if (!/^\d+$/.test(idPart)) return null;

  const postId = Number(idPart);
  if (!Number.isSafeInteger(postId) || postId <= 0) return null;

  return { channel, postId, preview };
}

/** Turn a Telegram time attribute into an ISO timestamp, or null. */
function normaliseTime(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Collapse whitespace inside a label such as the author name. */
function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Keep line breaks from the message markup before markup is stripped. */
function htmlToMessageText(inner: string): string {
  const withBreaks = inner
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|blockquote)>/gi, "\n");
  return clampText(toPlainText(withBreaks));
}

/**
 * Build the fetcher. The app and the tests both use this factory; tests pass a
 * fake fetchImpl so no request ever leaves the machine.
 */
export function createTelegramFetcher(options: TelegramFetcherOptions = {}): SourceFetcher {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  return {
    id: "telegram",

    canHandle(url: string): boolean {
      const target = parseTelegramUrl(url);
      if (target === null) return false;
      // Post links and preview links are ours. A bare channel link is not.
      return target.postId !== null || target.preview;
    },

    async fetch(url: string, fetchOptions?: { signal?: AbortSignal }): Promise<FetchedSource> {
      const target = parseTelegramUrl(url);
      if (target === null) {
        throw new SourceFetchError(
          "unsupported_url",
          "That link is not a Telegram channel post link.",
        );
      }
      if (target.postId === null) {
        throw new SourceFetchError(
          "unsupported_url",
          "A single post link is needed, for example https://t.me/channel/123. A channel preview link has no post id.",
        );
      }

      const { channel, postId } = target;
      const pageUrl = `https://t.me/s/${encodeURIComponent(channel)}?before=${postId + 1}`;

      // One retry on 429 or 5xx, after a short wait.
      let response: Response | null = null;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        if (attempt > 0) await defaultSleep(RETRY_DELAY_MS);
        try {
          response = await fetchImpl(pageUrl, {
            headers: REQUEST_HEADERS,
            signal: fetchOptions?.signal,
          });
        } catch (err) {
          throw new SourceFetchError(
            "network",
            `Telegram request failed: ${String(err)}`,
            502,
          );
        }
        if (response.status !== 429 && response.status < 500) break;
      }

      if (response === null) {
        throw new SourceFetchError("network", "Telegram request failed.", 502);
      }
      if (response.status === 429) {
        throw new SourceFetchError(
          "rate_limited",
          "Telegram asked us to slow down. Try again in a minute.",
          429,
        );
      }
      if (response.status === 404 || response.status === 403) {
        throw new SourceFetchError(
          "private",
          "This Telegram channel is private or does not exist.",
          403,
        );
      }
      if (!response.ok) {
        throw new SourceFetchError(
          "bad_response",
          `Telegram returned status ${response.status}.`,
          502,
        );
      }

      let body: string;
      try {
        body = await response.text();
      } catch (err) {
        throw new SourceFetchError(
          "bad_response",
          `Telegram page could not be read: ${String(err)}`,
          502,
        );
      }
      if (body.trim() === "") {
        throw new SourceFetchError("bad_response", "Telegram returned an empty page.", 502);
      }

      const $ = cheerio.load(body);
      const widgets = $(".tgme_widget_message").toArray();

      if (widgets.length === 0) {
        // A real Telegram page with no posts means the channel is private or
        // gone. A page with no Telegram markup at all is a broken response.
        if (body.includes("tgme_")) {
          throw new SourceFetchError(
            "private",
            "This Telegram channel is private or does not exist.",
            403,
          );
        }
        throw new SourceFetchError(
          "bad_response",
          "The Telegram page did not contain a channel preview.",
          502,
        );
      }

      // The widget for a post carries data-post="<channel>/<postId>".
      const wanted = `${channel}/${postId}`.toLowerCase();
      let widget = widgets.find(
        (element) => ($(element).attr("data-post") ?? "").toLowerCase() === wanted,
      );

      // Fallback: if the page holds exactly one post and its id matches, use
      // it even when the channel part is written differently.
      if (widget === undefined && widgets.length === 1) {
        const only = widgets[0]!;
        const dataPost = ($(only).attr("data-post") ?? "").toLowerCase();
        if (dataPost.split("/").pop() === String(postId)) widget = only;
      }

      if (widget === undefined) {
        throw new SourceFetchError(
          "not_found",
          `Telegram post ${postId} was not found in the channel preview.`,
          404,
        );
      }

      const textNode = $(widget).find(".tgme_widget_message_text").first();
      if (textNode.length === 0) {
        throw new SourceFetchError(
          "empty_text",
          "This Telegram post has no text to read.",
        );
      }

      const inner = textNode.html() ?? textNode.text();
      const text = htmlToMessageText(inner);
      if (text.length < MIN_TEXT_LENGTH) {
        throw new SourceFetchError(
          "empty_text",
          `The post text is too short to use (${text.length} characters, ${MIN_TEXT_LENGTH} needed).`,
        );
      }

      const ownerNode = $(widget).find(".tgme_widget_message_owner_name").first();
      const authorNode =
        ownerNode.length > 0
          ? ownerNode
          : $(widget).find(".tgme_widget_message_from_author").first();
      const authorName = authorNode.length > 0 ? collapse(authorNode.text()) : "";

      const postedAt = normaliseTime($(widget).find("time[datetime]").first().attr("datetime"));

      return {
        kind: "telegram",
        url: `https://t.me/${channel}/${postId}`,
        externalId: `${channel}/${postId}`,
        authorHandle: authorName.length > 0 ? authorName : null,
        postedAt,
        text,
        textOrigin: "post_text",
        fetchedAt: new Date().toISOString(),
      };
    },
  };
}
