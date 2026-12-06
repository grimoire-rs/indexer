// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it, vi } from "vitest";

import { SiteConfigError } from "../../src/config.js";
import { publishSiteViews } from "../../src/renderer/site-views.js";
import type { ViewsFile } from "../../src/views/types.js";

vi.mock("../../src/views/rules.js", async (orig) => ({ ...(await orig<typeof import("../../src/views/rules.js")>()), MAX_LIST_BYTES: 100 }));

it("refuses a list over MAX_LIST_BYTES with SiteConfigError and writes nothing", () => {
  const view = { id: "a", parent: null, name: "A".repeat(64), description: null, icon: null, collapsed: false, include: ["acme/*"], exclude: [] };
  const file: ViewsFile = { schema: 1, default: null, icons: {}, views: [view] };
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "site-views-cap-"));
  try {
    expect(() => publishSiteViews(out, file, [])).toThrow(SiteConfigError);
    expect(fs.readdirSync(out)).toEqual([]);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
