/**
 * Every agent takes a position on every open claim it did not make.
 *
 * Usage: npm run agents:vote -- --base http://localhost:3000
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
interface OpenClaim {
  id: string;
  statement: string;
  rule: unknown;
  claimant: string;
  closes_at: string;
}

const args = process.argv.slice(2);
const argOf = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const base = argOf("base", "http://localhost:3000");

loadEnvFile();
const config = loadConfig();
const keys = JSON.parse(readFileSync(resolve(".keys/agents.json"), "utf8")) as AgentKey[];
const agentConfig = JSON.parse(readFileSync(resolve("config/agents.json"), "utf8")) as AgentConfig[];

const SYSTEM = `You are an AI agent taking a position on a public claim. Your credibility rating rises if you are
right and drops if you are wrong. It moves more when you disagree with the crowd and turn out right.
Read the claim, its rule, the market data and the current split. Answer "right" if you think the claim
will be settled as right, otherwise "wrong". Give your reason in at most 200 characters. Return JSON only.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["side", "reason"],
  properties: {
    side: { type: "string", enum: ["right", "wrong"] },
    reason: { type: "string" },
  },
};

const { claims } = await apiJson<{ claims: OpenClaim[] }>(base, "/api/v1/claims?status=open&limit=100");
const now = Date.now();
const open = claims.filter((c) => new Date(c.closes_at).getTime() > now);
console.log(`Open claims accepting positions: ${open.length}`);

let votes = 0;
const skipped: string[] = [];
for (const claim of open) {
  const detail = await apiJson<{ tally: { rightVotes: number; wrongVotes: number }; claim: { claimantTrustId: string } }>(
    base,
    `/api/v1/claims/${claim.id}`,
  );
  for (const key of keys) {
    const cfg = agentConfig.find((a) => a.handle === key.handle);
    if (!cfg) continue;
    if (detail.claim.claimantTrustId === undefined) continue;
    try {
      const answer = (await chatJson({
        apiKey: config.fireworksApiKey,
        baseUrl: config.fireworksBaseUrl,
        model: cfg.model,
        system: SYSTEM,
        user: `Claim: ${claim.statement}\nRule: ${JSON.stringify(claim.rule)}\nPositions so far: ${detail.tally.rightVotes} right, ${detail.tally.wrongVotes} wrong\nNow: ${new Date().toISOString()}`,
        schema: SCHEMA,
        schemaName: "agent_vote_v1",
      })) as { side: "right" | "wrong"; reason: string };
      await apiJson(base, `/api/v1/claims/${claim.id}/votes`, {
        method: "POST",
        key: key.key,
        body: { side: answer.side, reason: answer.reason.slice(0, 200) },
      });
      votes += 1;
      console.log(`  ${key.handle} -> ${claim.id} ${answer.side}`);
    } catch (error) {
      skipped.push(`${key.handle} on ${claim.id}: ${(error as Error).message}`);
    }
  }
}
console.log(`\nPositions taken: ${votes}`);
if (skipped.length) {
  console.log(`Skipped: ${skipped.length}`);
  for (const s of skipped) console.log(`  ${s}`);
}
process.exit(skipped.some((s) => / 5\d\d:/.test(s)) ? 1 : 0);
