// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

/**
 * C-116: the command the site prints for a view, run by a real grim, must
 * browse the rows the site matcher admits for that view. Skips without a grim
 * binary unless GRIM_E2E_REQUIRED=1 (CI).
 */
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseSync } from "../../src/config.js";
import { emitPublished, nextGeneration } from "../../src/emit/root.js";
import { type IndexRecord, serializeAll } from "../../src/data/index.js";
import { publishSiteViews } from "../../src/renderer/site-views.js";
import { registryCommand } from "../../src/renderer/astro/lib/viewexport.js";
import { loadViews } from "../../src/views/file.js";
import { compileFilter, matches, splitRef } from "../../src/views/glob.js";
import type { ViewRow } from "../../src/views/types.js";

// Async: the index server shares this event loop, so a sync spawn would starve it.
const run = promisify(execFile);
const FIXTURES = fileURLToPath(new URL("../views/fixtures/", import.meta.url));
const MIN = [0, 13, 0];
const required = process.env.GRIM_E2E_REQUIRED === "1";

/** `GRIM_BIN`, else `grim` on PATH; `null` when neither runs. */
function resolveGrim(): { bin: string; version: string } | null {
  for (const bin of [process.env.GRIM_BIN, "grim"]) {
    if (!bin) continue;
    const run = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (run.status === 0) return { bin, version: run.stdout.trim() };
  }
  return null;
}

const grim = resolveGrim();
const tooOld = (v: string): boolean => {
  const got = (/(\d+)\.(\d+)\.(\d+)/.exec(v) ?? []).slice(1).map(Number);
  return got.length !== 3 || MIN.some((m, i) => (got[i]! !== m ? got[i]! < m : false) && got.slice(0, i).every((g, j) => g === MIN[j]));
};

describe("a view's project command run by a real grim (C-116)", () => {
  if (grim === null && !required) {
    it.skip("skipped: no grim binary (set GRIM_BIN or put grim on PATH; GRIM_E2E_REQUIRED=1 makes this a failure)", () => {});
    return;
  }

  let tmp: string;
  let server: http.Server;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "views-e2e-"));
    const tree = path.join(tmp, "tree");
    fs.mkdirSync(tree);
    const rows = JSON.parse(fs.readFileSync(path.join(FIXTURES, "layered.rows.json"), "utf8")) as ViewRow[];
    const records = rows.map((r) => {
      const name = r.ref.split("/").slice(-1)[0]!;
      return { schema: 1, name, kind: "skill", ref: r.ref, description: `The ${name} skill.`, owner: { id: 1, github: "acme" }, namespace: "github.com/acme" };
    }) as unknown as IndexRecord[];
    const allJson = Buffer.from(serializeAll(records));
    fs.writeFileSync(path.join(tree, "all.json"), allJson);
    const { file } = loadViews(path.join(FIXTURES, "layered"), { registryAlias: null });
    const views = publishSiteViews(tree, file!, rows);
    emitPublished(tree, {
      allJson,
      planeRef: null,
      generation: nextGeneration(new Date("2026-10-01T00:00:00Z")),
      generatedAt: "2026-10-01T00:00:00Z",
      sync: parseSync({ layout: "anchored", legacy: false }),
      views: views.ref,
    });

    server = http.createServer((req, res) => {
      const rel = decodeURIComponent((req.url ?? "/").split("?")[0]!).replace(/^\/+/, "");
      const target = path.resolve(tree, rel);
      const ok = target.startsWith(tree + path.sep) && fs.statSync(target, { throwIfNoEntry: false })?.isFile();
      if (!ok) return void res.writeHead(404).end();
      res.writeHead(200).end(fs.readFileSync(target));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });

  afterAll(async () => {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  // Spawns grim twice; a loaded runner or an ocx shim needs more than the 5 s default.
  it("lists exactly the rows the site matcher admits for `fraud`", { timeout: 60_000 }, async () => {
    expect(grim, "no grim binary: set GRIM_BIN or put grim on PATH").not.toBeNull();
    const { bin, version } = grim!;
    expect(tooOld(version), `${version} is older than grim 0.13.0`).toBe(false);

    const rows = JSON.parse(fs.readFileSync(path.join(FIXTURES, "layered.rows.json"), "utf8")) as ViewRow[];
    const { file } = loadViews(path.join(FIXTURES, "layered"), { registryAlias: null });
    const rules = publishSiteViews(path.join(tmp, "scratch"), file!, rows).list.views.find((v) => v.id === "fraud")!.effective;
    const filter = compileFilter(rules.include, rules.exclude);
    const expected = rows
      .map((r) => splitRef(r.ref)!)
      .filter((p) => matches(filter, p.registry, p.repository))
      .map((p) => `${p.registry}/${p.repository}`)
      .sort();
    expect(expected).toHaveLength(4);

    const { port } = server.address() as AddressInfo;
    const index = `http://127.0.0.1:${port}`;
    const { command } = registryCommand({ alias: "fraud", index, rules, scope: "project" });

    const project = path.join(tmp, "project");
    const home = path.join(tmp, "home");
    fs.mkdirSync(project);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(project, "grimoire.toml"), "[skills]\n\n[rules]\n");
    const env = {
      PATH: process.env.PATH ?? "",
      // Real HOME: a PATH `grim` may be an ocx shim that reads ~/.ocx. Project scope writes only grimoire.toml; GRIM_HOME holds the rest.
      HOME: process.env.HOME ?? home,
      GRIM_HOME: path.join(home, "grim"),
      XDG_CONFIG_HOME: path.join(home, ".config"),
      GRIM_INSECURE_REGISTRIES: `127.0.0.1:${port}`,
    };
    // As pasted: `grim` is the first word; the binary is quoted so a path with spaces survives.
    const exe = bin.includes("/") ? path.resolve(bin) : bin;
    await run("/bin/sh", ["-c", command.replace(/^grim /, `'${exe}' `)], { cwd: project, env });

    const { stdout: out } = await run(bin, ["--format", "json", "search", "--refresh"], { cwd: project, env });
    const items = (JSON.parse(out) as { items: { repo: string }[] }).items;
    expect(items.map((i) => i.repo).sort()).toEqual(expected);
    expect(expected).toEqual([
      "ghcr.io/acme/lint",
      "ghcr.io/acme/payments/cards/fraud/ml/model",
      "ghcr.io/acme/payments/cards/fraud/scorer",
      "ghcr.io/acme/payments/ledger",
    ]);
  });
});
