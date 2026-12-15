// Reproduces the free YouTube reading bug: no API key, videos that have captions.
import { createYouTubeFetcher } from "../../src/sources/youtube.js";
const f = createYouTubeFetcher({});
for (const id of ["dQw4w9WgXcQ", "jNQXAC9IVRw"]) {
  try {
    const r = await f.fetch(`https://www.youtube.com/watch?v=${id}`);
    console.log(id, "OK textLen", r.text.length, "author", r.authorHandle, "postedAt", r.postedAt, "notes", JSON.stringify((r as unknown as {notes?: unknown}).notes ?? (r as unknown as {log?: unknown}).log ?? null));
    console.log("  text:", r.text.slice(0, 120).replace(/\n/g, " | "));
  } catch (e) {
    console.log(id, "THROW", (e as {code?: string}).code, (e as Error).message);
  }
}
