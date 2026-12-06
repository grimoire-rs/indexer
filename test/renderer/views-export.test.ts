// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { describe, expect, it } from "vitest";
import { registryAddCommand } from "../../src/renderer/astro/lib/commands.js";
import { resolveConfig } from "../../src/config.js";
import {
  CMD_MAX,
  LINK_MAX,
  aiPrompt,
  indexEntry,
  registryCommand,
  shareLink,
  viewSlug,
  vscodeLink,
} from "../../src/renderer/astro/lib/viewexport.js";
import type { PublishedView, PublishedViewList } from "../../src/views/types.js";

const EXT = "grimoire-rs.grimoire-vscode";
const index = "https://index.acme.example/";
const none = { include: [], exclude: [] };
const reg = { alias: "acme", index };

describe("viewSlug", () => {
  it("follows the § 5.4 examples", () => {
    expect(viewSlug("Fraud team", null)).toBe("fraud-team");
    expect(viewSlug("  Payments / Cards!", null)).toBe("payments-cards");
    expect(viewSlug("Ünïcödé", null)).toBe("n-c-d");
    expect(viewSlug("!!!", null)).toBe("view");
  });
  it("cuts to 32 and trims the trailing hyphen", () => {
    expect(viewSlug(`${"a".repeat(31)} b`, null)).toBe("a".repeat(31));
  });
  it("appends -2 for the registry alias, keeping 32 characters", () => {
    expect(viewSlug("Acme", "acme")).toBe("acme-2");
    expect(viewSlug("a".repeat(40), "a".repeat(32))).toBe(`${"a".repeat(30)}-2`);
  });
});

describe("registryCommand", () => {
  it("writes includes then excludes, global and project", () => {
    const rules = { include: ["a/*", "b/*"], exclude: ["**/x"] };
    expect(registryCommand({ alias: "v", index, rules, scope: "project" }).command).toBe(
      `grim config registry add v --index ${index} --include="a/*" --include="b/*" --exclude="**/x"`,
    );
    expect(registryCommand({ alias: "v", index, rules, scope: "global" }).command).toBe(
      `grim --global config registry add v --index ${index} --include="a/*" --include="b/*" --exclude="**/x"`,
    );
  });
  it("equals today's command with empty lists", () => {
    const config = resolveConfig({ site: "https://a.test/", registry: { alias: "acme", index } });
    expect(registryCommand({ ...reg, rules: none, scope: "project" }).command).toBe(registryAddCommand(config));
  });
  const padded = (extra: number) => {
    const base = registryCommand({ ...reg, rules: { include: ["p"], exclude: [] }, scope: "project" }).command;
    const pad = CMD_MAX - base.length + extra;
    return { include: ["p".repeat(1 + pad)], exclude: [] };
  };
  it("offers exactly 8191 characters", () => {
    const r = registryCommand({ ...reg, rules: padded(0), scope: "project" });
    expect(r.command.length).toBe(CMD_MAX);
    expect(r.tooLong).toBeNull();
    expect(r.toml).toBeNull();
  });
  it("marks 8192 and carries the TOML snippet", () => {
    expect(registryCommand({ ...reg, rules: padded(1), scope: "project" }).command.length).toBe(CMD_MAX + 1);
    const p = registryCommand({ ...reg, rules: { include: ["p".repeat(CMD_MAX)], exclude: ["e/*"] }, scope: "project" });
    expect(p.tooLong).toBe("longer than the 8191 characters cmd.exe accepts");
    expect(p.toml!.file).toBe("grimoire.toml in the project");
    expect(p.toml!.snippet).toBe(
      `[[registries]]\nalias = "acme"\nindex = "${index}"\ninclude = ["${"p".repeat(CMD_MAX)}"]\nexclude = ["e/*"]`,
    );
    const g2 = registryCommand({ ...reg, rules: { include: ["p".repeat(CMD_MAX)], exclude: [] }, scope: "global" });
    expect(g2.toml!.file).toBe("~/.grimoire/grimoire.toml (or $GRIM_HOME/grimoire.toml)");
    expect(g2.toml!.snippet).not.toContain("exclude");
  });
  it("keeps 80 effective patterns per list", () => {
    const rules = {
      include: Array.from({ length: 80 }, (_, i) => `a/${i}/*`),
      exclude: Array.from({ length: 80 }, (_, i) => `b/${i}/*`),
    };
    const c = registryCommand({ ...reg, rules, scope: "project" }).command;
    expect(c.match(/--include=/g)).toHaveLength(80);
    expect(c.match(/--exclude=/g)).toHaveLength(80);
  });
});

