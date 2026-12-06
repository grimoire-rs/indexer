// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// C-109: the view-list loader (ladder, verification, caps) and the reader rules
// of design § 6.2. `fetch` is injected; no network.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";

import {
  VIEWS_UNAVAILABLE,
  decodeViewList,
  loadViewList,
  verifyIconBytes,
} from "../../src/renderer/astro/lib/views.js";

(globalThis as Record<string, unknown>).__GRIMOIRE_BASE__ = "/";

type RawView = Record<string, unknown> & { effective: Record<string, unknown> };
type Raw = { icons: Record<string, Record<string, unknown>>; views: RawView[] } & Record<string, unknown>;
const golden = JSON.parse(
  readFileSync(new URL("../views/fixtures/layered.list.json", import.meta.url), "utf8"),
) as Raw;
const viewAt = (raw: Raw, i: number): RawView => {
  const v = raw.views[i];
  if (!v) throw new Error(`no view ${i}`);
  return v;
};

const sha = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const blob = (v: unknown) => {
  const bytes = Buffer.from(JSON.stringify(v));
  return { bytes, ref: { sha256: sha(bytes), size: bytes.length }, wire: gzipSync(bytes) };
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

type Handler = (url: string, init: RequestInit) => Response;
const calls: Array<{ url: string; cache: RequestCache | undefined }> = [];
function fake(routes: Record<string, Handler | Handler[]>): typeof fetch {
  calls.length = 0;
  return (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, cache: init.cache });
    const r = routes[url];
    const h = Array.isArray(r) ? r.shift() : r;
    if (!h) throw new Error(`unexpected fetch ${url}`);
    return h(url, init);
  }) as typeof fetch;
}
const url = (d: string): string => `/c/v/sha256/${d}.json.gz`;
const ok = (b: Uint8Array): Handler => () => new Response(b as Uint8Array<ArrayBuffer>);
const home = (d: string, size: number): Handler => () =>
  new Response(`<div id="grim-digests" data-grim-views="${d}" data-grim-views-size="${size}"></div>`);

beforeEach(() => {
  calls.length = 0;
});

describe("loadViewList", () => {
  const good = blob(golden);

  it("loads, verifies and decodes the list on rung 0", async () => {
    const f = fake({ [url(good.ref.sha256)]: ok(good.wire) });
    const r = await loadViewList(good.ref, { fetch: f });
    expect(r).toEqual({ list: golden, notice: null });
    expect(calls).toEqual([{ url: url(good.ref.sha256), cache: "force-cache" }]);
  });

  it("takes a body the host already decoded", async () => {
    const f = fake({ [url(good.ref.sha256)]: ok(good.bytes) });
    expect((await loadViewList(good.ref, { fetch: f })).list).toEqual(golden);
  });

  it.each([
    ["digest", { ...good.ref, sha256: "c".repeat(64) }],
    ["size", { ...good.ref, size: good.ref.size + 1 }],
  ])("a wrong %s falls to rung 1, then rung 2, then is unavailable", async (_n, ref) => {
    const f = fake({
      [url(ref.sha256)]: [ok(good.wire), ok(good.wire)],
      "/": home(ref.sha256, ref.size),
    });
    const r = await loadViewList(ref, { fetch: f });
    expect(r).toEqual({ list: null, notice: VIEWS_UNAVAILABLE });
    // The page names the same pair, so rung 2 does not repeat the request.
    expect(calls.map((c) => [c.url, c.cache])).toEqual([
      [url(ref.sha256), "force-cache"],
      [url(ref.sha256), "reload"],
      ["/", "reload"],
    ]);
  });

  it("refuses an inflation over 8 MiB and retries", async () => {
    const big = Buffer.from(`"${" ".repeat(8 * 1024 * 1024 + 10)}"`);
    const ref = { sha256: sha(big), size: big.length };
    const bomb = gzipSync(big);
    expect(bomb.length).toBeLessThan(100_000);
    const f = fake({ [url(ref.sha256)]: [ok(bomb), ok(bomb)], "/": home(ref.sha256, ref.size) });
    expect((await loadViewList(ref, { fetch: f })).notice).toBe(VIEWS_UNAVAILABLE);
    expect(calls.map((c) => c.cache)).toEqual(["force-cache", "reload", "reload"]);
  });

  it("recovers on rung 2 with the fresh pair from the home page", async () => {
    const next = clone(golden);
    next.default = null;
    const fresh = blob(next);
    const stale = { sha256: "d".repeat(64), size: 10 };
    const f = fake({
      [url(stale.sha256)]: [() => new Response("x", { status: 404 }), () => new Response("x", { status: 404 })],
      "/": home(fresh.ref.sha256, fresh.ref.size),
      [url(fresh.ref.sha256)]: ok(fresh.wire),
    });
    const r = await loadViewList(stale, { fetch: f });
    expect(r.list?.default).toBeNull();
    expect(r.notice).toBeNull();
  });

  it("never requests c/root.json, and never splices a non-hex digest into a URL", async () => {
    const f = fake({ "/": () => new Response("no attributes here") });
    const r = await loadViewList({ sha256: "../../root", size: 1 }, { fetch: f });
    expect(r.notice).toBe(VIEWS_UNAVAILABLE);
    expect(calls.map((c) => c.url)).toEqual(["/"]);
    expect(calls.some((c) => c.url.includes("root.json"))).toBe(false);
  });

  it("a schema other than 1 is unavailable without a retry", async () => {
    const v2 = blob({ ...golden, schema: 2 });
    const f = fake({ [url(v2.ref.sha256)]: ok(v2.wire) });
    expect(await loadViewList(v2.ref, { fetch: f })).toEqual({ list: null, notice: VIEWS_UNAVAILABLE });
    expect(calls).toHaveLength(1);
  });
});

