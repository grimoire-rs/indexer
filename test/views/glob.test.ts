// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// C-102, C-103: the view pattern grammar and grim's matching rule.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileFilter, matches, splitRef, validateViewPattern } from "../../src/views/glob.js";

describe("validateViewPattern", () => {
  it.each([
    ["", "empty pattern"],
    ["a".repeat(201), "longer than 200 characters"],
    ["acme payments", "character not allowed"],
    ["-acme", "starts with -"],
    ["{a,{b,{c,{d,{e,f}}}}}", "braces nested deeper than 4"],
    ["acme/[]x", "does not compile"],
  ] as const)("%j gives %s", (pattern, rule) => {
    expect(validateViewPattern(pattern)).toBe(rule);
  });

  it("checks rules in order", () => {
    expect(validateViewPattern("-a[")).toBe("starts with -");
    expect(validateViewPattern(`${"a ".repeat(100)}a`)).toBe("longer than 200 characters");
    expect(validateViewPattern("- {{{{{a}}}}}")).toBe("character not allowed");
    expect(validateViewPattern("{{{{{a[")).toBe("braces nested deeper than 4");
  });

  it("accepts 200 characters", () => {
    expect(validateViewPattern("a".repeat(200))).toBeNull();
  });

  it.each([" ", '"', "'", "$", "%", "!", "^", "`", "\\", "+", "=", "@", "#", "&", ";", "|", "<", ">", "(", ")", "~", "é", "\t", "\n"])(
    "refuses %j",
    (ch) => {
      expect(validateViewPattern(`acme${ch}x`)).toBe("character not allowed");
    },
  );

  it("brace nesting: four levels pass, five fail", () => {
    expect(validateViewPattern("{a,{b,{c,{d,e}}}}")).toBeNull();
    expect(validateViewPattern("{a,{b,{c,{d,{e,f}}}}}")).toBe("braces nested deeper than 4");
  });

  it.each(["acme/[]x", "acme[/]x", "{acme/**,b}", "acme/pay**", "acme/[ab", "acme/{a,b", "a}", "[c-a]", "**/**", "a/**/**", "[a-c-e]", "**/"])(
    "%j does not compile",
    (p) => {
      expect(validateViewPattern(p)).toBe("does not compile");
    },
  );

  it.each([
    "acme",
    "**",
    "**/x",
    "x/**",
    "x/**/y",
    "acme/*",
    "a?c",
    "[a-c]",
    "[a-c-]",
    "{a,}",
    "{a/b,c}/**",
    "{a,{b,c}}",
    "ghcr.io:5000/acme/**",
    "[]]",
  ])("%j is valid", (p) => {
    expect(validateViewPattern(p)).toBeNull();
  });
});

describe("matches", () => {
  it("tests the bare and the qualified candidate", () => {
    const f = compileFilter(["ghcr.io/acme/**"], []);
    expect(matches(f, "ghcr.io", "acme/x")).toBe(true);
    expect(matches(f, "quay.io", "acme/x")).toBe(false);
    const g = compileFilter(["acme/**"], []);
    expect(matches(g, "quay.io", "acme/x")).toBe(true);
  });

  it("an empty list admits all; exclude wins", () => {
    expect(matches(compileFilter([], []), "r", "x")).toBe(true);
    expect(matches(compileFilter(["acme"], ["acme/x"]), "r", "acme/x")).toBe(false);
    expect(matches(compileFilter(["acme"], ["quay.io/acme/x"]), "ghcr.io", "acme/x")).toBe(true);
  });

  it("is case-sensitive and keeps * inside a segment", () => {
    const f = compileFilter(["acme/*"], []);
    expect(matches(f, "r", "ACME/x")).toBe(false);
    expect(matches(f, "r", "acme/x/y")).toBe(false);
  });

  it("compiles once and survives a deep freeze", () => {
    const include = Array.from({ length: 8 }, (_, i) => `acme/p${i}/*`);
    const f = compileFilter(include, ["**/legacy-*"]);
    expect(f.include.length).toBe(8);
    const freeze = (o: unknown): void => {
      if (o && typeof o === "object" && !Object.isFrozen(o)) {
        Object.freeze(o);
        for (const v of Object.values(o)) freeze(v);
      }
    };
    freeze(f);
    for (let i = 0; i < 1000; i++) {
      expect(matches(f, "ghcr.io", `acme/p${i % 8}/pkg${i}`)).toBe(true);
    }
    expect(matches(f, "ghcr.io", "acme/p1/legacy-x")).toBe(false);
  });

  it("answers the near-miss pattern in bounded time", () => {
    const f = compileFilter([`acme/${"*a".repeat(12)}*b`], []);
    const repo = `acme/${"a".repeat(150)}`;
    const t = performance.now();
    expect(matches(f, "ghcr.io", repo)).toBe(false);
    expect(performance.now() - t).toBeLessThan(50);
  });

  it("refuses a pattern that is not a view pattern", () => {
    expect(() => compileFilter(["a b"], [])).toThrow();
    expect(() => compileFilter([], ["acme/[ab"])).toThrow();
  });
});

describe("splitRef", () => {
  it("splits at the first slash", () => {
    expect(splitRef("ghcr.io/acme/x")).toEqual({ registry: "ghcr.io", repository: "acme/x" });
    for (const bad of ["noslash", "/acme", "ghcr.io/", "/", ""]) expect(splitRef(bad)).toBeNull();
  });
});

describe("glob.ts source", () => {
  it("never builds a RegExp", () => {
    const src = readFileSync(fileURLToPath(new URL("../../src/views/glob.ts", import.meta.url)), "utf8");
    expect(src).not.toContain("new RegExp");
    expect(src).not.toContain("RegExp(");
  });
});

describe("literal precheck", () => {
  it("keeps the automaton's verdict at the edges of a prefix and suffix", () => {
    const f = compileFilter(["acme/*b"], []);
    expect(matches(f, "", "acme/b")).toBe(true);
    expect(matches(f, "", "acme/xb")).toBe(true);
    expect(matches(f, "", "acme/xa")).toBe(false);
    expect(matches(f, "", "acmeb")).toBe(false);
    const both = compileFilter(["ab*ba"], []);
    expect(matches(both, "", "aba")).toBe(false);
    expect(matches(both, "", "abba")).toBe(true);
  });
});
