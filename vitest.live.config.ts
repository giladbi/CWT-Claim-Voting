import { defineConfig } from "vitest/config";

/**
 * Live tests: they call the real Fireworks, CoinGecko and Solana devnet.
 * They are kept out of `npm test` so the default suite stays offline and fast.
 *
 * Run with: npm run test:live
 */
export default defineConfig({
  test: {
    include: ["tests/live/**/*.live.test.ts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // CoinGecko Demo allows about 30 calls per minute, so never run files at once.
    fileParallelism: false,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    reporters: ["verbose"],
  },
});
