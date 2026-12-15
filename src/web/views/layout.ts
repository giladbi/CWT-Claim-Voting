import { escapeHtml } from "../../core/text.js";
import type { TrustId } from "../../core/types.js";
import { STYLE } from "../style.js";

export interface LayoutOptions {
  title: string;
  body: string;
  trust?: TrustId | null;
  mock?: boolean;
  indexable?: boolean;
  extraHead?: string;
}

export function layout(opts: LayoutOptions): string {
  const robots = opts.indexable ? "" : '<meta name="robots" content="noindex,nofollow">';
  const who = opts.trust
    ? `<a href="/u/${escapeHtml(opts.trust.id)}">${escapeHtml(opts.trust.handle)}</a>`
    : `<a href="/join">Join</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)} · Community Claim Voting</title>
${robots}
<style>${STYLE}</style>
${opts.extraHead ?? ""}
</head>
<body>
${opts.mock ? '<div class="mock">Mock mode: not real data</div>' : ""}
<header><div class="in">
<a class="brand" href="/">Community Claim Voting</a>
<nav>
<a href="/submit">Submit</a>
<a href="/board">Board</a>
<a href="/about">About</a>
${who}
</nav>
</div></header>
<main>${opts.body}</main>
<footer><div class="in">
Credibility is a rating, not money: nothing is paid out. Price data by <a href="https://www.coingecko.com" rel="nofollow noopener" target="_blank">CoinGecko</a> where prices are shown.
</div></footer>
</body>
</html>`;
}

export function errorPage(status: number, message: string, trust?: TrustId | null): string {
  return layout({
    title: `${status}`,
    trust,
    body: `<h1>${status}</h1><p class="lead">${escapeHtml(message)}</p><p><a class="btn" href="/">Back to the start</a></p>`,
  });
}
