// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { effectiveRules } from "../../src/views/effective.js";
import { readViewsFile } from "../../src/views/file.js";
import type { ViewDecl } from "../../src/views/types.js";

const view = (id: string, parent: string | null, include: string[] = [], exclude: string[] = []): ViewDecl => ({
  id,
  parent,
  name: id,
  description: null,
  icon: null,
  collapsed: false,
  include,
  exclude,
});

describe("effectiveRules", () => {
  it("is the design § 5.3 table for the layered fixture", () => {
    const dir = fileURLToPath(new URL("./fixtures/layered", import.meta.url));
    const file = readViewsFile(dir, { registryAlias: null }).file!;
    const chains = effectiveRules(file.views);
    const legacy = ["**/legacy-*"];
    expect(chains.get("acme")).toEqual({
      depth: 1,
      effective: { include: ["acme/*", "acme/payments/*", "acme/payments/cards/*", "acme/payments/cards/fraud/**"], exclude: legacy },
    });
    expect(chains.get("payments")).toEqual({
      depth: 2,
      effective: { include: ["acme/payments/*", "acme/payments/cards/*", "acme/payments/cards/fraud/**"], exclude: legacy },
    });
    expect(chains.get("cards")).toEqual({
      depth: 3,
      effective: { include: ["acme/payments/cards/*", "acme/payments/cards/fraud/**"], exclude: legacy },
    });
    expect(chains.get("fraud")).toEqual({
      depth: 4,
      effective: { include: ["acme/payments/cards/fraud/**"], exclude: legacy },
    });
  });

  it("drops exact duplicates, keeping the first; excludes still run root first", () => {
    const chains = effectiveRules([
      view("a", null, ["a", "b", "x"], ["e", "f"]),
      view("b", "a", ["b", "x", "a"], ["e", "g"]),
      view("c", "b", ["x", "a"], ["h"]),
    ]);
    expect(chains.get("a")).toEqual({ depth: 1, effective: { include: ["a", "b", "x"], exclude: ["e", "f"] } });
    expect(chains.get("b")).toEqual({ depth: 2, effective: { include: ["b", "x", "a"], exclude: ["e", "f", "g"] } });
    expect(chains.get("c")).toEqual({ depth: 3, effective: { include: ["x", "a"], exclude: ["e", "f", "g", "h"] } });
  });

  it("walks descendants depth first, children in file order", () => {
    const chains = effectiveRules([
      view("r", null, ["r"]),
      view("a", "r", ["a"]),
      view("b", "r", ["b"]),
      view("a1", "a", ["a1"]),
    ]);
    expect(chains.get("r")?.effective.include).toEqual(["r", "a", "a1", "b"]);
  });

  it("gives a parent that follows its child the same answer", () => {
    const chains = effectiveRules([view("child", "root", ["c"]), view("root", null, ["r"])]);
    expect(chains.get("root")?.effective.include).toEqual(["r", "c"]);
    expect(chains.get("child")?.effective.include).toEqual(["c"]);
  });

  it("a parent without its own include is the union of its descendants'", () => {
    const chains = effectiveRules([view("g", null), view("a", "g", ["a"]), view("b", "g", ["b"])]);
    expect(chains.get("g")?.effective.include).toEqual(["a", "b"]);
  });

  it("depth is 1 for a root", () => {
    expect(effectiveRules([view("r", null)]).get("r")?.depth).toBe(1);
  });
});
