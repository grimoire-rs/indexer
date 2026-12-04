// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/config.js";
import {
  derivedIndex,
  registryAddCommand,
  registryScopeChoices,
} from "../../src/renderer/astro/lib/commands.js";

const site = "https://acme.github.io/index/";

describe("a registry with no index", () => {
  const config = resolveConfig({ site, registry: { alias: "acme" } });

  it("hands out the site, without its trailing slash", () => {
    expect(registryAddCommand(config)).toBe(
      "grim config registry add acme --index https://acme.github.io/index",
    );
  });

  it("puts the site in the VS Code deep link", () => {
    const href = registryScopeChoices(config)[0]!.href!;
    expect(new URL(href).searchParams.get("index")).toBe("https://acme.github.io/index");
  });

  it("asks the page to swap the site for its own address", () => {
    expect(derivedIndex(config)).toBe("https://acme.github.io/index");
  });
});

describe("a registry with an index", () => {
  const config = resolveConfig({ site, registry: { alias: "acme", index: "https://packages.acme.test" } });

  it("hands out the configured index, and the page leaves it alone", () => {
    expect(registryAddCommand(config)).toBe(
      "grim config registry add acme --index https://packages.acme.test",
    );
    expect(derivedIndex(config)).toBeNull();
  });
});

describe("no registry", () => {
  it("has nothing to hand out or derive", () => {
    const config = resolveConfig({ site, registry: null });
    expect(registryAddCommand(config)).toBeNull();
    expect(derivedIndex(config)).toBeNull();
  });
});

describe("registryScopeChoices with view rules", () => {
  const config = resolveConfig({ site, registry: { alias: "acme", index: "https://packages.acme.test" } });
  const rules = { include: ["a/*"], exclude: ["**/x"] };

  it("is byte-identical without rules", () => {
    const [g, p] = registryScopeChoices(config);
    expect(p!.command).toBe(registryAddCommand(config));
    expect(g!.command).toBe(`grim --global ${registryAddCommand(config)!.slice(5)}`);
    expect(registryScopeChoices(config, undefined, { include: [], exclude: [] }).map((c) => [c.command, c.href])).toEqual(
      [g, p].map((c) => [c!.command, c!.href]),
    );
  });

  it("draws the filtered bar under an alias override", () => {
    const [g, p] = registryScopeChoices(config, undefined, rules, "fraud");
    expect(p!.command).toBe(
      'grim config registry add fraud --index https://packages.acme.test --include="a/*" --exclude="**/x"',
    );
    expect(g!.command.startsWith("grim --global config registry add fraud ")).toBe(true);
    const q = new URL(g!.href!).searchParams;
    expect(q.get("alias")).toBe("fraud");
    expect(q.getAll("include")).toEqual(["a/*"]);
    expect(q.getAll("exclude")).toEqual(["**/x"]);
  });
});
