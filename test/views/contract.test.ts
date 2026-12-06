// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The index-views contract: the golden fixtures parse into the shared types,
// and the published list carries every design § 6.2 key on every view. Owned
// by the contract wave; implementation pipelines never edit it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import type { PublishedViewList, ViewRow } from "../../src/views/types.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

const VIEW_KEYS = [
  "id",
  "parent",
  "depth",
  "name",
  "description",
  "icon",
  "collapsed",
  "include",
  "exclude",
  "effective",
  "count",
].sort();

describe("index views contract fixtures", () => {
  it("the layered views.toml is the ADR D2 file", () => {
    const file = parse(readFileSync(fixture("layered/views.toml"), "utf8")) as Record<string, unknown>;
    expect(file.schema).toBe(1);
    expect(file.default).toBe("fraud");
    expect(file.icons).toEqual({ "x-acme": "views/icons/acme.png" });
    const views = file.views as { id: string; parent?: string }[];
    expect(views.map((v) => [v.id, v.parent ?? null])).toEqual([
      ["acme", null],
      ["payments", "acme"],
      ["cards", "payments"],
      ["fraud", "cards"],
    ]);
  });

  it("the golden list has every § 6.2 key, top level and on every view", () => {
    const list = JSON.parse(readFileSync(fixture("layered.list.json"), "utf8")) as PublishedViewList;
    expect(Object.keys(list).sort()).toEqual(["default", "icons", "schema", "views"]);
    expect(list.schema).toBe(1);
    for (const icon of Object.values(list.icons)) {
      expect(Object.keys(icon).sort()).toEqual(["path", "type"]);
      expect(icon.path).toMatch(/^c\/v\/sha256\/[0-9a-f]{64}\.(png|webp)$/);
    }
    for (const view of list.views) {
      expect(Object.keys(view).sort()).toEqual(VIEW_KEYS);
      expect(Object.keys(view.effective).sort()).toEqual(["exclude", "include"]);
    }
  });

  it("the golden effective table is design § 5.3", () => {
    const list = JSON.parse(readFileSync(fixture("layered.list.json"), "utf8")) as PublishedViewList;
    const effective = (id: string) => list.views.find((v) => v.id === id)!.effective;
    expect(effective("acme")).toEqual({
      include: ["acme/*", "acme/payments/*", "acme/payments/cards/*", "acme/payments/cards/fraud/**"],
      exclude: ["**/legacy-*"],
    });
    expect(effective("fraud")).toEqual({ include: ["acme/payments/cards/fraud/**"], exclude: ["**/legacy-*"] });
  });

  it("the layered rows are refs", () => {
    const rows = JSON.parse(readFileSync(fixture("layered.rows.json"), "utf8")) as ViewRow[];
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.ref).toMatch(/^ghcr\.io\/acme\//);
  });
});
