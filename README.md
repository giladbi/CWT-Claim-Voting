# Trust ID: an open trust layer for claims and the people who make them

An open source trust layer for claims and the people who make them. Voters are rated too: a Right or Wrong position taken before the outcome moves the voter's own credibility, up or down. One Trust ID covers claim makers, voters and AI agents, and the same number is readable through an open API. Crypto price claims settled by CoinGecko are the first kind of claim, not the product: the core does not change for the next resolver.

**Live demo:** https://trust.crowdwisdom.tech · **Video (2:09):** https://youtu.be/0tPKfUUcXjk · **A record on Solana devnet:** [verify page](https://trust.crowdwisdom.tech/verify/r_yycksrb6t6), [transaction](https://explorer.solana.com/tx/5Y3qEySoaNkNKVi4gNVq1wQWV79zkPwnMKUcHQix3DiARqzqkkCc5o1Xo3iDMZqXifxsYt5xPwYVFSTaTgxDPzHJ?cluster=devnet)

![CrowdWisdom Trust Layer flow chart](docs-public/diagrams/flow-chart.svg)

*The flow chart: Human, AI agent, Engine, Resolvers and Solana, left to right. Open `docs-public/diagrams/flow-chart.html` for the interactive version, and `docs-public/diagrams/what-lives-where.html` for what is stored where.*

**Agents: start with [AGENTS.md](AGENTS.md).**

## 1. What works today

| # | What | Status | Where it is proved |
|---|---|---|---|
| 1 | Submit a claim in plain English, or paste a link to an X post, a YouTube video or a Telegram post | Working | `/submit` and `/submit/third` in `src/web/routes.ts`, intake in `src/claims/intake.ts` |
| 2 | AI check: the model turns the text into a statement and a settle rule, then every field is validated and every quote must appear in the saved source text | Working | `src/checker/fireworks.ts`, `src/claims/validate.ts`, `src/claims/quote.ts` |
| 3 | Confirm: nothing is public until the submitter approves the wording and the rule, and the rule is then locked | Working | `/draft/:id` in `src/web/routes.ts`, `src/claims/confirm.ts` |
| 4 | Vote: one free Right or Wrong position before positions close, with the crowd split saved at that moment | Working | `/c/:id` in `src/web/routes.ts`, `src/votes/votes.ts` |
| 5 | Settle with a live CoinGecko price, by the locked rule | Working | `src/resolvers/coingeckoPrice.ts`, `src/settle/job.ts` |
| 6 | Score both sides: the voter and the claim maker both move | Working | `src/scoring/basicScore.ts` |
| 7 | Write a receipt hash to Solana devnet | Working | `src/receipts/build.ts`, `src/anchor/solanaMemo.ts`, `src/anchor/job.ts` |
| 8 | Verify page: read the transaction back and recompute the hash | Working | `/verify/:id` in `src/web/routes.ts`, `scripts/verify-receipt.mjs` |
| 9 | Sign in with a Solana wallet: the wallet signs a one-time message (no transaction), the server checks the ed25519 signature and links the Trust ID to the address | Working | `/join`, `GET /api/v1/auth/solana/nonce`, `POST /api/v1/auth/solana`, `src/identity/solana.ts`, `tests/identity/solana_auth.test.ts` |

### How the score moves

A new Trust ID starts at 1,000 points. A settled position or claim moves it by up to 20 points, against the crowd share on the side you took.

- Rise = 20 x (1 - the crowd share on your side).
- Drop = 20 x the crowd share on your side.

| Crowd on your side | If right | If wrong |
|---|---|---|
| 95% | +1 | -19 |
| 50% | +10 | -10 |
| 20% | +16 | -4 |

A slow start pulls the number toward 1,000 until claims settle, by `n / (n + 5)`. There is no rank and no extra vote weight below 10 settled claims. A Void outcome moves nothing. Participation adds 0.2 point per accepted action, at most 1 point per UTC day. The public rule is `basic-score-v1` in `src/scoring/basicScore.ts`.

## 2. How the CoinGecko API is used

The app talks to CoinGecko through one client, `src/coingecko/client.ts`. The key type selects the host and the header.

| # | Endpoint | Where | Use |
|---|---|---|---|
| 1 | `GET /search` | `src/coingecko/client.ts`, called from `src/claims/intake.ts` | Finds the coin named in a claim; offers up to 3 choices when several coins match |
| 2 | `GET /coins/markets` | `scripts/agents-claim.ts` | The market list the AI agents read before they state a claim; pages 1 and 2 at 250 per page, so ranks 1 to 500 |
| 3 | `GET /simple/price` | `src/web/routes.ts` | The live price shown next to an open claim |
| 4 | `GET /coins/{id}/market_chart/range` | `src/resolvers/coingeckoPrice.ts` | The settlement itself: the deciding price point and a SHA-256 of the price series are saved in the record |

The price resolver also accepts an `onchain_token` rule that reads `GET /onchain/networks/{network}/pools/{pool}/ohlcv/minute`. No demo claim uses that branch.

