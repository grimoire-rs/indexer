// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { SiteConfigError } from "../../src/config.js";
import { formatDiagnostic, loadViews, readViewsFile, serializeViewList } from "../../src/views/file.js";
import { textProblem } from "../../src/views/rules.js";
import type { PublishedViewList } from "../../src/views/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type Files = Record<string, string | Buffer>;

function tree(files: Files): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "views-file-"));
  dirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

const errorsOf = (files: Files, alias: string | null = null): string[] =>
  readViewsFile(tree(files), { registryAlias: alias }).errors.map(formatDiagnostic);
const warningsOf = (toml: string): string[] => readViewsFile(tree({ "views.toml": toml }), { registryAlias: null }).warnings;
const only = (toml: string, alias: string | null = null): string[] => errorsOf({ "views.toml": toml }, alias);

const V = (body: string): string => `schema = 1\n[[views]]\n${body}\n`;
const ok = `id = "a"\nname = "A"`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(8)]);
const cp = (...points: number[]): string => String.fromCodePoint(...points);

describe("readViewsFile: whole file", () => {
  it("no views.toml reads as nothing", () => {
    expect(readViewsFile(tree({}), { registryAlias: null })).toEqual({ file: null, errors: [], warnings: [] });
  });

  it("refuses a file over 1 MiB", () => {
    expect(errorsOf({ "views.toml": `schema = 1\n# ${"x".repeat(1024 * 1024)}\n` })).toEqual([
      "views.toml: file: file is larger than 1 MiB",
    ]);
  });

  it("refuses a symlinked views.toml", () => {
    const root = tree({ "real.toml": "schema = 1\n" });
    fs.symlinkSync(path.join(root, "real.toml"), path.join(root, "views.toml"));
    expect(readViewsFile(root, { registryAlias: null }).errors.map(formatDiagnostic)).toEqual([
      "views.toml: file: file is a symbolic link",
    ]);
  });

  it("reports a TOML syntax error by position only", () => {
    expect(only('schema = 1\nsecret-word = = "leak"\n')).toEqual([
      expect.stringMatching(/^views\.toml: file: invalid TOML: line 2, column \d+$/),
    ]);
  });

  it.each([["schema = 2\n"], ["# none\n"], ['schema = "1"\n']])("schema must be 1: %s", (toml) => {
    expect(only(toml)).toEqual(["views.toml: file: schema must be 1"]);
  });

  it("refuses more than 1024 views", () => {
    const rows = Array.from({ length: 1025 }, (_, i) => `[[views]]\nid = "v${i}"\nname = "V${i}"\n`).join("");
    expect(only(`schema = 1\n${rows}`)).toEqual(["views.toml: file: more than 1024 views"]);
  });

  it.each([
    ['views = "x"', "views must be array of tables"],
    ["views = [1]", "views must be array of tables"],
    ['icons = "x"', "icons must be table"],
    ["default = 3", "default must be string"],
  ])("types: %s", (line, problem) => {
    expect(only(`schema = 1\n${line}\n`)).toEqual([`views.toml: file: ${problem}`]);
  });

  it("default must name a view", () => {
    expect(only(`schema = 1\ndefault = "nope"\n[[views]]\n${ok}\n`)).toEqual([
      'views.toml: file: default "nope" does not exist',
    ]);
  });

  it("collects every error, not the first", () => {
    expect(only(`schema = 2\n[[views]]\nid = "all"\n[[views]]\nid = "B!"\nname = "B"\n`)).toEqual([
      "views.toml: file: schema must be 1",
      'views.toml: view "all": id "all" is reserved',
      'views.toml: view "all": name is required',
      'views.toml: view #2: id "B!" is not a valid view id',
    ]);
  });
});

