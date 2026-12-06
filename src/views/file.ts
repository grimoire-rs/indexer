// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import fs from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";

import { SiteConfigError } from "../config.js";
import { logoOk, type LogoType } from "../logo.js";
import { LOGO_FILE, inside, readRegular } from "../marketplace/read.js";
import { effectiveRules } from "./effective.js";
import { validateViewPattern } from "./glob.js";
import {
  BUILTIN_ICONS,
  ICON_NAME,
  INDEX_ICON,
  MAX_DEPTH,
  MAX_DESCRIPTION,
  MAX_FILE_BYTES,
  MAX_ICON_BYTES,
  MAX_ICONS,
  MAX_LIST_BYTES,
  MAX_NAME,
  MAX_OWN_PATTERNS,
  MAX_VIEWS,
  RESERVED_ID,
  VIEW_ID,
  textProblem,
} from "./rules.js";
import type {
  PublishedViewList,
  ViewChain,
  ViewDecl,
  ViewDiagnostic,
  ViewIconFile,
  ViewsFile,
  ViewsRead,
} from "./types.js";

export const VIEWS_FILE = "views.toml";

/** What `readViewsFile` needs from `index.config.json`. */
export interface ViewsContext {
  /** `registry.alias`, which no view id may equal; `null` without a registry. */
  registryAlias: string | null;
}

const TOP_KEYS = new Set(["schema", "default", "icons", "views"]);
const VIEW_KEYS = new Set(["id", "parent", "name", "description", "icon", "collapsed", "include", "exclude"]);
const ICON_LOGOS: readonly LogoType[] = ["png", "webp"];
const BUILTIN = new Set<string>(BUILTIN_ICONS);

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The line `views.toml: <subject>: <problem>`. */
export function formatDiagnostic(d: ViewDiagnostic): string {
  return `${VIEWS_FILE}: ${d.subject}: ${d.problem}`;
}

/** File text echoed into a build error or gate reason, cut so a hostile file cannot flood the output. */
function clip(text: string, max = 40): string {
  const points = [...text];
  return points.length > max ? `${points.slice(0, max).join("")}…` : text;
}
const shown = (text: string): string => JSON.stringify(clip(text));

/** smol-toml's message quotes source lines, so only its position is reported. */
function tomlError(error: unknown): string {
  const { line, column } = error as { line?: unknown; column?: unknown };
  return typeof line === "number" && typeof column === "number"
    ? `invalid TOML: line ${line}, column ${column}`
    : "invalid TOML";
}

/** The § 6.2 list as the compiler publishes it, counts unknown; serialized key order is the contract. */
export function serializeViewList(list: PublishedViewList): string {
  return JSON.stringify({
    schema: list.schema,
    default: list.default,
    icons: Object.fromEntries(
      Object.entries(list.icons).map(([name, icon]) => [name, { path: icon.path, type: icon.type }]),
    ),
    views: list.views.map((v) => ({
      id: v.id,
      parent: v.parent,
      depth: v.depth,
      name: v.name,
      description: v.description,
      icon: v.icon,
      collapsed: v.collapsed,
      include: v.include,
      exclude: v.exclude,
      effective: { include: v.effective.include, exclude: v.effective.exclude },
      count: v.count,
    })),
  });
}

/** Why the icon `value` of `[icons]` cannot be used, or the file; `repoRoot/views/icons` is the only allowed home. */
function readIcon(repoRoot: string, value: unknown): ViewIconFile | string {
  if (typeof value !== "string") return "must be string";
  if (value.includes("\\")) return "path must not hold a backslash";
  const parts = value.split("/");
  if (parts.includes("..")) return "path must not hold ..";
  const match = /^views\/icons\/([^/]+)$/.exec(value);
  if (match === null || !LOGO_FILE.test(match[1]!)) {
    return "path must be views/icons/<file>.png or views/icons/<file>.webp";
  }
  // `inside` resolves links, so each component is checked with lstat: a link
  // anywhere from `views/` down is refused even when it points back inside.
  let walked = repoRoot;
  for (const part of parts) {
    walked = path.join(walked, part);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(walked);
    } catch {
      return "file does not exist";
    }
    if (stat.isSymbolicLink()) return "path holds a symbolic link";
  }
  const base = path.join(fs.realpathSync(repoRoot), "views", "icons");
  const real = inside(fs.realpathSync(base), walked);
  if (real === null) return "path resolves outside views/icons/";
  const read = readRegular(real, MAX_ICON_BYTES);
  if ("why" in read) {
    return read.why.startsWith("over the") ? "file is larger than 32 KiB" : `file is ${read.why}`;
  }
  const ext = value.slice(value.lastIndexOf(".") + 1);
  if (!logoOk(ext, read.bytes, ICON_LOGOS)) {
    return `file content is not a ${ext}`;
  }
  return { file: value, type: ext === "png" ? "image/png" : "image/webp", bytes: read.bytes };
}

