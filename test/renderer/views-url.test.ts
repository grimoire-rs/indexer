// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// C-110: URL state of index views (design § 5.5, § 5.6, § 6.3, § 13).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  type SavedView,
  type ViewSelection,
  parseViewUrl,
  selectionRules,
  writeViewUrl,
  zeroHitHint,
} from "../../src/renderer/astro/lib/views.js";
import type { PublishedViewList } from "../../src/views/types.js";

const list = JSON.parse(
  readFileSync(new URL("../views/fixtures/layered.list.json", import.meta.url), "utf8"),
) as PublishedViewList;
const noDefault: PublishedViewList = { ...list, default: null };
const saved = (over: Partial<SavedView> = {}): SavedView => ({
  id: "s-0a1b2c3d",
  name: "Mine",
  icon: null,
  base: null,
  include: ["acme/*", "beta/*"],
  exclude: ["**/old"],
  updated: "2026-12-04T00:00:00Z",
  ...over,
});
const ctx = (l: PublishedViewList | null = list, s: SavedView[] = []) => ({ list: l, saved: s });
const ALL: ViewSelection = { kind: "all" };

describe("parseViewUrl precedence", () => {
  it("rules beat view", () => {
    const r = parseViewUrl("?view=acme&include=x/*&name=Mine", ctx());
    expect(r.selection).toEqual({ kind: "adhoc", name: "Mine", icon: null, include: ["x/*"], exclude: [] });
    expect(r.dropView).toBe(false);
  });

  it("view=all is All even with a default", () => {
    expect(parseViewUrl("?view=all", ctx()).selection).toEqual(ALL);
  });

  it("a published id selects it; the first occurrence wins", () => {
    expect(parseViewUrl("?view=payments&view=acme", ctx()).selection).toEqual({ kind: "published", id: "payments" });
  });

  it.each([
    ["x-1", 'view "x-1" does not exist in this index'],
    ["Bad_Id", "unknown view"],
    ["", "unknown view"],
  ])("unknown id %j drops the view, gives the notice and continues to the default", (id, notice) => {
    const r = parseViewUrl(`?view=${id}`, ctx());
    expect(r).toEqual({ selection: { kind: "published", id: "fraud" }, notice, dropView: true });
  });

  it("no params opens the default, or All without one", () => {
    expect(parseViewUrl("", ctx()).selection).toEqual({ kind: "published", id: "fraud" });
    expect(parseViewUrl("", ctx(noDefault)).selection).toEqual(ALL);
    expect(parseViewUrl("?q=pay&kind=skill", ctx(null)).selection).toEqual(ALL);
  });

  it("a stored last plays no part: the parser takes no storage", () => {
    expect(parseViewUrl.length).toBe(2);
  });

  it("an unresolved view stays only while the list is pending", () => {
    expect(parseViewUrl("?view=acme", { list: null, saved: [], pending: true })).toEqual({
      selection: { kind: "published", id: "acme" },
      notice: null,
      dropView: false,
    });
    expect(parseViewUrl("?view=acme", ctx(null)).selection).toEqual(ALL);
  });
});

describe("saved-view reload and ad-hoc", () => {
  const s = saved();
  const url = "?include=acme/*&include=beta/*&exclude=**/old&name=Mine";

  it("matching lists and name select the saved entry", () => {
    expect(parseViewUrl(url, ctx(list, [s])).selection).toEqual({ kind: "saved", id: s.id });
  });

  it.each([
    ["one pattern differs", "?include=acme/*&include=beta/x&exclude=**/old&name=Mine"],
    ["order differs", "?include=beta/*&include=acme/*&exclude=**/old&name=Mine"],
    ["name differs", "?include=acme/*&include=beta/*&exclude=**/old&name=Other"],
    ["name missing", "?include=acme/*&include=beta/*&exclude=**/old"],
  ])("%s gives an ad-hoc view", (_n, u) => {
    expect(parseViewUrl(u, ctx(list, [s])).selection.kind).toBe("adhoc");
  });

  it("keeps name and icon; drops an invalid name and an unknown icon", () => {
    const r = parseViewUrl("?include=a/*&name=Fraud&icon=x-acme", ctx());
    expect(r.selection).toMatchObject({ name: "Fraud", icon: "x-acme" });
    const bad = parseViewUrl(`?include=a/*&name=${"x".repeat(65)}&icon=x-nope`, ctx());
    expect(bad.selection).toMatchObject({ name: null, icon: null });
    expect(parseViewUrl("?include=a/*&icon=shield", ctx(null)).selection).toMatchObject({ icon: "shield" });
    expect(parseViewUrl("?include=a/*&icon=x-acme", ctx(null)).selection).toMatchObject({ icon: null });
    expect(parseViewUrl("?include=a/*&name=%E2%80%AEx", ctx()).selection).toMatchObject({ name: null });
  });
});

