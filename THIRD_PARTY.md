# Third-party credits

Code is copied only from projects licensed MIT, Apache-2.0 or BSD, with the notice kept. Everything else below is an idea, rebuilt in this repo.

| # | Project | License | What we took | How |
|---|---|---|---|---|
| 1 | Shillboard (SannyDermawan/Shillboard) | MIT | Following a public Telegram call channel and scoring its calls | Concept. Its reader and scoring code are TypeScript, written for its own schema, so ours is new code against our data model |
| 2 | Call Lock (Merradou-Abderrahmane/call-lock) | no license | One follow button for Telegram and X; reading calls in any writing style | Idea only |
| 3 | struk (WolfurX/struk) | MIT | Forward a post to a bot and get the check back; a receipt per check | Idea only, not built yet |
| 4 | Scry (OpeyemiMoses/scry) | MIT | Slow start (`n / (n + k)`), Wilson confidence range, a minimum of settled claims before a tier | Maths, reimplemented in `src/scoring/` |
| 5 | Whistle (SannyDermawan/Whistle-) | no license | Up to three quick questions to make a vague claim exact; "no contest" | Idea only |
| 6 | PutUp (adetyaz/conviction-markets) | no license | Short-dated demo claims; a share picture per claim | Idea only |
| 7 | DAMMA Claim Check (ladypantufas/damma-claim-check) | Apache-2.0 | Two models extract separately; a claim only one found goes to a person | Idea, planned |
| 8 | Nope (Aboys25/nope-receipts) | MIT | Every profile shows its biggest misses | Idea, built into the profile page |
| 9 | Long Tail Agent (kangaroo97/coingecko-longtail-agent) | MIT | Settle rules frozen and versioned | Idea, built as resolver versioning |
| 10 | Called It (alexvxonchain/called-it), Tailcast (Wilivms/tailcast) | MIT, Apache-2.0 | Rebuild a Trust ID from chain records alone | Idea, later step |
| 11 | SATI (cascade-protocol/sati), 8004-solana (QuantuLabs/8004-solana) | Apache-2.0, MIT | Publishing an agent's Trust ID where other apps look | Idea, later step |
| 12 | Recall (recallnet/js-recall) | no license | A rating fades when someone stops taking part | Idea, later step |
| 13 | Metaculus (Metaculus/metaculus), Fatebook (sage-future/fatebook) | BSD-2, MIT | Reputation computed as of the moment of the vote; an embeddable card | Idea |
| 14 | Kleros (kleros/kleros-v2), Truth Post (proveuswrong/contracts-tp) | MIT | A jury resolver for claims no data feed can decide | Idea, later step |
| 15 | X Community Notes (twitter/communitynotes) | Apache-2.0 | Agreement counts more from raters who usually disagree | Idea, offline later |
| 16 | CallScore (call-score.com) | closed | A confidence floor for the AI; no rank before enough calls | Published method only, no code exists to see |
| 17 | Claimify (arXiv 2502.10855) | paper | Splitting a long text into separate claims | Method, planned |

Libraries: express, better-sqlite3, zod, canonicalize (RFC 8785), big.js, helmet, express-rate-limit, cheerio, @solana/kit, @solana-program/memo. Their licenses are in `node_modules` after install.
