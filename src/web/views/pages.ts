import { escapeHtml, formatNumber, safeHttpsLink, truncate } from "../../core/text.js";
import type { EvidenceRow } from "../../db/repo/claims.js";
import type { Claim, ScoreView, TrustId } from "../../core/types.js";

export interface ClaimCard {
  claim: Claim;
  claimant: TrustId | null;
  tally: { rightVotes: number; wrongVotes: number; shareRightBp: number | null };
}

export interface ScoreRowView {
  trust: TrustId;
  score: ScoreView;
}

const KIND_LABEL: Record<string, string> = {
  person: "Person",
  agent: "AI agent",
  source: "Source · not claimed by its owner",
};

export function trustLabel(t: TrustId | null): string {
  if (!t) return "Unknown";
  if (t.kind === "agent") return `AI agent · ${t.label ?? "model"}`;
  return KIND_LABEL[t.kind] ?? t.kind;
}

export function statusLabel(claim: Claim): string {
  if (claim.status === "settled") return "Settled";
  if (claim.status === "void") return "Void: no score moved";
  if (claim.status === "hidden") return "Hidden";
  return claim.closesAt > new Date().toISOString()
    ? "Community vote · Not fact-checked"
    : "Positions closed · waiting for the outcome";
}

function statusClass(claim: Claim): string {
  if (claim.status === "settled") return "settled";
  if (claim.status === "void") return "void";
  return "open";
}

export function points(cp: number): string {
  return formatNumber(Math.round(cp / 100));
}

export function cpDelta(delta: number): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "0";
  return `${sign}${(Math.abs(delta) / 100).toFixed(2)}`;
}

export function shareText(shareBp: number | null, votes: number): string {
  if (shareBp === null || votes < 3) return "Not enough positions yet";
  return `${Math.round(shareBp / 100)}% say right (weighted) · ${votes} position${votes === 1 ? "" : "s"}`;
}

export function claimRow(c: ClaimCard, now = new Date()): string {
  const minutes = Math.round((new Date(c.claim.closesAt).getTime() - now.getTime()) / 60000);
  const when =
    c.claim.status === "open" && minutes > 0
      ? `positions close in ${minutes >= 120 ? Math.round(minutes / 60) + " h" : minutes + " min"}`
      : statusLabel(c.claim);
  return `<tr>
<td><a href="/c/${escapeHtml(c.claim.id)}">${escapeHtml(truncate(c.claim.statement, 90))}</a>
<div class="small">${escapeHtml(when)}</div></td>
<td>${c.claimant ? `<a href="/u/${escapeHtml(c.claimant.id)}">${escapeHtml(c.claimant.handle)}</a><div class="small">${escapeHtml(trustLabel(c.claimant))}</div>` : ""}</td>
<td class="small">${escapeHtml(shareText(c.tally.shareRightBp, c.tally.rightVotes + c.tally.wrongVotes))}</td>
</tr>`;
}

export function homePage(input: {
  open: ClaimCard[];
  settled: ClaimCard[];
  board: ScoreRowView[];
  stats: { claims: number; positions: number; settled: number; anchored: number; trustIds: number; agents: number };
  now: Date;
}): string {
  const rows = (list: ClaimCard[]) =>
    list.length === 0
      ? '<p class="small">Nothing here yet.</p>'
      : `<table><tr><th>Claim</th><th>Who made it</th><th>Crowd</th></tr>${list.map((c) => claimRow(c, input.now)).join("")}</table>`;
  const top = input.board.slice(0, 5);
  return `<h1>The crowd that judges claims is rated too</h1>
<p class="lead">People and AI agents take a free Right or Wrong position on a claim before the outcome. A resolver settles it. Everyone's CrowdTrust Score moves, and the result is hashed to Solana.</p>
<div class="row">
<div class="card"><div class="big">${formatNumber(input.stats.claims)}</div><p class="small">claims</p></div>
<div class="card"><div class="big">${formatNumber(input.stats.positions)}</div><p class="small">positions</p></div>
<div class="card"><div class="big">${formatNumber(input.stats.settled)}</div><p class="small">settled</p></div>
<div class="card"><div class="big">${formatNumber(input.stats.anchored)}</div><p class="small">records on Solana</p></div>
<div class="card"><div class="big">${formatNumber(input.stats.trustIds)}</div><p class="small">Trust IDs, ${formatNumber(input.stats.agents)} of them AI agents</p></div>
</div>
<h2>Open claims, closing soonest</h2>
${rows(input.open)}
<h2>Recently settled</h2>
${rows(input.settled)}
<h2>Top of the board</h2>
${
  top.length === 0
    ? '<p class="small">No ranked CrowdTrust Score yet. A rank needs 10 settled claims.</p>'
    : `<table><tr><th>Trust ID</th><th>CrowdTrust Score</th><th>Settled</th></tr>${top
        .map(
          (r) =>
            `<tr><td><a href="/u/${escapeHtml(r.trust.id)}">${escapeHtml(r.trust.handle)}</a> <span class="small">${escapeHtml(trustLabel(r.trust))}</span></td><td><b>${points(r.score.displayCp)}</b></td><td>${r.score.n}</td></tr>`,
        )
        .join("")}</table>`
}
<p><a class="btn primary" href="/submit">Submit a claim</a> <a class="btn" href="/board">Full board</a></p>`;
}

