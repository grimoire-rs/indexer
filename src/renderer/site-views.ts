// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import fs from "node:fs";
import path from "node:path";

import { SiteConfigError } from "../config.js";
import { sha256Hex } from "../emit/digest.js";
import { gzipDeterministic } from "../emit/gzip.js";
import type { BlobRef } from "../emit/root.js";
import { compileViews } from "../views/compile.js";
import { serializeViewList } from "../views/file.js";
import { MAX_LIST_BYTES } from "../views/rules.js";
import type { PublishedViewList, ViewRules, ViewRow, ViewsFile } from "../views/types.js";

/** What `publishSiteViews` wrote: the root's ref, the list, and the row-dependent warnings. */
export interface SiteViews {
  ref: BlobRef;
  list: PublishedViewList;
  warnings: string[];
  /** The default view's effective rules; `null` without a default. */
  defaultRules: ViewRules | null;
}

/**
 * Compiles `file` over `rows` and writes `c/v/sha256/<d>.json.gz` under
 * `outDir`, the deterministic gzip of `serializeViewList(list)` with `<d>` the
 * SHA-256 of the inflated bytes, plus each icon at its `path`.
 */
export function publishSiteViews(outDir: string, file: ViewsFile, rows: readonly ViewRow[]): SiteViews {
  const { list, icons, warnings } = compileViews(file, rows);
  const bytes = Buffer.from(serializeViewList(list), "utf8");
  if (bytes.length > MAX_LIST_BYTES) {
    throw new SiteConfigError(`views.toml: file: the published view list is ${bytes.length} bytes, over its ${MAX_LIST_BYTES} byte cap`);
  }
  const sha256 = sha256Hex(bytes);
  const put = (rel: string, data: Uint8Array): void => {
    const target = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  put(`c/v/sha256/${sha256}.json.gz`, gzipDeterministic(bytes));
  for (const icon of icons) put(icon.path, icon.bytes);
  const fallback = list.views.find((v) => v.id === list.default);
  return { ref: { sha256, size: bytes.length }, list, warnings, defaultRules: fallback?.effective ?? null };
}
