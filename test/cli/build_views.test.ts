// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// `build` with and without a `views.toml`: the file is loaded before anything
// is compiled, the list is published beside the root, and an index without the
// file keeps its output apart from `views: null` in the root.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { run } from "../../src/cli/main.js";
import { attr, elements } from "../renderer/html.js";

let dir: string;

const addPackage = (name: string): void => {
  const pkg = path.join(dir, "index", "acme", name);
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "metadata.json"),
    JSON.stringify({
      schema: 1,
      name,
      kind: "skill",
      ref: `ghcr.io/acme/skills/${name}:1.0.0`,
      description: `The ${name} skill.`,
      owner: { id: 1, github: "octocat" },
    }),
  );
};
const dist = (rel: string): Buffer => fs.readFileSync(path.join(dir, "dist", rel));
const root = (): { views: { sha256: string; size: number } | null } => JSON.parse(dist("c/root.json").toString("utf8"));
const lines = (spy: { mock: { calls: unknown[][] } }): string[] => spy.mock.calls.map((c) => String(c[0]));
const build = (): Promise<number> => run(["node", "grim-indexer", "build", dir]);

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "index-build-views-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await run(["node", "grim-indexer", "init", dir, "--quick", "--no-git", "--no-install", "--name", "acme", "--base-url", "https://index.acme.test"]);
  error.mockClear();
  warn.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("build with views", () => {
  it("exits 65 and lists every error of an invalid views.toml, before compiling anything", async () => {
    addPackage("hello");
    fs.writeFileSync(
      path.join(dir, "views.toml"),
      'schema = 1\n[[views]]\nid = "Bad Id"\nname = "x"\n[[views]]\nid = "ok"\nname = "y"\nparent = "nope"\n',
    );
    expect(await build()).toBe(65);
    const printed = lines(error).join("\n").split("\n").filter((l) => l.startsWith("views.toml: "));
    expect(printed.length).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(path.join(dir, "dist", "all.json"))).toBe(false);
  }, 120_000);

  it("an index without views.toml publishes views: null and no c/v/", async () => {
    addPackage("hello");
    expect(await build()).toBe(0);
    expect(root().views).toBeNull();
    expect(fs.existsSync(path.join(dir, "dist", "c", "v"))).toBe(false);
    const el = elements(dist("index.html").toString("utf8")).find((e) => attr(e, "id") === "grim-digests");
    expect(el?.attrs.map((a) => a.name)).not.toContain("data-grim-views");
  }, 120_000);

  it("publishes the list, names it in the root and the page, and prints row-dependent warnings as warn:", async () => {
    addPackage("hello");
    fs.writeFileSync(
      path.join(dir, "views.toml"),
      'schema = 1\ndefault = "skills"\n[[views]]\nid = "skills"\nname = "Skills"\ninclude = ["acme/skills/*"]\n[[views]]\nid = "ghost"\nname = "Ghost"\ninclude = ["nope/*"]\n',
    );
    expect(await build()).toBe(0);

    const ref = root().views!;
    const blob = gunzipSync(dist(`c/v/sha256/${ref.sha256}.json.gz`));
    expect(ref).toEqual({ sha256: createHash("sha256").update(blob).digest("hex"), size: blob.length });
    const list = JSON.parse(blob.toString("utf8")) as { views: { id: string; count: number }[] };
    expect(list.views.map((v) => [v.id, v.count])).toEqual([["skills", 1], ["ghost", 0]]);

    expect(lines(warn)).toContain('warn: view "ghost" matches no package');
    const el = elements(dist("index.html").toString("utf8")).find((e) => attr(e, "id") === "grim-digests")!;
    expect(attr(el, "data-grim-views")).toBe(ref.sha256);
    expect(attr(el, "data-grim-views-size")).toBe(String(ref.size));
  }, 120_000);
});