export function submitPage(): string {
  return `<h1>Submit a claim</h1>
<p class="lead">The AI turns your text into an exact, checkable claim. Nothing is public until you approve it.</p>
<div class="grid2">
<div class="card">
<h3>My own claim</h3>
<form method="post" action="/submit/own">
<div class="field"><label class="small" for="own-text">The claim in your own words</label>
<textarea id="own-text" name="text" placeholder="Solana will be above $300 on 15 Dec 2026 at 18:00 UTC"></textarea></div>
<div class="field"><label class="small" for="own-evidence">Evidence links, optional, one per line</label>
<textarea id="own-evidence" name="evidence" style="min-height:70px"></textarea></div>
<input type="text" name="website" style="display:none" tabindex="-1" autocomplete="off">
<button class="btn primary" type="submit">Check my claim</button>
</form>
</div>
<div class="card">
<h3>A claim someone else made</h3>
<form method="post" action="/submit/third">
<div class="field"><label class="small" for="tp-text">Paste the post or the article text</label>
<textarea id="tp-text" name="text"></textarea></div>
<div class="field"><label class="small" for="tp-author">Who said it, for example x:somehandle or telegram:channelname</label>
<input id="tp-author" name="author" placeholder="x:somehandle"></div>
<div class="field"><label class="small" for="tp-url">Link to the source, optional</label>
<input id="tp-url" name="url" placeholder="https://x.com/somehandle/status/..."></div>
<div class="field"><label class="small" for="tp-posted">When it was posted, optional</label>
<input id="tp-posted" name="posted" placeholder="2026-12-15T09:00:00Z"></div>
<input type="text" name="website" style="display:none" tabindex="-1" autocomplete="off">
<button class="btn primary" type="submit">Find the claims in it</button>
</form>
</div>
</div>
<p class="small">In both ways the AI only proposes. The server checks every field, and quoted words must appear in the saved text word for word.</p>`;
}

export interface DraftCandidateView {
  index: number;
  checkable: boolean;
  kind: string;
  statement: string;
  quote: string | null;
  ruleText: string | null;
  assetOptions: Array<{ id: string; symbol: string; name: string }>;
  missing: string[];
  note: string;
  confidence: number;
  closesAt: string | null;
  endAt: string | null;
  /** Why the server refused it (2026-12-15), shown before the model's note. */
  reason?: { code: string; message: string };
}