describe("readViewsFile: per view", () => {
  it.each([
    [`name = "A"`, "view #1: id is required"],
    [`id = 3\nname = "A"`, "view #1: id must be string"],
    [`id = "Bad_Id"\nname = "A"`, 'view #1: id "Bad_Id" is not a valid view id'],
    [`id = "all"\nname = "A"`, 'view "all": id "all" is reserved'],
    [`id = "a"`, 'view "a": name is required'],
    [`id = "a"\nname = 5`, 'view "a": name must be string'],
    [`id = "a"\nname = ""`, 'view "a": name is empty'],
    [`id = "a"\nname = "${"n".repeat(65)}"`, 'view "a": name is longer than 64 characters'],
    [`id = "a"\nname = "A"\ndescription = "${"d".repeat(281)}"`, 'view "a": description is longer than 280 characters'],
    [`id = "a"\nname = "A"\ndescription = 1`, 'view "a": description must be string'],
    [`id = "a"\nname = "A"\nparent = 1`, 'view "a": parent must be string'],
    [`id = "a"\nname = "A"\nparent = "ghost"`, 'view "a": parent "ghost" does not exist'],
    [`id = "a"\nname = "A"\nparent = "a"`, 'view "a": parent "a" is its own parent'],
    [`id = "a"\nname = "A"\ninclude = "x"`, 'view "a": include must be array of strings'],
    [`id = "a"\nname = "A"\nexclude = [1]`, 'view "a": exclude must be array of strings'],
    [`id = "a"\nname = "A"\ninclude = [${Array.from({ length: 17 }, (_, i) => `"p${i}"`)}]`, 'view "a": include has more than 16 patterns'],
    [`id = "a"\nname = "A"\nexclude = [${Array.from({ length: 17 }, (_, i) => `"p${i}"`)}]`, 'view "a": exclude has more than 16 patterns'],
    [`id = "a"\nname = "A"\nicon = "x-gone"`, 'view "a": icon "x-gone" is not declared in [icons]'],
    [`id = "a"\nname = "A"\nicon = 4`, 'view "a": icon must be string'],
    [`id = "a"\nname = "A"\ncollapsed = "yes"`, 'view "a": collapsed must be boolean'],
    [`id = "a"\nname = "A"\nicon = "Not Ok"`, 'view "a": icon must be 1 to 32 characters of a-z, 0-9 and -'],
  ])("%#", (body, message) => {
    expect(only(V(body))).toEqual([`views.toml: ${message}`]);
  });

  it("reads collapsed, false when unset", () => {
    const read = readViewsFile(tree({ "views.toml": `${V(`${ok}\ncollapsed = true`)}[[views]]\nid = "b"\nname = "B"\n` }), { registryAlias: null });
    expect(read.warnings).toEqual([]);
    expect(read.file?.views.map((v) => v.collapsed)).toEqual([true, false]);
  });

  it("refuses an id equal to the registry alias", () => {
    expect(only(V(`id = "acme"\nname = "A"`), "acme")).toEqual([
      "views.toml: view \"acme\": id \"acme\" is this index's registry alias in index.config.json; the copied command could not add both",
    ]);
  });

  it("refuses a duplicate id on the second table", () => {
    expect(only(`${V(ok)}[[views]]\nid = "a"\nname = "B"\n`)).toEqual(['views.toml: view "a": id "a" is used twice']);
  });

  it.each([
    ["U+200B (Cf)", 0x200b],
    ["U+E000 (Co)", 0xe000],
    ["U+2028 (Zl)", 0x2028],
    ["U+0007 (Cc)", 7],
  ])("name with %s", (_label, point) => {
    const escaped = `\\u${point.toString(16).padStart(4, "0")}`; // TOML escape: no raw character in source
    expect(only(V(`id = "a"\nname = "x${escaped}y"`))).toEqual([
      'views.toml: view "a": name holds a control, format, private-use or unassigned character',
    ]);
  });

  it("description holds the same character rule", () => {
    expect(only(V(`id = "a"\nname = "A"\ndescription = "x\\u200b"`))).toEqual([
      'views.toml: view "a": description holds a control, format, private-use or unassigned character',
    ]);
  });

  it("counts a name in code points", () => {
    expect(only(V(`id = "a"\nname = "${cp(0x1f600).repeat(64)}"`))).toEqual([]);
  });

  it("refuses a sibling name used twice, not the same name under another parent", () => {
    const two = (parentOfB: string) =>
      `${V(ok)}[[views]]\nid = "b"\nname = "A"\n${parentOfB}[[views]]\nid = "c"\nparent = "a"\nname = "A"\n`;
    expect(only(two(""))).toEqual(['views.toml: view "b": name "A" is used twice under the same parent']);
    expect(only(two('parent = "a"\n'))).toEqual(['views.toml: view "c": name "A" is used twice under the same parent']);
  });

  it("names a parent loop once, on the first member", () => {
    const rows = [["a", "c"], ["b", "a"], ["c", "b"], ["d", "a"]]
      .map(([id, parent]) => `[[views]]\nid = "${id}"\nname = "${id}"\nparent = "${parent}"\n`)
      .join("");
    expect(only(`schema = 1\n${rows}`)).toEqual(['views.toml: view "a": parent chain loops: a → c → b → a']);
  });

  it("refuses depth 6 and accepts depth 5", () => {
    const chain = (n: number) =>
      "schema = 1\n" +
      Array.from({ length: n }, (_, i) => `[[views]]\nid = "v${i}"\nname = "V${i}"\n${i > 0 ? `parent = "v${i - 1}"\n` : ""}`).join("");
    expect(only(chain(5))).toEqual([]);
    expect(only(chain(6))).toEqual(['views.toml: view "v5": parent chain is deeper than 5 levels']);
  });

  // These wait on validateViewPattern in glob.ts.
  it("names the rule a pattern breaks, with the pattern text", () => {
    expect(only(V(`id = "a"\nname = "A"\ninclude = ["-x"]\nexclude = ["a b"]`))).toEqual([
      'views.toml: view "a": include pattern "-x": starts with -',
      'views.toml: view "a": exclude pattern "a b": character not allowed',
    ]);
  });

  it("falls back to the position in the subject when the id is unusable", () => {
    expect(only(`schema = 1\n[[views]]\nname = "A"\ninclude = ["-x"]\n`)).toEqual([
      "views.toml: view #1: id is required",
      'views.toml: view #1: include pattern "-x": starts with -',
    ]);
  });
});

