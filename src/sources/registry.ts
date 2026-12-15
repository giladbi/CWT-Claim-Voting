/**
 * Source fetcher registry. One entry per outside service that can be turned
 * into a text snapshot (X, YouTube, Telegram). Mirrors the resolver registry:
 * intake asks for a fetcher by URL and never imports a concrete one.
 */

import type { SourceFetcher } from "./types.js";

const registry: SourceFetcher[] = [];

export function registerSourceFetcher(fetcher: SourceFetcher): void {
  const existing = registry.findIndex((f) => f.id === fetcher.id);
  if (existing >= 0) registry[existing] = fetcher;
  else registry.push(fetcher);
}

export function listSourceFetchers(): SourceFetcher[] {
  return [...registry];
}

/** First fetcher that recognises the URL, or undefined for a plain paste. */
export function fetcherForUrl(url: string): SourceFetcher | undefined {
  return registry.find((f) => f.canHandle(url));
}

/** Test helper: drops every registered fetcher. */
export function clearSourceFetchers(): void {
  registry.length = 0;
}