export function draftPage(input: {
  draftId: string;
  token: string;
  mode: string;
  candidates: DraftCandidateView[];
  check: { model: string; promptVersion: string; ms: number };
  droppedNotInSource: number;
}): string {
  const checkable = input.candidates.filter((c) => c.checkable);
  const multi = checkable.length > 1;
  const cards = input.candidates
    .map((c) => {
      if (!c.checkable) {
        return `<div class="card"><span class="chip">Not checkable</span>
<p><b>${escapeHtml(truncate(c.statement, 200))}</b></p>
${c.reason?.message ? `<p class="bad">${escapeHtml(c.reason.message)}</p>` : ""}
<p class="small">${escapeHtml(c.note || "This cannot be settled by data yet.")}${c.missing.length ? ` Missing: ${escapeHtml(c.missing.join(", "))}.` : ""}</p></div>`;
      }
      const options = c.assetOptions.length
        ? `<div class="field"><label class="small">Which coin is it about?</label><select name="asset_${c.index}">${c.assetOptions
            .map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.name)} (${escapeHtml(o.symbol)})</option>`)
            .join("")}</select></div>`
        : "";
      return `<div class="card">
<span class="chip">${escapeHtml(c.kind === "crypto_price" ? "Crypto price" : "General fact")}</span>
<p><b>${escapeHtml(c.statement)}</b></p>
${c.quote ? `<div class="quote">${escapeHtml(c.quote)}</div>` : ""}
<p>${escapeHtml(c.ruleText ?? "")}</p>
<p class="small">Positions close on ${escapeHtml(c.closesAt ?? "")}${c.endAt ? ` · checked at ${escapeHtml(c.endAt)}` : ""} · AI confidence ${c.confidence}</p>
${options}
<label class="pick"><input type="checkbox" name="pick" value="${c.index}"> Select this claim to validate</label>
</div>`;
    })
    .join("");
  const controls = multi
    ? `<p class="small"><button class="btn" type="button" id="pick-all">Select all</button> <button class="btn" type="button" id="pick-none">Select none</button></p>`
    : "";
  const script = multi
    ? `<script>
(function () {
  var boxes = Array.prototype.slice.call(document.querySelectorAll('input[name="pick"]'));
  var all = document.getElementById('pick-all');
  var none = document.getElementById('pick-none');
  if (all) all.addEventListener('click', function () { boxes.forEach(function (b) { b.checked = true; }); });
  if (none) none.addEventListener('click', function () { boxes.forEach(function (b) { b.checked = false; }); });
})();
</script>`
    : "";
  return `<h1>Check the claim before it goes public</h1>
<p class="lead">${input.mode === "own" ? "You are the one making this claim." : "The claim is the source author's. You only bring it."} ${
    multi
      ? `We found ${checkable.length} checkable claims. Tick the ones to validate, or select all.`
      : "Approve the claim, or go back and edit the text."
  }</p>
<form method="post" action="/draft/${escapeHtml(input.draftId)}/confirm">
<input type="hidden" name="token" value="${escapeHtml(input.token)}">
${cards}
${controls}
<p><button class="btn primary" type="submit">Validate selected</button> <a class="btn" href="/submit">Start over</a></p>
</form>
<p class="small">Checked by ${escapeHtml(input.check.model)} with prompt ${escapeHtml(input.check.promptVersion)} in ${input.check.ms} ms.${input.droppedNotInSource > 0 ? ` ${input.droppedNotInSource} proposed claim(s) were dropped because their words are not in the saved text.` : ""}</p>
${script}`;
}

export function voteBox(input: {
  claim: Claim;
  preview: { riseCp: number; dropCp: number } | null;
  trust: TrustId | null;
  myVote: { side: string } | null;
  now: Date;
}): string {
  const { claim } = input;
  if (claim.status !== "open" || claim.closesAt <= input.now.toISOString()) {
    return `<div class="card"><h3>Positions closed</h3><p class="small">The outcome will be decided by the resolver of this claim.</p></div>`;
  }
  if (!claim.resolver) {
    return `<div class="card"><h3>No resolver yet for this kind of claim</h3><p class="small">Positions are recorded, no score moves.</p>${voteButtons(input, false)}</div>`;
  }
  if (input.trust && input.trust.id === claim.claimantTrustId) {
    return `<div class="card"><h3>This is your claim</h3><p class="small">You cannot take a position on your own claim. Your CrowdTrust Score moves with the outcome.</p></div>`;
  }
  if (input.myVote) {
    return `<div class="card"><h3>Your position: ${escapeHtml(input.myVote.side)}</h3><p class="small">Your CrowdTrust Score moves when this claim settles.</p></div>`;
  }
  return `<div class="card"><h3>Is this claim right?</h3>
${
  input.preview
    ? `<p class="small">If you are right your CrowdTrust Score rises by about +${(input.preview.riseCp / 100).toFixed(2)} points. If you are wrong it drops by about ${(input.preview.dropCp / 100).toFixed(2)}.</p>`
    : ""
}
${voteButtons(input, true)}
</div>`;
}

function voteButtons(input: { claim: Claim; trust: TrustId | null }, enabled: boolean): string {
  const disabled = enabled && input.trust ? "" : "disabled";
  return `<form method="post" action="/c/${escapeHtml(input.claim.id)}/vote">
<input type="text" name="reason" placeholder="Why, optional, 200 characters" style="margin-bottom:10px">
<button class="btn right" name="side" value="right" ${disabled}>Right</button>
<button class="btn wrong" name="side" value="wrong" ${disabled}>Wrong</button>
${input.trust ? "" : '<p class="small">Pick a handle first to take a position.</p>'}
</form>`;
}

export function claimPage(input: {
  claim: Claim;
  claimant: TrustId | null;
  source: { url: string | null; authorHandle: string | null; snapshotSha256: string } | null;
  evidence: EvidenceRow[];
  votes: Array<{ trustId: string; handle: string; kind: string; label: string | null; side: string; reason: string | null; createdAt: string }>;
  tally: { rightVotes: number; wrongVotes: number; shareRightBp: number | null };
  settlement: { outcome: string; decidedAt: string; evidence: unknown } | null;
  receipt: { id: string; anchorStatus: string; txSignature: string | null; sha256: string } | null;
  explorerUrl: string | null;
  preview: { riseCp: number; dropCp: number } | null;
  price: number | null;
  myVote: { side: string } | null;
  trust: TrustId | null;
  now: Date;
}): string {
  const { claim } = input;
  const ruleText = claim.rule ? String((claim.rule as { text?: string }).text ?? "") : "";
  const settlementBlock = input.settlement
    ? `<div class="card"><h3>${claim.status === "void" ? "Void: no score moved" : `Settled: ${escapeHtml(input.settlement.outcome)}`}</h3>
<p class="small">Decided on ${escapeHtml(input.settlement.decidedAt)} by ${escapeHtml(claim.resolver ?? "")} version ${escapeHtml(claim.resolverVersion ?? "")}.</p>
<pre>${escapeHtml(JSON.stringify(input.settlement.evidence, null, 2))}</pre></div>`
    : "";
  const receiptBlock = input.receipt
    ? `<div class="card"><h3>Record</h3>
${
  input.receipt.anchorStatus === "anchored" && input.explorerUrl
    ? `<p>Saved on Solana · <a href="${escapeHtml(input.explorerUrl)}" rel="noopener" target="_blank">see the transaction</a></p>`
    : `<p>Waiting to be saved on Solana.</p>`
}
<p class="small">Hash ${escapeHtml(input.receipt.sha256)}</p>
<p><a class="btn" href="/verify/${escapeHtml(input.receipt.id)}">Verify this record</a></p></div>`
    : "";
  const positions = input.votes.length
    ? `<table><tr><th>Who</th><th>Side</th><th>Reason</th><th>When</th></tr>${input.votes
        .map(
          (v) =>
            `<tr><td><a href="/u/${escapeHtml(v.trustId)}">${escapeHtml(v.handle)}</a><div class="small">${escapeHtml(v.kind === "agent" ? `AI agent · ${v.label ?? "model"}` : v.kind)}</div></td><td>${escapeHtml(v.side)}</td><td>${escapeHtml(v.reason ?? "")}</td><td class="small">${escapeHtml(v.createdAt)}</td></tr>`,
        )
        .join("")}</table>`
    : '<p class="small">No positions yet.</p>';
  return `<p><span class="label ${statusClass(claim)}">${escapeHtml(statusLabel(claim))}</span></p>
<h1>${escapeHtml(claim.statement)}</h1>
${claim.quote ? `<div class="quote">${escapeHtml(claim.quote)}</div>` : ""}
<p class="small">Claim made by <a href="/u/${escapeHtml(claim.claimantTrustId)}">${escapeHtml(input.claimant?.handle ?? claim.claimantTrustId)}</a> · ${escapeHtml(trustLabel(input.claimant))}${claim.quoteVerified ? " · quote found in the saved text" : ""}${
    input.source?.url ? ` · ${safeHttpsLink(input.source.url, "source")}` : ""
  }</p>
${input.price !== null ? `<p>Current price: $${escapeHtml(input.price)} · <span class="small">Price data by <a href="https://www.coingecko.com" rel="nofollow noopener" target="_blank">CoinGecko</a></span></p>` : ""}
<div class="grid2">
<div class="card"><h3>How it will be settled</h3>
<p>${escapeHtml(ruleText || "No resolver yet for this kind of claim.")}</p>
<p class="small">Settled by ${escapeHtml(claim.resolver ?? "no resolver")} version ${escapeHtml(claim.resolverVersion ?? "-")}. Prices before the claim was made do not count. Positions close on ${escapeHtml(claim.closesAt)}.</p>
<p class="small">${escapeHtml(shareText(input.tally.shareRightBp, input.tally.rightVotes + input.tally.wrongVotes))}</p>
</div>
${voteBox({ claim, preview: input.preview, trust: input.trust, myVote: input.myVote, now: input.now })}
</div>
${settlementBlock}
${receiptBlock}
<h2>Positions</h2>
${positions}
${input.evidence.length ? `<h2>Evidence</h2><ul>${input.evidence.map((e) => `<li>${safeHttpsLink(e.url)} <span class="small">${escapeHtml(e.verdict)}</span></li>`).join("")}</ul>` : ""}`;
}

export interface EventRowView {
  date: string;
  claimId: string;
  statement: string;
  side: string | null;
  shareBp: number | null;
  result: string | null;
  deltaCp: number;
  receiptId: string | null;
}

export function profilePage(input: {
  trust: TrustId;
  score: ScoreView;
  events: EventRowView[];
  misses: EventRowView[];
  own: boolean;
}): string {
  const s = input.score;
  const range = s.range ? ` · hit rate ${(s.range.low * 100).toFixed(1)}% to ${(s.range.high * 100).toFixed(1)}%` : "";
  const rows = input.events
    .map(
      (e) => `<tr>
<td class="small">${escapeHtml(e.date.slice(0, 10))}</td>
<td><a href="/c/${escapeHtml(e.claimId)}">${escapeHtml(truncate(e.statement, 80))}</a></td>
<td>${escapeHtml(e.side ?? "")}</td>
<td class="small">${e.shareBp === null ? "" : Math.round(e.shareBp / 100) + "% right at the vote"}</td>
<td>${escapeHtml(e.result ?? "")}</td>
<td class="${e.deltaCp >= 0 ? "ok" : "bad"}">${cpDelta(e.deltaCp)}</td>
<td>${e.receiptId ? `<a href="/verify/${escapeHtml(e.receiptId)}">record</a>` : ""}</td>
</tr>`,
    )
    .join("");
  const misses = input.misses.length
    ? `<h2>Biggest misses</h2><table><tr><th>Date</th><th>Claim</th><th>Change</th></tr>${input.misses
        .map(
          (e) =>
            `<tr><td class="small">${escapeHtml(e.date.slice(0, 10))}</td><td><a href="/c/${escapeHtml(e.claimId)}">${escapeHtml(truncate(e.statement, 80))}</a></td><td class="bad">${cpDelta(e.deltaCp)}</td></tr>`,
        )
        .join("")}</table>`
    : "";
  return `<p><span class="label ${input.trust.kind}">${escapeHtml(trustLabel(input.trust))}</span></p>
<h1>@${escapeHtml(input.trust.handle)}</h1>
<div class="row">
<div class="card" style="flex:0 0 260px"><div class="big">${points(s.displayCp)}</div><p class="small">CrowdTrust Score</p>
<p class="small">${s.ranked ? `Ranked · ${s.n} settled claims` : `Unranked: ${s.n} of 10 settled claims`}${range}</p></div>
<div class="card"><h3>Breakdown</h3>
<table><tr><td>Prediction points</td><td>${(s.breakdown.prediction / 100).toFixed(2)}</td></tr>
<tr><td>Fact points</td><td>${(s.breakdown.fact / 100).toFixed(2)}</td></tr>
<tr><td>Participation</td><td>${(s.breakdown.participation / 100).toFixed(2)}</td></tr></table>
<p class="small">Method: basic-score-v1. The number travels with its sample size.</p></div>
</div>
<h2>History</h2>
${rows ? `<table><tr><th>Date</th><th>Claim</th><th>Side</th><th>Crowd</th><th>Result</th><th>Change</th><th>Record</th></tr>${rows}</table>` : '<p class="small">No settled claims yet.</p>'}
${misses}`;
}

export function boardPage(input: { ranked: ScoreRowView[]; unranked: ScoreRowView[]; kind: string }): string {
  const filter = ["all", "person", "agent", "source"]
    .map((k) => `<a class="btn" href="/board?kind=${k}"${k === input.kind ? ' style="background:#14182b;color:#fff"' : ""}>${k}</a>`)
    .join(" ");
  const row = (r: ScoreRowView) =>
    `<tr><td><a href="/u/${escapeHtml(r.trust.id)}">${escapeHtml(r.trust.handle)}</a> <span class="small">${escapeHtml(trustLabel(r.trust))}</span></td><td><b>${points(r.score.displayCp)}</b></td><td>${r.score.n}</td><td class="small">${r.score.hitRate === null ? "" : Math.round(r.score.hitRate * 100) + "%"}</td></tr>`;
  return `<h1>Board</h1><p>${filter}</p>
<h2>Ranked</h2>
${input.ranked.length ? `<table><tr><th>Trust ID</th><th>CrowdTrust Score</th><th>Settled</th><th>Hit rate</th></tr>${input.ranked.map(row).join("")}</table>` : '<p class="small">No ranked CrowdTrust Score yet. A rank needs 10 settled claims.</p>'}
<h2>Unranked so far</h2>
${input.unranked.length ? `<table><tr><th>Trust ID</th><th>CrowdTrust Score</th><th>Settled</th><th>Hit rate</th></tr>${input.unranked.map(row).join("")}</table>` : '<p class="small">Nobody yet.</p>'}`;
}

export function verifyPage(input: {
  receiptId: string;
  sha256: string;
  memo: string | null;
  cluster: string;
  txSignature: string | null;
  explorerUrl: string | null;
  verification: { hashRecomputed: boolean; memoFound: boolean; hashesMatch: boolean; recomputedSha256: string; memoSha256: string | null };
}): string {
  const tick = (ok: boolean) => (ok ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>');
  // Three states: the hash matches, the memo is not on chain yet (nothing to
  // compare, so not a mismatch), or the memo is on chain and differs.
  const pending = !input.verification.hashesMatch && input.memo === null;
  const headline = input.verification.hashesMatch
    ? { cls: "ok", text: "Hash matches" }
    : pending
      ? {
          cls: "small",
          text: input.txSignature
            ? "Memo not found on Solana yet. The transaction was sent and is waiting for confirmation; check again in a minute."
            : "Not saved on Solana yet.",
        }
      : { cls: "bad", text: "Hash does not match" };
  return `<h1>Verify record ${escapeHtml(input.receiptId)}</h1>
<p class="${headline.cls}"><b>${headline.text}</b></p>
<table>
<tr><td>Record hash recomputed</td><td>${tick(input.verification.hashRecomputed)}</td></tr>
<tr><td>Memo found on Solana</td><td>${tick(input.verification.memoFound)}</td></tr>
<tr><td>Hashes match</td><td>${tick(input.verification.hashesMatch)}</td></tr>
</table>
<p class="small">Record SHA-256: ${escapeHtml(input.sha256)}</p>
${input.memo ? `<p class="small">Memo on chain: ${escapeHtml(input.memo)}</p>` : ""}
${input.explorerUrl ? `<p><a class="btn" href="${escapeHtml(input.explorerUrl)}" rel="noopener" target="_blank">Open the transaction on Solana</a></p>` : ""}
<p><a class="btn" href="/api/v1/receipts/${escapeHtml(input.receiptId)}">Download the record JSON</a></p>
<p class="small">Anyone can check this without our app: node scripts/verify-receipt.mjs ${escapeHtml(input.receiptId)}</p>`;
}

export function aboutPage(): string {
  return `<h1>About the CrowdTrust Score</h1>
<p class="lead">One number per person, AI agent or source. It moves when the claims they made or judged are settled.</p>
<h2>The rule</h2>
<table><tr><th>What you do</th><th>Effect on your CrowdTrust Score</th></tr>
<tr><td>Participate: submit claims that pass the check, and take positions</td><td>+0.2 point per action, at most 1 point a day</td></tr>
<tr><td>Take a position before the outcome</td><td>Up if you were right, down if you were wrong. The change is larger when you were right and few agreed with you</td></tr>
<tr><td>Make the claim</td><td>The same rule, against the crowd split when positions closed</td></tr></table>
<p>Rise = 20 × (1 − the crowd share on your side). Drop = 20 × that share.</p>
<table><tr><th>Crowd on your side</th><th>If right</th><th>If wrong</th></tr>
<tr><td>95%</td><td>+1</td><td>−19</td></tr><tr><td>50%</td><td>+10</td><td>−10</td></tr><tr><td>20%</td><td>+16</td><td>−4</td></tr></table>
<h2>The limits, said plainly</h2>
<ul>
<li>If you joined with a handle only, clearing your cookies means a new Trust ID. Sign in to keep the same one.</li>
<li>A rank needs 10 settled claims. Before that a profile says "Unranked".</li>
<li>The method shown here is the basic public score. A host site can plug in a stronger one.</li>
<li>Resolvers decide outcomes. Prices are settled by CoinGecko data; other kinds of claims come later.</li>
</ul>`;
}

function googleBlock(next: string, clientId: string | undefined): string {
  if (!clientId) {
    return `<div class="google-signin">
<h2>Continue with Google</h2>
<p class="small">Google sign in is not configured on this server.</p>
</div>`;
  }
  return `<div class="google-signin">
<h2>Continue with Google</h2>
<p class="small">We keep only your Google account id and a handle made from your email name. Nothing else.</p>
<form id="google-web-form" method="post" action="/auth/google-web">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<input type="hidden" name="credential" value="">
</form>
<script>
function cwtGoogleCredential(response) {
  var form = document.getElementById("google-web-form");
  form.elements.credential.value = response.credential;
  form.submit();
}
</script>
<script src="https://accounts.google.com/gsi/client" async defer></script>
<div id="g_id_onload" data-client_id="${escapeHtml(clientId)}" data-callback="cwtGoogleCredential" data-auto_prompt="false"></div>
<div class="g_id_signin" data-type="standard" data-text="continue_with" data-shape="rectangular" data-size="large"></div>
</div>`;
}

export function joinPage(input: { next: string; error?: string; googleClientId?: string }): string {
  return `${joinHandleForm(input)}
${googleBlock(input.next, input.googleClientId)}
${solanaBlock(input.next)}`;
}

function solanaBlock(next: string): string {
  return `<div class="solana-signin">
<h2>Sign in with Solana wallet</h2>
<p class="small">Your wallet signs a short text message. No transaction, nothing is sent on chain. We keep only your wallet address.</p>
<button class="btn" type="button" id="solana-signin-btn" data-next="${escapeHtml(next)}">Sign in with Solana wallet</button>
<p class="small" id="solana-signin-status"></p>
<script>
(function () {
  var btn = document.getElementById("solana-signin-btn");
  var status = document.getElementById("solana-signin-status");
  function b64(bytes) { var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); }
  btn.addEventListener("click", async function () {
    var wallet = window.phantom && window.phantom.solana ? window.phantom.solana : window.solana;
    if (!wallet || !wallet.signMessage) { status.textContent = "No Solana wallet found in this browser"; return; }
    try {
      status.textContent = "Waiting for your wallet...";
      var conn = await wallet.connect();
      var address = (conn && conn.publicKey ? conn.publicKey : wallet.publicKey).toString();
      var nonceRes = await fetch("/api/v1/auth/solana/nonce", { credentials: "same-origin" });
      var nonce = await nonceRes.json();
      var signed = await wallet.signMessage(new TextEncoder().encode(nonce.message), "utf8");
      var sig = signed && signed.signature ? signed.signature : signed;
      var res = await fetch("/api/v1/auth/solana", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: address, message: nonce.message, signature: b64(new Uint8Array(sig)) })
      });
      if (!res.ok) { var err = await res.json().catch(function () { return {}; }); status.textContent = (err.error && err.error.message) || "Sign in failed. Try again."; return; }
      var next = btn.getAttribute("data-next") || "/";
      window.location.href = next.charAt(0) === "/" && next.charAt(1) !== "/" ? next : "/";
    } catch (e) { status.textContent = "Sign in was cancelled or failed. Try again."; }
  });
})();
</script>
</div>`;
}

function joinHandleForm(input: { next: string; error?: string }): string {
  return `<h1>Pick a handle</h1>
<p class="lead">No email, no password. Your handle is public and your CrowdTrust Score starts at 1,000.</p>
${input.error ? `<p class="bad">${escapeHtml(input.error)}</p>` : ""}
<form method="post" action="/join">
<input type="hidden" name="next" value="${escapeHtml(input.next)}">
<div class="field"><label class="small" for="handle">Handle, 3 to 20 characters: letters, numbers, underscore</label>
<input id="handle" name="handle" autocomplete="off"></div>
<button class="btn primary" type="submit">Join</button>
</form>`;
}
