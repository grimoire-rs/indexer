// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// Index views on the site: the view-list loader and decoder, URL state,
// browser storage and the export forms (design § 5.4 to § 6.4). Ships in the
// island's bundle, so it imports nothing from `node:`.
import { validateViewPattern } from "../../../views/glob.js";
import {
  BUILTIN_ICONS,
  ICON_NAME,
  INDEX_ICON,
  MAX_DESCRIPTION,
  MAX_EFFECTIVE_PATTERNS,
  MAX_LIST_BYTES,
  MAX_NAME,
  MAX_VIEWS,
  RESERVED_ID,
  VIEW_ID,
  textProblem,
} from "../../../views/rules.js";
import type {
  PublishedIcon,
  PublishedView,
  PublishedViewList,
  ViewRules,
} from "../../../views/types.js";
import { withBase } from "./base.js";

// ---------------------------------------------------------------------------
// Loader (design § 6.2, reader rules 1 to 7)

export const VIEWS_UNAVAILABLE = "views are unavailable";

const HEX64 = /^[0-9a-f]{64}$/;
const ICON_PATH = /^c\/v\/sha256\/([0-9a-f]{64})\.(png|webp)$/;
const FETCH_TIMEOUT_MS = 15 * 1000;
/** The home page is read for two attributes; a page past this is not the page. */
const HOME_CAP = 1024 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `null` unless `v` is a list of at most 80 valid view patterns. */
function patternList(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_EFFECTIVE_PATTERNS) return null;
  for (const p of v) if (typeof p !== "string" || validateViewPattern(p) !== null) return null;
  return v as string[];
}

function rulesOf(v: unknown): ViewRules | null {
  if (!isObject(v)) return null;
  const include = patternList(v.include);
  const exclude = patternList(v.exclude);
  return include && exclude ? { include: [...include], exclude: [...exclude] } : null;
}

/** One view with known keys only, or `null` when a known field has the wrong type. */
function decodeView(raw: unknown): PublishedView | null {
  if (!isObject(raw)) return null;
  const { id, parent, depth, name, description, icon, count } = raw;
  if (typeof id !== "string" || !VIEW_ID.test(id) || id === RESERVED_ID) return null;
  if (parent !== null && typeof parent !== "string") return null;
  if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1) return null;
  if (typeof name !== "string" || textProblem(name, MAX_NAME) !== null) return null;
  if (description !== null && (typeof description !== "string" || textProblem(description, MAX_DESCRIPTION) !== null)) {
    return null;
  }
  if (icon !== null && (typeof icon !== "string" || !ICON_NAME.test(icon))) return null;
  if (count !== null && (typeof count !== "number" || !Number.isInteger(count) || count < 0)) return null;
  const own = rulesOf(raw);
  const effective = rulesOf(raw.effective);
  if (!own || !effective) return null;
  // Absent in a list an older indexer published: open, as before.
  return { id, parent, depth, name, description, icon, collapsed: raw.collapsed === true, ...own, effective, count };
}

function decodeIcons(raw: unknown): Record<string, PublishedIcon> {
  const icons: Record<string, PublishedIcon> = {};
  if (!isObject(raw)) return icons;
  for (const [key, entry] of Object.entries(raw)) {
    if (!INDEX_ICON.test(key) || !isObject(entry)) continue;
    const { path, type } = entry;
    if (typeof path !== "string") continue;
    const ext = ICON_PATH.exec(path)?.[2];
    if (ext === "png" && type === "image/png") icons[key] = { path, type };
    else if (ext === "webp" && type === "image/webp") icons[key] = { path, type };
  }
  return icons;
}

