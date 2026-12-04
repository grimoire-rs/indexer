// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

/**
 * The index views gate: which changed paths are view paths, and the pure
 * pieces of the id diff against the trusted base. The file rules themselves
 * live in `src/views/file.ts`, shared with the build.
 */

import { parse } from "smol-toml";

import type { ViewDiagnostic } from "../../views/types.js";

export const VIEWS_TOML = "views.toml";
const ICON_DIR = "views/icons/";

/** `views.toml` or a file under `views/icons/`; never a path that climbs out or holds a backslash or NUL. */
export function isViewPath(file: string): boolean {
  if (file === VIEWS_TOML) return true;
  return (
    file.startsWith(ICON_DIR) &&
    file.length > ICON_DIR.length &&
    !/[\\\0]/.test(file) &&
    !file.split("/").some((part) => part === ".." || part === "." || part === "")
  );
}

export const viewReviewReason = (file: string): string => `${file}: view changes need maintainer review`;

export const diagnosticReason = (d: ViewDiagnostic): string => `${VIEWS_TOML}: ${d.subject}: ${d.problem}`;

/** The string `id` of each `[[views]]` table, or null when the text does not parse. Lenient: no other rule applies. */
export function viewIds(text: string): string[] | null {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return null;
  }
  const views = (doc as { views?: unknown }).views;
  if (!Array.isArray(views)) return [];
  const ids = views.flatMap((v) => (typeof (v as { id?: unknown } | null)?.id === "string" ? [(v as { id: string }).id] : []));
  return [...new Set(ids)];
}

/** `registry.alias` of an `index.config.json` text when it is a string, else null. */
export function registryAlias(text: string): string | null {
  try {
    const alias = (JSON.parse(text) as { registry?: { alias?: unknown } } | null)?.registry?.alias;
    return typeof alias === "string" ? alias : null;
  } catch {
    return null;
  }
}

/** One reason per base id the proposed file no longer holds. */
export function removedIdReasons(baseIds: string[], prIds: string[]): string[] {
  const kept = new Set(prIds);
  return baseIds
    .filter((id) => !kept.has(id))
    .map((id) => `view "${id}" removed or renamed: shared links, tabs and copies that name it break`);
}
