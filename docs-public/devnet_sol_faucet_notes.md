# Getting devnet SOL when every faucet is closed

**Date:** 2026-12-15
**Scope:** operations only, no product code. Anchor wallet `XcQdBmNKEVUKp7kRcUqTykyXUXv3wF7DZpf3xLqpuJ1`, second wallet `4sBwfjKVV3oJ5sgHJ5DdNSTYZdLb5k8TFLtRgtXzHNVu`.

## Why this note exists

The record step needs one Solana transaction. A transaction fee is 5000 lamports, so 0.0001 SOL is enough for the whole demo. Getting even that was the hardest part of the day.

## What does not work, as of 2026-12-15

| # | Route | Result |
|---|---|---|
| 1 | RPC faucet, `solana airdrop`, our `npm run solana:airdrop` | "The RPC faucet is closed on this cluster" |
| 2 | solfaucet.com | proxies the same closed RPC faucet, error shown to the user |
| 3 | jumpbit.io | "The jumpbit devnet faucet is empty right now" |
| 4 | faucet.solana.com, no GitHub | request refused |
| 5 | faucet.solana.com, connected GitHub | "Github account is too new" (a fresh account cannot pass) |
| 6 | Solana proof of work faucet, published crate | `cargo install devnet-pow` fails: it pins solana 1.14, which pins `wasm-bindgen` 0.2.83, which current Rust refuses |
| 7 | Proof of work faucet network | 24 faucets listed, 22 have 0 SOL, one has 0.0009 SOL (reward 0.019, unusable), one has 0.9997 SOL |

## What was built to try route 7

| # | Step | Detail |
|---|---|---|
| 1 | Rust | installed with rustup, minimal profile, toolchain 1.85.0 (1.100 refuses the old `wasm-bindgen`, 1.75 lacks edition 2024) |
| 2 | Source | `git clone https://github.com/jarry-xiao/proof-of-work-faucet` |
| 3 | Patch | `cargo update -p time@0.3.21 --precise 0.3.36`, because `time` 0.3.21 hits the Rust 1.80 inference break |
| 4 | Build | `CARGO_TARGET_DIR=D:/cargo-build cargo +1.85.0 build --release -p devnet-pow` (target on D:, C: has 1.6 GB free) |
| 5 | Solana CLI config | the tool needs one even without the CLI: `C:\Users\USER\.config\solana\cli\config.yml` with `json_rpc_url` and `keypair_path` |
| 6 | Run | `devnet-pow mine -d 2 --reward 0.0000001 -t 100000 --no-infer -k <keypair> -u dev` |

## Where it stands

The only funded faucet (difficulty 2, reward 100 lamports per proof) answers "airdrop request failed. This can happen when the rate limit is reached", on the first wallet and on a fresh wallet, so the throttle is per IP or per faucet, not per wallet. A retry loop is running.

## What worked

`https://0tx.io/drip`, a devnet faucet built for agent wallets. No account, no captcha, no GitHub.

```
POST https://0tx.io/drip/v1/sol
{"devnet_address": "XcQdBmNKEVUKp7kRcUqTykyXUXv3wF7DZpf3xLqpuJ1"}
```

| # | Detail | Value |
|---|---|---|
| 1 | Amount | 0.1 SOL, once per address per 24 h |
| 2 | Funding transaction | `4QyzsdmuKTZuuGwKYqzoLJKL22tj51SSMx7QgQ12s7GHRsb5giF2a9BwyrJAqd618GnEnB7SU97C8SUSYzPJA4fC` |
| 3 | Balance after | 100,000,000 lamports |
| 4 | Enough for | about 20,000 memo transactions |

## The first record on devnet

| # | Item | Value |
|---|---|---|
| 1 | Receipt | `r_iiz5zx423h` |
| 2 | Memo transaction | `2ZtiaJw4QeQ6RmvBY9cZ4kRsLHT1YKMkn7v8mtdUu2DUujKc3YpbHZREAnC2u3VaA478njdSva8JQVjDQZo8HZV4` |
| 3 | Memo text | `cwt-trust:v1:r_iiz5zx423h:c6064b62e858c7b6414835e4a906ffecc956dab4ce3fed35fcf6e68977de1306` |
| 4 | Standalone verifier | `PASS` record hash, `PASS` memo found on Solana, `PASS` hashes match |

## Fallbacks, in order

1. Wait for the proof of work faucet to refill and retry the loop.
2. A free account at a provider faucet (QuickNode, Alchemy, Chainstack). These need an email signup, not GitHub.
3. Ask anyone with a funded devnet wallet to send 0.0001 SOL to `XcQdBmNKEVUKp7kRcUqTykyXUXv3wF7DZpf3xLqpuJ1`. A devnet transfer costs them nothing real.

## Note

None of this touches the product. The loop, the record and the verifier are proven; only the chain write waits for lamports.
