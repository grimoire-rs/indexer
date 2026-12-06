// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import type { ViewChain, ViewDecl } from "./types.js";

const dedupe = (items: string[]): string[] => [...new Set(items)];

/**
 * Depth and effective rules of every view: the include is the view's own list,
 * then each descendant's own, depth first with children in file order; the
 * exclude is the ancestors' own lists root first, then its own. Exact
 * duplicates are removed, first kept. The views must already have valid
 * parents and no cycle.
 */
export function effectiveRules(views: readonly ViewDecl[]): Map<string, ViewChain> {
  const byId = new Map(views.map((view) => [view.id, view]));
  const children = new Map<string, ViewDecl[]>();
  for (const view of views) {
    if (view.parent !== null) children.set(view.parent, [...(children.get(view.parent) ?? []), view]);
  }
  const subtree = (view: ViewDecl): string[] => [
    ...view.include,
    ...(children.get(view.id) ?? []).flatMap(subtree),
  ];
  const chains = new Map<string, ViewChain>();
  for (const view of views) {
    const chain: ViewDecl[] = [];
    for (let at: ViewDecl | undefined = view; at !== undefined; at = at.parent === null ? undefined : byId.get(at.parent)) {
      chain.unshift(at);
    }
    chains.set(view.id, {
      depth: chain.length,
      effective: {
        include: dedupe(subtree(view)),
        exclude: dedupe(chain.flatMap((v) => v.exclude)),
      },
    });
  }
  return chains;
}
