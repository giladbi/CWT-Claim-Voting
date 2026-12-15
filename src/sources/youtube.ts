/**
 * YouTube source fetcher.
 *
 * Turns a YouTube video URL into a plain text snapshot for the AI checker and
 * for quote verification.
 *
 * What is read:
 * - Always: the public oEmbed endpoint gives the video title and author name.
 *   It needs no API key.
 * - With an API key: the YouTube Data API videos endpoint also gives the full
 *   description, channel title and publish time.
 * - Always, when the video has captions: the transcript. The watch page carries
 *   the caption track list, and each track has a timed text URL that needs no
 *   key. Spoken claims can therefore be checked, not just written ones.
 *
 * The snapshot text is the title, the description when there is a key, and the
 * transcript when the video has captions.
 *
 * When a video has no captions the transcript is simply absent, and the text is
 * the title and description. That is stated in the log line so the submitter is
 * not misled into thinking a spoken claim was checked.
 */

import {
  clampText,
  SourceFetchError,
  toPlainText,
  type FetchedSource,
  type SourceFetcher,
} from "./types.js";

export interface YouTubeFetcherOptions {
  /** YouTube Data API v3 key. Optional; without it only the title is read. */
  apiKey?: string;
  /** Replaced in tests so no real network call is made. */
  fetchImpl?: typeof fetch;
}

const OEMBED_URL = "https://www.youtube.com/oembed";
const VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const WATCH_URL = "https://www.youtube.com/watch";

/** A real browser user agent: the watch page is refused for obvious bots. */
const BROWSER_HEADERS: Record<string, string> = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}
const RETRY_WAIT_MS = 500;
const MIN_TITLE_ONLY_CHARS = 40;
const MIN_SNAPSHOT_CHARS = 20;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === "object" ? (value as JsonRecord) : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Returns the 11 character video id, or null when the URL is not a video. */
export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  let candidate: string | null = null;

  if (host === "youtu.be" || host === "www.youtu.be") {
    // https://youtu.be/<id>
    candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments[0] === "watch") {
      // https://www.youtube.com/watch?v=<id>
      candidate = parsed.searchParams.get("v");
    } else if (segments[0] === "shorts") {
      // https://www.youtube.com/shorts/<id>
      candidate = segments[1] ?? null;
    }
  }

  if (candidate === null || !VIDEO_ID_PATTERN.test(candidate)) return null;
  return candidate;
}

function canonicalUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/**
 * Returns the text of the array that starts at `start`, using a bracket
 * counter that skips over quoted strings. Null when it never closes.
 */
