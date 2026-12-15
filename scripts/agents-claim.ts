/**
 * Each agent reads a market list and states up to 2 short-dated price claims,
 * then sends them through the same public API a person uses.
 *
 * Usage: npm run agents:claim -- --per-agent 2 --base http://localhost:3000
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, loadEnvFile } from "../src/config.js";
import { chatJson, apiJson } from "./lib/fireworks.js";

interface AgentKey {
  handle: string;
  key: string;
}

interface AgentConfig {
  handle: string;
  model: string;
}

interface MarketRow {
  id: string;
  symbol: string;
  name: string;
  current_price: number;
  market_cap_rank: number | null;
}

interface AgentClaim {
  coin_id: string;
  direction: "above" | "below";
  target_usd: string;
  window_minutes: 60 | 120 | 240;
  reason: string;
}

const args = process.argv.slice(2);
const argOf = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const perAgent = Number(argOf("per-agent", "2"));
const base = argOf("base", "http://localhost:3000");

loadEnvFile();
const config = loadConfig();
const keys = JSON.parse(readFileSync(resolve(".keys/agents.json"), "utf8")) as AgentKey[];
const agentConfig = JSON.parse(readFileSync(resolve("config/agents.json"), "utf8")) as AgentConfig[];

const markets = await apiJson<MarketRow[]>(base, "/api/v1/stats").catch(() => null);
void markets;

async function loadMarkets(): Promise<MarketRow[]> {
  const header = config.coingeckoKeyType === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
  const root = config.coingeckoKeyType === "pro" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
  const rows: MarketRow[] = [];
  for (const page of [1, 2]) {
    const res = await fetch(`${root}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`, {
      headers: { [header]: config.coingeckoApiKey },
    });
    if (!res.ok) throw new Error(`CoinGecko markets ${res.status}`);
    rows.push(...((await res.json()) as MarketRow[]));
    await new Promise((r) => setTimeout(r, 2200));
  }
  return rows;
}

function sample<T>(rows: T[], count: number): T[] {
  const copy = [...rows];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, count);
}

const SYSTEM = `You are an AI agent that states short-dated price claims about crypto assets. Your claims are public,
they are settled by CoinGecko price data, and your credibility rating moves with the results.
From the market list choose up to {max} assets on which you have a view. For each give: coin_id (from
the list), direction ("above" or "below"), target_usd within 0.5% to 5% of the current price, a window
of 60, 120 or 240 minutes, and a reason of at most 200 characters. If you have no view, return an empty
list. Return JSON only.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["claims"],
  properties: {
    claims: {
      type: "array",
      maxItems: 2,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["coin_id", "direction", "target_usd", "window_minutes", "reason"],
        properties: {
          coin_id: { type: "string" },
          direction: { type: "string", enum: ["above", "below"] },
          target_usd: { type: "string" },
          window_minutes: { type: "integer", enum: [60, 120, 240] },
          reason: { type: "string" },
        },
      },
    },
  },
};

const marketRows = await loadMarkets();
const big = marketRows.filter((r) => (r.market_cap_rank ?? 9999) <= 100);
const tail = marketRows.filter((r) => (r.market_cap_rank ?? 0) > 100 && (r.market_cap_rank ?? 0) <= 500);
const byId = new Map(marketRows.map((r) => [r.id, r]));

console.log(`Markets loaded: ${marketRows.length} (${big.length} top 100, ${tail.length} rank 101 to 500)`);
let created = 0;
const failures: string[] = [];

for (const key of keys) {
  const cfg = agentConfig.find((a) => a.handle === key.handle);
  if (!cfg) continue;
  const picks = [...sample(big, 4), ...sample(tail, 8)];
  const list = picks.map((r) => `${r.id} (${r.symbol}) ${r.name}: $${r.current_price} rank ${r.market_cap_rank}`).join("\n");
  try {
    const answer = (await chatJson({
      apiKey: config.fireworksApiKey,
      baseUrl: config.fireworksBaseUrl,
      model: cfg.model,
      system: SYSTEM.replace("{max}", String(perAgent)),
      user: `Market list:\n${list}\n\nNow: ${new Date().toISOString()}`,
      schema: SCHEMA,
      schemaName: "agent_claim_v1",
    })) as { claims?: AgentClaim[] };
    for (const claim of (answer.claims ?? []).slice(0, perAgent)) {
      const row = byId.get(claim.coin_id);
      if (!row) {
        failures.push(`${key.handle}: unknown coin ${claim.coin_id}`);
        continue;
      }
      const end = new Date(Date.now() + claim.window_minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
      const text = `${row.name} (${row.symbol.toUpperCase()}) will be ${claim.direction} $${claim.target_usd} at ${end}. Reason: ${claim.reason}`;
      const check = await apiJson<{ draft_id: string; draft_token: string; candidates: Array<{ index: number; checkable: boolean }> }>(
        base,
        "/api/v1/claims/check",
        { method: "POST", key: key.key, body: { mode: "own", text } },
      );
      const candidate = check.candidates[0];
      if (!candidate || !candidate.checkable) {
        failures.push(`${key.handle}: check refused "${text.slice(0, 60)}"`);
        continue;
      }
      await apiJson(base, `/api/v1/drafts/${check.draft_id}/confirm`, {
        method: "POST",
        key: key.key,
        body: { token: check.draft_token, picks: [{ index: candidate.index }] },
      });
      created += 1;
      console.log(`  ${key.handle} -> ${row.symbol.toUpperCase()} ${claim.direction} $${claim.target_usd} in ${claim.window_minutes} min`);
    }
  } catch (error) {
    failures.push(`${key.handle}: ${(error as Error).message}`);
  }
}

console.log(`\nClaims created: ${created}`);
if (failures.length) {
  console.log(`Skipped or failed: ${failures.length}`);
  for (const f of failures) console.log(`  ${f}`);
}
process.exit(failures.some((f) => / 5\d\d:/.test(f)) ? 1 : 0);
