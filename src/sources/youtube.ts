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
 * - Without an API key: the free description from the watch page player
 *   response (videoDetails.shortDescription), when YouTube serves the page.
 * - The transcript, in this order:
 *   1. Apify (paid, optional): when APIFY_TOKEN is set and the site's daily
 *      Apify cap (APIFY_YT_DAILY_LIMIT, kept in the database) is not used up.
 *      One run-sync call with a hard time limit.
 *   2. The free caption track named in the watch page. YouTube often blocks
 *      this for server and data centre addresses.
 *   3. None: the claim is built from the title and description only.
 *
 * The snapshot text is the title, the description, and the transcript, each
 * when it was read. The notes say plainly which parts were read and from where.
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
  /** Optional paid transcript reader. Left out, or an empty token, turns it off. */
  apify?: ApifyTranscriptOptions;
}

export interface ApifyTranscriptOptions {
  /** Apify API token. Sent in the Authorization header only. */
  token: string;
  /** Actor id. Defaults to L57jETyu9qT6J7bs5 (best-youtube-transcripts-scraper). */
  actorId?: string;
  /** Hard time limit for one call in milliseconds. Defaults to 60 seconds. */
  timeoutMs?: number;
  /**
   * Takes one unit of the site's daily Apify budget. Returns false when the cap
   * is reached; the call is then skipped and the free path is used.
   */
  takeBudget: () => Promise<boolean>;
}

const APIFY_API = "https://api.apify.com/v2";
export const DEFAULT_APIFY_ACTOR = "L57jETyu9qT6J7bs5";
const APIFY_TIMEOUT_MS = 60_000;
/** Extra time the HTTP call waits after the actor's own time limit (at most the limit itself). */
const APIFY_GRACE_MS = 5_000;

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

/**
 * Reads the free description from the watch page player response
 * (videoDetails.shortDescription). Empty when it is not there.
 */
export function parseShortDescription(html: string): string {
  const plain = /"shortDescription":"((?:[^"\\]|\\.)*)"/.exec(html);
  if (plain?.[1] !== undefined) {
    try {
      return String(JSON.parse(`"${plain[1]}"`)).trim();
    } catch {
      return "";
    }
  }
  return "";
}

/** The Apify run input for the transcript actors this code knows. */
export function apifyRunInput(actorId: string, videoUrl: string): Record<string, unknown> {
  if (actorId === "L57jETyu9qT6J7bs5") {
    // scrape-creators best-youtube-transcripts-scraper
    return { videoUrls: [videoUrl], bulkProcess: true, includeTimestamps: true };
  }
  if (actorId === "DbEvJZcuWFIZVIfVU") {
    return { urls: [videoUrl], includeTimestamps: true };
  }
  // Another actor: send the URL under both common field names.
  return { videoUrls: [videoUrl], urls: [videoUrl] };
}

function joinTextList(list: unknown): string {
  if (!Array.isArray(list)) return "";
  return list
    .map((entry) => (typeof entry === "string" ? entry : asString(asRecord(entry).text)))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ");
}

/** Pulls the transcript text out of one Apify dataset item. Empty when it has none. */
export function transcriptFromApifyItem(item: unknown): string {
  const record = asRecord(item);
  for (const key of ["transcript_only_text", "transcriptText", "fullTranscript", "text"]) {
    const value = asString(record[key]).trim();
    if (value.length > 0) return value;
  }
  const transcript = record.transcript;
  if (typeof transcript === "string" && transcript.trim().length > 0) return transcript.trim();
  const fromList = joinTextList(transcript);
  if (fromList.length > 0) return fromList;
  const fromNested = joinTextList(asRecord(transcript).segments);
  if (fromNested.length > 0) return fromNested;
  return joinTextList(record.segments);
}

type ApifyOutcome =
  | { status: "ok"; transcript: string }
  | { status: "off" | "cap_reached" | "empty" | "failed"; transcript: ""; detail?: string };