type Walk = { kind: "loop"; ids: string[] } | { kind: "hangs" } | { kind: "depth"; depth: number };

/** Follows `start` up its parents: a loop through `start`, a chain that runs into a loop elsewhere, or its depth. */
function walkUp(start: string, parents: Map<string, string | null>): Walk {
  const seen = [start];
  const visited = new Set(seen);
  for (let at = parents.get(start) ?? null; at !== null && parents.has(at); at = parents.get(at) ?? null) {
    if (at === start) return { kind: "loop", ids: [...seen, start] };
    if (visited.has(at)) return { kind: "hangs" };
    seen.push(at);
    visited.add(at);
  }
  return { kind: "depth", depth: seen.length };
}

/** Reads and validates `<repoRoot>/views.toml` and its icons (design § 6.1). */
export function readViewsFile(repoRoot: string, context: ViewsContext): ViewsRead {
  const errors: ViewDiagnostic[] = [];
  const warnings: string[] = [];
  const fail = (subject: string, problem: string): void => void errors.push({ subject, problem });
  const done = (file: ViewsFile | null): ViewsRead => ({ file: errors.length === 0 ? file : null, errors, warnings });

  const read = readRegular(path.join(repoRoot, VIEWS_FILE), MAX_FILE_BYTES);
  if ("why" in read) {
    if (read.why === "missing") return { file: null, errors, warnings };
    fail("file", read.why.startsWith("over the") ? "file is larger than 1 MiB" : `file is ${read.why}`);
    return done(null);
  }
  let doc: Record<string, unknown>;
  try {
    doc = parse(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes)) as Record<string, unknown>;
  } catch (error) {
    fail("file", error instanceof TypeError ? "file is not valid UTF-8" : tomlError(error));
    return done(null);
  }

  for (const key of Object.keys(doc)) {
    if (!TOP_KEYS.has(key)) warnings.push(`views.toml sets ${clip(key)}, which nothing reads`);
  }
  if (doc.schema !== 1) fail("file", "schema must be 1");
  if (doc.default !== undefined && typeof doc.default !== "string") fail("file", "default must be string");

  // [[views]]
  let rows: Record<string, unknown>[] = [];
  let viewsUsable = true;
  if (doc.views !== undefined) {
    viewsUsable = false;
    if (!Array.isArray(doc.views) || !doc.views.every(isTable)) fail("file", "views must be array of tables");
    else if (doc.views.length > MAX_VIEWS) fail("file", `more than ${MAX_VIEWS} views`);
    else {
      rows = doc.views;
      viewsUsable = true;
    }
  }

  const iconTable = isTable(doc.icons) ? doc.icons : {};
  const views: ViewDecl[] = [];
  const subjects = new Map<ViewDecl, string>();
  const ids = new Set<string>();
  const hasId: boolean[] = [];
  rows.forEach((row, index) => {
    const n = index + 1;
    for (const key of Object.keys(row)) {
      if (!VIEW_KEYS.has(key)) warnings.push(`views.toml sets views[${n}].${clip(key)}, which nothing reads`);
    }
    const id = row.id;
    let subject = `view #${n}`;
    let ok = true;
    if (id === undefined) {
      fail(subject, "id is required");
      ok = false;
    } else if (typeof id !== "string") {
      fail(subject, "id must be string");
      ok = false;
    } else if (!VIEW_ID.test(id)) {
      fail(subject, `id ${shown(id)} is not a valid view id`);
      ok = false;
    } else {
      subject = `view "${id}"`;
      if (id === RESERVED_ID) fail(subject, `id "${RESERVED_ID}" is reserved`);
      else if (id === context.registryAlias) {
        fail(subject, `id "${id}" is this index's registry alias in index.config.json; the copied command could not add both`);
      }
      if (ids.has(id)) fail(subject, `id "${id}" is used twice`);
      ids.add(id);
    }
    hasId.push(ok);

    const own = (key: "name" | "description", max: number, required: boolean): string | null => {
      const value = row[key];
      if (value === undefined) {
        if (required) fail(subject, `${key} is required`);
        return null;
      }
      if (typeof value !== "string") {
        fail(subject, `${key} must be string`);
        return null;
      }
      // An empty description is within "at most 280" and shows nothing.
      const problem = key === "description" && value === "" ? null : textProblem(value, max);
      if (problem !== null) fail(subject, `${key} ${problem}`);
      return value;
    };
    const name = own("name", MAX_NAME, true);
    const description = own("description", MAX_DESCRIPTION, false);

    let parent: string | null = null;
    if (row.parent !== undefined) {
      if (typeof row.parent === "string") parent = row.parent;
      else fail(subject, "parent must be string");
    }

    const lists = (["include", "exclude"] as const).map((key): string[] => {
      const value = row[key];
      if (value === undefined) return [];
      if (!isStrings(value)) {
        fail(subject, `${key} must be array of strings`);
        return [];
      }
      if (value.length > MAX_OWN_PATTERNS) fail(subject, `${key} has more than ${MAX_OWN_PATTERNS} patterns`);
      for (const pattern of value) {
        const rule = validateViewPattern(pattern);
        if (rule !== null) fail(subject, `${key} pattern ${shown(pattern)}: ${rule}`);
      }
      return value;
    });

    let icon: string | null = null;
    if (row.icon !== undefined) {
      if (typeof row.icon !== "string") fail(subject, "icon must be string");
      else if (!ICON_NAME.test(row.icon)) fail(subject, "icon must be 1 to 32 characters of a-z, 0-9 and -");
      else {
        icon = row.icon;
        if (icon.startsWith("x-")) {
          if (!Object.hasOwn(iconTable, icon)) fail(subject, `icon "${icon}" is not declared in [icons]`);
        } else if (!BUILTIN.has(icon) && ok) {
          warnings.push(`view "${id as string}": icon "${icon}" is unknown here; showing folder`);
        }
      }
    }

    if (row.collapsed !== undefined && typeof row.collapsed !== "boolean") fail(subject, "collapsed must be boolean");

    const decl: ViewDecl = {
      id: typeof id === "string" ? id : "",
      parent,
      name: name ?? "",
      description,
      icon,
      collapsed: row.collapsed === true,
      include: lists[0]!,
      exclude: lists[1]!,
    };
    views.push(decl);
    subjects.set(decl, subject);
  });

  // Names are unique among siblings.
  const names = new Set<string>();
  for (const view of views) {
    if (view.name === "") continue;
    const key = JSON.stringify([view.parent, view.name]);
    if (names.has(key)) fail(subjects.get(view)!, `name ${JSON.stringify(view.name)} is used twice under the same parent`);
    names.add(key);
  }

  // Parents: existence, self, cycle, depth.
  const parents = new Map<string, string | null>();
  views.forEach((view, i) => {
    if (hasId[i] && !parents.has(view.id)) parents.set(view.id, view.parent);
  });
  const reported = new Set<string>();
  views.forEach((view, i) => {
    if (!hasId[i] || view.parent === null) return;
    const subject = subjects.get(view)!;
    if (view.parent === view.id) return fail(subject, `parent "${view.parent}" is its own parent`);
    if (!parents.has(view.parent)) return fail(subject, `parent ${shown(view.parent)} does not exist`);
    const walk = walkUp(view.id, parents);
    if (walk.kind === "loop") {
      // One error per loop, on the member the file lists first.
      if (!walk.ids.some((id) => reported.has(id))) fail(subject, `parent chain loops: ${walk.ids.join(" → ")}`);
      for (const id of walk.ids) reported.add(id);
    } else if (walk.kind === "depth" && walk.depth > MAX_DEPTH) {
      fail(subject, `parent chain is deeper than ${MAX_DEPTH} levels`);
    }
  });

  // [icons]
  const icons: Record<string, ViewIconFile> = {};
  if (doc.icons !== undefined && !isTable(doc.icons)) fail("file", "icons must be table");
  else if (Object.keys(iconTable).length > MAX_ICONS) fail("file", `icons has more than ${MAX_ICONS} entries`);
  else {
    for (const [key, value] of Object.entries(iconTable)) {
      const subject = `icons.${shown(key)}`;
      if (!INDEX_ICON.test(key)) {
        fail(subject, "name must be x- followed by 1 to 30 characters of a-z, 0-9 and -");
        continue;
      }
      const icon = readIcon(repoRoot, value);
      if (typeof icon === "string") fail(subject, icon);
      else icons[key] = icon;
    }
  }

  if (typeof doc.default === "string" && viewsUsable && !ids.has(doc.default)) {
    fail("file", `default ${shown(doc.default)} does not exist`);
  }

  if (errors.length > 0) return done(null);

  const file: ViewsFile = { schema: 1, default: typeof doc.default === "string" ? doc.default : null, icons, views };
  const chains = effectiveRules(views);
  warnings.push(...chainWarnings(views, chains));
  const bytes = Buffer.byteLength(serializeViewList(placeholderList(file, chains)));
  if (bytes > MAX_LIST_BYTES) {
    fail("file", `the compiled view list is ${bytes} bytes, over the 8 MiB readers accept; shorten the lists of views with many descendants`);
    return done(null);
  }
  return done(file);
}

