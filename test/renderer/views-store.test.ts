// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// C-111: browser storage of saved views (design § 6.4) over a hand-written fake `Storage`.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type SavedView,
  STORAGE_FAILED,
  newSavedId,
  onViewStorage,
  viewStore,
} from "../../src/renderer/astro/lib/views.js";
import type { PublishedViewList } from "../../src/views/types.js";

const list = JSON.parse(
  readFileSync(new URL("../views/fixtures/layered.list.json", import.meta.url), "utf8"),
) as PublishedViewList;

class FakeStorage implements Storage {
  data = new Map<string, string>();
  writes = 0;
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
  setItem(k: string, v: string): void {
    this.writes++;
    this.data.set(k, v);
  }
}
const blocked = (): Storage => {
  const boom = (): never => {
    throw new DOMException("blocked", "SecurityError");
  };
  return { getItem: boom, setItem: boom, removeItem: boom, clear: boom, key: boom, length: 0 } as Storage;
};

const sid = (n: number): string => `s-${n.toString(16).padStart(8, "0")}`;
const view = (n: number, over: Partial<SavedView> = {}): SavedView => ({
  id: sid(n),
  name: `View ${n}`,
  icon: null,
  base: null,
  include: ["acme/*"],
  exclude: [],
  updated: "2026-12-04T00:00:00Z",
  ...over,
});
const KEY = "grim.views.v1:/:saved";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("blocked storage", () => {
  it("reads empty and writes false, never throwing", () => {
    const s = viewStore("/", blocked());
    expect(s.readSaved(list)).toEqual([]);
    expect(s.readTabs(list, [])).toEqual([]);
    expect(s.readLast(list, [])).toBeNull();
    expect(s.saveView(view(1))).toBe(false);
    expect(s.deleteSaved(sid(1))).toBe(false);
    expect(s.writeTabs(["p:acme"])).toBe(false);
    expect(s.writeLast("p:acme")).toBe(false);
    expect(STORAGE_FAILED).toBe("saved views are not stored in this browser");
  });

  it("no storage at all, null or a throwing global, reads as blocked", () => {
    expect(viewStore("/", null).saveView(view(1))).toBe(false);
    vi.stubGlobal("localStorage", undefined);
    expect(viewStore("/").readSaved(null)).toEqual([]);
  });

  it("defaults to globalThis.localStorage", () => {
    const fake = new FakeStorage();
    vi.stubGlobal("localStorage", fake);
    expect(viewStore("/").saveView(view(1))).toBe(true);
    expect(fake.data.has(KEY)).toBe(true);
  });
});

describe("reading", () => {
  it("an unparseable or non-array value reads empty and is overwritten by the next write", () => {
    const st = new FakeStorage();
    st.data.set(KEY, "{not json");
    const s = viewStore("/", st);
    expect(s.readSaved(null)).toEqual([]);
    st.data.set(KEY, '{"a":1}');
    expect(s.readSaved(null)).toEqual([]);
    expect(s.saveView(view(1))).toBe(true);
    expect(s.readSaved(null)).toEqual([view(1)]);
  });

  it("skips invalid entries and drops them on the next write", () => {
    const st = new FakeStorage();
    const rlo = `a${String.fromCodePoint(0x202e)}b`;
    st.data.set(
      KEY,
      JSON.stringify([
        view(1),
        view(2, { name: rlo }),
        view(3, { id: "s-XYZ" }),
        view(4, { include: ["bad pattern"] }),
        view(5, { include: Array.from({ length: 81 }, (_, i) => `a/${i}`) }),
        { ...view(6), updated: 5 },
        view(7, { icon: "Bad Icon" }),
        "junk",
        view(8),
      ]),
    );
    const s = viewStore("/", st);
    expect(s.readSaved(null).map((v) => v.id)).toEqual([sid(1), sid(8)]);
    expect(s.deleteSaved(sid(1))).toBe(true);
    expect((JSON.parse(st.data.get(KEY) ?? "[]") as SavedView[]).map((v) => v.id)).toEqual([sid(8)]);
  });

  it("a base id missing from the loaded list reads null; kept while the list is unknown", () => {
    const st = new FakeStorage();
    st.data.set(KEY, JSON.stringify([view(1, { base: "gone" }), view(2, { base: "acme" })]));
    const s = viewStore("/", st);
    expect(s.readSaved(list).map((v) => v.base)).toEqual([null, "acme"]);
    expect(s.readSaved(null).map((v) => v.base)).toEqual(["gone", "acme"]);
  });

  it("never writes on read", () => {
    const st = new FakeStorage();
    st.data.set(KEY, JSON.stringify([view(1)]));
    st.data.set("grim.views.v1:/:tabs", JSON.stringify(["p:acme", "s:" + sid(1)]));
    st.data.set("grim.views.v1:/:last", JSON.stringify("p:acme"));
    const s = viewStore("/", st);
    const saved = s.readSaved(list);
    s.readTabs(list, saved);
    s.readLast(list, saved);
    expect(st.writes).toBe(0);
  });
});