export function createYouTubeFetcher(options: YouTubeFetcherOptions = {}): SourceFetcher {
  const apiKey = options.apiKey !== undefined && options.apiKey.trim().length > 0 ? options.apiKey.trim() : null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apify =
    options.apify !== undefined && options.apify.token.trim().length > 0 ? options.apify : null;
  const apifyActor = (apify?.actorId ?? "").trim() || DEFAULT_APIFY_ACTOR;
  const apifyTimeoutMs = apify?.timeoutMs ?? APIFY_TIMEOUT_MS;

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
   * Paid path: one Apify actor run that returns the transcript. Never throws.
   * One unit of the site's daily Apify budget is taken before the call, so the
   * cap holds even when the call fails after Apify started (and may have charged).
   * The token goes in the Authorization header, never in the URL.
   */
  async function readTranscriptApify(videoId: string, signal?: AbortSignal): Promise<ApifyOutcome> {
    if (apify === null) return { status: "off", transcript: "" };
    let allowed: boolean;
    try {
      allowed = await apify.takeBudget();
    } catch {
      return { status: "failed", transcript: "", detail: "the daily counter could not be read" };
    }
    if (!allowed) return { status: "cap_reached", transcript: "" };

    const timeoutSeconds = Math.max(1, Math.round(apifyTimeoutMs / 1000));
    const actorPath = encodeURIComponent(apifyActor.replace("/", "~"));
    const url = `${APIFY_API}/acts/${actorPath}/run-sync-get-dataset-items?timeout=${timeoutSeconds}&format=json&clean=true`;
    // The actor gets timeoutSeconds; the HTTP call gets a few seconds more, then stops.
    const hardStop = AbortSignal.timeout(apifyTimeoutMs + Math.min(APIFY_GRACE_MS, apifyTimeoutMs));
    const combined = signal ? AbortSignal.any([signal, hardStop]) : hardStop;

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apify.token.trim()}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(apifyRunInput(apifyActor, canonicalUrl(videoId))),
        signal: combined,
      });
    } catch (err) {
      const timedOut = hardStop.aborted;
      return {
        status: "failed",
        transcript: "",
        detail: timedOut ? `no answer within the ${timeoutSeconds} second limit` : `request failed (${(err as Error).name})`,
      };
    }
    if (!response.ok) {
      return { status: "failed", transcript: "", detail: `Apify returned status ${response.status}` };
    }
    let items: unknown;
    try {
      items = (await response.json()) as unknown;
    } catch {
      return { status: "failed", transcript: "", detail: "Apify returned a response that is not valid JSON" };
    }
    const list = Array.isArray(items) ? items : [];
    for (const item of list) {
      const text = transcriptFromApifyItem(item);
      if (text.length > 0) return { status: "ok", transcript: text };
    }
    return { status: "empty", transcript: "" };
  }

  /** Free path: the watch page HTML, or null when YouTube refuses it. Never throws. */
  async function readWatchPage(videoId: string, signal?: AbortSignal): Promise<string | null> {
    let page: Response;
    try {
      page = await fetchImpl(`${WATCH_URL}?v=${videoId}&hl=en`, { headers: BROWSER_HEADERS, signal });
    } catch {
      return null;
    }
    if (!page.ok) return null;
    try {
      return await page.text();
    } catch {
      return null;
    }
  }

  /**
   * Reads the spoken words from the caption track named in the watch page.
   * Returns "" when the video has no captions, when YouTube refuses the
   * caption request, or when the caption body is unreadable.
   */
  async function readCaptions(html: string, signal?: AbortSignal): Promise<string> {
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
      let descriptionFrom: "api" | "watch page" | null = null;

      // Transcript order: Apify (when set up and under the daily cap), then
      // the free caption track on the watch page, then none.
      const paid = await readTranscriptApify(videoId, signal);
      let transcript = paid.transcript;
      let transcriptFrom: "Apify" | "YouTube captions" | null = transcript.length > 0 ? "Apify" : null;

      // The watch page is free. It is read when the transcript is still missing,
      // or when there is no API key, because it also carries the description.
      if (transcript.length === 0 || apiKey === null) {
        const html = await readWatchPage(videoId, signal);
        if (html !== null) {
          if (transcript.length === 0) {
            transcript = await readCaptions(html, signal);
            if (transcript.length > 0) transcriptFrom = "YouTube captions";
          }
          if (apiKey === null) {
            description = parseShortDescription(html);
            if (description.length > 0) descriptionFrom = "watch page";
          }
        }
      }

      const notes: string[] = [];
      notes.push(
        transcript.length > 0
          ? `Read the spoken words from the video transcript through ${transcriptFrom ?? "YouTube"} (${transcript.length} characters).`
          : "This video has no captions we could read, so only its written text was used.",
      );
      if (paid.status === "cap_reached") {
        notes.push("The paid transcript reader (Apify) reached this site's daily limit, so it was not used.");
      } else if (paid.status === "failed") {
        notes.push(`The paid transcript reader (Apify) did not work: ${paid.detail ?? "unknown error"}.`);
      } else if (paid.status === "empty") {
        notes.push("The paid transcript reader (Apify) found no transcript for this video.");
      }

      if (apiKey !== null) {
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
        if (description.length > 0) descriptionFrom = "api";
        const channelTitle = asString(snippet.channelTitle).trim();
        const publishedAt = asString(snippet.publishedAt).trim();

        if (apiTitle.length > 0) title = apiTitle;
        if (channelTitle.length > 0) authorHandle = channelTitle;
        if (publishedAt.length > 0) postedAt = publishedAt;
      } else if (transcript.length === 0 && description.length === 0 && title.length < MIN_TITLE_ONLY_CHARS) {
        // No key, no captions, no description: a short title alone is not a source.
        throw new SourceFetchError(
          "missing_key",
          "This video has no captions or description we could read, and its title is too short to check. A YouTube API key or a transcript reader is needed",
          422,
        );
      }

      const read = ["title"];
      if (description.length > 0) {
        read.push(descriptionFrom === "api" ? "description (YouTube Data API)" : "description (YouTube watch page)");
      }
      if (transcript.length > 0) read.push(`transcript (${transcriptFrom ?? "YouTube"})`);
      notes.push(`What was read: ${read.join(", ")}.`);

      let text = [title, description, transcript].filter((part) => part.length > 0).join("\n\n");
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