describe("empty marker", () => {
  it("?include=&name=Mine is an ad-hoc view with empty lists, not the default, and the writer reproduces it", () => {
    const r = parseViewUrl("?include=&name=Mine", ctx());
    expect(r.selection).toEqual({ kind: "adhoc", name: "Mine", icon: null, include: [], exclude: [] });
    expect(r.notice).toBeNull();
    expect(writeViewUrl("", r.selection, { defaultId: "fraud", saved: [] })).toBe("?include=&name=Mine");
  });

  it.each(["?include=&include=acme/*", "?include=&exclude=", "?include=a/*&include="])(
    "%s is rejected",
    (u) => {
      const r = parseViewUrl(u, ctx());
      expect(r.notice).toMatch(/^this link's view was not applied: (include|exclude) #\d+: empty pattern$/);
      expect(r.selection).toEqual({ kind: "published", id: "fraud" });
    },
  );
});

describe("rejection", () => {
  it("one invalid pattern at position 3 names the list, position and rule, never the text", () => {
    const r = parseViewUrl("?include=a/*&include=b/*&include=bad%20one&name=Mine", ctx());
    expect(r.notice).toBe("this link's view was not applied: include #3: character not allowed");
    expect(r.notice).not.toContain("bad");
    // No rules applied: falls through to the default.
    expect(r.selection).toEqual({ kind: "published", id: "fraud" });
  });

  it("a rejected link ignores the view it also names", () => {
    const r = parseViewUrl("?view=cards&include=bad%20one", ctx());
    expect(r.notice).toBe("this link's view was not applied: include #1: character not allowed");
    expect(r.selection).toEqual({ kind: "published", id: "fraud" });
  });

  it("checks includes before excludes", () => {
    expect(parseViewUrl("?exclude=%24&include=%24", ctx(null)).notice).toBe(
      "this link's view was not applied: include #1: character not allowed",
    );
    expect(parseViewUrl("?include=a/*&exclude=a/*&exclude=-x", ctx(null)).notice).toBe(
      "this link's view was not applied: exclude #2: starts with -",
    );
  });

  const many = (n: number, key = "include") =>
    Array.from({ length: n }, (_, i) => `${key}=a/${i}`).join("&");
  it("80 patterns per list are accepted, 81 rejected", () => {
    expect(parseViewUrl(`?${many(80)}`, ctx()).selection.kind).toBe("adhoc");
    expect(parseViewUrl(`?${many(80, "exclude")}`, ctx()).selection.kind).toBe("adhoc");
    expect(parseViewUrl(`?${many(81)}`, ctx()).notice).toBe(
      "this link's view was not applied: include: more than 80 patterns",
    );
    expect(parseViewUrl(`?${many(81, "exclude")}`, ctx()).notice).toBe(
      "this link's view was not applied: exclude: more than 80 patterns",
    );
  });

  it.each([
    ["space", "a%20b"],
    ["quote", "a%22b"],
    ["dollar", "a%24b"],
    ["percent", "a%25b"],
    ["bang", "a%21b"],
    ["caret", "a%5Eb"],
    ["backtick", "a%60b"],
    ["backslash", "a%5Cb"],
    ["plus read as space", "a+b"],
    ["non-ASCII", "caf%C3%A9"],
  ])("refuses %s", (_n, p) => {
    expect(parseViewUrl(`?include=${p}`, ctx()).notice).toBe(
      "this link's view was not applied: include #1: character not allowed",
    );
  });

  it("refuses a leading -", () => {
    expect(parseViewUrl("?exclude=-a", ctx()).notice).toBe(
      "this link's view was not applied: exclude #1: starts with -",
    );
  });
});

describe("parseViewUrl before the list is in", () => {
  it("a bare URL selects the default the page named; once the load failed it is All", () => {
    expect(parseViewUrl("", { list: null, saved: [], pending: true, defaultId: "fraud" }).selection).toEqual({
      kind: "published",
      id: "fraud",
    });
    expect(parseViewUrl("", { list: null, saved: [], pending: false, defaultId: "fraud" }).selection).toEqual(ALL);
  });
});

describe("writeViewUrl", () => {
  const w = (sel: ViewSelection, search = "", defaultId: string | null = "fraud", s: SavedView[] = []) =>
    writeViewUrl(search, sel, { defaultId, saved: s });

  it("published: view=<id>, the default included", () => {
    expect(w({ kind: "published", id: "fraud" })).toBe("?view=fraud");
    expect(w({ kind: "published", id: "acme" })).toBe("?view=acme");
    expect(w({ kind: "published", id: "acme" }, "", null)).toBe("?view=acme");
  });

  it("All: view=all with a default, nothing without", () => {
    expect(w(ALL)).toBe("?view=all");
    expect(w(ALL, "", null)).toBe("");
  });

  it("saved and ad-hoc write the rules, name and icon", () => {
    const s = saved({ icon: "shield" });
    expect(w({ kind: "saved", id: s.id }, "", "fraud", [s])).toBe(
      "?include=acme/*&include=beta/*&exclude=**/old&name=Mine&icon=shield",
    );
    expect(w({ kind: "adhoc", name: null, icon: null, include: ["a/*"], exclude: [] })).toBe("?include=a/*");
    expect(w({ kind: "saved", id: "s-ffffffff" })).toBe("");
  });

  it("uses the readable encoding of § 6.3", () => {
    const sel: ViewSelection = {
      kind: "adhoc",
      name: "Fraud",
      icon: null,
      include: ["acme/*", "acme/payments/cards/fraud/**"],
      exclude: [],
    };
    expect(w(sel)).toBe("?include=acme/*&include=acme/payments/cards/fraud/**&name=Fraud");
    const odd: ViewSelection = {
      kind: "adhoc",
      name: "Fraud & Co +1 (é)",
      icon: null,
      include: ["a/[ab]/{x,y}?:,"],
      exclude: ["a b+c"],
    };
    expect(w(odd)).toBe(
      "?include=a/%5Bab%5D/%7Bx,y%7D?:,&exclude=a%20b%2Bc&name=Fraud%20%26%20Co%20%2B1%20%28%C3%A9%29",
    );
  });

  it("keeps other keys unchanged and in place, replacing the old view keys", () => {
    const search = "?q=pay%20ments&view=acme&kind=skill&include=old&kw=a&exclude=b&harness=claude&name=N&icon=box";
    expect(w({ kind: "published", id: "payments" }, search)).toBe(
      "?q=pay%20ments&kind=skill&kw=a&harness=claude&view=payments",
    );
    expect(w({ kind: "published", id: "fraud" }, search)).toBe(
      "?q=pay%20ments&kind=skill&kw=a&harness=claude&view=fraud",
    );
    expect(w({ kind: "published", id: "fraud" }, "?view=acme")).toBe("?view=fraud");
  });

  it("round-trips every selection state", () => {
    const s = saved();
    const states: ViewSelection[] = [
      ALL,
      { kind: "published", id: "fraud" },
      { kind: "published", id: "acme" },
      { kind: "saved", id: s.id },
      { kind: "adhoc", name: "Fraud & {x}", icon: "x-acme", include: ["a/[0-9]*", "b/{c,d}"], exclude: ["**/x?"] },
      { kind: "adhoc", name: "Mine", icon: null, include: [], exclude: [] },
      { kind: "adhoc", name: null, icon: null, include: [], exclude: ["a/*"] },
    ];
    for (const defaultId of ["fraud", null]) {
      const l = defaultId ? list : noDefault;
      for (const sel of states) {
        const q = writeViewUrl("?q=x", sel, { defaultId, saved: [s] });
        const back = parseViewUrl(q, { list: l, saved: [s] });
        expect(back.selection, q).toEqual(defaultId === null && sel.kind === "all" ? ALL : sel);
        expect(back.notice).toBeNull();
      }
    }
  });
});

describe("selection helpers", () => {
  it("selectionRules: published uses effective, saved and ad-hoc their lists, All null", () => {
    expect(selectionRules({ kind: "published", id: "payments" }, list, [])).toEqual(list.views[1]?.effective);
    expect(selectionRules({ kind: "saved", id: "s-0a1b2c3d" }, list, [saved()])).toEqual({
      include: ["acme/*", "beta/*"],
      exclude: ["**/old"],
    });
    expect(selectionRules({ kind: "adhoc", name: null, icon: null, include: ["a"], exclude: [] }, null, [])).toEqual({
      include: ["a"],
      exclude: [],
    });
    expect(selectionRules(ALL, list, [])).toBeNull();
  });

  it("words the zero-hit hint", () => {
    expect(zeroHitHint(12)).toBe("12 matches in All");
  });
});
