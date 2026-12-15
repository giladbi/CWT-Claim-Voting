// One real Apify transcript read through the app's YouTube source (2026-12-15).
// Run by hand: APIFY_TOKEN=... npx tsx tests/live/youtube_apify_once.live.ts <video-url>
// Not part of `npm test` (costs about $0.002 per video).
import { createYouTubeFetcher } from "../../src/sources/youtube.js";

const url = process.argv[2] ?? "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const token = process.env.APIFY_TOKEN ?? "";
if (!token) throw new Error("APIFY_TOKEN is not set");
const fetcher = createYouTubeFetcher({ apify: { token, timeoutMs: 90_000, takeBudget: async () => true } });
const r = await fetcher.fetch(url);
console.log("chars", (r.text ?? "").length);
console.log("notes", JSON.stringify(r.notes ?? []));
console.log("start", (r.text ?? "").slice(0, 160).replace(/\s+/g, " "));
