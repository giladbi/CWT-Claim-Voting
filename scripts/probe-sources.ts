/**
 * Live smoke probe for the source fetchers. Reads real public pages, prints
 * what came back, and never invents text. Run: npx tsx scripts/probe-sources.ts
 */

import { createTelegramFetcher } from "../src/sources/telegram.js";
import { createYouTubeFetcher } from "../src/sources/youtube.js";
import { createXFetcher } from "../src/sources/x.js";
import { createEvidenceQuoteResolver } from "../src/resolvers/generalFact.js";

const cases: Array<{ label: string; url: string }> = [
  { label: "telegram", url: "https://t.me/telegram/30" },
  { label: "telegram", url: "https://t.me/telegram/100" },
  { label: "youtube", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
];

const fetchers = [
  createTelegramFetcher(),
  createYouTubeFetcher({ apiKey: process.env.YOUTUBE_API_KEY ?? "" }),
  createXFetcher({ bearerToken: process.env.X_BEARER_TOKEN ?? "" }),
];

for (const item of cases) {
  const fetcher = fetchers.find((f) => f.canHandle(item.url));
  if (!fetcher) {
    console.log(`${item.label}: no fetcher handles ${item.url}`);
    continue;
  }
  try {
    const got = await fetcher.fetch(item.url);
    console.log(
      `${item.label} OK via ${fetcher.id}: kind=${got.kind} author=${got.authorHandle ?? "-"} posted=${got.postedAt ?? "-"} chars=${got.text.length}`,
    );
    console.log(`  text: ${got.text.slice(0, 160).replace(/\s+/g, " ")}`);
  } catch (error) {
    console.log(`${item.label} FAILED: ${(error as Error).message}`);
  }
}

// The fact resolver against a page that does contain the quoted words.
const resolver = createEvidenceQuoteResolver();
const rule = resolver.validateRule({
  statement: "Wikipedia still has an article about Solana the blockchain",
  evidence: [{ url: "https://en.wikipedia.org/wiki/Solana_(blockchain)", must_contain: ["Solana"] }],
  deadline: "2026-12-15T00:00:00Z",
});
console.log(`fact resolver describe: ${resolver.describe(rule)}`);
const resolution = await resolver.resolve(
  { id: "probe", kind: "general_fact", rule, opensAt: "2026-12-14T00:00:00Z", closesAt: "2026-12-15T00:00:00Z", endAt: "2026-12-15T00:00:00Z" },
  new Date("2026-12-15T12:00:00Z"),
);
console.log(`fact resolver: ${JSON.stringify(resolution).slice(0, 400)}`);