function placeholderList(file: ViewsFile, chains: Map<string, ViewChain>): PublishedViewList {
  return {
    schema: 1,
    default: file.default,
    icons: Object.fromEntries(
      Object.entries(file.icons).map(([name, icon]) => [
        name,
        { path: `c/v/sha256/${"0".repeat(64)}.${icon.type === "image/png" ? "png" : "webp"}`, type: icon.type },
      ]),
    ),
    views: file.views.map((view) => ({ ...view, ...chains.get(view.id)!, count: null })),
  };
}

const wildcardFree = (p: string): boolean => !/[*?[\]{}]/.test(p);

function chainWarnings(views: ViewDecl[], chains: Map<string, ViewChain>): string[] {
  const out: string[] = [];
  const children = new Map<string, ViewDecl[]>();
  for (const view of views) {
    if (view.parent !== null) children.set(view.parent, [...(children.get(view.parent) ?? []), view]);
  }
  const addsIncludes = (view: ViewDecl): boolean =>
    view.include.length > 0 || (children.get(view.id) ?? []).some(addsIncludes);
  for (const view of views) {
    const kids = children.get(view.id) ?? [];
    if (kids.length === 0) continue;
    for (const p of view.include) {
      if (wildcardFree(p) || p.endsWith("/**") || p === "**") {
        const stem = p.endsWith("/**") ? p.slice(0, -3) : p;
        out.push(
          `view "${view.id}": include "${p}" covers its whole subtree, so every view below it shows all of it; use "${stem}/*" for this layer's own packages`,
        );
      }
    }
    if (chains.get(view.id)!.effective.include.length === 0 && kids.some(addsIncludes)) {
      out.push(`view "${view.id}" shows the whole index, but the views below it narrow it: they do not inherit "everything"`);
    }
  }
  return out;
}

/**
 * `readViewsFile` for the build: throws `SiteConfigError` listing every error
 * (the CLI maps it to exit 65), else the file and its warnings.
 */
export function loadViews(repoRoot: string, context: ViewsContext): { file: ViewsFile | null; warnings: string[] } {
  const { file, errors, warnings } = readViewsFile(repoRoot, context);
  if (errors.length > 0) throw new SiteConfigError(errors.map(formatDiagnostic).join("\n"));
  return { file, warnings };
}
