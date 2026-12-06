// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The `views.toml` limits and grammars every reader of a view shares: the
// build, the gate, URL import, browser storage and the index-entry export
// (design § 6.1, § 6.3, § 6.4). Imports nothing from `node:`.

/** At most this many views in one file. */
export const MAX_VIEWS = 1024;
/** A root view has depth 1. */
export const MAX_DEPTH = 5;
/** Patterns per own list. */
export const MAX_OWN_PATTERNS = 16;
/** Patterns per effective include, URL list and saved list; the build refuses a view over it. */
export const MAX_EFFECTIVE_PATTERNS = 80;
/** Code points in a name. */
export const MAX_NAME = 64;
/** Code points in a description. */
export const MAX_DESCRIPTION = 280;
/** `views.toml` itself. */
export const MAX_FILE_BYTES = 1024 * 1024;
/** The inflated published list; readers refuse more, the build fails. */
export const MAX_LIST_BYTES = 8 * 1024 * 1024;
/** One index icon file. */
export const MAX_ICON_BYTES = 32 * 1024;
/** `[icons]` entries. */
export const MAX_ICONS = 64;

/** A view id: lowercase, digits and inner hyphens, 1 to 32 characters. */
export const VIEW_ID = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/** The id that always means the whole index. */
export const RESERVED_ID = "all";
/** A view's `icon` value. */
export const ICON_NAME = /^[a-z0-9-]{1,32}$/;
/** An `[icons]` key: an index-supplied icon. */
export const INDEX_ICON = /^x-[a-z0-9-]{1,30}$/;

/** The built-in icon vocabulary, append-only (ADR D12). */
export const BUILTIN_ICONS = [
  "building",
  "briefcase",
  "users",
  "user",
  "layers",
  "folder",
  "box",
  "package",
  "shield",
  "lock",
  "flask",
  "rocket",
  "wrench",
  "code",
  "terminal",
  "book",
  "chart",
  "database",
  "cloud",
  "globe",
  "star",
  "bolt",
  "heart",
  "tag",
] as const;
export type BuiltinIcon = (typeof BUILTIN_ICONS)[number];

// Cs: a lone surrogate has no TOML escape, so a saved name holding one could not be exported.
const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u;

/**
 * Why `text` breaks the character rule (no code point of general category
 * Cc, Cf, Co, Cn, Cs, Zl or Zp; 1 to `max` code points), or `null`. The causes
 * are the tail of the design's `name …` and `description …` problems.
 */
export function textProblem(text: string, max: number): string | null {
  const length = [...text].length;
  if (length === 0) return "is empty";
  if (length > max) return `is longer than ${max} characters`;
  if (FORBIDDEN.test(text)) return "holds a control, format, private-use or unassigned character";
  return null;
}
