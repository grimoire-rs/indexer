// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { publishSiteViews } from "../../src/renderer/site-views.js";
import { loadViews, serializeViewList } from "../../src/views/file.js";
import type { ViewRow, ViewsFile } from "../../src/views/types.js";

const fixture = (name: string): string => fileURLToPath(new URL(`../views/fixtures/${name}`, import.meta.url));
const rows = JSON.parse(fs.readFileSync(fixture("layered.rows.json"), "utf8")) as ViewRow[];
const layered = (): ViewsFile => loadViews(fixture("layered"), { registryAlias: null }).file!;
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

let out: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "site-views-"));
});
afterEach(() => fs.rmSync(out, { recursive: true, force: true }));

describe("publishSiteViews", () => {
  it("writes the gzip of the serialized list, named by the inflated digest", () => {
    const { ref, list } = publishSiteViews(out, layered(), rows);
    const inflated = gunzipSync(fs.readFileSync(path.join(out, `c/v/sha256/${ref.sha256}.json.gz`)));
    expect(inflated.toString("utf8")).toBe(serializeViewList(list));
    expect(ref).toEqual({ sha256: sha(inflated), size: inflated.length });
  });

  it("is deterministic: a second run writes the same bytes", () => {
    const first = publishSiteViews(out, layered(), rows);
    const bytes = fs.readFileSync(path.join(out, `c/v/sha256/${first.ref.sha256}.json.gz`));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "site-views-"));
    try {
      const second = publishSiteViews(other, layered(), rows);
      expect(second.ref).toEqual(first.ref);
      expect(fs.readFileSync(path.join(other, `c/v/sha256/${second.ref.sha256}.json.gz`)).equals(bytes)).toBe(true);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("copies each icon to its path", () => {
    const file = layered();
    const { list } = publishSiteViews(out, file, rows);
    const icon = list.icons["x-acme"]!;
    expect(fs.readFileSync(path.join(out, icon.path)).equals(Buffer.from(file.icons["x-acme"]!.bytes))).toBe(true);
    expect(icon.path).toContain(sha(file.icons["x-acme"]!.bytes));
  });
});
