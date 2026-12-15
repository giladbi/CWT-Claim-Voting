# Contributing

Thanks for helping. This file is short on purpose.

## Before you start

1. Read `README.md` for what the project does and `AGENTS.md` for how to run it.
2. Open an issue for anything larger than a typo, so we agree on the shape first.

## Local setup

1. Node 22 or higher.
2. `npm ci`
3. `cp .env.example .env` and fill the values. Never commit `.env`.
4. `npm run build` and `npm start`, or `npm run dev` for watch mode.

## Checks that must pass

1. `npm run typecheck`
2. `npm test` (runs on SQLite, no network)
3. `npm run scan:secrets`
4. `npm run scan:text` (no em dashes, no money wording in product copy)

## Code rules

1. TypeScript strict, ESM, `.js` suffix on relative imports.
2. New behaviour needs a test under `tests/`. Bug fixes go in `tests/bugs/`.
3. Database changes touch both `src/db/schema.sql` and `src/db/schema.postgres.sql`.
4. New claim kinds get their own resolver in `src/resolvers/` and register themselves.
5. New sources get their own fetcher in `src/sources/` and register in `src/sources/registry.ts`.
6. Plain English comments. No em dashes anywhere.

## Commits

1. One subject line in the imperative, then a short body if needed.
2. Keep secrets and personal data out of commits and issues.

## License

By contributing you agree your work is released under the MIT license in `LICENSE`.