function sliceBalancedArray(text: string, start: number): string | null {
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "[" || char === "{") depth += 1;
    else if (char === "]" || char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Finds the captionTracks array in the watch page.
 *
 * YouTube ships the player config twice over: sometimes as plain JSON, and
 * sometimes as an escaped JSON string inside a script, where every quote is
 * written as \" and every & as &. Both shapes are handled.
 */
export function extractCaptionTracksJson(html: string): string | null {
  const plain = html.indexOf('"captionTracks":');
  if (plain >= 0) {
    return sliceBalancedArray(html, html.indexOf("[", plain));
  }
  const escaped = html.indexOf('\\"captionTracks\\":');
  if (escaped >= 0) {
    const raw = sliceBalancedArray(html, html.indexOf("[", escaped));
    if (raw === null) return null;
    return raw.replace(/\\"/g, '"').replace(/\\\//g, "/");
  }
  return null;
}

/** Pulls the caption track list out of the watch page. Empty when there is none. */
export function parseCaptionTracks(html: string): CaptionTrack[] {
  const json = extractCaptionTracksJson(html);
  if (json === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const tracks: CaptionTrack[] = [];
  for (const item of parsed) {
    const record = asRecord(item);
    const baseUrl = asString(record.baseUrl);
    if (baseUrl.length === 0) continue;
    const kind = asString(record.kind);
    tracks.push({
      baseUrl,
      languageCode: asString(record.languageCode),
      ...(kind.length > 0 ? { kind } : {}),
    });
  }
  return tracks;
}

/** Prefers a human English track, then any English track, then the first one. */
export function pickCaptionTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  const english = tracks.filter((t) => t.languageCode.toLowerCase().startsWith("en"));
  const human = english.find((t) => t.kind !== "asr");
  return human ?? english[0] ?? tracks[0] ?? null;
}

/** Reads the json3 caption format: events, each with segments of utf8 text. */
function transcriptFromJson3(raw: unknown): string {
  const events = Array.isArray(asRecord(raw).events) ? (asRecord(raw).events as unknown[]) : [];
  const lines: string[] = [];
  for (const event of events) {
    const segs = Array.isArray(asRecord(event).segs) ? (asRecord(event).segs as unknown[]) : [];
    const line = segs.map((seg) => asString(asRecord(seg).utf8)).join("").trim();
    if (line.length > 0) lines.push(line);
  }
  return lines.join(" ");
}

/** Reads the older XML caption format, one <text> element per cue. */
function transcriptFromXml(xml: string): string {
  const lines: string[] = [];
  const pattern = /<text[^>]*>([\s\S]*?)<\/text>/g;
  let match: RegExpExecArray | null = pattern.exec(xml);
  while (match !== null) {
    const line = toPlainText(match[1] ?? "");
    if (line.length > 0) lines.push(line);
    match = pattern.exec(xml);
  }
  return lines.join(" ");
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Maps an HTTP status to the fetcher's error. */
function statusError(status: number, service: "oembed" | "videos"): SourceFetchError {
  if (status === 404) {
    return new SourceFetchError("not_found", "The YouTube video was not found", 404);
  }
  if (status === 403 || (service === "oembed" && status === 401)) {
    return new SourceFetchError("private", "This YouTube video is private or cannot be read", 403);
  }
  if (status === 429) {
    return new SourceFetchError("rate_limited", "YouTube is rate limiting requests, please try again later", 429);
  }
  return new SourceFetchError("bad_response", `YouTube returned an unexpected status ${status}`, 502);
}

export function createYouTubeFetcher(options: YouTubeFetcherOptions = {}): SourceFetcher {
  const apiKey = options.apiKey !== undefined && options.apiKey.trim().length > 0 ? options.apiKey.trim() : null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  /**
   * GET a JSON document. Retries once on 429 or 5xx after 500 ms.
   * Every failure becomes a SourceFetchError.
   */
  async function getJson(url: string, service: "oembed" | "videos", signal?: AbortSignal): Promise<unknown> {
    let lastStatus = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) await defaultSleep(RETRY_WAIT_MS);

      let response: Response;
      try {
        response = await fetchImpl(url, { headers: { accept: "application/json" }, signal });
      } catch (err) {
        throw new SourceFetchError("network", `YouTube request failed: ${String(err)}`, 502);
      }

      if (response.ok) {
        try {
          return (await response.json()) as unknown;
        } catch {
          throw new SourceFetchError("bad_response", "YouTube returned a response that is not valid JSON", 502);
        }
      }

      lastStatus = response.status;
      const retryable = lastStatus === 429 || lastStatus >= 500;
      if (!retryable || attempt === 1) break;
    }

    throw statusError(lastStatus, service);
  }

  /**
   * Reads the spoken words. Returns "" when the video has no captions, when the
   * watch page refuses the request, or when the caption body is unreadable.
   * A missing transcript is never fatal: the claim is built from what was read.
   */
  async function readTranscript(videoId: string, signal?: AbortSignal): Promise<string> {
    let page: Response;
    try {
      page = await fetchImpl(`${WATCH_URL}?v=${videoId}&hl=en`, { headers: BROWSER_HEADERS, signal });
    } catch {
      return "";
    }
    if (!page.ok) return "";

    let html: string;
    try {
      html = await page.text();
    } catch {
      return "";
    }

    const track = pickCaptionTrack(parseCaptionTracks(html));
    if (track === null) return "";
    const url = track.baseUrl.includes("fmt=") ? track.baseUrl : `${track.baseUrl}&fmt=json3`;

    let captions: Response;
    try {
      captions = await fetchImpl(url, {
        headers: { ...BROWSER_HEADERS, accept: "application/json, text/xml, */*" },
        signal,
      });
    } catch {
      return "";
    }
    if (!captions.ok) return "";

    let body: string;
    try {
      body = await captions.text();
    } catch {
      return "";
    }

    const trimmed = body.trim();
    if (trimmed.startsWith("{")) {
      try {
        return transcriptFromJson3(JSON.parse(trimmed));
      } catch {
        return "";
      }
    }
    return transcriptFromXml(trimmed);
  }

  return {
    id: "youtube",

    canHandle(url: string): boolean {
      return extractYouTubeId(url) !== null;
    },

    async fetch(url: string, fetchOptions?: { signal?: AbortSignal }): Promise<FetchedSource> {
      const videoId = extractYouTubeId(url);
      if (videoId === null) {
        throw new SourceFetchError("unsupported_url", "This is not a YouTube video URL", 422);
      }
      const canonical = canonicalUrl(videoId);
      const signal = fetchOptions?.signal;

      // oEmbed works without a key and gives the title and author name.
      const oembedRaw = await getJson(
        `${OEMBED_URL}?url=${encodeURIComponent(canonical)}&format=json`,
        "oembed",
        signal,
      );
      const oembed = asRecord(oembedRaw);
      const oembedTitle = asString(oembed.title).trim();
      const oembedAuthor = asString(oembed.author_name).trim();
      if (oembedTitle.length === 0) {
        throw new SourceFetchError("bad_response", "YouTube did not return a video title", 502);
      }

      let title = oembedTitle;
      let authorHandle: string | null = oembedAuthor.length > 0 ? oembedAuthor : null;
      let postedAt: string | null = null;
      let description = "";
      let text: string;

      const transcript = await readTranscript(videoId, signal);
      const notes: string[] = [];
      notes.push(
        transcript.length > 0
          ? `Read the spoken words from the video transcript (${transcript.length} characters).`
          : "This video has no captions we could read, so only its written text was used.",
      );

      if (apiKey === null) {
        // No key and no captions: a short title alone is not a source.
        if (transcript.length === 0 && title.length < MIN_TITLE_ONLY_CHARS) {
          throw new SourceFetchError(
            "missing_key",
            "A YouTube API key is needed to read this video's description, and this video has no captions",
            422,
          );
        }
        text = [title, transcript].filter((part) => part.length > 0).join("\n\n");
      } else {
        const videosUrl = `${VIDEOS_URL}?part=snippet&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(apiKey)}`;
        const videosRaw = await getJson(videosUrl, "videos", signal);
        const items = Array.isArray(asRecord(videosRaw).items) ? (asRecord(videosRaw).items as unknown[]) : [];
        const first = asRecord(items[0]);
        if (items.length === 0 || Object.keys(first).length === 0) {
          throw new SourceFetchError("not_found", "The YouTube video was not found", 404);
        }
        const snippet = asRecord(first.snippet);
        const apiTitle = asString(snippet.title).trim();
        description = asString(snippet.description).trim();
        const channelTitle = asString(snippet.channelTitle).trim();
        const publishedAt = asString(snippet.publishedAt).trim();

        if (apiTitle.length > 0) title = apiTitle;
        if (channelTitle.length > 0) authorHandle = channelTitle;
        if (publishedAt.length > 0) postedAt = publishedAt;
        text = [title, description, transcript].filter((part) => part.length > 0).join("\n\n");
      }

      text = clampText(text);
      if (text.trim().length < MIN_SNAPSHOT_CHARS) {
        throw new SourceFetchError(
          "empty_text",
          "The YouTube video has too little text to check a claim against",
          422,
        );
      }

      return {
        kind: "web",
        url: canonical,
        externalId: videoId,
        authorHandle,
        postedAt,
        text,
        textOrigin: "post_text",
        fetchedAt: new Date().toISOString(),
        notes,
      };
    },
  };
}
