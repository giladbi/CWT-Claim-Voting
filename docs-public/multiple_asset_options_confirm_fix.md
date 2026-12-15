# Multiple asset options blocked confirmation

**Date:** 2026-12-15
**Scope:** `src/claims/intake.ts`, `src/claims/confirm.ts` (no change), `tests/helpers/harness.ts`, `tests/bugs/2026-12-15_multiple_asset_options_confirm_fix.test.ts`

## What happened

The first real claim against live CoinGecko could not be created. The AI check passed, the asset search found the coin, and the draft page showed the rule, but the confirm call answered:

```json
{"error":{"code":"not_confirmable","message":"That claim cannot be confirmed yet."}}
```

## Why

1. The text mentioned Solana, and the CoinGecko search for `solana` returns two coins: `solana` (rank 7) and `barbiecrashbandicootrfk88`, a junk token whose symbol is also `SOLANA` (rank 5516).
2. `resolveAsset` treats two equal matches as "the submitter chooses" and returns options instead of one asset.
3. `buildCryptoRule` then returned `{ assetOptions }` with no rule, and intake stored the candidate with `rule: null`.
4. `confirmDraft` refuses any candidate without a rule, before it ever reaches the code that would build the rule from the picked coin. So the pick could never be applied.

The unit and API tests never caught it because the fake CoinGecko search returned one match per coin.

## The fix

| # | Change | File |
|---|---|---|
| 1 | When several coins match, keep the best ranked one as a provisional asset, so a rule always exists, and still return the options | `src/claims/intake.ts` |
| 2 | `buildCryptoRule` now always returns `{ rule, ruleText, assetOptions }` instead of a union | `src/claims/intake.ts` |
| 3 | Intake stores the provisional rule and the options together | `src/claims/intake.ts` |
| 4 | Confirm keeps overriding the asset when the submitter picks one, and asks for a pick when options exist and none was sent (`need_asset_choice`, 422) | `src/claims/confirm.ts` (unchanged, now reachable) |
| 5 | `makeHarness` takes an optional `searchResults` so a test can force several matches | `tests/helpers/harness.ts` |

## Test

`tests/bugs/2026-12-15_multiple_asset_options_confirm_fix.test.ts`, 4 cases:

| # | Case | Expected |
|---|---|---|
| 1 | Draft with two matching coins | `rule` not null, provisional asset `solana`, 2 options |
| 2 | Confirm picking the junk token | 201, claim rule asset is the junk token, target and direction kept |
| 3 | Confirm with options but no pick | 422 `need_asset_choice` with the options |
| 4 | Single match, no pick | 201, asset `solana` |

Result: 4 of 4 pass, and the whole offline suite is 99 tests in 9 files.

## Live check after the fix

Same text against real CoinGecko and real Fireworks:

| # | Step | Result |
|---|---|---|
| 1 | `POST /api/v1/claims/check` | `checkable: true`, rule `Solana (SOL) will be at or above $50 on 15 Dec 2026 at 14:27 UTC.`, options `solana`, `barbiecrashbandicootrfk88` |
| 2 | `POST /api/v1/drafts/:id/confirm` with `asset_id: solana` | 201, claim `c_he3ext75am` |
| 3 | Vote from a second Trust ID | 201, share at vote 5000, tally 1 right |

## Note for the product

A junk token can still appear in the option list. It is ranked last and never the default, but a cleaner rule (for example, hide options below rank 1000 unless the symbol matches exactly) is worth adding before the public launch. It is not needed for the hackathon.
