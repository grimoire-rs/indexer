// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { describe, expect, it } from "vitest";

import {
  buildTree,
  markPattern,
  marksFromRules,
  nodeStatus,
  rulesFromMarks,
  shownCounts,
  statusMap,
} from "../../src/renderer/astro/lib/viewtree.js";

const REPOS = ["acme/payments/api", "acme/payments/web", "acme/legacy-tool", "zed/lib"];

describe("buildTree", () => {
  it("splits at / with sorted children, depths and row counts", () => {
    const tree = buildTree(REPOS);
    expect(tree.map((n) => n.name)).toEqual(["acme", "zed"]);
    const acme = tree[0]!;
    expect(acme).toMatchObject({ path: "acme", depth: 1, rows: 3 });
    expect(acme.children.map((n) => n.path)).toEqual(["acme/legacy-tool", "acme/payments"]);
    expect(acme.children[1]).toMatchObject({ depth: 2, rows: 2 });
    expect(acme.children[1]!.children.map((n) => n.depth)).toEqual([3, 3]);
  });
});

describe("markPattern", () => {
  it("writes bare for include, p/* when folder-only, bare for exclude", () => {
    expect(markPattern("a/b", "include", false)).toBe("a/b");
    expect(markPattern("a/b", "include", true)).toBe("a/b/*");
    expect(markPattern("a/b", "exclude", true)).toBe("a/b");
  });
});

describe("marksFromRules", () => {
  const nodes = buildTree(REPOS);
  it("links a rule a mark would write, leaves the rest as pills", () => {
    const { marks, pills } = marksFromRules(
      { include: ["acme/payments", "acme/payments/*"], exclude: ["**/legacy-*", "zed"] },
      nodes,
    );
    expect(marks.get("acme/payments")).toEqual({ mark: "include", folderOnly: false });
    expect(marks.get("zed")).toEqual({ mark: "exclude", folderOnly: false });
    expect(marks.size).toBe(2);
    expect(pills).toEqual([
      { list: "include", pattern: "acme/payments", node: "acme/payments" },
      { list: "include", pattern: "acme/payments/*", node: null },
      { list: "exclude", pattern: "**/legacy-*", node: null },
      { list: "exclude", pattern: "zed", node: "zed" },
    ]);
  });
  it("reads p/* as include and folder-only", () => {
    const { marks, pills } = marksFromRules({ include: ["acme/payments/*"], exclude: [] }, nodes);
    expect(marks.get("acme/payments")).toEqual({ mark: "include", folderOnly: true });
    expect(pills[0]!.node).toBe("acme/payments");
  });
  it("leaves a rule for an unknown node as a pill", () => {
    expect(marksFromRules({ include: ["nope"], exclude: [] }, nodes).pills[0]!.node).toBeNull();
  });
});

describe("rulesFromMarks", () => {
  it("keeps existing order, appends new marks in tree order, drops removed, keeps unlinked pills", () => {
    const previous = { include: ["zed", "gone"], exclude: ["**/legacy-*"] };
    const marks = new Map([
      ["zed", { mark: "include" as const, folderOnly: false }],
      ["acme/payments", { mark: "include" as const, folderOnly: true }],
      ["acme", { mark: "include" as const, folderOnly: false }],
      ["acme/legacy-tool", { mark: "exclude" as const, folderOnly: false }],
    ]);
    const pills = [{ list: "exclude" as const, pattern: "**/legacy-*", node: null }];
    expect(rulesFromMarks(previous, marks, pills)).toEqual({
      include: ["zed", "acme", "acme/payments/*"],
      exclude: ["**/legacy-*", "acme/legacy-tool"],
    });
  });
});

describe("nodeStatus", () => {
  const under = ["acme/payments/api", "acme/payments/web"];
  const node = { path: "acme/payments" };
  it("excluded when every row is hidden", () => {
    expect(nodeStatus({ include: [], exclude: ["acme"] }, node, under)).toBe("excluded");
  });
  it("unreached when an include list admits nothing below", () => {
    expect(nodeStatus({ include: ["zed"], exclude: [] }, node, under)).toBe("unreached");
  });
  it("partial when some rows are hidden", () => {
    expect(nodeStatus({ include: [], exclude: ["acme/payments/web"] }, node, under)).toBe("partial");
  });
  it("shown otherwise", () => {
    expect(nodeStatus({ include: ["acme"], exclude: [] }, node, under)).toBe("shown");
    expect(nodeStatus({ include: [], exclude: [] }, node, under)).toBe("shown");
  });
  it("statusMap agrees with nodeStatus for every node", () => {
    const rules = { include: ["acme"], exclude: ["acme/legacy-*", "acme/payments/web"] };
    const map = statusMap(rules, REPOS);
    expect(map.get("acme")).toBe("partial");
    expect(map.get("acme/payments")).toBe("partial");
    expect(map.get("acme/payments/web")).toBe("excluded");
    expect(map.get("zed")).toBe("unreached");
  });
});

describe("shownCounts", () => {
  it("counts the rows each node shows under the rules, and the whole tree's", () => {
    const { nodes, shown } = shownCounts({ include: ["acme"], exclude: ["acme/legacy-tool"] }, REPOS);
    expect(shown).toBe(2);
    expect(nodes.get("acme")).toEqual({ rows: 3, shown: 2 });
    expect(nodes.get("acme/legacy-tool")).toEqual({ rows: 1, shown: 0 });
    expect(nodes.get("zed")).toEqual({ rows: 1, shown: 0 });
  });
});
