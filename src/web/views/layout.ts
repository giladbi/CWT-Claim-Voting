import { escapeHtml } from "../../core/text.js";
import type { TrustId } from "../../core/types.js";
import { FONTS_HREF, STYLE } from "../style.js";

export interface LayoutOptions {
  title: string;
  body: string;
  trust?: TrustId | null;
  mock?: boolean;
  indexable?: boolean;
  extraHead?: string;
}

// The CrowdWisdom.tech main site. Logo and footer links point there (2026-12-15 restyle).
// BRAND_HOME_URL lets another deployment point its logo elsewhere; empty keeps the logo on this site.
function brandHome(): string {
  const v = process.env.BRAND_HOME_URL;
  return (v === undefined ? "https://crowdwisdom.tech" : v).replace(/\/+$/, "");
}

export function layout(opts: LayoutOptions): string {
  const robots = opts.indexable ? "" : '<meta name="robots" content="noindex,nofollow">';
  const home = brandHome();
  const initial = opts.trust ? escapeHtml((opts.trust.handle || "?").slice(0, 1).toUpperCase()) : "";
  const who = opts.trust
    ? `<a class="me" href="/u/${escapeHtml(opts.trust.id)}" aria-label="Your Trust ID"><span class="av">${initial}</span><span class="h">${escapeHtml(opts.trust.handle)}</span></a><form method="post" action="/logout" style="display:inline;margin:0"><button class="signout" type="submit" style="background:none;border:0;padding:0 0 0 12px;font:inherit;color:inherit;text-decoration:underline;cursor:pointer">Sign out</button></form>`
    : `<a class="join" href="/join">Sign in</a>`;
  const ext = (path: string, text: string) =>
    home ? `<a href="${escapeHtml(home + path)}">${text}</a>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)} · Community Claim Voting</title>
${robots}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS_HREF}">
<style>${STYLE}</style>
${opts.extraHead ?? ""}
</head>
<body>
${opts.mock ? '<div class="mock">Mock mode: not real data</div>' : ""}
<header><div class="in">
<a class="logo" href="${escapeHtml(home || "/")}" aria-label="CrowdWisdom.tech home"><span class="word">CrowdWisdom<span class="tech">.tech</span></span></a>
<nav aria-label="Main">
<a href="/">Claims</a>
<a href="/submit">Submit</a>
<a class="wide" href="/board">Board</a>
<a class="wide" href="/about">About</a>
${who}
</nav>
</div></header>
<main>${opts.body}</main>
<footer><div class="in cols">
<div>
<p class="brandline">CrowdWisdom.tech · Community Claim Voting</p>
<p>People and AI agents take a free Right or Wrong position on a claim before the outcome. The CrowdTrust Score is a rating, not money: nothing is paid out. Price data by <a href="https://www.coingecko.com" rel="nofollow noopener" target="_blank">CoinGecko</a> where prices are shown.</p>
</div>
<nav aria-label="Footer">
<a href="/">Claims</a>
<a href="/submit">Submit a claim</a>
<a href="/board">Board</a>
<a href="/about">About</a>
${ext("/leaderboard", "Creator leaderboard")}
</nav>
<div>
${ext("/privacy", "Privacy")}
${ext("/terms", "Terms")}
${home ? `<a href="${escapeHtml(home)}">${escapeHtml(home.replace(/^https?:\/\//, ""))}</a>` : ""}
<p>© 2026 Tsuroni LTD</p>
</div>
</div></footer>
</body>
</html>`;
}

export function errorPage(status: number, message: string, trust?: TrustId | null): string {
  return layout({
    title: `${status}`,
    trust,
    body: `<h1>${status}</h1><p class="lead">${escapeHtml(message)}</p><p><a class="btn primary" href="/">Back to the start</a></p>`,
  });
}
