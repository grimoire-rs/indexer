// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The view editor's folder tree: nodes from repository paths, marks that write
// one pattern each, and the status a node takes under a view's rules (design
// § 5.9). Pure and browser-safe; imports only the shared matcher.
import { compileFilter, matches, validateViewPattern } from "../../../views/glob.js";
import type { ViewFilter, ViewRules } from "../../../views/types.js";

export interface TreeNode {
  /** The repository path prefix, `acme/payments`. */
  path: string;
  name: string;
  /** A top-level folder has depth 1. */
  depth: number;
  children: TreeNode[];
  /** Repositories at or below this node. */
  rows: number;
}

export type Mark = "include" | "exclude";
export type MarkState = { mark: Mark; folderOnly: boolean };
export type Pill = { list: Mark; pattern: string; node: string | null };
export type NodeStatus = "shown" | "excluded" | "unreached" | "partial";

/** The registry host is not a level: a bare pattern matches on every host. */
export function buildTree(repositories: readonly string[]): TreeNode[] {
  const byPath = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  for (const repo of repositories) {
    const parts = repo.split("/");
    let parent: TreeNode | null = null;
    for (let i = 0; i < parts.length; i++) {
      const path = parts.slice(0, i + 1).join("/");
      let node = byPath.get(path);
      if (!node) {
        node = { path, name: parts[i]!, depth: i + 1, children: [], rows: 0 };
        byPath.set(path, node);
        (parent ? parent.children : roots).push(node);
      }
      node.rows++;
      parent = node;
    }
  }
  const sort = (nodes: TreeNode[]): void => {
    nodes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const n of nodes) sort(n.children);
  };
  sort(roots);
  return roots;
}

/** Depth-first, in display order. */
export function flatten(nodes: readonly TreeNode[]): TreeNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children)]);
}

/** The pattern a mark writes: the node and everything below, or (include only) one level. */
export function markPattern(path: string, mark: Mark, folderOnly: boolean): string {
  return mark === "include" && folderOnly ? `${path}/*` : path;
}

/** The node a pattern is the mark of, and the mark; `null` for a rule no mark writes. */
function linkOf(pattern: string, list: Mark, known: ReadonlySet<string>): { node: string; state: MarkState } | null {
  if (known.has(pattern)) return { node: pattern, state: { mark: list, folderOnly: false } };
  if (list === "include" && pattern.endsWith("/*")) {
    const node = pattern.slice(0, -2);
    if (known.has(node)) return { node, state: { mark: "include", folderOnly: true } };
  }
  return null;
}

/** Every rule is a pill; one a mark on an existing node writes also sets that mark (first rule wins a node). */
export function marksFromRules(
  rules: ViewRules,
  nodes: readonly TreeNode[],
): { marks: Map<string, MarkState>; pills: Pill[] } {
  const known = new Set(flatten(nodes).map((n) => n.path));
  const marks = new Map<string, MarkState>();
  const pills: Pill[] = [];
  for (const list of ["include", "exclude"] as const) {
    for (const pattern of rules[list]) {
      const link = linkOf(pattern, list, known);
      if (link && !marks.has(link.node)) {
        marks.set(link.node, link.state);
        pills.push({ list, pattern, node: link.node });
      } else pills.push({ list, pattern, node: null });
    }
  }
  return { marks, pills };
}

/** Segment-wise, which is depth-first tree order. */
const treeOrder = (a: string, b: string): number => {
  const x = a.split("/");
  const y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
  }
  return x.length - y.length;
};

/** The lists the marks and unlinked pills describe: existing order kept, new marks appended in tree order. */
export function rulesFromMarks(
  previous: ViewRules,
  marks: ReadonlyMap<string, MarkState>,
  pills: readonly Pill[],
): ViewRules {
  const out: ViewRules = { include: [], exclude: [] };
  for (const list of ["include", "exclude"] as const) {
    const wanted = [...marks]
      .filter(([, s]) => s.mark === list)
      .sort(([a], [b]) => treeOrder(a, b))
      .map(([path, s]) => markPattern(path, s.mark, s.folderOnly));
    for (const p of pills) if (p.node === null && p.list === list) wanted.push(p.pattern);
    const keep = new Set(wanted);
    const kept = previous[list].filter((p) => keep.has(p));
    out[list] = [...new Set([...kept, ...wanted])];
  }
  return out;
}

