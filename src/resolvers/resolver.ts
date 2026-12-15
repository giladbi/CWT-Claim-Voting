/** Resolver registry (PRD section 5, F7). One file per kind of claim. */

import type { ClaimKind, Resolver } from "../core/types.js";

export type { ClaimForResolve, Resolution, Resolver } from "../core/types.js";

const registry = new Map<string, Resolver>();

export function registerResolver(resolver: Resolver): void {
  registry.set(resolver.id, resolver);
}

export function getResolver(id: string): Resolver | undefined {
  return registry.get(id);
}

export function listResolvers(): Resolver[] {
  return [...registry.values()];
}

export function resolverFor(kind: ClaimKind): Resolver | undefined {
  for (const resolver of registry.values()) {
    if (resolver.kinds.includes(kind)) return resolver;
  }
  return undefined;
}