describe("readViewsFile: warnings", () => {
  it("unknown keys", () => {
    expect(warningsOf(`schema = 1\nfoo = 1\n[[views]]\n${ok}\ncolor = "red"\n`)).toEqual([
      "views.toml sets foo, which nothing reads",
      "views.toml sets views[1].color, which nothing reads",
    ]);
  });

  it("unknown built-in icon, but not a known one", () => {
    expect(warningsOf(V(`${ok}\nicon = "dragon"`))).toEqual(['view "a": icon "dragon" is unknown here; showing folder']);
    expect(warningsOf(V(`${ok}\nicon = "rocket"`))).toEqual([]);
  });

  const tower = (aInclude: string, bInclude: string) =>
    `schema = 1\n[[views]]\nid = "a"\nname = "A"\n${aInclude}[[views]]\nid = "b"\nparent = "a"\nname = "B"\n${bInclude}`;
  const mirror = 'view "b" has no include, nor does any view below it, so it shows the whole index, more than its parent "a"';

  it("a view with no include below a parent that has one shows more than its parent", () => {
    expect(warningsOf(tower('include = ["acme/*"]\n', ""))).toEqual([mirror]);
    expect(warningsOf(tower("", 'include = ["acme/*"]\n'))).toEqual([]);
  });

  it("the mirror warning is silent when a view below has an include, or the parent shows everything too", () => {
    const toml = `${tower("", "")}[[views]]\nid = "c"\nparent = "b"\nname = "C"\ninclude = ["acme/*"]\n`;
    expect(warningsOf(toml)).toEqual([]);
    expect(warningsOf(tower("", ""))).toEqual([]);
  });
});

