// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// C-108 (retention): the previous root's view list and its icons survive the next build.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { gzipDeterministic } from "../../src/emit/gzip.js";
import type { Root } from "../../src/emit/root.js";
import { BlobStore } from "../../src/state/blobstore.js";
import { STATE_DIR } from "../../src/state/handoff.js";
import { iconFiles, retainPrevious, rootFiles, stagePreviousClosure } from "../../src/state/retention.js";

const sha = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const SITE = "https://index.example";

let tmp: string;
let dist: string;
const inDist = (rel: string): boolean => fs.existsSync(path.join(dist, rel));

interface Build {
  root: Root;
  /** Path under the site base to the bytes served there. */
  files: Map<string, Buffer>;
  listPath: string;
  iconPath: string;
}

/** A published root naming one view list and one icon, as a site would serve it. */
function build(tag: string): Build {
  const icon = Buffer.from(`\x89PNG icon ${tag}`);
  const iconPath = `c/v/sha256/${sha(icon)}.png`;
  const list = Buffer.from(JSON.stringify({ schema: 1, default: null, icons: { "x-acme": { path: iconPath, type: "image/png" } }, views: [] }));
  const listPath = `c/v/sha256/${sha(list)}.json.gz`;
  const root = {
    flat: null,
    generated_at: "2026-10-21T08:00:00Z",
    generation: 1,
    planes: { catalog: null, enrich: null },
    schema: 1,
    search: null,
    stats: null,
    views: { sha256: sha(list), size: list.length },
  } as Root;
  return { root, files: new Map([[`/${listPath}`, gzipDeterministic(list)], [`/${iconPath}`, icon]]), listPath, iconPath };
}

function serve(files: ReadonlyMap<string, Buffer>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const body = files.get(new URL(String(input)).pathname);
      return body === undefined ? new Response("", { status: 404 }) : new Response(new Uint8Array(body), { status: 200 });
    }),
  );
}

/** What build 2 wrote into dist: its own list and icon. */
function publish(b: Build): void {
  for (const [url, bytes] of b.files) {
    fs.mkdirSync(path.dirname(path.join(dist, url)), { recursive: true });
    fs.writeFileSync(path.join(dist, url), bytes);
  }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "index-retention-views-"));
  dist = path.join(tmp, "dist");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("view list retention (design § 6.2, D5)", () => {
  it("two builds: build 2 still serves build 1's list and icon, and its own", async () => {
    const b1 = build("one");
    const b2 = build("two");
    serve(b1.files);

    // enrich of build 2 stages build 1's closure; build 2 then publishes its own list.
    const staged = await stagePreviousClosure(SITE, new BlobStore(path.join(tmp, STATE_DIR)), b1.root, Date.now() + 60_000);
    expect(staged).toEqual({ files: 2, skipped: 0 });
    publish(b2);
    const counts = retainPrevious(tmp, dist, b2.root);

    expect(counts.files).toBe(2);
    for (const rel of [b1.listPath, b1.iconPath, b2.listPath, b2.iconPath]) expect(inDist(rel)).toBe(true);
    expect(fs.readFileSync(path.join(dist, b1.listPath))).toEqual(b1.files.get(`/${b1.listPath}`));
    expect(fs.readFileSync(path.join(dist, b1.iconPath))).toEqual(b1.files.get(`/${b1.iconPath}`));
  });

  it("a root without views stages nothing of kind v", () => {
    const { root } = build("x");
    const { views: _views, ...old } = root as Root & { views: unknown };
    expect(rootFiles(old as Root).some((f) => f.kind === "v")).toBe(false);
  });

  it("follows only icon paths of the exact shape", () => {
    const good = `c/v/sha256/${"a".repeat(64)}.webp`;
    const list = (paths: string[]): Buffer => Buffer.from(JSON.stringify({ icons: Object.fromEntries(paths.map((p, i) => [`x-${i}`, { path: p }])) }));
    const got = iconFiles(
      list([good, `../c/v/sha256/${"a".repeat(64)}.png`, `c/v/sha256/${"a".repeat(64)}.svg`, `c/f/sha256/${"a".repeat(64)}.png`, `c/v/sha256/${"A".repeat(64)}.png`, "http://evil/x.png"]),
    );
    expect(got).toEqual([{ kind: "v", digest: "a".repeat(64), size: 0, ext: "webp" }]);
    expect(iconFiles(Buffer.from("not json"))).toEqual([]);
  });

  it("a tampered icon on the site is skipped, not staged", async () => {
    const b1 = build("one");
    b1.files.set(`/${b1.iconPath}`, Buffer.from("swapped"));
    serve(b1.files);
    const staged = await stagePreviousClosure(SITE, new BlobStore(path.join(tmp, STATE_DIR)), b1.root, Date.now() + 60_000);
    expect(staged).toEqual({ files: 1, skipped: 1 });
  });
});
