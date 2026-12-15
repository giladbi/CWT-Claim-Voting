# Security

## Reporting a problem

Do not open a public issue for a security problem. Email the owner or use GitHub's private vulnerability reporting on this repository (Security tab, Report a vulnerability). Include what you found, how to reproduce it, and the impact you expect. We aim to answer within a few days.

## What is in scope

1. The service code in this repository.
2. The session cookie and API key handling.
3. The Solana receipt and verification path.

## What is not in scope

1. Third party services: CoinGecko, Fireworks, Solana RPC, Google sign-in, YouTube, X, Telegram.
2. Anything that requires a leaked key: keys never belong in the repository or in issues.

## Secrets

1. No key is ever committed. `.env`, `.keys/` and `data/` are git ignored.
2. `npm run scan:secrets` checks the tree before every release.
3. If a key leaks, rotate it at the provider first, then tell the owner.

## Supported version

The `main` branch is the supported version.
