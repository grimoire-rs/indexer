// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { sha256Hex } from "../emit/digest.js";
import { effectiveRules } from "./effective.js";
import { compileFilter, matches, splitRef } from "./glob.js";
import type { CompiledViews, PublishedIcon, PublishedView, ViewFilter, ViewRow, ViewsFile } from "./types.js";

/** The published list for `file` over `rows`, with the row-dependent warnings (design § 6.1, § 6.2). */
export function compileViews(file: ViewsFile, rows: readonly ViewRow[]): CompiledViews {
  const parts = rows.flatMap((row) => splitRef(row.ref) ?? []);
  const chains = effectiveRules(file.views);
  const warnings: string[] = [];

  const views: PublishedView[] = file.views.map((view) => {
    const { depth, effective } = chains.get(view.id)!;
    const filter = compileFilter(effective.include, effective.exclude);
    const admitted = parts.filter((p) => matches(filter, p.registry, p.repository));
    if (admitted.length === 0) {
      warnings.push(`view "${view.id}" matches no package`);
    } else if (view.include.length > 0) {
      // The effective filter's own patterns, reused so each view compiles once.
      const own = new Set(view.include);
      const ownOnly: ViewFilter = { include: filter.include.filter((p) => own.has(p.source)), exclude: [] };
      // Only when an inherited exclude erased what the own includes reach: a
      // layer with no packages of its own yet is not that (design § 6.1).
      const reached = (p: { registry: string; repository: string }) => matches(ownOnly, p.registry, p.repository);
      if (parts.some(reached) && !admitted.some(reached)) {
        warnings.push(`view "${view.id}": its own include patterns admit no package once inherited excludes apply`);
      }
    }
    return { ...view, depth, effective, count: admitted.length };
  });

  const icons: Record<string, PublishedIcon> = {};
  const files: CompiledViews["icons"] = [];
  for (const [name, icon] of Object.entries(file.icons)) {
    const ext = icon.type === "image/png" ? "png" : "webp";
    const path = `c/v/sha256/${sha256Hex(icon.bytes)}.${ext}`;
    icons[name] = { path, type: icon.type };
    files.push({ path, bytes: icon.bytes });
  }

  return { list: { schema: 1, default: file.default, icons, views }, icons: files, warnings };
}