/** Reader rules 2 to 7 of design § 6.2 over an inflated, parsed list; `null` means no views. */
export function decodeViewList(raw: unknown): PublishedViewList | null {
  if (!isObject(raw) || raw.schema !== 1 || !Array.isArray(raw.views)) return null;
  const decoded = new Map<string, PublishedView>();
  // The build never writes more; the cap bounds the parent-chain walk below.
  for (const r of raw.views.slice(0, MAX_VIEWS)) {
    const view = decodeView(r);
    // A repeated id is ambiguous for `parent`; the first wins.
    if (view && !decoded.has(view.id)) decoded.set(view.id, view);
  }
  // A view stays only when its whole parent chain decoded; the walk is bounded, so a cycle drops.
  const kept = [...decoded.values()].filter((v) => {
    let at: PublishedView | undefined = v;
    for (let steps = 0; at && steps <= decoded.size; steps++) {
      if (at.parent === null) return true;
      at = decoded.get(at.parent);
    }
    return false;
  });
  const def = typeof raw.default === "string" && kept.some((v) => v.id === raw.default) ? raw.default : null;
  return { schema: 1, default: def, icons: decodeIcons(raw.icons), views: kept };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Rule 6, last clause: an index icon is used only when its bytes hash to the digest in its path. */
export async function verifyIconBytes(path: string, bytes: Uint8Array): Promise<boolean> {
  const digest = ICON_PATH.exec(path)?.[1];
  return digest !== undefined && (await sha256Hex(bytes)) === digest;
}

/** Reads `stream` to the end, throwing once more than `cap` bytes arrived. */
async function readCapped(stream: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await reader.cancel();
      throw new Error(`over the ${cap} byte cap`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

type Fetch = typeof fetch;
export type ViewListRef = { sha256: string; size: number };

/** One fetch of the list blob: inflate, check size and SHA-256 of the inflated bytes, parse. Throws on any miss. */
async function fetchList(f: Fetch, ref: ViewListRef, cache: RequestCache): Promise<unknown> {
  // Checked before it is spliced into a URL.
  if (!HEX64.test(ref.sha256)) throw new Error("not a sha256 hex digest");
  const res = await f(withBase(`/c/v/sha256/${ref.sha256}.json.gz`), {
    cache,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`view list: HTTP ${res.status}`);
  if (!res.body) throw new Error("view list: no response body");
  let bytes = await readCapped(res.body, MAX_LIST_BYTES);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const inflated = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = await readCapped(inflated, MAX_LIST_BYTES);
  }
  if (bytes.length !== ref.size) throw new Error("view list: size mismatch");
  if ((await sha256Hex(bytes)) !== ref.sha256) throw new Error("view list: digest mismatch");
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

/** The pair a freshly fetched home page names. */
async function currentRef(f: Fetch): Promise<ViewListRef> {
  const res = await f(withBase("/"), { cache: "reload", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`home page: HTTP ${res.status}`);
  const page = new TextDecoder().decode(await readCapped(res.body, HOME_CAP));
  const sha256 = /data-grim-views="([0-9a-f]{64})"/.exec(page)?.[1];
  const size = /data-grim-views-size="([0-9]{1,9})"/.exec(page)?.[1];
  if (!sha256 || !size) throw new Error("home page names no view list");
  return { sha256, size: Number(size) };
}

/**
 * Loads the view list the page names (reader rule 1, the site contract): the
 * S3 ladder, then `views are unavailable`. `c/root.json` is never read.
 */
export async function loadViewList(
  ref: ViewListRef,
  deps: { fetch?: Fetch } = {},
): Promise<{ list: PublishedViewList | null; notice: string | null }> {
  const f: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const rungs: Array<() => Promise<unknown>> = [
    () => fetchList(f, ref, "force-cache"),
    () => fetchList(f, ref, "reload"),
    async () => {
      const fresh = await currentRef(f);
      // The same pair was already fetched with a reload.
      if (fresh.sha256 === ref.sha256 && fresh.size === ref.size) throw new Error("home page names the same list");
      return fetchList(f, fresh, "force-cache");
    },
  ];
  for (const rung of rungs) {
    try {
      const list = decodeViewList(await rung());
      // A schema other than 1 is a verdict on the content, not a fetch miss.
      return list ? { list, notice: null } : { list: null, notice: VIEWS_UNAVAILABLE };
    } catch {
      // Next rung.
    }
  }
  return { list: null, notice: VIEWS_UNAVAILABLE };
}

// ---------------------------------------------------------------------------
// URL state (design § 5.5, § 5.6, § 6.3)

export type SavedView = {
  id: string;
  name: string;
  icon: string | null;
  base: string | null;
  include: string[];
  exclude: string[];
  updated: string;
};

export type ViewSelection =
  | { kind: "all" }
  | { kind: "published"; id: string }
  | { kind: "saved"; id: string }
  | { kind: "adhoc"; name: string | null; icon: string | null; include: string[]; exclude: string[] };

const RULE_KEYS = ["include", "exclude"] as const;
const OWN_KEYS = new Set(["view", "include", "exclude", "name", "icon"]);
const NOT_APPLIED = "this link's view was not applied";

/** The first reason the link's lists are refused, as the notice, or `null` when they are fine. */
function rejectRules(lists: Record<(typeof RULE_KEYS)[number], string[]>): string | null {
  for (const key of RULE_KEYS) {
    const list = lists[key];
    if (list.length > MAX_EFFECTIVE_PATTERNS) return `${NOT_APPLIED}: ${key}: more than ${MAX_EFFECTIVE_PATTERNS} patterns`;
    for (const [i, p] of list.entries()) {
      const problem = p === "" ? "empty pattern" : validateViewPattern(p);
      if (problem) return `${NOT_APPLIED}: ${key} #${i + 1}: ${problem}`;
    }
  }
  return null;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((p, i) => p === b[i]);

export function parseViewUrl(
  search: string,
  ctx: { list: PublishedViewList | null; saved: SavedView[]; pending?: boolean; defaultId?: string | null },
): { selection: ViewSelection; notice: string | null; dropView: boolean } {
  const params = new URLSearchParams(search);
  const include = params.getAll("include");
  const exclude = params.getAll("exclude");
  let notice: string | null = null;

  if (include.length + exclude.length > 0) {
    // The empty marker: one empty include and nothing else.
    const marker = include.length === 1 && include[0] === "" && exclude.length === 0;
    const lists = marker ? { include: [], exclude: [] } : { include, exclude };
    notice = marker ? null : rejectRules(lists);
    if (!notice) {
      const rawName = params.get("name");
      const name = rawName !== null && textProblem(rawName, MAX_NAME) === null ? rawName : null;
      const saved = ctx.saved.find(
        (s) => s.name === name && sameList(s.include, lists.include) && sameList(s.exclude, lists.exclude),
      );
      if (saved) return { selection: { kind: "saved", id: saved.id }, notice: null, dropView: false };
      const rawIcon = params.get("icon");
      const icon =
        rawIcon !== null &&
        ((BUILTIN_ICONS as readonly string[]).includes(rawIcon) ||
          (INDEX_ICON.test(rawIcon) && ctx.list !== null && Object.hasOwn(ctx.list.icons, rawIcon)))
          ? rawIcon
          : null;
      return { selection: { kind: "adhoc", name, icon, ...lists }, notice: null, dropView: false };
    }
  }

  // A rejected link shows the All or default view, whatever else it names (design § 5.6).
  if (notice) return { selection: defaultSelection(ctx), notice, dropView: false };
  const view = params.get("view");
  if (view !== null) {
    if (view === RESERVED_ID) return { selection: { kind: "all" }, notice, dropView: false };
    if (ctx.list === null) {
      return ctx.pending
        ? { selection: { kind: "published", id: view }, notice, dropView: false }
        : { selection: { kind: "all" }, notice, dropView: false };
    }
    if (ctx.list.views.some((v) => v.id === view)) {
      return { selection: { kind: "published", id: view }, notice, dropView: false };
    }
    notice ??= VIEW_ID.test(view) ? `view "${view}" does not exist in this index` : "unknown view";
    return { selection: defaultSelection(ctx), notice, dropView: true };
  }
  return { selection: defaultSelection(ctx), notice, dropView: false };
}

/** The list's default, else (list not in yet, but the page named one) the page's own. */
function defaultSelection(ctx: { list: PublishedViewList | null; pending?: boolean; defaultId?: string | null }): ViewSelection {
  const id = ctx.list ? ctx.list.default : ctx.pending ? (ctx.defaultId ?? null) : null;
  return id ? { kind: "published", id } : { kind: "all" };
}

/** Every character outside `A-Z a-z 0-9 - . _ ~ / : * ? ,` as UTF-8 percent escapes (design § 6.3). */
function encodeValue(s: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(s);
  } catch {
    // A lone surrogate from storage; the URL carries the replacement character.
    encoded = encodeURIComponent(s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "�"));
  }
  return encoded
    .replace(/[!'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%(2F|3A|3F|2C)/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function rulePairs(r: { name: string | null; icon: string | null; include: string[]; exclude: string[] }): string[] {
  const pairs = [
    ...r.include.map((p) => `include=${encodeValue(p)}`),
    ...r.exclude.map((p) => `exclude=${encodeValue(p)}`),
  ];
  if (pairs.length === 0) pairs.push("include=");
  if (r.name !== null) pairs.push(`name=${encodeValue(r.name)}`);
  if (r.icon !== null) pairs.push(`icon=${encodeValue(r.icon)}`);
  return pairs;
}

/** The new query string for `selection`: other keys untouched and in place, the view keys appended. */
export function writeViewUrl(
  search: string,
  selection: ViewSelection,
  ctx: { defaultId: string | null; saved: SavedView[] },
): string {
  const kept = search
    .replace(/^\?/, "")
    .split("&")
    .filter((pair) => {
      if (pair === "") return false;
      const raw = pair.split("=", 1)[0] ?? "";
      try {
        return !OWN_KEYS.has(decodeURIComponent(raw.replace(/\+/g, " ")));
      } catch {
        return true;
      }
    });
  let own: string[] = [];
  if (selection.kind === "published") {
    own = [`view=${encodeValue(selection.id)}`];
  } else if (selection.kind === "all") {
    if (ctx.defaultId !== null) own = [`view=${RESERVED_ID}`];
  } else if (selection.kind === "saved") {
    const s = ctx.saved.find((v) => v.id === selection.id);
    if (s) own = rulePairs(s);
  } else {
    own = rulePairs(selection);
  }
  const query = [...kept, ...own].join("&");
  return query === "" ? "" : `?${query}`;
}

/** The rules to filter with; `null` is the whole index. A published view uses its `effective` (rule 7). */
export function selectionRules(
  selection: ViewSelection,
  list: PublishedViewList | null,
  saved: SavedView[],
): ViewRules | null {
  if (selection.kind === "published") return list?.views.find((v) => v.id === selection.id)?.effective ?? null;
  if (selection.kind === "saved") {
    const s = saved.find((v) => v.id === selection.id);
    return s ? { include: s.include, exclude: s.exclude } : null;
  }
  if (selection.kind === "adhoc") return { include: selection.include, exclude: selection.exclude };
  return null;
}

export const zeroHitHint = (n: number): string => `${n} matches in All`;

// ---------------------------------------------------------------------------
// Browser storage (design § 6.4)

export const STORAGE_FAILED = "saved views are not stored in this browser";

export const MAX_SAVED = 50;
const MAX_TABS = 12;
const SAVED_ID = /^s-[0-9a-f]{8}$/;
const PICK = /^(?:p:[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?|s:s-[0-9a-f]{8})$/;

export function newSavedId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return `s-${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A saved entry with known keys only, or `null`. With a loaded `list`, a `base` the list lacks reads `null`. */
function decodeSaved(raw: unknown, list: PublishedViewList | null): SavedView | null {
  if (!isObject(raw)) return null;
  const { id, name, icon, base, updated } = raw;
  if (typeof id !== "string" || !SAVED_ID.test(id)) return null;
  if (typeof name !== "string" || textProblem(name, MAX_NAME) !== null) return null;
  if (icon !== null && (typeof icon !== "string" || !ICON_NAME.test(icon))) return null;
  if (base !== null && typeof base !== "string") return null;
  if (typeof updated !== "string") return null;
  const own = rulesOf(raw);
  if (!own) return null;
  const known = base !== null && list !== null && !list.views.some((v) => v.id === base) ? null : base;
  return { id, name, icon, base: known, ...own, updated };
}

export function viewStore(base: string, storage?: Storage | null) {
  const prefix = `grim.views.v1:${base}:`;
  const resolve = (): Storage | null => {
    try {
      return storage === undefined ? (globalThis.localStorage ?? null) : storage;
    } catch {
      return null;
    }
  };
  const read = (key: string): unknown => {
    try {
      const text = resolve()?.getItem(prefix + key);
      return text == null ? null : (JSON.parse(text) as unknown);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: unknown): boolean => {
    try {
      const s = resolve();
      if (!s) return false;
      s.setItem(prefix + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  };

  const readSaved = (list: PublishedViewList | null): SavedView[] => {
    const raw = read("saved");
    const out = new Map<string, SavedView>();
    for (const r of Array.isArray(raw) ? raw : []) {
      const v = decodeSaved(r, list);
      if (v && !out.has(v.id) && out.size < MAX_SAVED) out.set(v.id, v);
    }
    return [...out.values()];
  };

  const known = (p: unknown, list: PublishedViewList | null, saved: SavedView[]): p is string => {
    if (typeof p !== "string" || !PICK.test(p)) return false;
    const id = p.slice(2);
    return p.startsWith("p:") ? list === null || list.views.some((v) => v.id === id) : saved.some((s) => s.id === id);
  };
  const picks = (raw: unknown, list: PublishedViewList | null, saved: SavedView[]): string[] =>
    [...new Set((Array.isArray(raw) ? raw : []).filter((p) => known(p, list, saved)))].slice(0, MAX_TABS);

  return {
    readSaved,
    saveView(v: SavedView): boolean {
      const entry = decodeSaved(v, null);
      if (!entry) return false;
      // Re-read now, so a stale tab keeps another tab's newer entries.
      const all = readSaved(null);
      const at = all.findIndex((s) => s.id === entry.id);
      if (at >= 0) all[at] = entry;
      else all.push(entry);
      return all.length <= MAX_SAVED && write("saved", all);
    },
    deleteSaved(id: string): boolean {
      return write("saved", readSaved(null).filter((s) => s.id !== id));
    },
    readTabs: (list: PublishedViewList | null, saved: SavedView[]): string[] => picks(read("tabs"), list, saved),
    writeTabs(tabs: string[]): boolean {
      return write("tabs", [...new Set(tabs.filter((t) => PICK.test(t)))].slice(0, MAX_TABS));
    },
    /** Bookmarks or drops one pick, re-reading the key first so another tab's change survives (design § 6.4). */
    setTab(pick: string, on: boolean): boolean {
      if (!PICK.test(pick)) return false;
      const raw = read("tabs");
      const now = Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string" && t !== pick) : [];
      return this.writeTabs(on ? [...now, pick] : now);
    },
    /** A bookmarked parent's own last pick, `root pick -> inner pick`: a tab reads `Root › Child` and returns to it. */
    readPins(list: PublishedViewList | null, saved: SavedView[]): Record<string, string> {
      const raw = read("pins");
      const out: Record<string, string> = {};
      if (!isObject(raw)) return out;
      for (const [root, pick] of Object.entries(raw).slice(0, MAX_TABS)) {
        if (known(root, list, saved) && known(pick, list, saved)) out[root] = pick;
      }
      return out;
    },
    /** Re-reads the key first, like `setTab`, so another tab's pin survives. */
    setPin(root: string, pick: string): boolean {
      if (!PICK.test(root) || !PICK.test(pick)) return false;
      const raw = read("pins");
      const now = isObject(raw) ? raw : {};
      return write("pins", { ...now, [root]: pick });
    },
    readLast: (list: PublishedViewList | null, saved: SavedView[]): string | null =>
      picks([read("last")], list, saved)[0] ?? null,
    writeLast: (pick: string): boolean => PICK.test(pick) && write("last", pick),
  };
}

/** Calls `callback` when another tab changes a key of this base's views; returns the unsubscribe. */
export function onViewStorage(base: string, callback: () => void): () => void {
  const prefix = `grim.views.v1:${base}:`;
  const target = globalThis as unknown as Partial<EventTarget>;
  if (!target.addEventListener || !target.removeEventListener) return () => undefined;
  // A null key is `storage.clear()`.
  const handler = (e: Event): void => {
    const key = (e as StorageEvent).key;
    if (key === null || key.startsWith(prefix)) callback();
  };
  target.addEventListener("storage", handler);
  return () => target.removeEventListener?.("storage", handler);
}
