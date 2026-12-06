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
    expect(chains.get("acme")).toEqual({ depth: 1, effective: { include: ["acme/*"], exclude: legacy } });
    expect(chains.get("payments")).toEqual({ depth: 2, effective: { include: ["acme/*", "acme/payments/*"], exclude: legacy } });
    expect(chains.get("cards")).toEqual({
      depth: 3,
      effective: { include: ["acme/*", "acme/payments/*", "acme/payments/cards/*"], exclude: legacy },
    });
    expect(chains.get("fraud")).toEqual({
      depth: 4,
      effective: {
        include: ["acme/*", "acme/payments/*", "acme/payments/cards/*", "acme/payments/cards/fraud/**"],
        exclude: legacy,
      },
    });
  });

  it("drops exact duplicates, keeping the first, root first", () => {
    const chains = effectiveRules([
      view("c", "b", ["x", "a", "x"], ["e"]),
      view("a", null, ["a", "b"], ["e", "f"]),
      view("b", "a", ["b", "x"]),
    ]);
    expect(chains.get("c")).toEqual({ depth: 3, effective: { include: ["a", "b", "x"], exclude: ["e", "f"] } });
  });

  it("gives a parent that follows its child the same answer", () => {
    expect(effectiveRules([view("child", "root", ["c"]), view("root", null, ["r"])]).get("child")?.effective.include).toEqual(["r", "c"]);
  });

  it("depth is 1 for a root", () => {
    expect(effectiveRules([view("r", null)]).get("r")?.depth).toBe(1);
  });
});