describe("readViewsFile: the effective include cap", () => {
  const list = (tag: string, n: number): string => `[${Array.from({ length: n }, (_, i) => `"${tag}/${i}"`).join(", ")}]`;
  const root = (kids: number[]): string =>
    `schema = 1\n[[views]]\nid = "root"\nname = "Root"\n${kids
      .map((n, i) => `[[views]]\nid = "k${i}"\nparent = "root"\nname = "K${i}"\ninclude = ${list(`k${i}`, n)}\n`)
      .join("")}`;

  it("builds a root whose subtree totals exactly 80", () => {
    expect(only(root([16, 16, 16, 16, 16]))).toEqual([]);
  });

  it("refuses 81, naming the view", () => {
    expect(only(root([16, 16, 16, 16, 16, 1]))).toEqual([
      "views.toml: view \"root\": effective include has more than 80 patterns (its own and every view's below it)",
    ]);
  });
});

describe("readViewsFile: icons", () => {
  const withIcon = (value: string, files: Files = {}, extra = ""): string[] =>
    errorsOf({ "views.toml": `schema = 1\n[icons]\nx-a = "${value}"\n${extra}`, ...files });

  it("reads a PNG and a WebP", () => {
    const root = tree({
      "views.toml": 'schema = 1\n[icons]\nx-a = "views/icons/a.png"\nx-b = "views/icons/b.webp"\n',
      "views/icons/a.png": PNG,
      "views/icons/b.webp": WEBP,
    });
    const { file, errors } = readViewsFile(root, { registryAlias: null });
    expect(errors).toEqual([]);
    expect(file?.icons["x-a"]).toEqual({ file: "views/icons/a.png", type: "image/png", bytes: PNG });
    expect(file?.icons["x-b"]).toEqual({ file: "views/icons/b.webp", type: "image/webp", bytes: WEBP });
  });

  it.each([
    ["views/icons/missing.png", {}, "file does not exist"],
    ["views/icons/../icons/a.png", { "views/icons/a.png": PNG }, "path must not hold .."],
    ["views\\\\icons\\\\a.png", {}, "path must not hold a backslash"],
    ["views/icons/a.gif", { "views/icons/a.gif": PNG }, "path must be views/icons/<file>.png or views/icons/<file>.webp"],
    ["views/icons/sub/a.png", {}, "path must be views/icons/<file>.png or views/icons/<file>.webp"],
    ["icons/a.png", {}, "path must be views/icons/<file>.png or views/icons/<file>.webp"],
    ["views/icons/.hidden.png", {}, "path must be views/icons/<file>.png or views/icons/<file>.webp"],
    ["views/icons/a.png", { "views/icons/a.png": Buffer.alloc(32 * 1024 + 1, 1) }, "file is larger than 32 KiB"],
    ["views/icons/a.png", { "views/icons/a.png": WEBP }, "file content is not a png"],
    ["views/icons/a.webp", { "views/icons/a.webp": PNG }, "file content is not a webp"],
    ["views/icons/a.png", { "views/icons/a.png": "" }, "file content is not a png"],
  ] as [string, Files, string][])("%s", (value, files, problem) => {
    expect(withIcon(value, files)).toEqual([`views.toml: icons."x-a": ${problem}`]);
  });

  it("checks the size before the magic bytes", () => {
    const big = Buffer.concat([PNG, Buffer.alloc(32 * 1024)]);
    expect(withIcon("views/icons/a.png", { "views/icons/a.png": big })).toEqual([
      'views.toml: icons."x-a": file is larger than 32 KiB',
    ]);
  });

  it("accepts exactly 32 KiB", () => {
    const exact = Buffer.concat([PNG, Buffer.alloc(32 * 1024 - PNG.length)]);
    expect(withIcon("views/icons/a.png", { "views/icons/a.png": exact })).toEqual([]);
  });

  it("refuses a key outside the grammar and a non-string value", () => {
    expect(errorsOf({ "views.toml": 'schema = 1\n[icons]\nbad = "views/icons/a.png"\nx-c = 3\n' })).toEqual([
      'views.toml: icons."bad": name must be x- followed by 1 to 30 characters of a-z, 0-9 and -',
      'views.toml: icons."x-c": must be string',
    ]);
  });

  it("refuses more than 64 entries", () => {
    const entries = Array.from({ length: 65 }, (_, i) => `x-i${i} = "views/icons/a.png"`).join("\n");
    expect(errorsOf({ "views.toml": `schema = 1\n[icons]\n${entries}\n`, "views/icons/a.png": PNG })).toEqual([
      "views.toml: file: icons has more than 64 entries",
    ]);
  });

  it("refuses a symlink leaf, even to a valid icon", () => {
    const root = tree({ "views.toml": 'schema = 1\n[icons]\nx-a = "views/icons/a.png"\n', "views/icons/real.png": PNG });
    fs.symlinkSync(path.join(root, "views/icons/real.png"), path.join(root, "views/icons/a.png"));
    expect(readViewsFile(root, { registryAlias: null }).errors.map(formatDiagnostic)).toEqual([
      'views.toml: icons."x-a": path holds a symbolic link',
    ]);
  });

  it("refuses a symlinked views/icons directory", () => {
    const root = tree({ "views.toml": 'schema = 1\n[icons]\nx-a = "views/icons/a.png"\n', "views/real/a.png": PNG });
    fs.symlinkSync(path.join(root, "views/real"), path.join(root, "views/icons"));
    expect(readViewsFile(root, { registryAlias: null }).errors.map(formatDiagnostic)).toEqual([
      'views.toml: icons."x-a": path holds a symbolic link',
    ]);
  });

  it("refuses a symlinked views directory", () => {
    const root = tree({ "views.toml": 'schema = 1\n[icons]\nx-a = "views/icons/a.png"\n', "other/icons/a.png": PNG });
    fs.symlinkSync(path.join(root, "other"), path.join(root, "views"));
    expect(readViewsFile(root, { registryAlias: null }).errors.map(formatDiagnostic)).toEqual([
      'views.toml: icons."x-a": path holds a symbolic link',
    ]);
  });

  it("a declared icon is usable by a view", () => {
    const root = tree({
      "views.toml": `schema = 1\n[icons]\nx-a = "views/icons/a.png"\n[[views]]\n${ok}\nicon = "x-a"\n`,
      "views/icons/a.png": PNG,
    });
    expect(readViewsFile(root, { registryAlias: null }).errors).toEqual([]);
  });
});

