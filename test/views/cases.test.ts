// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// C-104: the vendored grim browse-filter case file, run through the view matcher.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileFilter, matches, splitRef, validateViewPattern } from "../../src/views/glob.js";

interface Row {
  registry: string;
  repository: string;
  visible: boolean;
}
interface FilterCase {
  id: string;
  view_grammar: boolean;
  include: string[];
  exclude: string[];
  rows: Row[];
}
interface Cases {
  schema: number;
  filters: FilterCase[];
  invalid: { id: string; pattern: string }[];
  refs: { id: string; ref: string; registry: string | null; repository: string | null }[];
}

const path = fileURLToPath(new URL("../conformance/browse-filter-cases.json", import.meta.url));
const cases = JSON.parse(readFileSync(path, "utf8")) as Cases;
const viewCases = cases.filters.filter((c) => c.view_grammar);
const outsideCases = cases.filters.filter((c) => !c.view_grammar);

describe("browse-filter case file", () => {
  it("is non-empty in every list", () => {
    expect(cases.schema).toBe(1);
    expect(viewCases.length).toBeGreaterThan(0);
    expect(outsideCases.length).toBeGreaterThan(0);
    expect(cases.invalid.length).toBeGreaterThan(0);
    expect(cases.refs.length).toBeGreaterThan(0);
  });

  it.runIf(process.env.GRIM_CHECKOUT)("is byte-identical to the grim checkout's copy", () => {
    const upstream = readFileSync(`${process.env.GRIM_CHECKOUT}/test/data/browse-filter-cases.json`);
    expect(readFileSync(path).equals(upstream)).toBe(true);
  });
  it.skipIf(process.env.GRIM_CHECKOUT)("byte identity needs GRIM_CHECKOUT, which is unset", () => {});

  describe.each(viewCases.map((c) => [c.id, c] as const))("view case %s", (_id, c) => {
    it("every pattern is a valid view pattern", () => {
      for (const p of [...c.include, ...c.exclude]) expect(validateViewPattern(p), `${c.id}: ${p}`).toBeNull();
    });
    it("every row gets grim's verdict", () => {
      const filter = compileFilter(c.include, c.exclude);
      for (const r of c.rows) {
        expect(matches(filter, r.registry, r.repository), `${c.id}: ${r.registry} | ${r.repository}`).toBe(r.visible);
      }
    });
  });

  describe.each(outsideCases.map((c) => [c.id, c] as const))("outside-subset case %s", (_id, c) => {
    it("refuses every pattern of a case outside the subset", () => {
      for (const p of [...c.include, ...c.exclude]) expect(validateViewPattern(p), `${c.id}: ${p}`).not.toBeNull();
    });
  });

  it.each(cases.invalid.map((c) => [c.id, c.pattern] as const))("invalid %s is refused", (id, pattern) => {
    expect(validateViewPattern(pattern), id).not.toBeNull();
  });

  it.each(cases.refs.map((c) => [c.id, c] as const))("ref %s", (_id, c) => {
    const want = c.registry === null || c.repository === null ? null : { registry: c.registry, repository: c.repository };
    expect(splitRef(c.ref)).toEqual(want);
  });
});