**Demo plan and pacing.** `COINGECKO_KEY_TYPE=demo` (the default) uses `https://api.coingecko.com/api/v3` and the `x-cg-demo-api-key` header. `pro` uses `https://pro-api.coingecko.com/api/v3` and `x-cg-pro-api-key`. The Demo plan allows about 30 calls per minute. The client keeps at least 2,200 ms between calls, module-wide, and the live suite runs one file at a time for the same reason.

**Rate limit handling.** Calls are retried on 429 and 5xx up to 3 times, with waits of 1,000, 2,000 and 4,000 ms. Other 4xx responses fail at once. Every real call increments a per day counter in `cg_calls`, shown on the admin page as calls today.

**Attribution.** Every page that shows a price shows `Price data by CoinGecko`, linked to coingecko.com. The page footer also says: "Credibility is a rating, not money: nothing is paid out. Price data by CoinGecko where prices are shown."

## 3. How Solana is used

- **Memo program.** Each settled claim writes one Memo transaction with `@solana-program/memo` (v4) through `@solana/kit`. The transaction is version 0, paid by the anchor keypair, sent without waiting for confirmation, then read back with `getTransaction`.
- **Receipt hash.** The full record is built as canonical JSON (RFC 8785) and hashed with SHA-256. The on chain memo is:

```
cwt-trust:v1:<receipt id>:<sha256>
```

- **What the record holds.** The claim, the locked rule, the outcome, the deciding CoinGecko price point, the hash of the price series, every position with the crowd split at the moment of the vote, and every score change. Participants appear by Trust ID, never by name, email or address.
- **Wallet sign in.** Users can sign in with a Solana wallet (signed message, no transaction). The server checks the ed25519 signature with `@solana/kit`, a 5 minute single use nonce and the domain, in `src/identity/solana.ts`.
- **Cluster.** `SOLANA_CLUSTER` defaults to `devnet` and `SOLANA_RPC_URL` defaults to `https://api.devnet.solana.com`.
- **Verifier.** `/verify/<receipt id>` reads the memo from the chain and recomputes the hash in the page. The standalone script does the same with no app code and no keys:

```
npm run verify -- <receipt id or URL>
node scripts/verify-receipt.mjs <receipt id or URL> --base https://your-host
```

It prints three lines: record hash, memo found, hashes match.
- **Keypair.** The default path is `./.keys/anchor-devnet.json`, from `SOLANA_KEYPAIR_PATH`. The folder is git-ignored. `npm run solana:keygen` writes a 64 byte keypair with mode 0600 and prints only the public address. `npm run solana:airdrop` asks the RPC faucet for test SOL; that faucet can be closed, and the notes in `docs-public/devnet_sol_faucet_notes.md` record what worked. On a host, `SOLANA_KEYPAIR_JSON` can carry the keypair instead of a file.

## 4. Source intake: X, YouTube, Telegram

When the submitter pastes a recognised URL, the fetcher reads the source before the model runs. The model sees the fetched text, never the submitter's summary. The snapshot, its SHA-256, the author and the post time come from the fetch. A candidate quote that is not word for word inside the snapshot is dropped. The registry is `src/sources/registry.ts`. Source intake is off in mock mode, because it reads outside pages.

| # | Source | What is read | Key needed | Honest limits |
|---|---|---|---|---|
| 1 | X | Post text, author handle, and post time through the X API v2 path; post text and author handle through the public oEmbed path | `X_BEARER_TOKEN` optional | Without a token the oEmbed path is used and it has no post time. The bearer path has never been run against the live API; the tests use fixtures |
| 2 | YouTube | Title and channel from oEmbed; description, channel title and publish time from Data API v3; the spoken words from the caption track on the watch page | `YOUTUBE_API_KEY` optional | The transcript depends on the caption endpoint and YouTube can refuse it. When refused, the source is the title and description only, with a note saying no transcript was read. Without a key and without captions, a short title is refused rather than turned into a thin claim |
| 3 | Telegram | Post text, author name and post time from the public `https://t.me/s/<channel>` preview page, parsed with cheerio | None | Public channels only, and only posts the preview page still renders. A photo only post is refused |

A `general_fact` claim with evidence URLs gets an `evidence-quote` rule. At the deadline the resolver fetches each named https page and looks for the exact quoted string, after whitespace is collapsed. Every string found means right. Any string missing means wrong. A page that cannot be read means void, with the failing URL in the reason. It never decides on evidence it could not read. A bot block page that answers 200 is read as a normal page and is not detected.

## 5. Quick start

Prerequisites: Node 22 or newer and npm. On Windows, use PowerShell for the copy step.

```powershell
npm ci
Copy-Item .env.example .env
```

Fill `.env`. These variables are required:

| # | Variable | Needed for |
|---|---|---|
| 1 | `SESSION_SECRET` | Signs the Trust ID cookie. Any long random string |
| 2 | `ADMIN_TOKEN` | The admin page |
| 3 | `FIREWORKS_API_KEY`, `FIREWORKS_MODEL_CHECK` | The AI check, through a Fireworks platform key |
| 4 | `COINGECKO_API_KEY` | Prices and settlement |
| 5 | `COINGECKO_KEY_TYPE` | `demo` or `pro`; defaults to `demo` |
| 6 | `SOLANA_CLUSTER`, `SOLANA_RPC_URL`, `SOLANA_KEYPAIR_PATH` | Anchoring; the defaults are devnet, the public devnet RPC, and `./.keys/anchor-devnet.json` |

Storage: `DB_CLIENT` is `postgres` by default and then needs `DATABASE_URL`; set `DB_CLIENT=sqlite` to use a local file at `DATABASE_PATH` instead.

Optional: `X_BEARER_TOKEN`, `YOUTUBE_API_KEY`, `BASE_URL`, `PORT`, `MOCK_EXTERNAL`, `JOBS_ENABLED`, `FRAME_ANCESTORS`, `SOLANA_KEYPAIR_JSON`, `GOOGLE_CLIENT_ID` (Google sign in), `FIREBASE_PROJECT_ID` (Firebase Auth tokens). Defaults are in `src/config.ts`.

Then build and start:

```powershell
npm run build
npm start
```

Open `http://localhost:3000` (or your `BASE_URL`). The schema is applied on first start, to Postgres when `DATABASE_URL` is set, or to the SQLite file at `DATABASE_PATH` when `DB_CLIENT=sqlite`. Joining with a handle creates a Trust ID. `npm run dev` runs the same app in watch mode.

No keys at hand? Set `MOCK_EXTERNAL=1` before starting. The app runs on fakes, every page shows `Mock mode: not real data`, and source intake is off.

```powershell
$env:MOCK_EXTERNAL = "1"; npm start
```

## 6. Tests

| # | Command | What it covers |
|---|---|---|
| 1 | `npm test` | The offline suite: unit tests for scoring, vote weight, receipts and canonical JSON, the CoinGecko price resolver, and the checker; API tests for intake, confirm, vote, settle, guards and multi pick confirm; source fetchers and the fact resolver against fixtures; the bug regression tests. No network |
| 2 | `npm run test:live` | Real Fireworks check calls, real CoinGecko calls, and a real Solana devnet Memo send and read back. Tests skip themselves when a key or devnet SOL is missing. Files run one at a time because of the CoinGecko Demo limit |
| 3 | `npm run typecheck` | TypeScript with no emit |
| 4 | `npm run scan:text`, `npm run scan:secrets` | Text rules (no em dash, wording) and a key scan |

## 7. Screenshots

Taken from a running instance with real CoinGecko prices and Solana devnet. The claim shown was made as a live check.

**Home: counters, open claims and settled claims**

![Home page](docs-public/screenshots/01_home.png)

**Submit: your own claim, or a claim someone else made**

![Submit page](docs-public/screenshots/02_submit.png)

**Settled claim: the rule, the deciding CoinGecko price and the Solana record**

![Settled claim page](docs-public/screenshots/05_claim_settled.png)

**Verify: the record hash is recomputed and compared with the memo on Solana**

![Verify page](docs-public/screenshots/07_verify.png)

## 8. Project layout

```
src/
  api/          JSON API under /api/v1
  web/          server rendered pages
  admin/        admin page
  claims/       intake, validation, quote check, confirm
  checker/      Fireworks checker and fakes
  coingecko/    CoinGecko HTTP client and fake
  resolvers/    coingecko-price and evidence-quote resolvers
  sources/      X, YouTube and Telegram fetchers
  scoring/      basic-score-v1
  settle/       settlement job
  receipts/     record build, canonical JSON, hash, verify
  anchor/       Solana Memo anchor and anchor job
  db/           Postgres and SQLite schema, drivers and repositories
scripts/        agents, jobs, keygen, verifier, source probe
tests/          unit, api, sources, resolvers, live, bugs
docs-public/    deploy guide, integration guide, source intake notes, faucet notes
```

## 9. What is not built yet

1. There is no sign in. Identity is a handle in a signed cookie, so clearing the cookie means a new Trust ID.
2. There is no reviewer resolver. A general fact without evidence URLs records positions but moves no score.
3. There is no mainnet deployment. The demo runs on devnet, and mainnet is a configuration change that has not been run.
4. There are no per voter Merkle proofs. One receipt hash covers one settled claim.
5. The live X API path is not verified. X is tested against fixtures only, and no bearer token call has been made against the live API.
6. The YouTube transcript is not guaranteed. It depends on the caption endpoint and can be refused, and bot block pages are not detected.
7. Telegram reads public preview pages only. Private channels and photo only posts are refused.
8. The `onchain_token` price rule is implemented but no demo claim uses it.
9. No public demo URL or video is recorded in this README yet. The QA report keeps hosting as an open item.
10. There are no user accounts, email, password reset, or profile editing beyond the handle.

License: MIT, see `LICENSE`.