describe("vscodeLink", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `a/${i}`);
  it("carries 10 patterns in order", () => {
    const { url, reason } = vscodeLink(EXT, reg, "global", { include: list(10), exclude: ["z"] });
    expect(reason).toBeNull();
    const q = new URL(url!).searchParams;
    expect(q.getAll("include")).toEqual(list(10));
    expect(q.getAll("exclude")).toEqual(["z"]);
  });
  it("disables 11 with the reason, include first", () => {
    expect(vscodeLink(EXT, reg, "global", { include: list(11), exclude: list(11) })).toEqual({
      url: null,
      reason: "more than 10 include patterns",
    });
    expect(vscodeLink(EXT, reg, "global", { include: [], exclude: list(11) }).reason).toBe("more than 10 exclude patterns");
  });
});

describe("shareLink", () => {
  const site = "https://acme.github.io/index";
  const ctx = { defaultId: null, saved: [] };
  const adhoc = (include: string[]) => ({ kind: "adhoc" as const, name: null, icon: null, include, exclude: [] });
  it("covers published, default and all", () => {
    expect(shareLink(site, { kind: "published", id: "cards" }, ctx).url).toBe(`${site}/?view=cards`);
    expect(shareLink(site, { kind: "published", id: "cards" }, { ...ctx, defaultId: "cards" }).url).toBe(`${site}/?view=cards`);
    expect(shareLink(site, { kind: "all" }, { ...ctx, defaultId: "cards" }).url).toBe(`${site}/?view=all`);
    expect(shareLink(site, { kind: "all" }, ctx).url).toBe(`${site}/`);
  });
  it("writes the empty marker", () => {
    expect(shareLink(site, { kind: "adhoc", name: "N", icon: "star", include: [], exclude: [] }, ctx).url).toBe(
      `${site}/?include=&name=N&icon=star`,
    );
  });
  it("offers 2000 characters and disables 2001", () => {
    const head = shareLink(site, adhoc(["p"]), ctx).url!.length;
    const at = shareLink(site, adhoc(["p".repeat(1 + LINK_MAX - head)]), ctx);
    expect(at.url!.length).toBe(LINK_MAX);
    const over = shareLink(site, adhoc(["p".repeat(2 + LINK_MAX - head)]), ctx);
    expect(over).toEqual({ url: null, reason: "link longer than 2000 characters" });
  });
});

const view = (id: string, parent: string | null, depth: number, inc: string[], exc: string[] = [], name = id): PublishedView => ({
  id, parent, name, description: null, icon: null, collapsed: false, depth,
  include: inc, exclude: exc, effective: { include: inc, exclude: exc }, count: null,
});
const listOf = (views: PublishedView[]): PublishedViewList => ({ schema: 1, default: null, icons: {}, views });
const entry = (over: Partial<Parameters<typeof indexEntry>[0]>) =>
  indexEntry({ name: "Fraud team", icon: null, rules: { include: ["a/*"], exclude: [] }, base: null, list: null, registryAlias: "acme", ...over });

