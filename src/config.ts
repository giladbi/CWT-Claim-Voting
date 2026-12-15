import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type CoinGeckoKeyType = "demo" | "pro";
export type SolanaCluster = "devnet" | "mainnet-beta";
export type DbClientName = "postgres" | "sqlite";

export interface Config {
  port: number;
  baseUrl: string;
  dbClient: DbClientName;
  databaseUrl: string;
  databasePath: string;
  sessionSecret: string;
  adminToken: string;
  fireworksApiKey: string;
  fireworksBaseUrl: string;
  fireworksModelCheck: string;
  fireworksModelCheckB: string;
  coingeckoApiKey: string;
  coingeckoKeyType: CoinGeckoKeyType;
  /** Optional: only needed for the X API path. Public oEmbed works without it. */
  xBearerToken: string;
  /** Optional: without it a YouTube source is its title only. */
  youtubeApiKey: string;
  /** Optional: Google OAuth client id for "Sign in with Google". Empty turns it off. */
  googleClientId: string;
  /** Optional: Firebase project id. When set, Firebase Authentication ID tokens are accepted. */
  firebaseProjectId: string;
  solanaCluster: SolanaCluster;
  solanaRpcUrl: string;
  solanaKeypairPath: string;
  /** Keypair as the JSON array, for hosts where a mounted file is awkward. */
  solanaKeypairJson: string;
  mockExternal: boolean;
  jobsEnabled: boolean;
}

const DEFAULTS = {
  PORT: "3000",
  BASE_URL: "http://localhost:3000",
  DB_CLIENT: "postgres",
  DATABASE_URL: "",
  DATABASE_PATH: "./data/app.db",
  FIREWORKS_BASE_URL: "https://api.fireworks.ai/inference/v1",
  COINGECKO_KEY_TYPE: "demo",
  SOLANA_CLUSTER: "devnet",
  SOLANA_RPC_URL: "https://api.devnet.solana.com",
  SOLANA_KEYPAIR_PATH: "./.keys/anchor-devnet.json",
  MOCK_EXTERNAL: "0",
  JOBS_ENABLED: "1",
} as const;

/** Reads .env if present, then the process environment (environment wins). */
export function loadEnvFile(path = ".env"): void {
  let text: string;
  try {
    text = readFileSync(resolve(path), "utf8");
  } catch {
    return;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/**
 * Builds the config from the environment. Errors name the variable and never
 * print a value.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const get = (name: keyof typeof DEFAULTS | string, fallback = ""): string =>
    env[name] ?? (DEFAULTS as Record<string, string>)[name] ?? fallback;

  const mockExternal = get("MOCK_EXTERNAL") === "1";
  const required = (name: string): string => {
    const value = (env[name] ?? "").trim();
    if (!value) {
      throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
  };

  const coingeckoKeyType = get("COINGECKO_KEY_TYPE");
  if (coingeckoKeyType !== "demo" && coingeckoKeyType !== "pro") {
    throw new Error("COINGECKO_KEY_TYPE must be demo or pro");
  }
  const solanaCluster = get("SOLANA_CLUSTER");
  if (solanaCluster !== "devnet" && solanaCluster !== "mainnet-beta") {
    throw new Error("SOLANA_CLUSTER must be devnet or mainnet-beta");
  }

  const port = Number(get("PORT"));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("PORT must be a whole number between 1 and 65535");
  }
  const dbClient = (env.DB_CLIENT ?? "").trim() || DEFAULTS.DB_CLIENT;
  if (dbClient !== "postgres" && dbClient !== "sqlite") {
    throw new Error("DB_CLIENT must be postgres or sqlite");
  }
  const databaseUrl = dbClient === "postgres" ? required("DATABASE_URL") : (env.DATABASE_URL ?? "");

  return {
    port,
    baseUrl: get("BASE_URL").replace(/\/+$/, ""),
    dbClient,
    databaseUrl,
    databasePath: get("DATABASE_PATH"),
    sessionSecret: required("SESSION_SECRET"),
    adminToken: required("ADMIN_TOKEN"),
    fireworksApiKey: mockExternal ? (env.FIREWORKS_API_KEY ?? "") : required("FIREWORKS_API_KEY"),
    fireworksBaseUrl: get("FIREWORKS_BASE_URL").replace(/\/+$/, ""),
    fireworksModelCheck: mockExternal ? (env.FIREWORKS_MODEL_CHECK ?? "") : required("FIREWORKS_MODEL_CHECK"),
    fireworksModelCheckB: env.FIREWORKS_MODEL_CHECK_B ?? "",
    coingeckoApiKey: mockExternal ? (env.COINGECKO_API_KEY ?? "") : required("COINGECKO_API_KEY"),
    coingeckoKeyType,
    xBearerToken: env.X_BEARER_TOKEN ?? "",
    youtubeApiKey: env.YOUTUBE_API_KEY ?? "",
    googleClientId: (env.GOOGLE_CLIENT_ID ?? "").trim(),
    firebaseProjectId: (env.FIREBASE_PROJECT_ID ?? "").trim(),
    solanaCluster,
    solanaRpcUrl: get("SOLANA_RPC_URL"),
    solanaKeypairPath: get("SOLANA_KEYPAIR_PATH"),
    solanaKeypairJson: env.SOLANA_KEYPAIR_JSON ?? "",
    mockExternal,
    jobsEnabled: get("JOBS_ENABLED") === "1",
  };
}

/** Test and mock-friendly config. */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 0,
    baseUrl: "http://localhost:3000",
    dbClient: "sqlite",
    databaseUrl: "",
    databasePath: ":memory:",
    sessionSecret: "test-session-secret",
    adminToken: "test-admin-token",
    fireworksApiKey: "",
    fireworksBaseUrl: "https://api.fireworks.ai/inference/v1",
    fireworksModelCheck: "",
    fireworksModelCheckB: "",
    coingeckoApiKey: "",
    coingeckoKeyType: "demo",
    xBearerToken: "",
    youtubeApiKey: "",
    googleClientId: "",
    firebaseProjectId: "",
    solanaCluster: "devnet",
    solanaRpcUrl: "https://api.devnet.solana.com",
    solanaKeypairPath: "./.keys/anchor-devnet.json",
    solanaKeypairJson: "",
    mockExternal: true,
    jobsEnabled: false,
    ...overrides,
  };
}
