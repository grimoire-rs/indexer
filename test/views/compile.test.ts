// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import * as glob from "../../src/views/glob.js";
import { compileViews } from "../../src/views/compile.js";
import { loadViews } from "../../src/views/file.js";
import type { ViewDecl, ViewRow, ViewsFile } from "../../src/views/types.js";

vi.mock("../../src/views/glob.js", async (orig) => {
  const real = await orig<typeof import("../../src/views/glob.js")>();
  return { ...real, compileFilter: vi.fn(real.compileFilter) };
});

const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const json = <T>(name: string): T => JSON.parse(readFileSync(fixture(name), "utf8")) as T;

const layered = (): ViewsFile => loadViews(fixture("layered"), { registryAlias: null }).file!;
const rowsOf = (...repos: string[]): ViewRow[] => repos.map((r) => ({ ref: `ghcr.io/${r}` }));
const decl = (id: string, over: Partial<ViewDecl> = {}): ViewDecl => ({
  id,
  parent: null,
  name: id,
  description: null,
  icon: null,
  collapsed: false,
  include: [],
  exclude: [],
  ...over,
});
const file = (views: ViewDecl[]): ViewsFile => ({ schema: 1, default: null, icons: {}, views });

describe("compileViews", () => {
  it("produces the golden list for the layered fixture", () => {
    const out = compileViews(layered(), json<ViewRow[]>("layered.rows.json"));
    expect(out.list).toEqual(json("layered.list.json"));
    // `cards` admits two rows and no exclude erased one of its own, so no warning.
    expect(out.warnings).toEqual([]);
    expect(out.icons).toHaveLength(1);
    expect(out.icons[0]!.path).toBe(out.list.icons["x-acme"]!.path);
  });

  it("counts rows by effective filter, deprecated rows included", () => {
    const { list } = compileViews(layered(), json<ViewRow[]>("layered.rows.json"));
    expect(Object.fromEntries(list.views.map((v) => [v.id, v.count]))).toEqual({ acme: 4, payments: 3, cards: 2, fraud: 2 });
  });

  it("warns for a view that matches no package", () => {
    const out = compileViews(file([decl("a", { include: ["nope/*"] })]), rowsOf("acme/x"));
    expect(out.warnings).toEqual(['view "a" matches no package']);
    expect(out.list.views[0]!.count).toBe(0);
  });

  it("warns when inherited excludes leave a child's own includes nothing (design § 13)", () => {
    const f = file([
      decl("acme", { include: ["acme/**"], exclude: ["**/legacy-*"] }),
      decl("legacy", { parent: "acme", include: ["acme/team/legacy-*"] }),
      decl("inner", { parent: "legacy", include: ["acme/other"] }),
    ]);
    const out = compileViews(f, rowsOf("acme/other", "acme/team/legacy-x"));
    expect(out.list.views[0]!.count).toBe(1);
    expect(out.list.views[1]!.count).toBe(1);
    expect(out.warnings).toEqual(['view "legacy": its own include patterns admit no package once inherited excludes apply']);
  });

  it("does not warn when an own include admits a row", () => {
    const f = file([decl("a", { include: ["acme/*"] }), decl("b", { parent: "a", include: ["acme/x"] })]);
    expect(compileViews(f, rowsOf("acme/x")).warnings).toEqual([]);
  });

  it("compiles each view's filter once, not per row", () => {
    const spy = vi.mocked(glob.compileFilter);
    spy.mockClear();
    const out = compileViews(layered(), Array.from({ length: 50 }, (_, i) => ({ ref: `ghcr.io/acme/p${i}` })));
    expect(out.list.views).toHaveLength(4);
    expect(spy).toHaveBeenCalledTimes(4);
  });
});
