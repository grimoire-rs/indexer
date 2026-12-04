// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The view glob matcher: grim's browse-filter rule over the view pattern
// subset (ADR D4, D10). Shared by the build and the site bundle, so it imports
// nothing from `node:`. Each pattern compiles once to a Thompson automaton and
// matching simulates its live states, so a match costs pattern length times
// path length with no backtracking; no pattern text ever reaches an engine.
import type { CompiledPattern, PatternRule, ViewFilter } from "./types.js";

const MAX_LENGTH = 200;
const MAX_BRACES = 4;
const ALLOWED = /^[A-Za-z0-9._\-/:*?[\]{},]*$/;
/** grim's `GLOB_METACHARACTERS`: a pattern with none of them also matches everything below it. */
const WILDCARD = /[*?[\]{}\\]/;

type Node =
  | { k: "lit"; c: string }
  | { k: "cls"; ranges: [string, string][] }
  | { k: "ns" } // any character but "/"
  | { k: "any" }
  | { k: "star"; n: Node }
  | { k: "alt"; alts: Node[][] };

const lit = (c: string): Node => ({ k: "lit", c });
const anyStar: Node = { k: "star", n: { k: "any" } };

class Refused extends Error {}

/** Parses the view grammar into nodes; throws `Refused` for anything grim would not compile or the subset leaves out. */
function parse(p: string): Node[] {
  if (p.includes("**/**")) throw new Refused();
  let i = 0;

  const cls = (): Node => {
    i++; // [
    const ranges: [string, string][] = [];
    let first = true;
    for (;;) {
      const c = p[i];
      if (c === undefined) throw new Refused();
      if (c === "]" && !first) {
        i++;
        return { k: "cls", ranges };
      }
      if (c === "/") throw new Refused();
      first = false;
      const dash = p[i + 1] === "-";
      const hi = p[i + 2];
      if (dash && hi !== undefined && hi !== "]") {
        if (c === "-" || hi === "-" || hi === "/" || c > hi) throw new Refused();
        ranges.push([c, hi]);
        i += 3;
      } else {
        // a lone "-" is a literal only first or last, i.e. before "]" or at the start
        if (c === "-" && ranges.length > 0 && p[i + 1] !== "]") throw new Refused();
        ranges.push([c, c]);
        i++;
      }
    }
  };

  const seq = (depth: number): Node[] => {
    const out: Node[] = [];
    for (;;) {
      const c = p[i];
      if (c === undefined || c === "}" || c === ",") {
        if (c === "}" && depth === 0) throw new Refused();
        if (c === "," && depth === 0) {
          out.push(lit(","));
          i++;
          continue;
        }
        return out;
      }
      if (c === "*") {
        let n = 0;
        while (p[i + n] === "*") n++;
        if (n === 1) {
          out.push({ k: "star", n: { k: "ns" } });
          i++;
          continue;
        }
        const prev = p[i - 1];
        const next = p[i + n];
        // `**` is a recursive segment only whole, outside braces, written exactly `**`
        if (n !== 2 || depth > 0 || (i > 0 && prev !== "/") || (next !== undefined && next !== "/")) throw new Refused();
        i += 2;
        if (i === 2 && next === undefined) out.push(anyStar);
        else if (i === 2) {
          i++; // leading "**/": zero or more directories
          // grim reads a bare `**/` as matching every name; refused rather than matched differently
          if (i === p.length) throw new Refused();
          out.push({ k: "alt", alts: [[{ k: "alt", alts: [[lit("/")], []] }], [anyStar, lit("/")]] });
        } else if (next === undefined) {
          out.pop(); // "/**": the slash is part of the token
          out.push(lit("/"), anyStar);
        } else {
          i++;
          out.pop();
          out.push({ k: "alt", alts: [[lit("/")], [lit("/"), anyStar, lit("/")]] });
        }
        continue;
      }
      if (c === "?") out.push({ k: "ns" });
      else if (c === "[") {
        out.push(cls());
        continue;
      } else if (c === "{") {
        i++;
        const alts: Node[][] = [];
        for (;;) {
          alts.push(seq(depth + 1));
          const d = p[i];
          i++;
          if (d === "}") break;
          if (d !== ",") throw new Refused();
        }
        out.push({ k: "alt", alts });
        continue;
      } else if (c === "]") out.push(lit("]"));
      else out.push(lit(c));
      i++;
    }
  };

  const nodes = seq(0);
  if (i < p.length) throw new Refused();
  return nodes;
}

/** Brace depth, skipping class bodies as grim's own limit walk does. */
function braceDepth(p: string): number {
  let depth = 0;
  let deepest = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "[") {
      if (p[i + 1] === "]") i++;
      while (i + 1 < p.length && p[i + 1] !== "]") i++;
      i++;
    } else if (c === "{") deepest = Math.max(deepest, ++depth);
    else if (c === "}") depth = Math.max(0, depth - 1);
  }
  return deepest;
}