describe("decodeViewList", () => {
  it("returns the golden list unchanged", () => {
    expect(decodeViewList(clone(golden))).toEqual(golden);
  });

  it("ignores unknown keys at every level", () => {
    const raw = clone(golden);
    raw.future = { a: 1 };
    viewAt(raw, 0).shiny = true;
    viewAt(raw, 0).effective.extra = [];
    Object.assign(raw.icons["x-acme"] ?? {}, { alt: "x" });
    const out = decodeViewList(raw);
    expect(out).toEqual(golden);
    expect(out).not.toHaveProperty("future");
    expect(out?.views[0]).not.toHaveProperty("shiny");
  });

  it("skips a mistyped view and every view below it, in any file order", () => {
    const raw = clone(golden);
    viewAt(raw, 1).name = 7;
    raw.views.reverse();
    const out = decodeViewList(raw);
    expect(out?.views.map((v) => v.id)).toEqual(["acme"]);
    expect(out?.default).toBeNull();
  });

  it.each([
    ["not an object", 5],
    ["null", null],
    ["schema 2", { ...golden, schema: 2 }],
  ])("%s reads null", (_n, raw) => {
    expect(decodeViewList(raw)).toBeNull();
  });

  it.each([
    ["id", (v: RawView) => (v.id = "Bad_Id")],
    ["parent", (v: RawView) => (v.parent = 3)],
    ["depth", (v: RawView) => (v.depth = 0)],
    ["description", (v: RawView) => (v.description = 5)],
    ["icon", (v: RawView) => (v.icon = "Bad Icon")],
    ["count", (v: RawView) => (v.count = -1)],
    ["include pattern", (v: RawView) => (v.include = ["a b"])],
    ["effective", (v: RawView) => (v.effective.exclude = "x")],
    ["81 patterns", (v: RawView) => (v.include = Array.from({ length: 81 }, (_, i) => `a/${i}`))],
    ["name with U+202E", (v: RawView) => (v.name = `a${String.fromCodePoint(0x202e)}b`)],
  ])("skips a view with a bad %s", (_n, mutate) => {
    const raw = clone(golden);
    mutate(viewAt(raw, 3));
    expect(decodeViewList(raw)?.views.map((v) => v.id)).toEqual(["acme", "payments", "cards"]);
  });

  it("reads collapsed as false unless it is true, so a list without the key opens every branch", () => {
    const raw = clone(golden);
    delete viewAt(raw, 0).collapsed;
    viewAt(raw, 1).collapsed = true;
    viewAt(raw, 2).collapsed = "yes";
    expect(decodeViewList(raw)?.views.map((v) => v.collapsed)).toEqual([false, true, false, false]);
  });

  it("drops a cycle and a view under an unknown parent", () => {
    const raw = clone(golden);
    viewAt(raw, 0).parent = "cards";
    expect(decodeViewList(raw)?.views).toEqual([]);
    const raw2 = clone(golden);
    viewAt(raw2, 1).parent = "ghost";
    expect(decodeViewList(raw2)?.views.map((v) => v.id)).toEqual(["acme"]);
  });

  it("drops icons with a bad key, path or type, but the view keeps its icon name", () => {
    const raw = clone(golden);
    const hex = "a".repeat(64);
    raw.icons = {
      "x-ok": { path: `c/v/sha256/${hex}.webp`, type: "image/webp" },
      "x-badpath": { path: `/c/v/sha256/${hex}.png`, type: "image/png" },
      "x-shortpath": { path: "c/v/sha256/abc.png", type: "image/png" },
      "x-mismatch": { path: `c/v/sha256/${hex}.png`, type: "image/webp" },
      "x-gif": { path: `c/v/sha256/${hex}.gif`, type: "image/gif" },
      "nox": { path: `c/v/sha256/${hex}.png`, type: "image/png" },
    };
    const out = decodeViewList(raw);
    expect(Object.keys(out?.icons ?? {})).toEqual(["x-ok"]);
    expect(out?.views[1]?.icon).toBe("x-acme");
  });
});

describe("verifyIconBytes", () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const path = `c/v/sha256/${sha(bytes)}.png`;
  it("is true for the matching bytes", async () => {
    await expect(verifyIconBytes(path, bytes)).resolves.toBe(true);
  });
  it("is false for other bytes and for a malformed path", async () => {
    await expect(verifyIconBytes(path, new Uint8Array([9]))).resolves.toBe(false);
    await expect(verifyIconBytes("c/v/sha256/x.png", bytes)).resolves.toBe(false);
  });
});
