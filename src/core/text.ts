/** HTML-escapes text for server-rendered pages. One function for every view. */
export function escapeHtml(input: unknown): string {
  const text = input === null || input === undefined ? "" : String(input);
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Collapses whitespace and normalises quote characters, for quote matching. */
export function normalizeForQuote(text: string): string {
  return text
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when quote appears word for word in text, after normalising both. */
export function quoteInText(quote: string, text: string): boolean {
  const q = normalizeForQuote(quote);
  if (!q) return false;
  return normalizeForQuote(text).includes(q);
}

/** Makes a user-supplied link safe: only https, escaped, nofollow. */
export function safeHttpsLink(url: string, label?: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return escapeHtml(label ?? url);
  }
  if (parsed.protocol !== "https:") return escapeHtml(label ?? url);
  const text = escapeHtml(label ?? url);
  return `<a href="${escapeHtml(parsed.toString())}" rel="nofollow noopener ugc" target="_blank">${text}</a>`;
}

/** Truncates on a word boundary with an ellipsis. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Whole-number formatting with thousands separators. */
export function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}