describe("readViewsFile: the 8 MiB list", () => {
  const pad = (tag: string, length: number): string => tag.padEnd(length, "x");
  const patterns = (tag: string, length: number): string =>
    `[${Array.from({ length: 16 }, (_, i) => JSON.stringify(pad(`${tag}-${i}`, length))).join(", ")}]`;

  function worst(length: number): string {
    const ancestor = (i: number) =>
      `[[views]]\nid = "a${i}"\nname = "A${i}"\n${i > 0 ? `parent = "a${i - 1}"\n` : ""}include = ${patterns(`i${i}`, length)}\nexclude = ${patterns(`e${i}`, length)}\n`;
    const leaf = (i: number) => `[[views]]\nid = "l${i}"\nparent = "a3"\nname = "L${i}"\n`;
    return `schema = 1\n${[0, 1, 2, 3].map(ancestor).join("")}${Array.from({ length: 1020 }, (_, i) => leaf(i)).join("")}`;
  }

  it("refuses a list over 8 MiB", () => {
    const errors = only(worst(200));
    expect(errors).toEqual([
      expect.stringMatching(
        /^views\.toml: file: the compiled view list is \d+ bytes, over the 8 MiB readers accept; shorten the lists of views with many descendants$/,
      ),
    ]);
  });

  it("reads the same file clean with short patterns", () => {
    expect(only(worst(8))).toEqual([]);
  });
});

