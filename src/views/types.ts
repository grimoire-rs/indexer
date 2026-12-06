// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The shapes of index views: the operator file `views.toml`, the published
// view list under `c/v/`, and the compiled browse filter. Field-level contract:
// the grim repository's `.agents/specs/design_index_views.md` § 6.1 and § 6.2.
// Imports nothing from `node:`: the site bundle reads these types too.

/** Why a view pattern is refused, in the order `validateViewPattern` checks them. */
export type PatternRule =
  | "empty pattern"
  | "longer than 200 characters"
  | "character not allowed"
  | "starts with -"
  | "braces nested deeper than 4"
  | "does not compile";

/** A view's own include and exclude lists, or its effective ones (the exclude is root first, the include is its own and its descendants'). */
export interface ViewRules {
  include: string[];
  exclude: string[];
}

/** One `[[views]]` table of `views.toml`, validated; absent optional keys are `null`. */
export interface ViewDecl extends ViewRules {
  id: string;
  parent: string | null;
  name: string;
  description: string | null;
  icon: string | null;
  /** Whether the picker starts this view's branch closed; `false` when unset. */
  collapsed: boolean;
}

/** One `[icons]` entry of `views.toml`, read and checked (name, path, size, magic bytes). */
export interface ViewIconFile {
  /** The repository-relative path as written, `views/icons/<file>.png|webp`. */
  file: string;
  type: "image/png" | "image/webp";
  bytes: Uint8Array;
}

/** `views.toml`, validated. */
export interface ViewsFile {
  schema: 1;
  default: string | null;
  /** Keyed by the `x-` name. */
  icons: Record<string, ViewIconFile>;
  /** File order, which is sibling display order. */
  views: ViewDecl[];
}

/** A build error or gate reason; printed as `views.toml: <subject>: <problem>`. */
export interface ViewDiagnostic {
  /** `view "<id>"`, `view #<n>` (1-based) when the id is missing or invalid, `file`, `icons."<k>"`, or `default`. */
  subject: string;
  problem: string;
}

/** What `readViewsFile` found. `file` is `null` when there is no `views.toml` or when `errors` is non-empty. */
export interface ViewsRead {
  file: ViewsFile | null;
  errors: ViewDiagnostic[];
  /** Full warning texts (design § 6.1), printed by the build as `warn: <text>`. */
  warnings: string[];
}

/** A view's place in the tree and its effective rules (design § 5.3). */
export interface ViewChain {
  /** A root view has depth 1. */
  depth: number;
  effective: ViewRules;
}

/** An icon entry of the published list. `path` is relative to the index base. */
export interface PublishedIcon {
  path: string;
  type: "image/png" | "image/webp";
}

/** One view of the published list; every key always present (design § 6.2). */
export interface PublishedView extends ViewDecl {
  depth: number;
  effective: ViewRules;
  /** Rows the effective filter admitted at build, deprecated included; informational. */
  count: number | null;
}

/** The published view list `c/v/sha256/<d>.json.gz`, `schema: 1`, additive-only. */
export interface PublishedViewList {
  schema: 1;
  default: string | null;
  icons: Record<string, PublishedIcon>;
  views: PublishedView[];
}

/** A row a view is matched against. `ref` is split at its first `/`. */
export interface ViewRow {
  ref: string;
}

/** What `compileViews` produced: the list, the icon files to copy, and the row-dependent warnings. */
export interface CompiledViews {
  list: PublishedViewList;
  /** One per declared icon, `path` as it appears in `list.icons`. */
  icons: { path: string; bytes: Uint8Array }[];
  warnings: string[];
}

/** One pattern compiled by `glob.ts`; `program` is that module's private automaton. */
export interface CompiledPattern {
  readonly source: string;
  readonly program: unknown;
}

/** An include and exclude list compiled once, matched against many rows. */
export interface ViewFilter {
  readonly include: readonly CompiledPattern[];
  readonly exclude: readonly CompiledPattern[];
}

/** What `index.html` names about the view list: digest and size of the inflated bytes, and the default. */
export interface ViewsDigest {
  sha256: string;
  size: number;
  default: string | null;
  /** The default view's `count`; `null` without a default. */
  defaultCount: number | null;
  /** The default view's name and icon, so the strip can draw its tab before the list is in. */
  defaultName?: string | null;
  defaultIcon?: string | null;
}
