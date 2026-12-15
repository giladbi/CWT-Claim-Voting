# Source intake for X, YouTube and Telegram, plus an evidence based fact resolver

**Date:** 2026-12-15
**Scope:** claims can now be made from a link to an X post, a YouTube video or a Telegram channel post, and fact claims can be settled by the words on a page they name.

## Why

The MVP only read claims typed or pasted by the submitter. The product promise is that the crowd validates what other people already said, so the text has to come from the source itself, not from the submitter's summary. The submitter's summary is exactly the thing that could be wrong.

## What was added

| # | Piece | File | How it reads the source | Key needed |
|---|---|---|---|---|
| 1 | X post intake | `src/sources/x.ts` | X API v2 with a bearer token, otherwise the public oEmbed endpoint | no for oEmbed |
| 2 | YouTube intake | `src/sources/youtube.ts` | oEmbed for title and channel, the caption track for the spoken words, Data API v3 for the description | no for the transcript, yes for the description |
| 3 | Telegram intake | `src/sources/telegram.ts` | public `t.me/s/<channel>` preview page, parsed with cheerio | no |
| 4 | Fact resolver | `src/resolvers/generalFact.ts` | fetches the evidence URLs named in the rule and looks for exact quoted text | no |
| 5 | Registry | `src/sources/registry.ts` | one list of fetchers, mirrors the resolver registry | none |

## The YouTube transcript

A spoken claim is the common case for a video, so the transcript is read, not just the title.

1. The watch page is fetched with a browser user agent. It carries the caption track list.
2. The track list appears in two shapes on real pages: plain JSON, and an escaped JSON string where every quote is written `\"`. Both are parsed.
3. The best track is chosen: a human English track first, then any English track, then whatever exists.
4. The track is fetched in the `json3` format, with the older XML caption format as a fallback.
5. The snapshot becomes title, description when a key exists, then transcript. A 60,000 character budget covers a long video.

The checker then reads that whole text and proposes the claims inside it. When a video has several checkable claims, the draft page lists them all with a tick box each, plus Select all and Select none, and one confirm turns every ticked claim into its own open claim.

When the caption endpoint refuses the request, the fetch still succeeds with the title and description, and the source carries a note saying no transcript was read. That is a real limitation and it is visible, not hidden.

## How intake changed

`runCheck` now reads a recognised source URL before it calls the model:

1. A fetcher that claims the URL is asked for the text.
2. The model sees the fetched text, never the submitter's summary.
3. The saved snapshot, its SHA-256, the author, the post time and the external id all come from the fetch.
4. A refusal from a fetcher becomes a clear 422 with a code: `private`, `missing_key`, `not_found`, `rate_limited`, `network`, `empty_text`.
5. A URL no fetcher recognises keeps the old behaviour: the pasted text is the snapshot.

Quote verification is unchanged and now has real teeth: a candidate whose quote is not word for word inside the fetched snapshot is dropped.

## The fact resolver

Rule shape:

```json
{
  "statement": "The team said the launch is in March",
  "evidence": [{ "url": "https://example.com/announcement", "must_contain": ["the launch is in March"] }],
  "deadline": "2026-12-22T00:00:00Z"
}
```

Behaviour:

| Situation | Verdict |
|---|---|
| Before the deadline | pending |
| Every required string found in every evidence page | right |
| Any required string missing | wrong |
| Any evidence page unreadable (network, non 2xx) | void, with the failing URL in the reason |

It never decides on evidence it could not read, and it never guesses. Comparison is exact and case sensitive after whitespace is collapsed.

Intake builds this rule automatically for a `general_fact` candidate when the submitter supplies evidence URLs and the model supplies a quote. The quote becomes the required string.

## Live verification

Run against real pages on 2026-12-15 with `npx tsx scripts/probe-sources.ts`:

| Check | Result |
|---|---|
| Telegram `t.me/telegram/100` | OK, author "Telegram News", posted 2019-01-21, 630 characters |
| Telegram `t.me/telegram/30` | refused, that post is a photo with no text |
| YouTube `dQw4w9WgXcQ` without a key | OK, title only, 68 characters. The watch page parsed 6 caption tracks, but the caption endpoint answered 429 from this machine, so no transcript came back here |
| Fact resolver on a Wikipedia page | right, 243217 bytes, `text_sha256` recorded |
| X oEmbed | not verified live: no tweet URL was available to test with, and the tests use fixtures |

## Tests

| Suite | Result |
|---|---|
| `tests/sources/x_source.test.ts` | 15 pass |
| `tests/sources/youtube_source.test.ts` | 11 pass |
| `tests/sources/telegram_source.test.ts` | 10 pass |
| `tests/resolvers/general_fact.test.ts` | 8 pass |
| `tests/sources/source_intake.test.ts` | 4 pass, wiring end to end through the HTTP API |
| Whole offline suite | 147 pass in 14 files |
| `npx tsc --noEmit` | clean |

## Limits, stated plainly

1. The transcript depends on YouTube's caption endpoint. It answered 429 for this machine's address, so the transcript path is proven against fixtures and against a live watch page parse, but not end to end from here. On a different host it may well work; that is unproven until it is run there.
2. A video with no captions, and no key, gives a title only source, and a short title is refused rather than turned into a thin claim.
3. X is verified against fixtures only. The bearer token path has never been run against the live API.
4. A page that answers 200 with a bot block page is read as a normal page and can produce a wrong verdict. There is no block page detection.
5. The fact resolver treats the rule deadline as the settlement moment and ignores the claim's own close time.
6. Telegram can only read public channels, and only posts the preview page still renders.