type Flags = { admitted: boolean; hidden: boolean };

/** Per-row verdicts of one rules change; compiles once. Patterns the grammar refuses are skipped. */
function flagger(source: ViewFilter | ViewRules): { includes: boolean; flag: (repo: string) => Flags } {
  const isRules = [...source.include, ...source.exclude].some((p) => typeof p === "string");
  let inc: ViewFilter;
  let exc: ViewFilter;
  let includes: boolean;
  if (isRules) {
    const r = source as ViewRules;
    const ok = (l: string[]) => l.filter((p) => validateViewPattern(p) === null);
    const i = ok(r.include);
    includes = i.length > 0;
    inc = compileFilter(i, []);
    exc = compileFilter([], ok(r.exclude));
  } else {
    const f = source as ViewFilter;
    includes = f.include.length > 0;
    inc = { include: f.include, exclude: [] };
    exc = { include: [], exclude: f.exclude };
  }
  return { includes, flag: (repo) => ({ admitted: matches(inc, "", repo), hidden: !matches(exc, "", repo) }) };
}

function verdict(includes: boolean, rows: number, admitted: number, hidden: number, shown: number): NodeStatus {
  if (rows > 0 && hidden === rows) return "excluded";
  if (includes && admitted === 0) return "unreached";
  return shown === rows ? "shown" : "partial";
}

/** One node's status from the repositories at or below it. */
export function nodeStatus(
  source: ViewFilter | ViewRules,
  _node: Pick<TreeNode, "path">,
  repositoriesUnder: readonly string[],
): NodeStatus {
  const { includes, flag } = flagger(source);
  let admitted = 0;
  let hidden = 0;
  let shown = 0;
  for (const repo of repositoriesUnder) {
    const f = flag(repo);
    if (f.admitted) admitted++;
    if (f.hidden) hidden++;
    if (f.admitted && !f.hidden) shown++;
  }
  return verdict(includes, repositoriesUnder.length, admitted, hidden, shown);
}

/** Every node's status in one pass over the rows: each row is matched once, not once per ancestor. */
export function statusMap(source: ViewFilter | ViewRules, repositories: readonly string[]): Map<string, NodeStatus> {
  const { includes, flag } = flagger(source);
  const sums = new Map<string, number[]>();
  for (const repo of repositories) {
    const f = flag(repo);
    const parts = repo.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      let s = sums.get(path);
      if (!s) sums.set(path, (s = [0, 0, 0, 0]));
      s[0]!++;
      if (f.admitted) s[1]!++;
      if (f.hidden) s[2]!++;
      if (f.admitted && !f.hidden) s[3]!++;
    }
  }
  return new Map([...sums].map(([p, [r, a, h, s]]) => [p, verdict(includes, r!, a!, h!, s!)]));
}

/** Per node, the repositories at or below it and how many the rules show; `shown` is the whole tree's. */
export function shownCounts(
  source: ViewFilter | ViewRules,
  repositories: readonly string[],
): { nodes: Map<string, { rows: number; shown: number }>; shown: number } {
  const { flag } = flagger(source);
  const nodes = new Map<string, { rows: number; shown: number }>();
  let shown = 0;
  for (const repo of repositories) {
    const f = flag(repo);
    const on = f.admitted && !f.hidden;
    if (on) shown++;
    const parts = repo.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      const n = nodes.get(path) ?? { rows: 0, shown: 0 };
      n.rows++;
      if (on) n.shown++;
      nodes.set(path, n);
    }
  }
  return { nodes, shown };
}
