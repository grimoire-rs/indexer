// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import type { ViewChain, ViewDecl } from "./types.js";

const dedupe = (items: string[]): string[] => [...new Set(items)];

/**
 * Depth and effective rules of every view (ADR D3): own lists concatenated
 * along the chain root first, exact duplicates removed, first kept. The views
 * must already have valid parents and no cycle.
 */
export function effectiveRules(views: readonly ViewDecl[]): Map<string, ViewChain> {
  const byId = new Map(views.map((view) => [view.id, view]));
  const chains = new Map<string, ViewChain>();
  for (const view of views) {
    const chain: ViewDecl[] = [];
    for (let at: ViewDecl | undefined = view; at !== undefined; at = at.parent === null ? undefined : byId.get(at.parent)) {
      chain.unshift(at);
    }
    chains.set(view.id, {
      depth: chain.length,
      effective: {
        include: dedupe(chain.flatMap((v) => v.include)),
        exclude: dedupe(chain.flatMap((v) => v.exclude)),
      },
    });
  }
  return chains;
}
