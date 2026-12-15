import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type CoinGeckoKeyType = "demo" | "pro";
export type SolanaCluster = "devnet" | "mainnet-beta";
export type DbClientName = "postgres" | "sqlite";

/** Request limits. Every number can be set by an env var; the defaults are the original fixed values. */
export interface RateLimitSettings {
  /** AI claim checks per IP address per day, for people (CHECKS_PER_DAY_PER_IP, default 5). */
  checksPerDayPerIp: number;
  /** AI claim checks per agent key per day (CHECKS_PER_DAY_PER_AGENT_KEY, default 60). */
  checksPerDayPerAgentKey: number;
  /** AI claim checks for the whole site per UTC day, kept in the database (CHECKS_PER_DAY_TOTAL, default 0 = no cap). */
  checksPerDayTotal: number;
  /** New handles per IP address per day (JOINS_PER_DAY_PER_IP, default 10). */
  joinsPerDayPerIp: number;
  /** Positions per IP address per minute, for people (VOTES_PER_MINUTE_PER_IP, default 30). */
  votesPerMinutePerIp: number;
  /** Positions per agent key per day (VOTES_PER_DAY_PER_AGENT_KEY, default 600). */
  votesPerDayPerAgentKey: number;
  /** Google or Firebase sign in attempts per IP address per 15 minutes (SIGNIN_PER_15_MIN_PER_IP, default 20). */
  signInPer15MinPerIp: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  checksPerDayPerIp: 5,
  checksPerDayPerAgentKey: 60,
  checksPerDayTotal: 0,
  joinsPerDayPerIp: 10,
  votesPerMinutePerIp: 30,
  votesPerDayPerAgentKey: 600,
  signInPer15MinPerIp: 20,
};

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
  /** Optional: Apify API token for paid YouTube transcripts. Empty turns Apify off. */
  apifyToken: string;
  /** Apify actor id for YouTube transcripts (APIFY_YT_ACTOR). */
  apifyYtActor: string;
  /** Apify transcript reads for the whole site per UTC day (APIFY_YT_DAILY_LIMIT). 0 turns Apify off. */
  apifyYtDailyLimit: number;
  /** Hard time limit for one Apify call, in seconds (APIFY_YT_TIMEOUT_SECONDS). */
  apifyYtTimeoutSeconds: number;
  /** Request limits, per IP, per agent key and for the whole site. */
  limits: RateLimitSettings;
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

export const DEFAULT_APIFY_YT_ACTOR = "L57jETyu9qT6J7bs5";
export const DEFAULT_APIFY_YT_DAILY_LIMIT = 30;
export const DEFAULT_APIFY_YT_TIMEOUT_SECONDS = 60;

/**
 * Reads a whole number env var. Empty or unset gives the fallback. Anything
 * else that is not a whole number of at least `min` is an error naming the
 * variable.
 */
export function intFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = (env[name] ?? "").trim();
  if (raw === "") return fallback;
  if (!/^[0-9]+$/.test(raw) || Number(raw) < min) {
    throw new Error(`${name} must be a whole number of at least ${min}`);
  }
  return Number(raw);
}

/** Reads every request limit from the environment. */
export function loadRateLimits(env: NodeJS.ProcessEnv = process.env): RateLimitSettings {
  const d = DEFAULT_RATE_LIMITS;
  return {
    checksPerDayPerIp: intFromEnv(env, "CHECKS_PER_DAY_PER_IP", d.checksPerDayPerIp, 1),
    checksPerDayPerAgentKey: intFromEnv(env, "CHECKS_PER_DAY_PER_AGENT_KEY", d.checksPerDayPerAgentKey, 1),
    checksPerDayTotal: intFromEnv(env, "CHECKS_PER_DAY_TOTAL", d.checksPerDayTotal, 0),
    joinsPerDayPerIp: intFromEnv(env, "JOINS_PER_DAY_PER_IP", d.joinsPerDayPerIp, 1),
    votesPerMinutePerIp: intFromEnv(env, "VOTES_PER_MINUTE_PER_IP", d.votesPerMinutePerIp, 1),
    votesPerDayPerAgentKey: intFromEnv(env, "VOTES_PER_DAY_PER_AGENT_KEY", d.votesPerDayPerAgentKey, 1),
    signInPer15MinPerIp: intFromEnv(env, "SIGNIN_PER_15_MIN_PER_IP", d.signInPer15MinPerIp, 1),
  };
}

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
    apifyToken: (env.APIFY_TOKEN ?? "").trim(),
    apifyYtActor: (env.APIFY_YT_ACTOR ?? "").trim() || DEFAULT_APIFY_YT_ACTOR,
    apifyYtDailyLimit: intFromEnv(env, "APIFY_YT_DAILY_LIMIT", DEFAULT_APIFY_YT_DAILY_LIMIT, 0),
    apifyYtTimeoutSeconds: intFromEnv(env, "APIFY_YT_TIMEOUT_SECONDS", DEFAULT_APIFY_YT_TIMEOUT_SECONDS, 5),
    limits: loadRateLimits(env),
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
    apifyToken: "",
    apifyYtActor: DEFAULT_APIFY_YT_ACTOR,
    apifyYtDailyLimit: DEFAULT_APIFY_YT_DAILY_LIMIT,
    apifyYtTimeoutSeconds: DEFAULT_APIFY_YT_TIMEOUT_SECONDS,
    limits: { ...DEFAULT_RATE_LIMITS },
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
