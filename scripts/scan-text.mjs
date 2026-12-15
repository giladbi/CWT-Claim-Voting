#!/usr/bin/env node
/**
 * Text rules from the PRD: no em dash, and no money wording about the score.
 */
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["README.md", "src/web", "docs/submissions"];
const MONEY = /\b(earn|earns|earned|win|wins|won|pay|pays|paid|payout|payouts|reward|rewards|cost|costs)\b/i;
// Allowed: "earn credibility", and the required negation "nothing is paid out".
const ALLOWED = /(earn credibility|nothing is paid|no payout|not money)/i;

function walk(p, out = []) {
  if (!existsSync(p)) return out;
  const st = statSync(p);
  if (st.isFile()) {
    out.push(p);
    return out;
  }
  for (const name of readdirSync(p)) walk(join(p, name), out);
  return out;
}

const files = ROOTS.flatMap((r) => walk(r)).filter((f) => /\.(md|ts|html|css|txt)$/.test(f));
const hits = [];
for (const f of files) {
  const lines = readFileSync(f, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.includes("—")) hits.push(`${f}:${i + 1} em dash`);
    const m = MONEY.exec(line);
    if (m && !ALLOWED.test(line) && /score|credibility|trust|rating/i.test(line)) {
      hits.push(`${f}:${i + 1} money word "${m[1]}" near score wording`);
    }
  });
}

if (hits.length) {
  console.error(`FAIL  ${hits.length} finding(s):`);
  for (const h of hits.slice(0, 40)) console.error(`  ${h}`);
  process.exit(1);
}
console.log(`PASS  no em dash and no money wording in ${files.length} files`);
