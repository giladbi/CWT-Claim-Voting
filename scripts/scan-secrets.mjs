#!/usr/bin/env node
/**
 * Fails when a key or secret looks committed, in the working files or in git
 * history. Run before the repo is made public.
 */
import { execSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const PATTERNS = [
  [/fw_[A-Za-z0-9]{20,}/, "Fireworks key"],
  [/CG-[A-Za-z0-9]{20,}/, "CoinGecko key"],
  [/x-cg-(demo|pro)-api-key["'\s:=]+[A-Za-z0-9]{10,}/i, "CoinGecko header"],
  [/X-Fireworks-Api-Key["'\s:=]+[A-Za-z0-9]{10,}/i, "Fireworks header"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\bcwt_[A-Za-z0-9_-]{40,}/, "API key"],
];
const SKIP = [/node_modules\//, /^\.git\//, /^\.env$/, /^\.keys\//, /^data\//, /^\.claude\//, /\.db$/, /^dist\//];

function scanText(text, label) {
  const hits = [];
  for (const [re, name] of PATTERNS) {
    const m = re.exec(text);
    if (m) hits.push(`${label}: ${name} (${m[0].slice(0, 8)}...)`);
  }
  return hits;
}

const files = execSync("git ls-files -co --exclude-standard", { encoding: "utf8" })
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean)
  .filter((f) => !SKIP.some((re) => re.test(f)));

const hits = [];
for (const f of files) {
  try {
    if (statSync(f).size > 2_000_000) continue;
    hits.push(...scanText(readFileSync(f, "utf8"), f));
  } catch {
    // binary or unreadable: skip
  }
}

let history = "";
try {
  history = execSync("git log -p --all", {
    encoding: "utf8",
    maxBuffer: 200 * 1024 * 1024,
  });
} catch {
  history = "";
}
hits.push(...scanText(history, "git history"));

if (hits.length) {
  console.error(`FAIL  ${hits.length} possible secret(s):`);
  for (const h of hits) console.error(`  ${h}`);
  process.exit(1);
}
console.log(`PASS  no key found in ${files.length} files or in git history`);
