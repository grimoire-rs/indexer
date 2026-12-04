// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { afterEach, describe, expect, it, vi } from "vitest";

import { runValidate } from "../../src/validate/index.js";
import { makeTree, metadata, stubFetch } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString("latin1");

const view = (id: string, extra = ""): string => `[[views]]\nid = "${id}"\nname = "${id}"\n${extra}`;
const file = (...views: string[]): string => `schema = 1\n${views.join("")}`;
const REVIEW = "views.toml: view changes need maintainer review";
const removed = (id: string): string =>
  `view "${id}" removed or renamed: shared links, tabs and copies that name it break`;

const BASE = file(view("acme"), view("fraud", 'parent = "acme"\n'));

async function gate(pr: Record<string, string>, base: Record<string, string>, changed: string[]) {
  const calls = stubFetch(() => null);
  const result = await runValidate({
    forge: "github",
    root: await makeTree(base),
    prTree: await makeTree(pr),
    changedFiles: changed,
    author: { login: "acme", id: "7" },
    apiBase: "https://api.test",
  });
  return { result, calls };
}

describe("views gate", () => {
  it("keeps a change to views.toml alone on review, with no forge call", async () => {
    const { result, calls } = await gate({ "views.toml": BASE }, { "views.toml": BASE }, ["views.toml"]);
    expect(result).toEqual({ eligible: false, reasons: [REVIEW] });
    expect(calls).toEqual([]);
  });

  it("treats a file under views/icons/ as in bounds, and a path climbing out as not", async () => {
    const inBounds = await gate({ "views/icons/a.png": PNG }, {}, ["views/icons/a.png"]);
    expect(inBounds.result.reasons).toEqual(["views/icons/a.png: view changes need maintainer review"]);
    const out = await gate({}, {}, ["views/icons/../../etc/x"]);
    expect(out.result.reasons[0]).toContain("outside index/");
  });

  it("adds one reason per error of the proposed file", async () => {
    const { result } = await gate({ "views.toml": "schema = 2\n" }, {}, ["views.toml"]);
    expect(result.reasons).toEqual([REVIEW, "views.toml: file: schema must be 1"]);
  });

  it("adds no reason for a warning", async () => {
    const pr = file(view("a", 'icon = "dragon"\n'));
    expect((await gate({ "views.toml": pr }, {}, ["views.toml"])).result.reasons).toEqual([REVIEW]);
  });

  it("takes the registry alias from the trusted base, not the proposal", async () => {
    const config = (alias: string) => JSON.stringify({ registry: { alias } });
    const pr = { "views.toml": file(view("acme")), "index.config.json": config("other") };
    const { result } = await gate(pr, { "index.config.json": config("acme") }, ["views.toml"]);
    expect(result.reasons).toEqual([
      REVIEW,
      "views.toml: view \"acme\": id \"acme\" is this index's registry alias in index.config.json; the copied command could not add both",
    ]);
  });

  it("checks an icon against the proposed tree", async () => {
    const pr = {
      "views.toml": 'schema = 1\n[icons]\nx-a = "views/icons/a.png"\n',
      "views/icons/a.png": "not an image",
    };
    const { result } = await gate(pr, {}, ["views/icons/a.png"]);
    expect(result.reasons).toEqual([
      "views/icons/a.png: view changes need maintainer review",
      'views.toml: icons."x-a": file content is not a png',
    ]);
  });

  it("names a renamed id", async () => {
    const pr = file(view("acme"), view("fraud-team", 'parent = "acme"\n'));
    const { result } = await gate({ "views.toml": pr }, { "views.toml": BASE }, ["views.toml"]);
    expect(result.reasons).toEqual([REVIEW, removed("fraud")]);
  });

  it("names every id a deleted views.toml held", async () => {
    const { result } = await gate({}, { "views.toml": BASE }, ["views.toml"]);
    expect(result.reasons).toEqual([REVIEW, removed("acme"), removed("fraud")]);
  });

  it("adds nothing for a move", async () => {
    const pr = file(view("acme"), view("fraud"));
    const { result } = await gate({ "views.toml": pr }, { "views.toml": BASE }, ["views.toml"]);
    expect(result.reasons).toEqual([REVIEW]);
  });

  it("adds nothing for a new id", async () => {
    const pr = `${BASE}${view("new")}`;
    expect((await gate({ "views.toml": pr }, { "views.toml": BASE }, ["views.toml"])).result.reasons).toEqual([REVIEW]);
  });

  it("does not diff without a base file or against an unparsable one", async () => {
    expect((await gate({ "views.toml": BASE }, {}, ["views.toml"])).result.reasons).toEqual([REVIEW]);
    expect((await gate({ "views.toml": BASE }, { "views.toml": "= broken" }, ["views.toml"])).result.reasons).toEqual([REVIEW]);
  });

  // Decided: an unparsable proposal has no ids, so every base id is reported beside its parse error.
  it("reports every base id when the proposed file does not parse", async () => {
    const { result } = await gate({ "views.toml": "= broken" }, { "views.toml": BASE }, ["views.toml"]);
    expect(result.reasons).toEqual([
      REVIEW,
      expect.stringMatching(/^views\.toml: file: invalid TOML: line 1, column \d+$/),
      removed("acme"),
      removed("fraud"),
    ]);
  });

  it("runs both checks for a change mixing views and a pointer, after the pointer reasons", async () => {
    const pointer = "index/github.com/acme/tool/metadata.json";
    stubFetch((url) =>
      url === "https://api.test/users/acme"
        ? { body: JSON.stringify({ id: 7, login: "acme", type: "User" }) }
        : url.endsWith("/tags/list")
          ? { body: '{"tags":["1.0.0"]}' }
          : null,
    );
    const result = await runValidate({
      forge: "github",
      root: await makeTree({}),
      prTree: await makeTree({ [pointer]: metadata(), "views.toml": "schema = 2\n" }),
      changedFiles: [pointer, "views.toml"],
      author: { login: "acme", id: "7" },
      apiBase: "https://api.test",
    });
    expect(result).toEqual({ eligible: false, reasons: [REVIEW, "views.toml: file: schema must be 1"] });
  });
});