/** `null` for a valid view pattern, else the first rule it breaks. */
export function validateViewPattern(pattern: string): PatternRule | null {
  if (pattern.length === 0) return "empty pattern";
  if (pattern.length > MAX_LENGTH) return "longer than 200 characters";
  if (!ALLOWED.test(pattern)) return "character not allowed";
  if (pattern.startsWith("-")) return "starts with -";
  if (braceDepth(pattern) > MAX_BRACES) return "braces nested deeper than 4";
  try {
    parse(pattern);
  } catch (e) {
    if (e instanceof Refused) return "does not compile";
    throw e;
  }
  return null;
}

// Automaton states: 0 char, 1 class, 2 not-slash, 3 any, 4 split, 5 match.
interface State {
  t: 0 | 1 | 2 | 3 | 4 | 5;
  c?: string;
  r?: [string, string][];
  out: number;
  out2: number;
}
interface Program {
  states: State[];
  start: number;
  /** Literal text every match starts and ends with: a cheap reject before the automaton runs. */
  prefix: string;
  suffix: string;
}

function build(nodes: Node[]): Program {
  const states: State[] = [];
  const add = (s: State): number => states.push(s) - 1;
  const seq = (ns: Node[], next: number): number => ns.reduceRight((n, node) => one(node, n), next);
  const one = (node: Node, next: number): number => {
    switch (node.k) {
      case "lit":
        return add({ t: 0, c: node.c, out: next, out2: -1 });
      case "cls":
        return add({ t: 1, r: node.ranges, out: next, out2: -1 });
      case "ns":
        return add({ t: 2, out: next, out2: -1 });
      case "any":
        return add({ t: 3, out: next, out2: -1 });
      case "star": {
        const split = add({ t: 4, out: -1, out2: next });
        states[split]!.out = one(node.n, split);
        return split;
      }
      case "alt":
        return node.alts.map((a) => seq(a, next)).reduceRight((rest, entry) => add({ t: 4, out: entry, out2: rest }));
    }
  };
  const match = add({ t: 5, out: -1, out2: -1 });
  const literal = (ns: Node[]): string => {
    let out = "";
    for (const n of ns) {
      if (n.k !== "lit") break;
      out += n.c;
    }
    return out;
  };
  const prefix = literal(nodes);
  // Disjoint from the prefix only when some node is not literal; otherwise the prefix alone decides.
  const suffix = prefix.length === nodes.length ? "" : [...literal([...nodes].reverse())].reverse().join("");
  return { states, start: seq(nodes, match), prefix, suffix };
}

function compile(pattern: string): CompiledPattern {
  if (validateViewPattern(pattern) !== null) throw new Error(`not a view pattern: ${pattern}`);
  const nodes = parse(pattern);
  // grim's auto-expansion: `p{,/**}`
  if (!WILDCARD.test(pattern)) nodes.push({ k: "alt", alts: [[], [lit("/"), anyStar]] });
  return { source: pattern, program: build(nodes) };
}

/** Compiles both lists once. Every pattern must already pass `validateViewPattern`. */
export function compileFilter(include: readonly string[], exclude: readonly string[]): ViewFilter {
  return { include: include.map(compile), exclude: exclude.map(compile) };
}

function accepts({ states, start, prefix, suffix }: Program, text: string): boolean {
  if (text.length < prefix.length + suffix.length || !text.startsWith(prefix) || !text.endsWith(suffix)) return false;
  const mark = new Int32Array(states.length).fill(-1);
  const stack: number[] = [];
  const close = (into: number[], from: number, gen: number): void => {
    stack.push(from);
    while (stack.length > 0) {
      const s = stack.pop()!;
      if (mark[s] === gen) continue;
      mark[s] = gen;
      const st = states[s]!;
      if (st.t === 4) stack.push(st.out, st.out2);
      else into.push(s);
    }
  };
  let live: number[] = [];
  close(live, start, 0);
  for (let pos = 0; pos < text.length && live.length > 0; pos++) {
    const ch = text[pos]!;
    const next: number[] = [];
    for (const s of live) {
      const st = states[s]!;
      const hit =
        st.t === 0 ? st.c === ch : st.t === 1 ? st.r!.some(([lo, hi]) => ch >= lo && ch <= hi) : st.t === 2 ? ch !== "/" : st.t === 3;
      if (hit) close(next, st.out, pos + 1);
    }
    live = next;
  }
  return live.some((s) => states[s]!.t === 5);
}

const hits = (patterns: readonly CompiledPattern[], candidates: readonly string[]): boolean =>
  patterns.some((p) => candidates.some((c) => accepts(p.program as Program, c)));

/** grim's rule: shown iff include is empty or some include hits a candidate, and no exclude hits one. */
export function matches(filter: ViewFilter, registry: string, repository: string): boolean {
  const candidates = registry === "" ? [repository] : [repository, `${registry}/${repository}`];
  return (filter.include.length === 0 || hits(filter.include, candidates)) && !hits(filter.exclude, candidates);
}

/** Splits an OCI ref at its first `/`; `null` when either side is empty. */
export function splitRef(ref: string): { registry: string; repository: string } | null {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) return null;
  return { registry: ref.slice(0, slash), repository: ref.slice(slash + 1) };
}