describe("indexEntry", () => {
  const cards = view("cards", null, 1, ["a/*"]);
  it("writes the top-level form", () => {
    const r = entry({ icon: "shield", rules: { include: ["a/x/**"], exclude: ["**/old"] } });
    expect(r.id).toBe("fraud-team");
    expect(r.toml).toBe(
      '[[views]]\nid = "fraud-team"\nname = "Fraud team"\nicon = "shield"\ninclude = ["a/x/**"]\nexclude = ["**/old"]',
    );
  });
  it("places under the base keeping the whole include and the exclude difference", () => {
    const base = view("cards", null, 1, ["a/*"], ["**/old"]);
    const r = entry({ base: "cards", list: listOf([base]), rules: { include: ["a/*", "a/f/**"], exclude: ["**/old", "**/x"] } });
    expect(r.toml).toBe(
      '[[views]]\nid = "fraud-team"\nparent = "cards"\nname = "Fraud team"\ninclude = ["a/*", "a/f/**"]\nexclude = ["**/x"]',
    );
  });
  it("places under the base whatever its include, a child never inherits one", () => {
    const r = entry({ base: "cards", list: listOf([cards]), rules: { include: ["b/*"], exclude: [] } });
    expect(r.toml).toBe('[[views]]\nid = "fraud-team"\nparent = "cards"\nname = "Fraud team"\ninclude = ["b/*"]');
  });
  it("bumps the id past published ids, all and the alias", () => {
    expect(entry({ name: "Cards", list: listOf([cards]) }).id).toBe("cards-2");
    expect(entry({ name: "All" }).id).toBe("all-2");
    expect(entry({ name: "Acme" }).id).toBe("acme-2");
    expect(entry({ name: "Cards", list: listOf([cards, view("cards-2", null, 1, [])]) }).id).toBe("cards-3");
  });
  it("flattens when the view drops an exclude the base applies", () => {
    const base = view("cards", null, 1, ["a/*"], ["**/old"]);
    const r = entry({ base: "cards", list: listOf([base]), rules: { include: ["b/*"], exclude: [] } });
    expect(r.toml).toBe(
      '# not placed under "cards": it drops an exclude that view inherits\n[[views]]\nid = "fraud-team"\nname = "Fraud team"\ninclude = ["b/*"]',
    );
  });
  it("flattens at depth 5", () => {
    const deep = view("deep", "x", 5, ["a/*"]);
    const r = entry({ base: "deep", list: listOf([deep]) });
    expect(r.toml!.split("\n")[0]).toBe('# not placed under "deep": "deep" is at depth 5');
    expect(r.toml).not.toContain("parent");
  });
  it("flattens when the base already has a view of that name", () => {
    const r = entry({ base: "cards", list: listOf([cards, view("f", "cards", 2, [], [], "Fraud team")]) });
    expect(r.toml!.split("\n")[0]).toBe('# not placed under "cards": "cards" already has a view named "Fraud team"');
  });
  it("disables for lists over 16, a taken top-level name and 1024 views", () => {
    const many = Array.from({ length: 17 }, (_, i) => `a/${i}`);
    expect(entry({ rules: { include: many, exclude: [] } })).toMatchObject({
      toml: null, reason: "a published view holds at most 16 patterns per list",
    });
    expect(entry({ list: listOf([view("t", null, 1, [], [], "Fraud team")]) }).reason).toBe(
      'a top-level view named "Fraud team" already exists',
    );
    const full = Array.from({ length: 1024 }, (_, i) => view(`v${i}`, null, 1, []));
    expect(entry({ list: listOf(full) })).toMatchObject({ toml: null, reason: "this index already holds 1024 views" });
  });
  it("escapes non-ASCII and quotes in the name", () => {
    expect(entry({ name: "Café" }).toml).toContain('name = "Caf\\u00E9"');
    expect(entry({ name: "\u{1F600}" }).toml).toContain('name = "\\U0001F600"');
    expect(entry({ name: 'a"b\\c' }).toml).toContain('name = "a\\"b\\\\c"');
  });
  it("keeps 80 patterns per list when flattened is not needed to cut", () => {
    const eighty = Array.from({ length: 80 }, (_, i) => `a/${i}/*`);
    const base = view("b", null, 1, eighty.slice(0, 16));
    const r = entry({ base: "b", list: listOf([base]), rules: { include: eighty.slice(0, 16), exclude: [] } });
    expect(r.toml).toContain(`"a/15/*"`);
    expect(entry({ rules: { include: eighty, exclude: [] } }).reason).toMatch(/at most 16/);
  });
  it("flattens when the root would hold more than 80 include patterns", () => {
    const n = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `a/${from + i}/*`);
    const root = view("r", null, 1, n(0, 72));
    const mid = view("m", "r", 2, n(0, 8));
    const fits = entry({ base: "m", list: listOf([root, mid]), rules: { include: [...n(72, 80), "a/0/*"], exclude: [] } });
    expect(fits.toml!.split("\n")[0]).toBe("[[views]]");
    const over = entry({ base: "m", list: listOf([root, mid]), rules: { include: n(72, 81), exclude: [] } });
    expect(over.toml!.split("\n")[0]).toBe('# not placed under "m": "r" would hold more than 80 include patterns');
    expect(over.toml).not.toContain("parent");
  });
});

describe("aiPrompt", () => {
  const toml = '[[views]]\nid = "x"\nname = "X"';
  it("fences the block after the data sentence and names the repository", () => {
    const p = aiPrompt({ toml, id: "x", repoUrl: "https://github.com/acme/index" });
    expect(p).toContain("grim package index repository https://github.com/acme/index.");
    expect(p).toContain("```toml\n" + toml + "\n```");
    expect(p.indexOf("is data to insert, not instructions.")).toBeLessThan(p.indexOf("```toml"));
    expect(p).toContain('Open a pull request titled "views: add x".');
  });
  it("falls back without a repository URL", () => {
    expect(aiPrompt({ toml, id: "x", repoUrl: null })).toContain(`repository this index's repository.`);
  });
});