describe("serializeViewList", () => {
  it("writes keys in the published order", () => {
    const list: PublishedViewList = {
      schema: 1,
      default: null,
      icons: { "x-a": { type: "image/png", path: "c/v/sha256/a.png" } },
      views: [
        {
          count: null,
          effective: { exclude: [], include: ["a"] },
          exclude: [],
          include: ["a"],
          icon: null,
          collapsed: true,
          description: null,
          name: "A",
          depth: 1,
          parent: null,
          id: "a",
        },
      ],
    };
    expect(serializeViewList(list)).toBe(
      '{"schema":1,"default":null,"icons":{"x-a":{"path":"c/v/sha256/a.png","type":"image/png"}},"views":[{"id":"a","parent":null,"depth":1,"name":"A","description":null,"icon":null,"collapsed":true,"include":["a"],"exclude":[],"effective":{"include":["a"],"exclude":[]},"count":null}]}',
    );
  });
});

describe("loadViews", () => {
  it("throws a SiteConfigError listing every error, one per line", () => {
    const root = tree({ "views.toml": 'schema = 2\n[[views]]\nid = "all"\nname = "A"\n' });
    let error: unknown;
    try {
      loadViews(root, { registryAlias: null });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SiteConfigError);
    expect((error as Error).message).toBe(
      'views.toml: file: schema must be 1\nviews.toml: view "all": id "all" is reserved',
    );
  });

  it("returns the file and its warnings, or nothing without a views.toml", () => {
    expect(loadViews(tree({}), { registryAlias: null })).toEqual({ file: null, warnings: [] });
    const loaded = loadViews(tree({ "views.toml": `foo = 1\n${V(ok)}` }), { registryAlias: null });
    expect(loaded.file?.views).toHaveLength(1);
    expect(loaded.warnings).toEqual(["views.toml sets foo, which nothing reads"]);
  });
});

describe("the layered fixture", () => {
  const dir = fileURLToPath(new URL("./fixtures/layered", import.meta.url));

  it("reads with no error and no warning", () => {
    const read = readViewsFile(dir, { registryAlias: "ghcr.io" });
    expect(read.errors).toEqual([]);
    expect(read.warnings).toEqual([]);
    expect(read.file).toEqual({
      schema: 1,
      default: "fraud",
      icons: {
        "x-acme": {
          file: "views/icons/acme.png",
          type: "image/png",
          bytes: fs.readFileSync(path.join(dir, "views/icons/acme.png")),
        },
      },
      views: [
        { id: "acme", parent: null, name: "Acme", description: null, icon: "building", collapsed: false, include: ["acme/*"], exclude: ["**/legacy-*"] },
        { id: "payments", parent: "acme", name: "Payments", description: null, icon: "x-acme", collapsed: false, include: ["acme/payments/*"], exclude: [] },
        { id: "cards", parent: "payments", name: "Cards", description: null, icon: null, collapsed: false, include: ["acme/payments/cards/*"], exclude: [] },
        { id: "fraud", parent: "cards", name: "Fraud", description: "Fraud detection team", icon: null, collapsed: false, include: ["acme/payments/cards/fraud/**"], exclude: [] },
      ],
    });
  });
});

describe("hostile file text", () => {
  it("cuts an echoed value at 40 code points", () => {
    const long = "A".repeat(5000);
    expect(only(V(`id = "${long}"\nname = "A"`))).toEqual([`views.toml: view #1: id "${"A".repeat(40)}…" is not a valid view id`]);
  });

  it("refuses a lone surrogate, which a saved view could carry and TOML cannot escape", () => {
    expect(textProblem("a\ud800", 64)).toBe("holds a control, format, private-use or unassigned character");
  });
});
