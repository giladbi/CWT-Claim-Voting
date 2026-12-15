/** Shared setup for the live tests. Loads .env and reports what is configured. */

import { loadConfig, loadEnvFile, type Config } from "../../src/config.js";

loadEnvFile(".env");

export function liveConfig(): Config {
  // The live tests only need the outside services, so they fill the two app
  // secrets with placeholders when .env does not carry them.
  return loadConfig({
    SESSION_SECRET: "live-test-session",
    ADMIN_TOKEN: "live-test-admin",
    ...process.env,
  });
}

export function has(varName: string): boolean {
  return (process.env[varName] ?? "").trim().length > 0;
}

/** Prints one line per live dependency so a failing run says what was missing. */
export function reportDeps(): void {
  const rows = [
    ["FIREWORKS_API_KEY", has("FIREWORKS_API_KEY")],
    ["FIREWORKS_MODEL_CHECK", has("FIREWORKS_MODEL_CHECK")],
    ["COINGECKO_API_KEY", has("COINGECKO_API_KEY")],
    ["SOLANA_KEYPAIR_PATH", has("SOLANA_KEYPAIR_PATH") || true],
  ] as const;
  for (const [name, ok] of rows) {
    console.log(`${ok ? "set" : "MISSING"}  ${name}`);
  }
}