describe("keys and independence", () => {
  it("bases /a/ and /b/ do not see each other", () => {
    const st = new FakeStorage();
    const a = viewStore("/a/", st);
    const b = viewStore("/b/", st);
    expect(a.saveView(view(1))).toBe(true);
    expect(b.readSaved(null)).toEqual([]);
    expect(b.writeTabs(["p:acme"])).toBe(true);
    expect(a.readTabs(null, [])).toEqual([]);
    expect([...st.data.keys()].sort()).toEqual(["grim.views.v1:/a/:saved", "grim.views.v1:/b/:tabs"]);
  });
});

describe("writing", () => {
  it("a stale tab's bookmark keeps another tab's newer bookmark (read-modify-write)", () => {
    const st = new FakeStorage();
    const a = viewStore("/", st);
    const b = viewStore("/", st);
    expect(a.setTab("p:acme", true)).toBe(true);
    expect(b.setTab("p:fraud", true)).toBe(true);
    expect(a.setTab("p:acme", false)).toBe(true);
    expect(JSON.parse(st.data.get("grim.views.v1:/:tabs")!)).toEqual(["p:fraud"]);
    expect(a.setTab("junk", true)).toBe(false);
  });

  it("a new bookmark order round-trips through writeTabs and readTabs, and setTab keeps it", () => {
    const s = viewStore("/", new FakeStorage());
    for (const p of ["p:acme", "p:payments", "p:fraud"]) s.setTab(p, true);
    expect(s.writeTabs(["p:fraud", "p:acme", "p:payments"])).toBe(true);
    expect(s.readTabs(list, [])).toEqual(["p:fraud", "p:acme", "p:payments"]);
    s.setTab("p:cards", true);
    expect(s.readTabs(list, [])).toEqual(["p:fraud", "p:acme", "p:payments", "p:cards"]);
  });

  it("tab A's save after tab B's keeps B's entry (read-modify-write)", () => {
    const st = new FakeStorage();
    const a = viewStore("/", st);
    const b = viewStore("/", st);
    expect(a.readSaved(null)).toEqual([]);
    expect(b.saveView(view(1))).toBe(true);
    expect(a.saveView(view(2))).toBe(true);
    expect(a.readSaved(null).map((v) => v.id)).toEqual([sid(1), sid(2)]);
    expect(b.deleteSaved(sid(2))).toBe(true);
    expect(a.readSaved(null).map((v) => v.id)).toEqual([sid(1)]);
  });

  it("saveView replaces an entry with the same id", () => {
    const s = viewStore("/", new FakeStorage());
    s.saveView(view(1));
    s.saveView(view(1, { name: "Renamed" }));
    expect(s.readSaved(null).map((v) => v.name)).toEqual(["Renamed"]);
  });

  it("refuses an invalid entry", () => {
    const st = new FakeStorage();
    expect(viewStore("/", st).saveView(view(1, { include: ["a b"] }))).toBe(false);
    expect(st.writes).toBe(0);
  });

  it("refuses the 51st saved view without writing", () => {
    const st = new FakeStorage();
    const s = viewStore("/", st);
    for (let i = 1; i <= 50; i++) expect(s.saveView(view(i))).toBe(true);
    const writes = st.writes;
    expect(s.saveView(view(51))).toBe(false);
    expect(st.writes).toBe(writes);
    expect(s.readSaved(null)).toHaveLength(50);
    expect(s.saveView(view(50, { name: "edit" }))).toBe(true);
  });

  it("tabs: the 13th is dropped, unknown ids skipped on read", () => {
    const st = new FakeStorage();
    const s = viewStore("/", st);
    const ids = ["acme", "payments", "cards", "fraud"];
    const tabs = [...ids.map((i) => `p:${i}`), ...Array.from({ length: 9 }, (_, i) => `s:${sid(i + 1)}`)];
    expect(tabs).toHaveLength(13);
    expect(s.writeTabs(tabs)).toBe(true);
    expect(JSON.parse(st.data.get("grim.views.v1:/:tabs") ?? "[]")).toEqual(tabs.slice(0, 12));
    const saved = [view(1), view(2)];
    expect(s.readTabs(list, saved)).toEqual(["p:acme", "p:payments", "p:cards", "p:fraud", `s:${sid(1)}`, `s:${sid(2)}`]);
    expect(s.readTabs(null, saved)).toEqual(s.readTabs(list, saved));
    s.writeTabs(["p:ghost", "s:" + sid(9), "junk"]);
    expect(s.readTabs(list, saved)).toEqual([]);
    expect(s.readTabs(null, saved)).toEqual(["p:ghost"]);
  });

  it("pins: a bookmarked view's own pick, re-read before each write, unknown ids skipped on read", () => {
    const st = new FakeStorage();
    const s = viewStore("/", st);
    expect(s.readPins(list, [])).toEqual({});
    expect(s.setPin("p:payments", "p:cards")).toBe(true);
    // Another tab's pin survives this tab's write.
    st.data.set("grim.views.v1:/:pins", JSON.stringify({ "p:payments": "p:cards", "p:acme": "p:fraud" }));
    expect(s.setPin("p:payments", "p:fraud")).toBe(true);
    expect(s.readPins(list, [])).toEqual({ "p:payments": "p:fraud", "p:acme": "p:fraud" });
    st.data.set("grim.views.v1:/:pins", JSON.stringify({ "p:ghost": "p:cards", "p:acme": "nope", "p:payments": "p:cards" }));
    expect(s.readPins(list, [])).toEqual({ "p:payments": "p:cards" });
    expect(s.setPin("junk", "p:cards")).toBe(false);
    expect(viewStore("/", blocked()).setPin("p:acme", "p:cards")).toBe(false);
    st.data.set("grim.views.v1:/:pins", "[1]");
    expect(s.readPins(list, [])).toEqual({});
  });

  it("last: one pick, unknown ids read null", () => {
    const s = viewStore("/", new FakeStorage());
    expect(s.writeLast("p:acme")).toBe(true);
    expect(s.readLast(list, [])).toBe("p:acme");
    expect(s.writeLast("nonsense")).toBe(false);
    expect(s.writeLast("s:" + sid(1))).toBe(true);
    expect(s.readLast(list, [])).toBeNull();
    expect(s.readLast(list, [view(1)])).toBe("s:" + sid(1));
  });
});

describe("ids and events", () => {
  it("newSavedId gives s-<8 lowercase hex>", () => {
    const ids = new Set(Array.from({ length: 20 }, newSavedId));
    for (const id of ids) expect(id).toMatch(/^s-[0-9a-f]{8}$/);
    expect(ids.size).toBeGreaterThan(1);
  });

  it("a storage event on this base calls back; others do not; unsubscribe stops it", () => {
    const target = new EventTarget();
    vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
    vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
    const fire = (key: string | null): boolean => target.dispatchEvent(Object.assign(new Event("storage"), { key }));
    const cb = vi.fn();
    const off = onViewStorage("/a/", cb);
    fire("grim.views.v1:/a/:saved");
    expect(cb).toHaveBeenCalledTimes(1);
    fire("grim.views.v1:/b/:saved");
    fire("other");
    expect(cb).toHaveBeenCalledTimes(1);
    fire(null);
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    fire("grim.views.v1:/a/:saved");
    expect(cb).toHaveBeenCalledTimes(2);
  });
});
