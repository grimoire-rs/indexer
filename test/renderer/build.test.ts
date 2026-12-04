// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// Real Astro builds against a fixture, then assertions over the emitted
// files. Astro builds cost seconds, so everything the renderer promises is
// checked against as few runs as possible. Two are unavoidable: the base
// path is a build-time input, so domain-rooted and subpath hosting cannot
// share one run.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build as buildCommand } from "../../src/cli/build.js";
import { buildSite, RenderInputError, stageMarketplace } from "../../src/renderer/index.js";
import type { SiteConfig } from "../../src/config.js";
import { KIND_MARKS } from "../../src/renderer/astro/components/KindMark.tsx";
import { KINDS } from "../../src/validate/core/metadata.js";
import { attr, classes, cspHash, cspPolicy, elements, type Element } from "./html.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture");

/**
 * Every shape `external` has to answer (C-008 / S-003), in one array so the
 * header's `nav` and the footer's own links are checked against identical
 * inputs — the footer is the half that changes, and a probe present in only
 * one list would gate only the other.
 *
 * Both site-root entries name something the build really emits: a link that
 * leads nowhere is C-011's subject and warns on stderr, and a fixture that
 * trips that on every build teaches nothing.
 */
const LINK_PROBES = [
  // Unset: inferred from the href's shape, which is what every config
  // written before the field existed relies on.
  { label: "docs", href: "https://docs.example.test" },
  { label: "a package", href: "/p/github.com/acme/code-review/" },
  // Set: the two cases the href's shape cannot express.
  { label: "raw logo", href: "/logo.svg", external: true },
  { label: "intranet", href: "https://intranet.example.test/", external: false },
];

const config: SiteConfig = {
  site: "https://index.example.test",
  brand: "acme package index",
  brandMark: "acme",
  logo: "/logo.svg",
  description: "Fixture index description.",
  tagline: "Fixture tagline sentence.",
  docsUrl: "https://docs.example.test",
  installDocsUrl: "https://docs.example.test/install.html",
  repoUrl: "https://github.com/acme/index",
  // Two rows, and the first names two platforms — the shape the picker
  // actually ships with, so the platform toggle is exercised at all.
  install: [
    { os: "Linux / macOS", command: "curl -LsSf https://setup.example.test/sh | sh" },
    { os: "Windows", command: "irm https://setup.example.test/ps1 | iex" },
  ],
  vscodeExtension: "acme.acme-vscode",
  registry: { alias: "acme", index: "https://index.example.test" },
  footerNote: "fixture footer note",
  nav: [...LINK_PROBES, { label: "github", href: "https://github.com/acme/index" }],
  footerLinks: [{ label: "privacy", href: "https://acme.example.test/privacy" }, ...LINK_PROBES],
  customCss: "theme.css",
};

/** The header's nav, and the footer's own links — the two link lists. */
const NAV = /<nav>([\s\S]*?)<\/nav>/;
const FOOTER_LINKS = /<p class="footer-links">([\s\S]*?)<\/p>/;

/**
 * The opening `<a …>` tag pointing at `href`, inside `region`.
 *
 * Throwing when it is absent is half the assertion: `withBase` has to have
 * applied, so a lookup for the base-prefixed href is what proves it did.
 */
function linkTag(html: string, region: RegExp, href: string): string {
  const scope = region.exec(html)?.[1];
  if (scope === undefined) throw new Error(`no ${String(region)} in this page`);
  const quoted = href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = new RegExp(`<a [^>]*href="${quoted}"[^>]*>`).exec(scope);
  if (!tag) throw new Error(`no link to ${href} in:\n${scope}`);
  return tag[0];
}

/** Everything one build leaves behind, read back. */
interface Built {
  root: string;
  outDir: string;
  indexHtml: string;
  detailHtml: string;
  bundledCss: string;
  read(rel: string): Promise<string>;
}

/** The `n`th picker's `<summary>` — the trigger carrying every glyph. */
function pickerSummary(n: number): string {
  const found = [...indexHtml.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)].map((m) => m[1]!);
  const summary = found[n];
  if (summary === undefined) throw new Error(`no picker ${n} (found ${found.length})`);
  return summary;
}

/** The `n`th picker's choices, in the order it offers them. */
function pickerNames(n: number): string[] {
  const menus = [...indexHtml.matchAll(/<ul role="menu">([\s\S]*?)<\/ul>/g)].map((m) => m[1]!);
  const menu = menus[n];
  if (menu === undefined) throw new Error(`no picker ${n} (found ${menus.length})`);
  return [...menu.matchAll(/data-os-name="([^"]+)"/g)].map((m) => m[1]!);
}

async function render(
  site: string,
  overrides: SiteConfig = {},
  /** Runs against the copied index root before the build — for sidecars a test wants present. */
  prepare?: (root: string) => Promise<void>,
): Promise<Built> {
  // The shipping shape, deliberately: a bare directory in os.tmpdir() with
  // no `node_modules` anywhere on its parent chain. `npx @grimoire-rs/indexer
  // build` runs in exactly that, with no local install — so if the renderer
  // ever roots Astro in the index repo again, every test below goes red.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "index-test-"));
  const outDir = path.join(root, "dist");
  const read = (rel: string) => fs.readFile(path.join(outDir, rel), "utf8");
  await fs.cp(FIXTURE, root, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });
  // Stand in for the data compile: all.json plus a path-addressable copy,
  // both of which must survive the render.
  await fs.rename(path.join(root, "all.json"), path.join(outDir, "all.json"));
  await fs.mkdir(path.join(outDir, "index/github.com/acme/code-review"), { recursive: true });
  await fs.writeFile(
    path.join(outDir, "index/github.com/acme/code-review/metadata.json"),
    '{"name":"code-review"}\n',
  );

  await prepare?.(root);

  // The cap has its own tests (pagecap.test.ts); these look at full content.
  await buildSite({ root, outDir, config: { ...config, site, ...overrides }, pageCap: Number.MAX_SAFE_INTEGER });

  const cssDir = path.join(outDir, "_astro");
  const cssFiles = (await fs.readdir(cssDir)).filter((f) => f.endsWith(".css"));
  // The index's own sheet (`customCss`), published beside Astro's bundle.
  const isUserCss = (f: string) => /^theme\.[0-9a-f]{16}\.css$/.test(f);
  const userCssFile = cssFiles.find(isUserCss);
  return {
    root,
    outDir,
    read,
    indexHtml: await read("index.html"),
    // Empty for an index with no packages (mode `marketplace`).
    detailHtml: await read("p/github.com/acme/code-review/index.html").catch(() => ""),
    bundledCss: (
      await Promise.all(cssFiles.filter((f) => !isUserCss(f)).map((f) => fs.readFile(path.join(cssDir, f), "utf8")))
    ).join("\n"),
    userCssFile: userCssFile ?? "",
    userCss: userCssFile ? await fs.readFile(path.join(cssDir, userCssFile), "utf8") : "",
  };
}

/** Every `.html` file a build wrote, relative to its output. */
async function htmlPages(built: Built): Promise<string[]> {
  const files = await fs.readdir(built.outDir, { recursive: true });
  return files.filter((f) => f.endsWith(".html")).sort();
}

const textOf = (el: Element) => el.childNodes.map((n) => ("value" in n ? n.value : "")).join("");

/** The `content` of the page's Content-Security-Policy meta. */
const policyOf = (html: string) =>
  attr(elements(html).find((el) => attr(el, "http-equiv")?.toLowerCase() === "content-security-policy")!, "content");

/**
 * Asserts the page's policy is the one meta, first in `<head>` (or right
 * after a leading charset declaration), with the full directive list and a
 * hash for every inline script and style — recomputed here from the page.
 * Returns how many inline blocks it covered.
 */
function expectPolicy(rel: string, html: string): number {
  const all = elements(html);
  const head = all.find((el) => el.tagName === "head")!;
  const isPolicy = (el: Element) => attr(el, "http-equiv")?.toLowerCase() === "content-security-policy";
  const children = head.childNodes.filter((n): n is Element => "tagName" in n);
  const meta = children.find(isPolicy)!;
  expect(meta, `${rel}: no policy meta in <head>`).toBeDefined();
  // Everything else keeps its order, so a leading charset stays first and the
  // policy is the first element otherwise.
  const rest = children.filter((el) => !isPolicy(el));
  const charset = rest[0]?.tagName === "meta" && attr(rest[0], "charset") !== undefined;
  expect(children.indexOf(meta), rel).toBe(charset ? 1 : 0);
  expect(all.filter(isPolicy), rel).toHaveLength(1);

  const inline = all.filter(
    (el) => el.tagName === "style" || (el.tagName === "script" && attr(el, "src") === undefined),
  );
  const hashes = (tag: string) =>
    [...new Set(inline.filter((el) => el.tagName === tag).map((el) => cspHash(textOf(el))))].sort();
  expect(attr(meta, "content"), rel).toBe(cspPolicy(hashes("script"), hashes("style")));
  return inline.length;
}

/** Where the frozen URLs and the data tree have to land, base or no base. */
const EMITTED_FILES = [
  "index.html",
  "all.json",
  "stats.json",
  "p/github.com/acme/code-review/index.html",
  "p/github.com/acme/starter-pack/index.html",
  "p/github.com/acme/old-helper/index.html",
  "p/registry.example/team/bare/index.html",
  "p/github.com/acme/tool-guard/index.html",
  "index/github.com/acme/code-review/metadata.json",
  "favicon.svg",
  // The index repo's own `public/` layer, on top of the packaged one.
  "logo.svg",
];

/**
 * Every attribute value in a document that is site-root-relative — `href`
 * and `src`, but also `content` (og:image) and the `component-url` /
 * `renderer-url` pair Astro puts on a hydrated island. Anything that starts
 * with `/` has to carry the base path; everything else already resolves.
 *
 * Deliberately still a catch-all rather than a list of URL attributes, so a
 * newly emitted one cannot slip past unprefixed. `aria-*` is the one
 * exclusion: those values are keys, ids and tokens, never paths — the search
 * box's `aria-keyshortcuts="/"` is the literal slash key, and prefixing it
 * would be nonsense.
 */
function rootRelativeUrls(html: string): string[] {
  return [...html.matchAll(/([a-z-]+)="(\/[^"]*)"/gi)]
    .filter((m) => !m[1]!.startsWith("aria-"))
    .map((m) => m[2]!);
}

/** Subpath deployment: base path `/index-repo/`. */
const SUB_SITE = "https://acme.github.io/index-repo";
const SUB_BASE = "/index-repo";

let site: Built;
let sub: Built;
// Bound to the domain-rooted build — what every assertion outside the base
// path suite is written against, and what the first-party index deploys.
let indexHtml: string;
let detailHtml: string;
let bundledCss: string;
let userCss: string;
let userCssFile: string;

const readOut = (rel: string) => site.read(rel);

describe("declared dependencies", () => {
  it("lists them in their own tab, like a bundle's members", async () => {
    const html = await readOut("p/github.com/acme/test-writer/index.html");
    expect(html).toContain('<label for="panel-dependencies"');
    const panel = html.slice(html.indexOf('id="tab-dependencies"'));
    expect(panel).toMatch(/<ul class="members"/);
    expect(panel).toContain('href="/p/github.com/acme/rust-style/"');
    // Published elsewhere: named, never linked into a 404, and says why on hover.
    expect(panel).toMatch(/<span title="not in this index"[^>]*>ext<\/span>/);
    expect(panel).toContain("ghcr.io/other/ext");
    expect(panel).not.toContain('href="/p/github.com/other');
    // Climbs above the registry, which grim refuses: named with its id as
    // written, never linked to the package it would land on by popping the host.
    expect(panel).toMatch(/<span title="not in this index"[^>]*>escape<\/span>/);
    expect(panel).toMatch(/<code[^>]*>\.\.\/\.\.\/ghcr\.io\/acme\/rust-style:1<\/code>/);
  });

  it("shows the tag a dependency is declared with, as authored, and nothing for an untagged one", async () => {
    const html = await readOut("p/github.com/acme/test-writer/index.html");
    const panel = html.slice(html.indexOf('id="tab-dependencies"'));
    // `./rust-style:1` and `ghcr.io/other/ext:1`: a version claim, printed as written.
    expect(panel).toMatch(/<code[^>]*>ghcr\.io\/acme\/rust-style:1<\/code>/);
    expect(panel).toMatch(/<code[^>]*>ghcr\.io\/other\/ext:1<\/code>/);
    // No tag: the reference alone, no colon, no empty chip.
    expect(panel).toMatch(/<code[^>]*>ghcr\.io\/other\/bare<\/code>/);
  });

  it("greys the tab for an empty list and for an unknown one, each with its reason", async () => {
    // `rust-style` declares `[]`; `code-review` carries no `requires` at all.
    const empty = await readOut("p/github.com/acme/rust-style/index.html");
    expect(empty).toMatch(/<label title="no dependencies"[^>]*>Dependencies<\/label>/);
    expect(empty).not.toContain('id="tab-dependencies"');
    const unknown = await readOut("p/github.com/acme/code-review/index.html");
    expect(unknown).toMatch(/<label title="dependencies unknown"[^>]*>Dependencies<\/label>/);
  });
});

beforeAll(async () => {
  // Sequential, not concurrent: `buildSite` chdirs into its staged dir, and
  // cwd is process-global.
  site = await render("https://index.example.test");
  sub = await render(SUB_SITE);
  ({ indexHtml, detailHtml, bundledCss, userCss, userCssFile } = site);
}, 300_000);

afterAll(async () => {
  await fs.rm(site.root, { recursive: true, force: true });
  await fs.rm(sub.root, { recursive: true, force: true });
});

describe("frozen URLs", () => {
  it("emits /p/<namespace>/<name>/ for every package", async () => {
    const all = JSON.parse(await readOut("all.json")) as { namespace: string; name: string }[];
    for (const p of all) {
      await expect(readOut(`p/${p.namespace}/${p.name}/index.html`)).resolves.toContain("<html");
    }
  });

  it("links package cards at the frozen detail URL", () => {
    expect(indexHtml).toContain('href="/p/github.com/acme/code-review/"');
  });

  // C-016. `compileIndex` writes `all.json` and is not modified by the
  // ratings feature; the render must leave its bytes alone too — key order,
  // spacing and trailing newline included, since every client parses the
  // file it is handed and mirrors copy it verbatim.
  it("republishes all.json byte-for-byte, ratings or no ratings", async () => {
    const rendered = await fs.readFile(path.join(site.outDir, "all.json"));
    // The fixture copy is what `render` moved into `outDir` before the build
    // — the "before" side of before-and-after.
    const compiled = await fs.readFile(path.join(FIXTURE, "all.json"));
    expect(rendered.toString("utf8")).toBe(compiled.toString("utf8"));
    expect(rendered.equals(compiled)).toBe(true);
    // The sidecar rides beside it rather than inside it.
    expect(rendered.toString("utf8")).not.toContain("rating");
  });

  // The sidecar has to survive the same emptying of `outDir` that `all.json`
  // does — it is published from `outDir`'s turn as the last `public/` layer,
  // so a copy ordered after `stage` would leave a 404 at a frozen URL.
  it("publishes stats.json beside all.json, carrying every key it did not write", async () => {
    const published = JSON.parse(await readOut("stats.json"));
    const source = JSON.parse(await fs.readFile(path.join(FIXTURE, ".stats.json"), "utf8"));

    // The build adds its own `updated` key and touches nothing else. The
    // document header included: re-stamping `generated_at` here would make
    // a rebuild of an unchanged index publish different bytes every time.
    expect(published.schema_version).toBe(source.schema_version);
    expect(published.generated_at).toBe(source.generated_at);
    expect(published.providers.rating).toBe(source.providers.rating);

    // Every rating survives the build's pass over the same file — the two
    // producers own one key each and neither may empty the other's.
    for (const [ref, stats] of Object.entries(source.entries) as [string, { rating?: unknown }][]) {
      if (stats.rating) expect(published.entries[ref].rating, ref).toEqual(stats.rating);
    }
    // Fields no consumer here reads still ride through — that is what makes
    // the schema additive rather than a shape this renderer defines.
    expect(published.entries["registry.example/team/bare"].downloads).toEqual({ total: 91 });
  });

  // Recency is the one stat the index derives from itself: grim publishes no
  // recency data, and `enrich` already calls `describe` per package, so this
  // is a local join with nothing to fetch.
  it("writes the updated signal from the index's own records", async () => {
    const published = JSON.parse(await readOut("stats.json"));

    expect(published.providers.updated).toBe("indexer");
    // Dated by the artifact's own commit date, beside the rating the ratings
    // job wrote for the same ref.
    expect(published.entries["ghcr.io/acme/code-review"]).toMatchObject({
      updated: { at: "2026-07-01T10:00:00+00:00" },
      rating: { up: 12 },
    });
    // No commit date to go by: the stamp `enrich` took the first time it saw
    // the current digest, which is the only date this artifact has.
    expect(published.entries["ghcr.io/acme/old-helper"].updated).toEqual({
      at: "2026-08-02T11:15:00Z",
    });
    // A ref with no date at all gets no key, never a null — same rule the
    // ratings producer follows for an unrated ref.
    expect(published.entries["registry.example/team/bare"]).not.toHaveProperty("updated");
  });

  it("keeps /all.json and the data tree Astro would otherwise empty", async () => {
    const all = JSON.parse(await readOut("all.json")) as { name: string }[];
    expect(all.map((p) => p.name)).toEqual([
      "code-review",
      "starter-pack",
      "rust-style",
      "test-writer",
      "old-helper",
      "bare",
      "tool-guard",
    ]);
    await expect(readOut("index/github.com/acme/code-review/metadata.json")).resolves.toContain(
      "code-review",
    );
  });
});

// C-015 / S-001. The join happens once, at build time, against the sidecar
// the ratings job left in the index root — the page never fetches anything.
describe("ratings", () => {
  it("joins the sidecar onto the cards by ref", () => {
    expect(indexHtml).toContain('title="47 upvotes"'); // starter-pack
    expect(indexHtml).toContain('title="12 upvotes"'); // code-review
    expect(indexHtml).toContain('title="1 upvote"'); // rust-style, singular
  });

  // No forge offers a URL that casts a vote, so the count opens the thread
  // and the extension's own `/vote` route is what actually casts one. Both
  // live on the detail page; a card is for scanning, not voting.
  it("offers both ways to vote — the thread, and the extension", async () => {
    const detail = await readOut("p/github.com/acme/code-review/index.html");
    expect(detail).toContain('href="https://github.com/acme/index/discussions/42"');
    expect(detail).toContain(
      'href="vscode://acme.acme-vscode/vote?repo=ghcr.io%2Facme%2Fcode-review"',
    );
    expect(indexHtml).not.toContain("vscode://acme.acme-vscode/vote");
  });

  // Every level of absence in one page: a ref the sidecar omits
  // (`test-writer`), a ref it carries with stats but no `rating` (`bare`),
  // and a rating for a ref that is not in the catalog at all (`acme/gone`).
  // None of them is an error, and none of them renders a zero.
  it("leaves everything else unrated, and invents no card for an unknown ref", () => {
    expect(indexHtml.match(/class="vote-count"/g)).toHaveLength(3);
    expect(indexHtml).not.toContain("acme/gone");
    expect(indexHtml).not.toContain("0 upvotes");
  });

  // Anonymous by construction: one prerendered page for every visitor, so
  // there is no "you voted" state it could be right about. Offering a way to
  // vote is not the same as claiming to know whether you have.
  it("carries no viewer state, and no forge thread id", () => {
    expect(indexHtml).not.toContain("upvoteCount");
    expect(indexHtml).not.toContain("viewerHasUpvoted");
    // The forge's own thread id is a producer detail; it stays in the
    // sidecar rather than being inlined into every page's props.
    expect(indexHtml).not.toContain("DIC_kwDO");
  });

  // The card carries the badge; the page carries the reason. `deprecated` is
  // the publisher's own message, and dropping it left the reader with the one
  // thing the badge already said.
  it("states the deprecation on the detail page, with a drawn glyph", async () => {
    const html = await readOut("p/github.com/acme/old-helper/index.html");
    const banner = /<p class="deprecated-banner"[^>]*>([\s\S]*?)<\/p>/.exec(html)![1]!;
    expect(banner.replace(/<[^>]+>/g, "").trim()).toBe(
      "deprecated: 2026-06-01 — replaced by ghcr.io/acme/code-review",
    );
    // Every icon on this site comes from one stroked set. An emoji renders
    // as a different glyph per platform and ignores the colour token.
    expect(banner).toContain("lucide-triangle-alert");
    expect(html).not.toContain("\u26a0");
  });

  it("offers rating and downloads as sort fields, and no relevance", () => {
    const menu = indexHtml.match(/<div class="sort-menu-panel"[\s\S]*?<\/div>/)![0]!;
    // Relevance is not a choice: a search ranks by it automatically.
    expect([...menu.matchAll(/<button[^>]*value="([a-z]+)"/g)].map((m) => m[1])).toEqual([
      "name",
      "updated",
      "rating",
      "downloads",
    ]);
  });
});

// The same join, one stat over. Only Artifactory exposes these counters, so an
// index with no `downloads` block renders none of this — which makes "absent
// means unknown, never zero" the property worth pinning.
describe("downloads", () => {
  it("joins the sidecar onto the cards by ref, abbreviated with the exact figure in the title", () => {
    // code-review: rated AND counted, so the two figures share a card head.
    expect(indexHtml).toContain('title="8,241 downloads"');
    expect(indexHtml).toContain(">8.2K<");
    // bare: counted and unrated — a ref carrying one stat and not the other.
    expect(indexHtml).toContain('title="91 downloads"');
  });

  // Every level of absence: refs the sidecar omits (`test-writer`), refs it
  // carries with a `rating` and no `downloads` (`starter-pack`, `rust-style`).
  // None renders a zero.
  it("leaves everything else uncounted, and renders no zero", () => {
    expect(indexHtml.match(/class="download-count"/g)).toHaveLength(2);
    expect(indexHtml).not.toContain("0 downloads");
  });

  it("gives the table its own column class, kept independent of the rating one", () => {
    // Three track lists, because a fixed `grid-template-columns` cannot have
    // each class contribute a track on its own.
    expect(bundledCss).toContain(".table.counted");
    expect(bundledCss).toContain(".table.rated.counted");
  });

  // Downloads is the FIRST of the two optional columns, so it sits at a fixed
  // track and ratings is the one that moves: 6 on its own, 7 behind downloads.
  it("puts the count ahead of the votes, and moves the votes rather than it", () => {
    // The minifier merges selectors that share a declaration, so match the
    // selector and its track separately rather than one literal string.
    const track = (selector: string): string[] =>
      [...bundledCss.matchAll(/([^{}]*)\{grid-column:(\d)\}/g)]
        .filter(([, sel]) => sel!.split(",").includes(selector))
        .map(([, , col]) => col!);

    // The narrow layout drops the description, so each track is one lower there.
    expect(track(".t-downloads").sort()).toEqual(["5", "6"]);
    expect(track(".table.rated .t-rating").sort()).toEqual(["5", "6"]);
    expect(track(".table.rated.counted .t-rating").sort()).toEqual(["6", "7"]);
  });

  // Exact figures here, not the abbreviated ones the catalog shows: the rail is
  // the precise view, and a compact column reads ragged.
  it("shows the total and the pinned release unfolded, and the rest behind", () => {
    const panel = /<section class="downloads"[\s\S]*?<\/section>/.exec(detailHtml)![0]!;
    const rows = (html: string): string[][] =>
      [...html.matchAll(/<th scope="row"[^>]*>([^<]*)<\/th><td[^>]*>([^<]*)</g)].map((m) => [
        m[1]!,
        m[2]!,
      ]);

    // `1.2.3` is this package's `version`, so it stands with the total.
    const lead = panel.slice(0, panel.indexOf("<details"));
    expect(rows(lead)).toEqual([
      ["total", "8,241"],
      ["1.2.3", "7,100"],
    ]);

    // Everything else folds away, and the summary says how much before a reader
    // opens it. No row for `latest`, `1` or `1.2` — each aliases a release
    // whose count is already one of these.
    const fold = panel.slice(panel.indexOf("<details"));
    expect(/<summary[^>]*>([\s\S]*?)<\/summary>/.exec(fold)![1]!.replace(/<[^>]+>/g, "").trim()).toBe(
      "older versions",
    );
    expect(rows(fold)).toEqual([["1.1.0", "1,141"]]);
  });

  // `<details>` cannot wrap a `<tr>`, so the unfolded rows and the folded ones
  // cannot share a table. `table-layout: fixed` is what makes the two read as
  // one: the column widths come from the rule, not from each table's content,
  // so the figures stay in one column across the seam.
  it("sizes both tables from the rule so the figures share one column", () => {
    expect(bundledCss).toMatch(/\.downloads[^{]*table[^{]*\{[^}]*table-layout:fixed/);
    expect(bundledCss).toMatch(/\.downloads[^{]*th[^{]*\{[^}]*width:55%/);
  });

  // A package published often reaches dozens of releases, and the rail is a
  // column beside the page rather than the page.
  it("caps and scrolls the opened fold, reachable from a keyboard", () => {
    const panel = /<section class="downloads"[\s\S]*?<\/section>/.exec(detailHtml)![0]!;
    const box = /<div class="dl-scroll"[^>]*>/.exec(panel)![0]!;

    // A scrollable region with no name and no tab stop cannot be reached
    // without a pointer.
    expect(box).toContain('role="region"');
    expect(box).toContain('tabindex="0"');
    expect(box).toContain("aria-label=");
    expect(bundledCss).toMatch(/\.dl-scroll[^{]*\{[^}]*max-height:18rem/);
    expect(bundledCss).toMatch(/\.dl-scroll[^{]*\{[^}]*overflow-y:auto/);
  });

  // `latest`, `1` and `1.2` alias the release whose count is already a row in
  // that table. A figure beside the pill too would read as a second, separate
  // one — and the pills are a copy control, not a data column.
  it("leaves the version pills bare", () => {
    const rail = /<aside class="detail-rail"[\s\S]*?<\/aside>/.exec(detailHtml)![0]!;
    expect(rail).not.toContain("version-downloads");
    expect(rail).not.toContain("version-pair");
  });

  // A disclosure with nothing behind it is a control that cannot do anything.
  it("offers no disclosure when the total belongs to no release", async () => {
    // `bare` carries a total and no `versions` at all — every group the producer
    // kept wore a channel tag, so there is no breakdown to fold.
    const html = await readOut("p/registry.example/team/bare/index.html");
    const panel = /<section class="downloads"[\s\S]*?<\/section>/.exec(html)![0]!;

    expect(panel).toContain("91");
    expect(panel).not.toContain("<details");
    // The same table, with the one row it has — not a second layout for one row.
    expect(panel.match(/<tr/g)).toHaveLength(1);
  });

  it("renders nothing at all for a package the sidecar does not count", async () => {
    const html = await readOut("p/github.com/acme/rust-style/index.html");
    expect(html).not.toContain(">Downloads</h2>");
    expect(html).not.toContain("version-downloads");
  });
});

// `compileIndex` writes `logo: null` for a logo that failed its byte check.
describe("a dropped logo", () => {
  it("renders the letter tile and the site's og:image", async () => {
    const html = await readOut("p/github.com/acme/rust-style/index.html");
    expect(html).toContain('class="tile letter"');
    expect(html).not.toContain("/logos/github.com/acme/rust-style");
    expect(html).toContain('<meta property="og:image" content="/logo.svg"');
  });
});

// grim derives build provenance by default and reports five more curated
// fields plus a repository-level `support` object. The index is a phone book,
// so none of it reaches `all.json` as a pointer field: it arrives through the
// enrich sidecar and is rendered on the detail page.
describe("annotation fields", () => {
  it("renders every curated field on the fully populated record", () => {
    // A skill's editor hint, beside the kind it qualifies. Not upper-cased —
    // it is a free string off the registry, not one of five known kinds.
    expect(detailHtml).toMatch(/class="badge compat[^"]*"[^>]*>claude-code, cursor</);
    // Who publishes it, as one line under the summary.
    expect(detailHtml).toMatch(/by Acme Platform Team · Acme, Inc\./);
    // The two external links, each in its own labelled row.
    expect(detailHtml).toContain('href="https://acme.example/code-review"');
    expect(detailHtml).toContain('href="https://docs.acme.example/code-review"');
    expect(detailHtml).toContain("Homepage");
    expect(detailHtml).toContain("Docs");
  });

  // A raw SHA in the rail is 40 characters nobody reads. It is useful as the
  // answer to "which commit is this", which is a tooltip, not a row.
  it("hangs the revision off the date instead of printing it", () => {
    expect(detailHtml).toMatch(
      /<time datetime="2026-07-01T10:00:00\+00:00" title="[^"]*revision 3f1c0d9a7b2e5148c6d0a94f2b7e8c1d5a6f0b39"/,
    );
    // Not as a value of its own anywhere on the page.
    expect(detailHtml).not.toMatch(/>\s*3f1c0d9a7b2e5148c6d0a94f2b7e8c1d5a6f0b39\s*</);
  });

  it("gives the support channels a block of their own, and only the ones set", async () => {
    expect(detailHtml).toContain("Get help");
    expect(detailHtml).toContain('href="https://github.com/acme/code-review/issues"');
    expect(detailHtml).toContain('href="https://acme.example/chat"');
    // A bare address is the shape a maintainer actually writes; it reaches
    // the page as the mailto it obviously is.
    expect(detailHtml).toContain('href="mailto:support@acme.example"');
    expect(detailHtml).toContain('href="https://github.com/acme/code-review/security/policy"');

    // One channel of four — the shape most repositories will have for a
    // long time. The block renders; the three unset rows do not.
    const partial = await readOut("p/github.com/acme/rust-style/index.html");
    expect(partial).toContain("Get help");
    expect(partial).toContain('href="https://github.com/acme/rust-style/security/policy"');
    expect(partial).not.toContain("Issue tracker");
    expect(partial).not.toContain("Chat");
    // Vendor with no authors: the byline prints what there is.
    expect(partial).toMatch(/by Acme, Inc\./);
  });

  // Most repositories publish no companion at all, and four dead rows are
  // worse than no block.
  it("renders no support block for a record carrying none", async () => {
    const bare = await readOut("p/registry.example/team/bare/index.html");
    expect(bare).not.toContain("Get help");
    expect(bare).not.toContain("badge compat");
    // Docs without a home page, to prove the two rows are independent.
    const docsOnly = await readOut("p/github.com/acme/test-writer/index.html");
    expect(docsOnly).toContain('href="https://docs.acme.example/test-writer"');
    expect(docsOnly).not.toContain("Homepage");
  });

  // Every one of these URLs is a string a registry handed the index, and an
  // `href` is not made safe by escaping. `old-helper` carries the hostile
  // shape on purpose.
  it("refuses a link whose scheme has no business on a package page", async () => {
    const hostile = await readOut("p/github.com/acme/old-helper/index.html");
    expect(hostile).not.toContain("javascript:");
    expect(hostile).not.toContain("Homepage");
  });

  // The card stamp and the `updated` sort key both read the derived date, so
  // an artifact with no commit date of its own still dates correctly.
  it("dates a package by the derived value, not the artifact's created", async () => {
    // Same date either way for an artifact that carries a commit date.
    expect(indexHtml).toContain('datetime="2026-07-01T10:00:00+00:00"');
    // One that carries none is dated by the stamp `enrich` took when it
    // first saw the digest. Reading `created` here would leave it undated —
    // no stamp on the card, and the bottom bucket of the `updated` sort.
    const undated = await readOut("p/github.com/acme/old-helper/index.html");
    expect(undated).toContain('datetime="2026-08-02T11:15:00Z"');
  });
});

describe("base path", () => {
  it("prefixes every root-relative URL a subpath site emits", async () => {
    const pages = [
      sub.indexHtml,
      sub.detailHtml,
      await sub.read("p/registry.example/team/bare/index.html"),
    ];
    for (const html of pages) {
      const found = rootRelativeUrls(html);
      // A page with no URLs at all would pass the loop vacuously.
      expect(found.length).toBeGreaterThan(0);
      for (const url of found) expect(url.startsWith(`${SUB_BASE}/`)).toBe(true);
    }
  });

  it("prefixes the package link, stylesheet, all.json and favicon", () => {
    expect(sub.indexHtml).toContain(`href="${SUB_BASE}/p/github.com/acme/code-review/"`);
    expect(sub.indexHtml).toMatch(
      new RegExp(`<link rel="stylesheet" href="${SUB_BASE}/_astro/[^"]+\\.css"`),
    );
    expect(sub.indexHtml).toContain(`href="${SUB_BASE}/all.json"`);
    expect(sub.indexHtml).toContain(`<code>${SUB_BASE}/all.json</code>`);
    expect(sub.indexHtml).toContain(`href="${SUB_BASE}/favicon.svg"`);
    // The brand link is the one URL that is nothing but the base.
    expect(sub.indexHtml).toContain(`<a class="brand" href="${SUB_BASE}/"`);
  });

  it("hands the base to the hydrated island too", async () => {
    // The card links are rebuilt in the browser, so the client bundle needs
    // its own copy of the prefix — without it hydration silently reverts
    // every link the server rendered.
    const chunks = (await fs.readdir(path.join(sub.outDir, "_astro"))).filter((f) =>
      f.endsWith(".js"),
    );
    const js = await Promise.all(
      chunks.map((f) => fs.readFile(path.join(sub.outDir, "_astro", f), "utf8")),
    );
    // Substring, not a quoted literal: the minifier re-quotes with backticks.
    expect(js.some((chunk) => chunk.includes(SUB_BASE))).toBe(true);
    // A surviving placeholder means `define` missed the client build — a
    // ReferenceError on hydration, and nothing here would have caught it.
    expect(js.some((chunk) => chunk.includes("__GRIMOIRE_BASE__"))).toBe(false);
  });

  it("leaves a domain-rooted site exactly where it was", () => {
    expect(indexHtml).toContain('href="/p/github.com/acme/code-review/"');
    expect(indexHtml).toMatch(/<link rel="stylesheet" href="\/_astro\/[^"]+\.css"/);
    expect(indexHtml).toContain('href="/all.json"');
    expect(indexHtml).toContain('href="/favicon.svg"');
    expect(indexHtml).toContain('<a class="brand" href="/"');
    // No `//`, no `/./` — the two ways a base join goes wrong at `/`.
    for (const url of [...rootRelativeUrls(indexHtml), ...rootRelativeUrls(detailHtml)]) {
      expect(url).not.toMatch(/^\/\/|\/\.\//);
    }
  });

  it("emits the same file tree either way", async () => {
    for (const rel of EMITTED_FILES) {
      await expect(site.read(rel)).resolves.toBeTypeOf("string");
      await expect(sub.read(rel)).resolves.toBeTypeOf("string");
    }
    // The base is a serving prefix, never a directory: nothing may nest the
    // whole site one level down.
    await expect(fs.access(path.join(sub.outDir, SUB_BASE))).rejects.toThrow();
  });
});

describe("config reaches the rendered HTML", () => {
  it("renders brand, mark, tagline and description", () => {
    expect(indexHtml).toContain("<title>acme package index</title>");
    expect(indexHtml).toContain('<span class="brand-mark">acme</span>');
    expect(indexHtml).toContain("Fixture tagline sentence.");
    expect(indexHtml).toContain('content="Fixture index description."');
  });

  // The header wordmark and the link preview want a real logo; a favicon is
  // drawn to read at 16px and is neither.
  it("shows the configured logo in the header, and prefers it for og:image", async () => {
    expect(indexHtml).toMatch(/<a class="brand"[^>]*>\s*<img class="brand-logo" src="\/logo\.svg"/);
    // Decorative — the brand text is right beside it.
    expect(indexHtml).toMatch(/<img class="brand-logo"[^>]*alt=""/);
    expect(indexHtml).toContain('<meta property="og:image" content="/logo.svg">');

    // Unset, the header is text alone and og:image falls back to the favicon.
    const plain = await render("https://index.example.test", { logo: null });
    try {
      expect(plain.indexHtml).not.toContain("brand-logo");
      expect(plain.indexHtml).toContain('<meta property="og:image" content="/favicon.svg">');
    } finally {
      await fs.rm(plain.root, { recursive: true, force: true });
    }
  }, 300_000);

  it("renders the configured nav and footer links", () => {
    expect(indexHtml).toContain('href="https://docs.example.test"');
    expect(indexHtml).toContain('href="https://github.com/acme/index"');
    expect(indexHtml).toContain('href="https://docs.example.test/install.html"');
    expect(indexHtml).toContain("fixture footer note");
    expect(indexHtml).toContain('href="/all.json"');
  });

  it("renders the configured installer one-liner", () => {
    expect(indexHtml).toContain("curl -LsSf https://setup.example.test/sh | sh");
    // The first-party defaults must not leak through when overridden.
    expect(indexHtml).not.toContain("setup.grimoire.rs");
  });

  // A row naming two platforms expands into one entry each, so "Linux / macOS"
  // plus "Windows" is a three-way picker over two commands. The scope picker
  // is the second bar, and leads with Global — someone arriving from an index
  // website wants it everywhere, and that is the scope needing no project.
  it("gives each bar its own choices, in the order it offers them", () => {
    expect(pickerNames(0)).toEqual(["Linux", "macOS", "Windows"]);
    expect(pickerNames(1)).toEqual(["Global", "Project"]);
    expect(indexHtml).toContain('data-os-pick="irm https://setup.example.test/ps1 | iex"');
    expect(indexHtml).toContain(
      // Leading, not trailing: after a long `--index <url>` the flag fell off
      // the end and switching scope read as changing nothing.
      'data-os-pick="grim --global config registry add acme --index https://index.example.test"',
    );
  });

  // The trigger carries every glyph and shows one. `hidden` is what picks it,
  // and an author `display` beats the UA sheet's `[hidden] { display: none }`
  // regardless of specificity — which is exactly how all three ended up
  // visible at once. Both halves are asserted because either alone passes
  // while the bar shows every icon.
  it("marks all but the selected glyph hidden, in every picker, and hides them", () => {
    for (const bar of [0, 1]) {
      const glyphs = [...pickerSummary(bar).matchAll(/<span class="os-glyph"[^>]*>/g)].map(
        (m) => m[0],
      );
      expect(glyphs.length, `bar ${bar}`).toBe(pickerNames(bar).length);
      expect(glyphs.filter((g) => !g.includes("hidden")), `bar ${bar}`).toHaveLength(1);
      expect(glyphs[0], `bar ${bar}`).not.toContain("hidden"); // the first choice is the default
    }
    expect(bundledCss).toMatch(/\.os-glyph\[hidden\]\s*\{\s*display:\s*none/);
  });

  // The bar states no height of its own: it comes from the command field's
  // type metrics and is pushed back out by `align-items: stretch`. Three
  // links in that chain were left to engine defaults, and each one degrades
  // the same way -- a trigger shorter than the bar, so the divider is a stub
  // and the glyph floats in the upper half of a box it should fill. Asserted
  // against the BUILT bundle, because that is what a browser reads.
  it("states the picker trigger's height rather than inferring it", () => {
    // `<details>` laying its summary out as a flex item is not something to
    // rely on; `height` holds where `align-self` never applies.
    const summary = bundledCss.match(/\.os-menu>summary\{[^}]*\}/)![0]!;
    expect(summary).toContain("align-self:stretch");
    expect(summary).toContain("height:100%");
    expect(summary).toContain("box-sizing:border-box");

    // An SVG flex item with no stated alignment is stretched on the cross
    // axis, and the `width`/`height` presentation attributes do not reliably
    // opt it out.
    expect(bundledCss).toMatch(/\.os-glyph\{[^}]*align-items:center/);
    expect(bundledCss).toMatch(/\.os-glyph\{[^}]*flex:none/);
    expect(bundledCss).toMatch(/\.os-menu>summary svg\{[^}]*flex:none/);

    // With both block edges auto, this box falls back to the static position
    // of an abspos child of a flex container -- the one placement in the bar
    // with no agreed answer.
    expect(bundledCss).toMatch(/\.cmd-icons\{[^}]*inset-block:0/);
  });

  // A copy anywhere on the page raises a toast naming what it copied — the
  // per-button check cannot say which of three adjacent buttons fired.
  it("names what each copy target puts on the clipboard", () => {
    expect(indexHtml).toContain('data-copy-name="Linux install command"');
    expect(indexHtml).toContain('data-copy-name="Global registry add command"');
    // Each bar carries the noun its picker prepends a choice to.
    expect(indexHtml).toContain('data-os-noun="install command"');
    expect(indexHtml).toContain('data-os-noun="registry add command"');
    expect(indexHtml).toContain('id="copy-toast"');
    expect(detailHtml).toContain('data-copy-name="Global add command for code-review"');
    expect(detailHtml).toContain('data-os-noun="add command for code-review"');
  });

  // Same bar as the hero's: scope picker, command, VS Code, one border. The
  // detail page had a bare field and a loose text link under the rail.
  it("builds the detail add bar the way the hero builds its own", () => {
    const bar = detailHtml.match(/<div class="cmd-bar"[\s\S]*?<\/div>/)![0]!;
    expect(bar).toContain("data-os-switch");
    expect(bar).toMatch(/<details class="os-menu">[\s\S]*<button[\s\S]*<a class="seg brand-link"/);
    // Global first and pre-selected — the cards' order, and the scope that
    // needs no project open.
    expect([...bar.matchAll(/data-os-name="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "Global",
      "Project",
    ]);
    expect(bar).toContain("grim add --global ghcr.io/acme/code-review");
    expect(bar).toContain('title="Open in VS Code"');
    // The rail link it replaced is gone, not duplicated.
    expect(detailHtml).not.toContain("vscode-link");
  });

  // The rail pairs a small muted label with a larger value. Grid's default
  // `stretch` sits each at its own box top, so the two never line up — the
  // icon makes that worse, not better, unless the row centres.
  it("gives every detail row an icon and centres the row on it", () => {
    const dl = detailHtml.match(/<dl[^>]*>([\s\S]*?)<\/dl>/)![1]!;
    const labels = [...dl.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>/g)].map((m) => m[1]!);
    expect(labels.map((l) => l.replace(/<[^>]+>/g, "").trim())).toEqual([
      "License",
      "Repository",
      "Homepage",
      "Docs",
      "Owner",
      "Updated",
    ]);
    // Icon first, so the label text of every row starts on one x.
    for (const label of labels) expect(label.trimStart()).toMatch(/^<svg/);
    expect(bundledCss).toMatch(/\bdl\[[^\]]+\]\{[^}]*align-items:\s*center/);
  });

  // `latest` is what an untagged `grim add` resolves to, so it is the strip's
  // default — and the tag never has to be spelled out, in the pill's own copy
  // or in any command its menu offers.
  it("defaults the version strip to latest and never writes the tag out", () => {
    const pills = [...detailHtml.matchAll(/<button[^>]*class="version[^"]*"[^>]*>/g)].map(
      (m) => m[0]!,
    );
    const current = pills.filter((p) => p.includes('aria-current="true"'));
    expect(current).toHaveLength(1);
    expect(current[0]).toContain('data-menu="vm-latest"');
    expect(current[0]).toContain('data-copy="ghcr.io/acme/code-review"');
    // The exact release is one of the things latest points at, not the default.
    expect(pills.find((p) => p.includes('data-menu="vm-1-2-3"'))).not.toContain("aria-current");
    expect(detailHtml).not.toContain(":latest");
  });

  // Radio tabs, so the ribbon has to switch with no script at all — the
  // checked input, not a handler, is what shows a panel.
  it("switches the main panel with a scriptless ribbon", () => {
    const main = detailHtml.match(/<main class="detail-main"[\s\S]*?<\/main>/)![0]!;
    expect([...main.matchAll(/<label for="panel-([a-z]+)"/g)].map((m) => m[1])).toEqual([
      "readme",
      "contents",
      "changelog",
    ]);
    // Always offered, greyed here: the fixture's code-review declares none.
    expect(main).toMatch(/<label title="dependencies unknown"[^>]*>Dependencies<\/label>/);
    expect(main).toMatch(/id="panel-readme"[^>]*checked/);
    expect(main).not.toContain("<details class=\"changelog\"");
    expect(bundledCss).toMatch(/#panel-readme\[[^\]]+\]:checked~#tab-readme/);
    // A README opens with its own heading; its margin on top of the panel
    // padding is what read as a hole.
    expect(bundledCss).toMatch(/\.prose\[[^\]]+\]>:first-child\{margin-block-start:0/);
  });

  // Every tab is a fixed part of the panel — one that grows a tab per package
  // is a different shape on every page. An empty tab is a bare label — no
  // radio behind it — rather than removed, and rather than clickable through
  // to an apology.
  it("greys out the tabs with nothing behind them", async () => {
    const partial = await readOut("p/github.com/acme/rust-style/index.html");
    expect(partial).toMatch(/<label title="no changelog available"[^>]*>Changelog<\/label>/);
    expect(partial).not.toContain('id="panel-changelog"');
    expect(partial).toContain('<label for="panel-readme"');
    expect(partial).not.toContain("available.");
    expect(partial).toMatch(/<label title="no changelog available" aria-disabled="true"/);
    expect(bundledCss).toMatch(/\.ribbon\[[^\]]+\] label\[[^\]]+\]\[aria-disabled=true\]\{[^}]*opacity:\.4/);
    // Greyed says "not for clicking"; the tooltip says why.
    expect(partial).toContain('title="no changelog available"');
    expect(partial).not.toContain('title="no readme available"');

    // Nothing anywhere: one statement in the middle of the panel, not three
    // tabs each denying it separately.
    const none = await readOut("p/github.com/acme/old-helper/index.html");
    expect(none).not.toContain('type="radio"');
    expect(none).toContain("No content available.");
    expect(none.match(/No \w+ available/g)).toHaveLength(1);
  });

  // A package whose README is missing must not open on a blank panel just
  // because Readme is first in the ribbon.
  it("opens on the first tab that has something", async () => {
    const noReadme = await readOut("p/registry.example/team/bare/index.html");
    expect(noReadme).not.toMatch(/id="panel-readme"[^>]*checked/);
    expect(noReadme).toMatch(/id="panel-contents"[^>]*checked/);
  });

  // What the artifact IS, as opposed to what its README claims. One shape per
  // kind family, all three from the same `enrich/<ns>/<name>/contents.*`.
  it("renders contents as prose, a member list, or highlighted JSON", async () => {
    // Between the two ids — the panel nests elements, so a lazy `</div>`
    // match would stop at the first one inside it.
    const panel = (html: string) =>
      html.slice(html.indexOf('id="tab-contents"'), html.indexOf('id="tab-changelog"'));

    // Skill: the entry-point markdown, rendered — it is instruction text.
    expect(panel(detailHtml)).toContain("The entry point the artifact ships");

    // Bundle: what installing it installs. A member of this index is a link;
    // one published elsewhere is named, never linked into a 404.
    const bundle = panel(await readOut("p/github.com/acme/starter-pack/index.html"));
    expect(bundle).toContain('href="/p/github.com/acme/code-review/"');
    expect(bundle).toContain('href="/p/github.com/acme/rust-style/"');
    expect(bundle).toContain("elsewhere");
    expect(bundle).not.toContain('href="/p/github.com/other/');
    // The relative member id resolved against the bundle's own repo.
    expect(bundle).toContain("ghcr.io/acme/code-review");

    // MCP: the descriptor, as JSON, syntax-highlighted by the same Shiki the
    // markdown fences use.
    const mcp = panel(await readOut("p/registry.example/team/bare/index.html"));
    expect(mcp).toMatch(/<pre class="astro-code[^"]*"/);
    expect(mcp).toContain("The fixture MCP server.");
    expect(mcp).toMatch(/<span class="__shiki_[a-z0-9]+">/); // tokens, not a plain block

    // Nothing to show renders no panel at all — the tab is greyed instead.
    const none = await readOut("p/github.com/acme/test-writer/index.html");
    expect(none).toContain('<label title="no contents available"');
    expect(none).not.toContain('id="tab-contents"');
  });

  // The UA marker flips between two glyphs with no in-between; a real
  // chevron rotates, and only if the marker is gone in the first place.
  it("draws the older-versions toggle as a chevron that turns", () => {
    expect(detailHtml).toMatch(/<summary[^>]*>\s*<svg/);
    expect(bundledCss).toMatch(/\.older\[[^\]]+\]>summary\[[^\]]+\]\{[^}]*list-style:none/);
    expect(bundledCss).toMatch(/::-webkit-details-marker\{display:none/);
    expect(bundledCss).toMatch(/transition:transform var\(--grim-duration-base\)/);
    // A quarter turn: closed points right at the row it opens, open points
    // down at it.
    expect(bundledCss).toMatch(/\.older\[[^\]]+\]\[open\][^{]*svg\{transform:rotate\(90deg\)/);
    // Both folds in the rail are worded identically, and neither carries a
    // count. They hold different sets — Versions keeps every tag outside the
    // cascade, rolling ones included, where Downloads keeps full releases only
    // — so two numbers a few rows apart would disagree about one package with
    // nothing on the page to explain why.
    const rail = /<aside class="detail-rail"[\s\S]*?<\/aside>/.exec(detailHtml)![0]!;
    expect(
      [...rail.matchAll(/<summary[^>]*>\s*<svg[\s\S]*?<\/svg>\s*([^<]*?)\s*<\/summary>/g)].map(
        (m) => m[1],
      ),
    ).toEqual(["older versions", "older versions"]);
  });

  // Both halves, because either alone is a dead end: the page emits the
  // parameter, the island reads it back into the facet on mount.
  //
  // `kw`, not `q`: the link applies the keyword filter rather than running a
  // text search that also sweeps descriptions. The island still accepts `q`,
  // so links shared before the change keep working.
  it("routes a keyword back to the catalog, prefiltered", async () => {
    expect(detailHtml).toContain('href="/?kw=review"');
    // No `title`: it repeated the chip's own text on every chip (page cap).
    expect(detailHtml).toMatch(/<a href="\/\?kw=review"[^>]*>review<\/a>/);
    expect(detailHtml).not.toContain('title="Find packages tagged');
    const chunks = (await fs.readdir(path.join(site.outDir, "_astro"))).filter((f) =>
      f.endsWith(".js"),
    );
    const js = await Promise.all(
      chunks.map((f) => fs.readFile(path.join(site.outDir, "_astro", f), "utf8")),
    );
    expect(js.some((chunk) => chunk.includes("URLSearchParams"))).toBe(true);
  });

  // Both of these are ordering bugs, not markup bugs: the right answer
  // arriving after the browser has painted the wrong one is the whole defect.
  it("settles the platform and the deep-linked query before first paint", () => {
    // Detection is offered to the install bar and nothing else — the scope
    // picker's choices are not platforms.
    expect(indexHtml.match(/<div [^>]*data-os-detect/g)).toHaveLength(1);
    expect(indexHtml).toMatch(/<div class="cmd-bar" data-os-switch data-os-detect/);
    // The preselect has to run in the same parse as the hero. The layout's
    // picker script is past the catalog, which is late enough to paint first.
    const preselect = indexHtml.indexOf("__grimHostOs()");
    expect(preselect).toBeGreaterThan(-1);
    expect(preselect).toBeLessThan(indexHtml.indexOf("<astro-island"));
    // One definition of the swap, called from both places.
    expect(indexHtml.match(/window\.__grimPick = /g)).toHaveLength(1);

    // The deep-linked catalog is held back by an attribute the head sets and
    // the island's first — already filtered — render drops.
    expect(indexHtml).toContain('<section class="catalog"');
    expect(indexHtml).toContain('dataset.query = ""');
    expect(bundledCss).toMatch(/:root\[data-query\] \.catalog\{visibility:hidden/);
    // Every input the island re-renders from is a reason to hold the paint.
    // Miss one — `view` was the miss — and the server's cards paint, then
    // flip to the stored table.
    expect(indexHtml).toContain('["sort", "dir", "deprecated", "view"]');
    // The view keys are not here: an index with views holds the list by its own gate (`data-view-wrong`).
    expect(indexHtml).toContain('["q", "kind", "kw"].some((k) => view.get(k))');
  });

  // Shiki, configured rather than replaced. One theme left every block dark
  // on a light page; a pair writes both colours per token and the stylesheet
  // picks. The `<Code>` component and the markdown pipeline share the pair,
  // so a JSON descriptor and a README fence cannot end up on different ones.
  it("themes code blocks for both schemes and makes them copyable", async () => {
    // A fence inside rendered markdown…
    const fenced = await readOut("p/github.com/acme/starter-pack/index.html");
    expect(fenced).toMatch(/<pre class="astro-code[^"]*__shiki_[a-z0-9]+[^"]*"/);
    // …and the JSON the `<Code>` component renders, on the same pair.
    const mcp = await readOut("p/registry.example/team/bare/index.html");
    expect(mcp).toMatch(/<pre class="astro-code[^"]*__shiki_[a-z0-9]+[^"]*"/);
    // Both colours of the pair are in the linked sheet, one per token class.
    expect(bundledCss).toMatch(/\.__shiki_[a-z0-9]+\{[^}]*color:#[0-9a-f]+;--shiki-dark:#[0-9a-f]+/i);

    expect(bundledCss).toMatch(/\.astro-code\{[^}]*border-radius:var\(--grim-radius-control\)/);
    expect(bundledCss).toMatch(/:root\[data-theme=dark\][^{]*\.astro-code[^{]*\{[^}]*--shiki-dark/);
    // Injected, because the blocks come out of Shiki inside rendered
    // markdown — there is no authored markup to hang a button on. It joins
    // the one clipboard path by carrying `data-copy`, like every other.
    // The body script is a bundled module, not inline text on every page.
    const layoutModule = (await fs.readdir(path.join(site.outDir, "_astro"))).find((f) =>
      /^Base\.astro_astro_type_script_index_0_lang\..*\.js$/.test(f),
    )!;
    const layoutJs = await fs.readFile(path.join(site.outDir, "_astro", layoutModule), "utf8");
    expect(detailHtml).toContain(`src="/_astro/${layoutModule}"`);
    // Minified by the bundler: quotes become backticks and `btn` is renamed.
    expect(layoutJs).toMatch(/className=`code-copy`/);
    // A block `CodeBlock.astro` rendered names itself; a markdown fence,
    // which has no markup to name itself with, falls back.
    expect(layoutJs).toMatch(/copyName\|\|`code block`/);
  });

  // `CodeBlock.astro` is the reusable half of the above: an index's own page
  // gets the site's code styling, the same copy button, and a VS Code link if
  // it wants one. The detail page's contents descriptor is what renders it
  // here — everything asserted below is markup the component shipped, not
  // markup the injector built.
  it("ships a reusable code block with an action slot", async () => {
    const mcp = await readOut("p/registry.example/team/bare/index.html");
    expect(mcp).toMatch(
      /<div class="code-block" data-slot="code-block" data-copy-name="contents">/,
    );
    // The slot the injector fills, present before any script runs — so the
    // button lands beside a VS Code link instead of on top of it.
    expect(mcp).toContain('<span class="code-actions">');
    // One wrapper, not two: the injector adopts this one rather than nesting
    // a second positioning context around the same `<pre>`.
    expect(mcp.match(/class="code-block"/g)).toHaveLength(1);
    // Both buttons share one box, and the row is what is positioned.
    expect(bundledCss).toMatch(/\.code-actions\{[^}]*position:absolute/);
    expect(bundledCss).toMatch(/\.code-copy,\.code-vscode\{/);
  });

  // The card's keyword row is one chip tall and clips the rest. The detail
  // page has a `.keywords` list too, with bigger chips that wrap; an unscoped
  // card rule clamped it to the card's height and cut its chips off.
  it("clamps only the card's keyword row, never the detail page's", () => {
    expect(bundledCss).toMatch(/\.card \.keywords\{[^}]*height:/);
    expect(bundledCss).not.toMatch(/(^|[},])\.keywords\{[^}]*height:/);
  });

  // An earlier cut moved the whole space scale from `:root`, which shifted
  // the header, the hero and the toolbar and barely moved the cards — the
  // steps a card spends are 5 and 6, the ones the chrome spends are 7 to 9.
  // So the assertion is about SCOPE: compact may only reach the results.
  it("confines compact density to the results, never the page", () => {
    const rules = [...bundledCss.matchAll(/\[data-density=("compact"|compact)\][^{]*\{[^}]*\}/g)].map(
      (m) => m[0]!,
    );
    expect(rules.length).toBeGreaterThan(0);
    // Every rule is scoped to a results container. A bare `[data-density]`
    // selector, or one on `:root`/`body`/`.catalog`, is the regression.
    for (const rule of rules) {
      const selector = rule.slice(0, rule.indexOf("{"));
      expect(selector, rule).toMatch(/\.grid|\.card|\.table/);
    }
    // And it reassigns no token — an index that retunes the space scale
    // keeps its own values inside the cards.
    expect(rules.join("")).not.toMatch(/--grim-[a-z0-9-]+\s*:/);
    // It has to actually do something to a card, or the control is a lie.
    expect(rules.join("")).toMatch(/grid-template-columns:repeat\(auto-fill,minmax\(16rem/);
  });

  // A row that clips eats whatever sits at its end first, so a disclosure in
  // the same flow as the chips is the first thing to disappear -- which is
  // precisely why a trailing "+N" chip was rejected when the clip landed.
  // Two tracks is what makes the control survivable; asserted against the
  // built bundle because a flow regression here is silent and only shows on
  // a card narrow enough to clip.
  it("gives the keyword disclosure a track the clip cannot reach", () => {
    const row = bundledCss.match(/\.card \.keywords\{[^}]*\}/)![0]!;
    expect(row).toContain("grid");
    expect(row).toMatch(/grid-template-columns:minmax\(0,\s*1fr\) auto/);
    // The chips keep their own clipping box, one row tall, inside track one.
    expect(bundledCss).toMatch(/\.card \.keyword-chips\{[^}]*overflow:hidden/);
    // Expanding is the row's height giving way, nothing else.
    expect(bundledCss).toMatch(/\.card \.keywords\[data-expanded\]\{[^}]*height:auto/);
  });

  // The row sits on a layer above the card's own full-card link, so every
  // pixel of it -- the gaps, the empty tail of a short row, the chips
  // wrapper itself -- swallowed the click and, through
  // `:has(.keywords :hover)`, killed the card's hover with it. Only the
  // controls are a target; the rest is scenery.
  it("lets the card have back every part of the keyword row that is not a control", () => {
    expect(bundledCss).toMatch(/\.card \.keywords[^{]*\{[^}]*pointer-events:none/);
    expect(bundledCss).toMatch(/\.card \.keyword-chips[^{]*\{[^}]*pointer-events:none/);
    expect(bundledCss).toMatch(/\.card \.keywords button\{[^}]*pointer-events:auto/);
    // Scoped to `button` on purpose: the "no keywords" placeholder is a
    // `<span>`, and handing it pointer events would make an inert label
    // look like a facet.
    expect(bundledCss).not.toMatch(/\.card \.keywords \.chip\{[^}]*pointer-events:auto/);
  });

  // Swapping one glyph for another flickered and read as a third chip. A
  // chevron that turns over is the same object in a new position, which is
  // what makes the state legible rather than merely different.
  it("turns the disclosure over rather than swapping its glyph", () => {
    expect(bundledCss).toMatch(/\.card \.keywords\[data-expanded\] \.keyword-more svg\{[^}]*rotate\(180deg\)/);
    expect(bundledCss).toMatch(/\.keyword-more svg\{[^}]*transition:transform/);
    // And it is not dressed as a chip -- that was what made it read as one
    // more keyword.
    // The minifier rewrites `background: none` to `background: 0 0`.
    expect(bundledCss).toMatch(/\.keyword-more\{[^}]*background:(none|0 0)/);
    expect(bundledCss).toMatch(/\.keyword-more\{[^}]*border:none/);
  });

  // The toolbar's filter row is a scroll container — it has to be, as a
  // backstop for the kinds overflowing on their own — and an absolutely
  // positioned panel inside one is cropped to it AND stretches its scroll
  // extent. That is a menu that opens invisibly with two stray scrollbars to
  // show for it. The top layer is the only place outside every ancestor's
  // `overflow`, so the panel is a popover, positioned against the viewport.
  it("opens the keyword overflow menu outside the toolbar's scroll container", () => {
    expect(bundledCss).toMatch(/\.filter-row\{[^}]*overflow-x:auto/);
    // One rule seats both popover menus: the keyword overflow and the sort
    // field's.
    expect(bundledCss).toMatch(/\.kw-menu-panel,\.sort-menu-panel\{[^}]*position:fixed/);
    // Undoing the UA's centring of a popover, or `left`/`top` mean nothing.
    expect(bundledCss).toMatch(/\.kw-menu-panel,\.sort-menu-panel\{[^}]*inset:auto/);
    expect(bundledCss).toMatch(/\.sort-menu-panel:popover-open\{[^}]*display:flex/);
    // `display` on the base rule would beat the UA's `display:none` and show
    // the menu while it is shut, so the flex box lives on the open state only.
    expect(bundledCss).toMatch(/\.kw-menu-panel:popover-open\{[^}]*display:flex/);
    expect(bundledCss).not.toMatch(/\.kw-menu-panel\{[^}]*position:absolute/);
  });

  // The two views share no element types, so switching repaints every item.
  // Off-screen cards skip that work; `auto` remembers each one's real height
  // once it has been rendered, so the scrollbar settles after one pass.
  it("keeps off-screen cards out of layout and paint", () => {
    expect(bundledCss).toMatch(/\.grid>li\{[^}]*content-visibility:auto/);
    expect(bundledCss).toMatch(/\.grid>li\{[^}]*contain-intrinsic-size:auto /);
  });

  // Centred, the logo tile hung off the middle of the text beside it, so a
  // long description pushed it down the header and the same package's mark sat
  // at a different height on every page.
  it("holds the detail header's logo against the title, not the description", async () => {
    expect(bundledCss).toMatch(/\.detail-head\[[^\]]+\]\{[^}]*align-items:flex-start/);
    // The tile it sits in is a fixed square whatever the logo's aspect ratio
    // is, so the mark letterboxes inside it. `cover` would crop a wide logo
    // to its middle third and nothing would say so — the dev index carries a
    // 3:1 and a 1:2.5 logo for exactly this.
    expect(bundledCss).toMatch(/\.logo-slot img\{[^}]*object-fit:contain/);
    // And no ground behind it. A logo is a designed mark already sitting on
    // one, so a tinted square framed it twice — most visibly for the many
    // logos that are themselves a rounded square. The slot reserves space and
    // draws nothing.
    expect(bundledCss).not.toMatch(/\.logo-slot\{[^}]*background/);
    // Nor a frame around a logo that failed to load. It read as a fault in the
    // layout rather than in the image; the slashed glyph is what says the load
    // failed, and the slot's `role="img"` plus its label is what announces it.
    expect(bundledCss).not.toMatch(/\.logo-slot\[data-state=broken\]\{[^}]*border/);
    // The initial-letter tile is not an exception to that: there the coloured
    // ground IS the mark, and the letter on it would be invisible without one.
    // `test-writer` is the fixture package carrying no logo at all.
    const lettered = await readOut("p/github.com/acme/test-writer/index.html");
    // The ground is a rule on the kind attribute, not an inline style.
    const kind = /class="tile letter" data-kind="([a-z]+)"/.exec(lettered)?.[1];
    expect(kind).toBeDefined();
    expect(bundledCss).toMatch(
      new RegExp(
        `\\.tile\\.letter\\)\\[data-kind=("?)${kind}\\1\\]\\{[^}]*background:var\\(--grim-color-kind-${kind}\\)`,
      ),
    );
  });

  it("attributes the renderer in the footer, and lets an index turn it off", async () => {
    // New tab, and `noopener` with it — the opened page must not get a
    // handle on this one through `window.opener`.
    expect(indexHtml).toMatch(
      /<a href="https:\/\/grimoire\.rs" target="_blank" rel="[^"]*noopener/,
    );
    // "using", not "by" — the index runner built the site, with this tool.
    expect(indexHtml).toMatch(/Built with[\s\S]*using/);

    const off = await render("https://index.example.test", { attribution: false });
    try {
      expect(off.indexHtml).not.toContain("https://grimoire.rs");
      expect(off.indexHtml).not.toContain("Built with");
      // …and nothing else about the footer moves.
      expect(off.indexHtml).toContain("fixture footer note");
    } finally {
      await fs.rm(off.root, { recursive: true, force: true });
    }
  }, 300_000);

  // The thing most indexes need in a footer is a link, not a sentence, and
  // `footerNote` is text. A privacy notice or an imprint had no home before
  // this without forking the layout.
  it("renders the index's own footer links, and none by default", async () => {
    expect(indexHtml).toMatch(
      /<a href="https:\/\/acme\.example\.test\/privacy"[^>]*>privacy<\/a>/,
    );

    const bare = await render("https://index.example.test", { footerLinks: [] });
    try {
      expect(bare.indexHtml).not.toContain("acme.example.test/privacy");
      // …and the rest of the footer is untouched.
      expect(bare.indexHtml).toContain("fixture footer note");
    } finally {
      await fs.rm(bare.root, { recursive: true, force: true });
    }
  }, 300_000);

  it("renders the add-this-index command", () => {
    expect(indexHtml).toContain(
      "grim config registry add acme --index https://index.example.test",
    );
  });

  it("uses the configured VS Code extension id on both pages", () => {
    expect(indexHtml).toContain("vscode://acme.acme-vscode/open?repo=");
    expect(detailHtml).toContain("vscode://acme.acme-vscode/open?repo=");
    expect(indexHtml).not.toContain("grimoire-rs.grimoire-vscode");
  });

  // End-to-end for the extension's `/add-registry` handler: what the page
  // emits has to survive its `parseAddRegistryLink`, which takes an https
  // locator with no embedded credentials and an alias in a fixed charset.
  // Asserted by re-parsing the rendered href rather than by string match, so
  // a change to how the query is built cannot quietly emit a dead button.
  it("offers the index as an add-registry deep link the extension accepts", () => {
    // Matched on the scheme, not on a class name: the presentation of this
    // link has moved twice, and the contract under test is the URL.
    const href = /href="(vscode:\/\/[^"]*\/add-registry[^"]*)"/.exec(indexHtml)?.[1];
    expect(href, "the add-this-index block offers a VS Code link").toBeDefined();

    const url = new URL(href!.replaceAll("&amp;", "&"));
    expect(url.protocol).toBe("vscode:");
    expect(`${url.hostname}${url.pathname}`).toBe("acme.acme-vscode/add-registry");

    const query = new URLSearchParams(url.search);
    expect(query.get("alias")).toBe("acme");
    expect(query.get("alias")).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/);
    const index = new URL(query.get("index")!);
    expect(index.protocol).toBe("https:");
    expect(index.username).toBe("");
    expect(index.origin).toBe("https://index.example.test");
  });

  it("titles the detail page with the brand and shows the enrich README", () => {
    expect(detailHtml).toContain("<title>code-review — acme package index</title>");
    expect(detailHtml).toContain("Fixture README");
    expect(detailHtml).toContain("grim add ghcr.io/acme/code-review");
  });
});

/**
 * Every `@layer grimoire { … }` body in the bundle, concatenated, by brace
 * matching.
 *
 * All of them, not the first: `bundledCss` is a join of whatever
 * `readdir` returned, so which layer block comes first is a function of how
 * the renderer's components happen to chunk. Reading only the first made this
 * assert "the tokens are in the layer" or "some component's scoped rules are
 * in the layer" depending on that, and a refactor that moved no CSS at all
 * flipped it from one to the other.
 */
function layerBody(css: string): string {
  const bodies: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf("@layer grimoire", from);
    if (at < 0) return bodies.join("");
    const open = css.indexOf("{", at);
    let depth = 0;
    let closed = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) {
        closed = i;
        break;
      }
    }
    if (closed < 0) throw new Error("unterminated @layer grimoire");
    bodies.push(css.slice(open + 1, closed));
    from = closed + 1;
  }
}

/** Everything NOT inside an `@layer grimoire { … }` block. */
function outsideLayers(css: string): string {
  const parts: string[] = [];
  let i = 0;
  for (;;) {
    const at = css.indexOf("@layer grimoire", i);
    if (at < 0) return parts.join("") + css.slice(i);
    parts.push(css.slice(i, at));
    const open = css.indexOf("{", at);
    let depth = 0;
    let end = -1;
    for (let j = open; j < css.length; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}" && --depth === 0) {
        end = j;
        break;
      }
    }
    if (end < 0) throw new Error("unterminated @layer grimoire");
    i = end + 1;
  }
}

/**
 * Every x and every y coordinate of an SVG path written with the absolute
 * commands the inlined codicons use (M, L, C, H, V, Z). Anything else throws,
 * a number straight after Z included, which would otherwise never be consumed.
 */
function pathPoints(d: string): { x: number[]; y: number[] } {
  const argc: Record<string, number> = { M: 2, L: 2, C: 6, H: 1, V: 1, Z: 0 };
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+/g) ?? [];
  const x: number[] = [];
  const y: number[] = [];
  let cmd = "";
  for (let i = 0; i < tokens.length; ) {
    const letter = /[A-Za-z]/.test(tokens[i]!);
    if (letter) cmd = tokens[i++]!;
    const n = argc[cmd];
    if (n === undefined) throw new Error(`unexpected path command ${cmd}`);
    if (n === 0) {
      if (!letter) throw new Error(`a number after ${cmd}`);
      continue;
    }
    const args = tokens.slice(i, i + n).map(Number);
    if (args.length < n || args.some(Number.isNaN)) throw new Error(`too few arguments for ${cmd}`);
    i += n;
    args.forEach((v, j) => (cmd === "H" || (cmd !== "V" && j % 2 === 0) ? x : y).push(v));
  }
  return { x, y };
}

describe("theming", () => {
  // An experimental kind gets the treatment every other kind gets: its own
  // badge colour in both schemes and its own mark, not the neutral fallback.
  it("colours and marks the hook kind like any other", async () => {
    const page = await readOut("p/github.com/acme/tool-guard/index.html");
    expect(page).toContain('class="badge kind-hook"');
    expect(bundledCss).toMatch(/\.kind-hook\{color:var\(--grim-color-kind-hook\)/);
    expect(bundledCss).toMatch(/:root\{[^}]*--grim-color-kind-hook:/);
    expect(bundledCss).toMatch(/\[data-theme=("dark"|dark)\]\{[^}]*--grim-color-kind-hook:/);
    // Every kind the gate admits has a mark; a missing one renders a word.
    for (const kind of KINDS) expect(KIND_MARKS[kind], kind).toBeDefined();
  });

  // `settings` has no page in the build fixture, so this asserts the CSS
  // and the mark only.
  it("colours and marks the settings kind", () => {
    expect(bundledCss).toMatch(/\.kind-settings\{color:var\(--grim-color-kind-settings\)/);
    expect(bundledCss).toMatch(/:root\{[^}]*--grim-color-kind-settings:/);
    expect(bundledCss).toMatch(/\[data-theme=("dark"|dark)\]\{[^}]*--grim-color-kind-settings:/);
    expect(bundledCss).toMatch(/\[data-kind=("settings"|settings)\]\{background:var\(--grim-color-kind-settings\)/);
    expect(bundledCss).toMatch(/\.t-kind\[data-kind=("settings"|settings)\]\{color:var\(--grim-color-kind-settings\)/);

    const mark = KIND_MARKS.settings;
    expect(mark).toBeDefined();
    const [bx, by, side] = mark!.box;
    expect(Math.abs(side - 12) / 12).toBeLessThan(0.1);
    const xs = mark!.paths.flatMap(({ d }) => pathPoints(d).x);
    const ys = mark!.paths.flatMap(({ d }) => pathPoints(d).y);
    // Every coordinate of the path sits inside the box…
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(bx);
    expect(Math.max(...xs)).toBeLessThanOrEqual(bx + side);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(by);
    expect(Math.max(...ys)).toBeLessThanOrEqual(by + side);
    // …and the box is centred on the glyph's extent, so the sliders sit in
    // the middle of the tile rather than against one edge.
    const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
    expect(bx + side / 2).toBeCloseTo(mid(xs), 2);
    expect(by + side / 2).toBeCloseTo(mid(ys), 2);
  });

  // `mod` has no page in the build fixture either. The plug is taller than it
  // is wide, so its box is sized by its height, not held near 12.
  it("colours and marks the mod kind", () => {
    expect(bundledCss).toMatch(/\.kind-mod\{color:var\(--grim-color-kind-mod\)/);
    expect(bundledCss).toMatch(/:root\{[^}]*--grim-color-kind-mod:/);
    expect(bundledCss).toMatch(/\[data-theme=("dark"|dark)\]\{[^}]*--grim-color-kind-mod:/);
    expect(bundledCss).toMatch(/\[data-kind=("mod"|mod)\]\{background:var\(--grim-color-kind-mod\)/);
    expect(bundledCss).toMatch(/\.t-kind\[data-kind=("mod"|mod)\]\{color:var\(--grim-color-kind-mod\)/);

    const mark = KIND_MARKS.mod;
    expect(mark).toBeDefined();
    expect(mark).not.toBe(KIND_MARKS.plugin);
    const [bx, by, side] = mark!.box;
    const xs = mark!.paths.flatMap(({ d }) => pathPoints(d).x);
    const ys = mark!.paths.flatMap(({ d }) => pathPoints(d).y);
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(bx);
    expect(Math.max(...xs)).toBeLessThanOrEqual(bx + side);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(by);
    expect(Math.max(...ys)).toBeLessThanOrEqual(by + side);
    const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
    expect(bx + side / 2).toBeCloseTo(mid(xs), 2);
    expect(by + side / 2).toBeCloseTo(mid(ys), 2);
  });

  it("refuses a mark path it cannot read instead of looping on it", () => {
    expect(pathPoints("M2 3L4 5Z")).toEqual({ x: [2, 4], y: [3, 5] });
    expect(() => pathPoints("M2 3Z4")).toThrow(/after Z/);
    expect(() => pathPoints("M2 3L4")).toThrow(/arguments/);
    expect(() => pathPoints("M2 3A1 1 0 0 1 4 5")).toThrow(/command A/);
  });

  it("emits no rule at all outside @layer grimoire", () => {
    // The check a source grep cannot fake, and the one that catches the
    // defect the layer exists to prevent: an unlayered component block is
    // scoped to `.foo[data-astro-cid-…]` — specificity (0,2,0) — which beats
    // a consumer's `.foo` in EITHER source order, so nothing about injection
    // order rescues it. Shipping `0.4.0` this leaked 9.6 KB, 40% of the
    // emitted CSS, from two component blocks that were never wrapped.
    expect(outsideLayers(bundledCss).trim()).toBe("");
  });

  it("declares every token inside @layer grimoire, in both schemes", () => {
    expect(bundledCss).toContain("@layer grimoire");
    const body = layerBody(bundledCss);
    // Both token blocks must sit inside the layer, or an unlayered user
    // override would only win in one scheme.
    expect(body).toMatch(/:root\{[^}]*--grim-color-accent:/);
    expect(body).toMatch(/\[data-theme=("dark"|dark)\]\{[^}]*--grim-color-accent:/);
    // …and nothing may declare a token outside it. `outsideLayers` rather
    // than subtracting `body`, which is now several blocks joined and so
    // matches nothing to remove.
    expect(outsideLayers(bundledCss)).not.toMatch(/--(accent|bg|fg|card|border):/);
  });

  it("lets a consumer override space and radius, not just colour", () => {
    // A token that ships but cannot be reached is the defect the layer
    // exists to prevent, and colour alone would not have caught it: these
    // two families are declared once, in `:root`, and are read by rules in
    // both the global block and a scoped component block.
    expect(userCss).toContain("--grim-space-6: 7.77rem");
    expect(userCss).toContain("--grim-radius-control: 61px");
    // Reaching them means the rules read the token rather than a literal.
    expect(bundledCss).toMatch(/var\(--grim-space-6\)/);
    expect(bundledCss).toMatch(/var\(--grim-radius-control\)/);
  });

  it("links the user CSS unlayered, after the bundled stylesheet", () => {
    expect(userCss).toContain("--grim-color-accent: rgb(1 2 3)");
    expect(userCss).toContain("--grim-color-accent: rgb(4 5 6)");
    expect(userCss).not.toContain("@layer");
    // Unlayered beats layered regardless of order, but the link is also
    // last in the document — assert the ordering that makes it obvious.
    const link = indexHtml.indexOf(`<link rel="stylesheet" href="/_astro/${userCssFile}">`);
    expect(link).toBeGreaterThan(indexHtml.indexOf('rel="stylesheet"'));
    // Linked, not inlined: the sheet's bytes are on no page.
    expect(indexHtml).not.toContain("rgb(1 2 3)");
    expect(detailHtml).not.toContain("rgb(1 2 3)");
  });
});

// A hash-based style CSP admits no `style=""` attribute, so every colour that
// used to be inline is a class rule in a stylesheet the page links.
describe("no inline styles", () => {
  const SHIKI_LINK = /^(.*)\/_astro\/shiki\.[0-9a-f]{8}\.css$/;
  const FENCE_PAGE = "p/github.com/acme/starter-pack/index.html";
  const COMMAND_PAGE = "p/registry.example/team/bare/index.html";

  async function pages(built: Built): Promise<string[]> {
    const files = await fs.readdir(built.outDir, { recursive: true });
    return files.filter((f) => f.endsWith(".html")).sort();
  }

  const shikiClasses = (html: string) => [
    ...new Set(elements(html).flatMap((el) => classes(el).filter((c) => c.startsWith("__shiki_")))),
  ];

  it("emits no style attribute on any page", async () => {
    for (const built of [site, sub]) {
      const found = await pages(built);
      expect(found.length).toBeGreaterThan(1);
      for (const rel of found) {
        const offenders = elements(await built.read(rel))
          .filter((el) => attr(el, "style") !== undefined)
          .map((el) => `<${el.tagName} class="${attr(el, "class") ?? ""}">`);
        expect(offenders, rel).toEqual([]);
      }
    }
  });

  it("highlights a markdown fence and a CodeBlock with classes", async () => {
    for (const rel of [FENCE_PAGE, COMMAND_PAGE]) {
      const html = await readOut(rel);
      const pre = elements(html).find((el) => el.tagName === "pre" && classes(el).includes("astro-code"));
      expect(pre, rel).toBeDefined();
      expect(classes(pre!).some((c) => c.startsWith("__shiki_")), rel).toBe(true);
      const tokens = elements(html).filter(
        (el) => el.tagName === "span" && classes(el).some((c) => c.startsWith("__shiki_")),
      );
      expect(tokens.length, rel).toBeGreaterThan(0);
      // The colours live in the stylesheet only.
      expect(html, rel).not.toContain("--shiki-dark:");
    }
  });

  it("links a rule for every Shiki class, on exactly the pages that use one", async () => {
    for (const [built, base] of [[site, ""], [sub, SUB_BASE]] as const) {
      const using: string[] = [];
      for (const rel of await pages(built)) {
        const html = await built.read(rel);
        const used = shikiClasses(html);
        const hrefs = elements(html)
          .filter((el) => el.tagName === "link" && attr(el, "rel") === "stylesheet")
          .map((el) => attr(el, "href")!)
          .filter((href) => SHIKI_LINK.test(href));
        if (used.length === 0) {
          expect(hrefs, rel).toEqual([]);
          continue;
        }
        using.push(rel);
        expect(hrefs, rel).toHaveLength(1);
        expect(SHIKI_LINK.exec(hrefs[0]!)?.[1], rel).toBe(base);
        const css = await built.read(hrefs[0]!.slice(base.length + 1));
        for (const cls of used) expect(css, `${rel} ${cls}`).toContain(`.${cls}{`);
      }
      expect(using).toEqual(expect.arrayContaining([FENCE_PAGE, COMMAND_PAGE]));
    }
  });
});

// ---------------------------------------------------------------------------
// C-008 / S-003 — `NavLink.external`.
//
// Two orthogonal axes, and conflating them is the defect this suite exists
// to pin: `withBase` applies to every link unconditionally (it no-ops on
// anything already absolute), while `external ?? !href.startsWith("/")`
// decides the new-tab affordance and nothing else. Asserted against the
// SUBPATH build, because that is the only one where a missing `withBase` is
// visible at all.
//
// Header and footer both, every time: the footer is the half that changes,
// so checking the header alone would gate nothing.
// ---------------------------------------------------------------------------
describe("content security policy", () => {
  it("leads every page's head with exactly the directive list and a hash for each inline block", async () => {
    let inline = 0;
    for (const built of [site, sub]) {
      const found = await htmlPages(built);
      expect(found.length).toBeGreaterThan(1);
      for (const rel of found) inline += expectPolicy(rel, await built.read(rel));
    }
    // Over a site with nothing inline the loop above would pass vacuously.
    expect(inline).toBeGreaterThan(0);
  });

  it("covers the <noscript> style, which a browser without script applies", () => {
    const style = /<noscript>\s*<style[^>]*>([\s\S]*?)<\/style>/.exec(indexHtml)?.[1];
    expect(style).toBeDefined();
    expect(policyOf(indexHtml)).toContain(cspHash(style!));
  });

  it("marks the three tabs where rendered markdown enters a package page", async () => {
    const seen = new Map<string, number>();
    for (const rel of await htmlPages(site)) {
      for (const el of elements(await site.read(rel))) {
        const id = attr(el, "id");
        if (id === "tab-readme" || id === "tab-contents" || id === "tab-changelog") {
          expect(attr(el, "data-grim-markdown"), `${rel}#${id}`).toBeDefined();
          seen.set(id, (seen.get(id) ?? 0) + 1);
        }
      }
    }
    expect([...seen.keys()].sort()).toEqual(["tab-changelog", "tab-contents", "tab-readme"]);
  });
});

describe("in-tab or new-tab links", () => {
  // Case 1 and case 2. The header keeps exactly the behaviour it had; the
  // footer — which applied no such treatment at all — now matches it.
  it("infers from the href shape when external is unset, header and footer alike", () => {
    for (const region of [NAV, FOOTER_LINKS]) {
      const internal = linkTag(sub.indexHtml, region, `${SUB_BASE}/p/github.com/acme/code-review/`);
      expect(internal).not.toContain("target=");
      expect(internal).not.toContain("rel=");

      const external = linkTag(sub.indexHtml, region, "https://docs.example.test");
      expect(external).toContain('target="_blank"');
      expect(external).toContain('rel="noopener noreferrer"');
    }
  });

  // Case 3. The one that breaks when the two axes are written as one branch:
  // guarding `withBase` on "is this internal" drops the base path here.
  it("still prefixes a site-root href that external forces into a new tab", () => {
    for (const region of [NAV, FOOTER_LINKS]) {
      const tag = linkTag(sub.indexHtml, region, `${SUB_BASE}/logo.svg`);
      expect(tag).toContain('target="_blank"');
      expect(tag).toContain('rel="noopener noreferrer"');
    }
  });

  // Case 4, and the reason the field exists at all: an absolute URL that is
  // still this site — an intranet mirror, a staging host — has no href shape
  // that says so. `??`, not `||`: `false` here is a decision, not "unset".
  it("keeps an absolute href in the tab when external is false", () => {
    for (const region of [NAV, FOOTER_LINKS]) {
      const tag = linkTag(sub.indexHtml, region, "https://intranet.example.test/");
      expect(tag).not.toContain("target=");
      expect(tag).not.toContain("rel=");
    }
  });
});

describe("input validation", () => {
  it("names the missing all.json instead of rendering an empty site", async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "index-test-"));
    try {
      await expect(buildSite({ root: empty, outDir: empty, config: {} })).rejects.toBeInstanceOf(
        RenderInputError,
      );
    } finally {
      await fs.rm(empty, { recursive: true, force: true });
    }
  });

  it("refuses a customCss path that escapes the index root", async () => {
    // `validate` builds contribution PRs, so this path is attacker-reachable.
    await expect(
      buildSite({
        root: site.root,
        outDir: site.outDir,
        config: { customCss: "../../etc/hostname" },
      }),
    ).rejects.toThrow(/customCss must stay inside/);
  });
});

describe("the island's serialized payload", () => {
  /**
   * Astro serializes island props into an attribute on `<astro-island>`, so
   * every field reaching `<Catalog>` is paid for twice on the landing page —
   * once in the server-rendered card markup, once as escaped JSON the browser
   * parses at hydration. `index.astro` projects each package through
   * `cardPackage()` first (see `astro/lib/catalog.ts`); at a corporate-sized
   * catalog that trim is 37% of the attribute and 6.6% of the whole page.
   *
   * `CardPackage` is what makes the trim enforceable — a component reaching
   * for a dropped field fails `npm run typecheck`, which `task check` runs.
   * This is the other half: the type governs what the island may READ, and
   * nothing in it governs what `index.astro` actually SENDS. Passing
   * `packages` whole still compiles, because `CatalogPackage` is assignable
   * to `CardPackage` — it just silently restores the payload. So the
   * assertion is on the emitted bytes.
   */
  const DROPPED = [
    "license",
    "authors",
    "vendor",
    "documentation",
    "compatibility",
    "revision",
    "support",
    "repository",
    "title",
    "owner",
    "schema",
    "tags",
    // Not `url`: `rating.url` is a nested key of a field the island DOES
    // ship, and a substring match cannot tell the two apart.
    "hasReadme",
    "hasChangelog",
  ];

  it("ships only the fields a card renders", () => {
    const attr = /<astro-island[^>]*\bprops="([^"]*)"/.exec(site.indexHtml)?.[1];
    expect(attr, "no <astro-island props> on the landing page").toBeDefined();
    // The attribute is HTML-escaped JSON. Astro escapes a quote as
    // `&quot;`, so that — not `&#34;` — is the form a key name takes here.
    // Both spellings are valid HTML and only one appears; the sibling
    // assertion below is what caught the wrong guess, because a
    // never-matching needle makes THIS test pass vacuously.
    const present = DROPPED.filter((key) => attr?.includes(`&quot;${key}&quot;:`));
    expect(present).toEqual([]);
  });

  it("still ships every field a card does render", () => {
    const attr = /<astro-island[^>]*\bprops="([^"]*)"/.exec(site.indexHtml)?.[1] ?? "";
    // Not the whole `CardPackage` key set: `deprecated`, `replacedBy`, `logo`
    // and `rating` are absent from a package that has none, and the fixture
    // does not carry all four on every record. These five are on every one.
    for (const key of ["name", "kind", "ref", "namespace", "description"]) {
      expect(attr, `${key} missing from the island payload`).toContain(`&quot;${key}&quot;:`);
    }
  });
});

/** The fixture's own packages, read from the file the build reads. */
const FIXTURE_PACKAGES: { namespace: string; name: string }[] = JSON.parse(
  await fs.readFile(path.join(FIXTURE, "all.json"), "utf8"),
);

describe("discovery", () => {
  /**
   * The catalog island builds a viewport's worth of cards and grows as the
   * reader scrolls, so past that first slice the landing page's own markup
   * names only some of the packages. At the fixture's size everything fits in
   * one slice, which is exactly why this asserts the CONTRACT rather than the
   * count: every package must be reachable from the landing page by some
   * route that needs no scrolling. Measured at 500 packages the card markup
   * covered 48 of them, and without the two fallbacks below that would have
   * been the whole of the landing page's link graph.
   */
  it("links every package from the landing page or the browse page it points to", async () => {
    // IX-R14: the landing page holds the first screenful of cards; `browse/`
    // (IX-R16) links every package, deprecated ones included.
    const pageHrefs = async (html: string) =>
      [...html.matchAll(/href="([^"]*\/p\/[^"]+\/)"/g)].map((m) => m[1]);
    const hrefs = new Set([
      ...(await pageHrefs(site.indexHtml)),
      ...(await pageHrefs(await site.read("browse/1/index.html"))),
    ]);
    const missing = FIXTURE_PACKAGES.filter(
      (p) => !hrefs.has(`/p/${p.namespace}/${p.name}/`),
    );
    expect(missing.map((p) => `${p.namespace}/${p.name}`)).toEqual([]);
  });

  it("retires the partial catalog for a reader with no JavaScript, and points at browse/", async () => {
    const noscript = /<noscript>[\s\S]*?<\/noscript>/.exec(site.indexHtml)?.[0];
    expect(noscript, "no <noscript> fallback on the landing page").toBeDefined();
    // Without this the reader gets the first slice of cards and a toolbar
    // that does nothing, on top of the link below it.
    expect(noscript).toMatch(/\.catalog\s*\{\s*display:\s*none/);
    expect(noscript).toContain('href="/browse/1/"');
    // The list itself: the configured notice and nav can link a package too.
    const browse = /<h1[\s\S]*?<\/ul>/.exec(await site.read("browse/1/index.html"))?.[0] ?? "";
    const linked = [...browse.matchAll(/href="([^"]*\/p\/[^"]+\/)"/g)].map((m) => m[1]);
    expect(linked.sort()).toEqual(FIXTURE_PACKAGES.map((p) => `/p/${p.namespace}/${p.name}/`).sort());
  });

  it("writes a sitemap and a robots.txt naming it", async () => {
    const sitemap = await site.read("sitemap.xml");
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    // Every package page, plus the index itself and the one browse page.
    expect(locs).toHaveLength(FIXTURE_PACKAGES.length + 2);
    expect(locs).toContain("https://index.example.test/browse/1/");
    for (const p of FIXTURE_PACKAGES) {
      expect(locs).toContain(`https://index.example.test/p/${p.namespace}/${p.name}/`);
    }
    // Absolute, as the sitemap protocol requires — a relative <loc> is
    // ignored, silently, by every consumer of the file.
    expect(locs.every((l) => l.startsWith("https://"))).toBe(true);

    const robots = await site.read("robots.txt");
    expect(robots).toContain("Sitemap: https://index.example.test/sitemap.xml");
  });
});

/**
 * The build's own stamp, which the catalog's toolbar shows as "updated …".
 *
 * It is the one value on the page that cannot be a literal in a fixture: it
 * is taken at render time, so what is pinned is its shape and where it lands.
 */
describe("the index-updated stamp", () => {
  it("reaches the toolbar as a <time> carrying the build instant", () => {
    const el = /<time class="index-updated"[^>]*>/.exec(indexHtml)?.[0];
    expect(el, "no index-updated stamp on the landing page").toBeDefined();
    // RFC 3339 UTC to the second — the same shape `stats.json`'s
    // `generated_at` carries, and what `<time datetime>` needs to be
    // machine-readable at all.
    const stamp = /datetime="([^"]*)"/.exec(el ?? "")?.[1];
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // The absolute instant is in an attribute, not only in the text: Preact
    // does not re-diff attributes while hydrating, and a reader with no
    // JavaScript never gets past the text the build wrote.
    expect(el).toContain(`title="${stamp}"`);
  });

  it("leaves `stats.json`'s own stamp alone", async () => {
    // Two timestamps, two questions. `generated_at` is carried forward across
    // builds so the published sidecar's bytes stay stable; the build stamp is
    // fresh every run. Reading the same clock must not have merged them.
    const stats = JSON.parse(await site.read("stats.json")) as { generated_at: string };
    expect(stats.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });
});

// The index's own marketplace (C-007, C-008, C-010 data and sitemap): `enrich`
// leaves an export tree under `enrich/marketplace/`, the build reads it, serves
// the logos, stages the docs for the plugin pages and lists the routes per
// site mode. What the pages print is `test/renderer/marketplace_modes.test.ts`'s.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** An export tree with plugin `hex` (README, CHANGELOG, logo) and a bare `plain`, under the index root. */
async function writeExport(root: string): Promise<void> {
  const dir = path.join(root, "enrich/marketplace");
  // C-005: a marketplace exists iff the manifest does.
  await fs.writeFile(path.join(root, "marketplace.toml"), '[marketplace]\nname = "acme-plugins"\n');
  const hex = path.join(dir, "export/claude/hex");
  await fs.mkdir(path.join(hex, "assets"), { recursive: true });
  await fs.writeFile(path.join(hex, "assets/logo.png"), PNG);
  // Not the logo the listing's plugin ships: must not be published.
  await fs.writeFile(path.join(hex, "assets/stray.png"), PNG);
  await fs.writeFile(path.join(hex, "README.md"), "![hex](assets/logo.png)\n\n# Hex swarm\n");
  await fs.writeFile(path.join(hex, "CHANGELOG.md"), "## 1.2.3\n");
  await fs.mkdir(path.join(dir, "export/.claude-plugin"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "export/.claude-plugin/marketplace.json"),
    JSON.stringify({
      name: "acme-plugins",
      plugins: [
        { name: "hex", description: "Swarm", version: "1.2.3", source: "./claude/hex" },
        { name: "plain", description: "No files", source: "./claude/plain" },
      ],
    }),
  );
}

const sitemapLocs = async (built: Built) =>
  [...(await built.read("sitemap.xml")).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

describe("the removed marketplace config key", () => {
  it("fails the build with the migration message (S-007)", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "index-s007-"));
    try {
      await fs.writeFile(
        path.join(root, "index.config.json"),
        JSON.stringify({ site: "https://index.example.test", marketplace: { url: "https://github.com/acme/m", name: "m" } }),
      );
      await expect(buildCommand(root, {})).rejects.toThrow(
        "marketplace was removed; commit marketplace.toml at the repository root",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("a package index without a marketplace", () => {
  it("emits no marketplace route, logo or sitemap entry", async () => {
    await expect(readOut("marketplace/index.html")).rejects.toThrow();
    await expect(readOut("marketplace/all.json")).rejects.toThrow();
    await expect(readOut("marketplace/logos/hex.png")).rejects.toThrow();
    // Every package page, the index and the one browse page.
    expect(await sitemapLocs(site)).toHaveLength(FIXTURE_PACKAGES.length + 2);
    expect(indexHtml).not.toContain("/marketplace/");
  });
});

describe("stageMarketplace", () => {
  const withDir = async (run: (dir: string, src: string) => Promise<void>) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "index-stage-"));
    try {
      const src = path.join(dir, "src");
      await fs.mkdir(src);
      await run(dir, src);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  };

  it("copies docs where the content collections look and the logo into the staged public/", () =>
    withDir(async (dir, src) => {
      await fs.writeFile(path.join(src, "README.md"), "README.md");
      await fs.writeFile(path.join(src, "CHANGELOG.md"), "CHANGELOG.md");
      await fs.writeFile(path.join(src, "logo.png"), PNG);
      const stage = path.join(dir, "stage");
      await stageMarketplace(
        stage,
        new Map([
          ["hex", { readme: path.join(src, "README.md"), changelog: path.join(src, "CHANGELOG.md"), logo: { ext: "png", file: path.join(src, "logo.png") } }],
          ["plain", {}],
        ]),
      );
      expect(await fs.readFile(path.join(stage, "marketplace-docs/hex/readme.md"), "utf8")).toBe("README.md");
      expect(await fs.readFile(path.join(stage, "marketplace-docs/hex/changelog.md"), "utf8")).toBe("CHANGELOG.md");
      expect(await fs.readFile(path.join(stage, "public/marketplace/logos/hex.png"))).toEqual(PNG);
      expect(await fs.readdir(path.join(stage, "marketplace-docs"))).toEqual(["hex"]);
    }));

  it("still creates the docs directory when there is nothing to stage", () =>
    withDir(async (dir) => {
      await stageMarketplace(dir, new Map());
      expect((await fs.stat(path.join(dir, "marketplace-docs"))).isDirectory()).toBe(true);
    }));

  it("points the README's own logo link at where the logo is served, base path included", () =>
    withDir(async (dir, src) => {
      await fs.writeFile(path.join(src, "README.md"), "![hex](assets/logo.svg)\n\n# Hex\n\nBody ![x](assets/other.png)\n");
      await fs.writeFile(path.join(src, "logo.png"), PNG);
      const files = new Map([["hex", { readme: path.join(src, "README.md"), logo: { ext: "png" as const, file: path.join(src, "logo.png") } }]]);
      await stageMarketplace(path.join(dir, "a"), files);
      await stageMarketplace(path.join(dir, "b"), files, "/index-repo");
      expect(await fs.readFile(path.join(dir, "a/marketplace-docs/hex/readme.md"), "utf8")).toBe(
        "![hex](/marketplace/logos/hex.png)\n\n# Hex\n\nBody ![x](assets/other.png)\n",
      );
      expect(await fs.readFile(path.join(dir, "b/marketplace-docs/hex/readme.md"), "utf8")).toContain("(/index-repo/marketplace/logos/hex.png)");
    }));

  it("points a sized <img> logo at where the logo is served and keeps its width", () =>
    withDir(async (dir, src) => {
      await fs.writeFile(path.join(src, "README.md"), '# hex\n\n<img src="assets/logo.svg" alt="hex" width="96">\n\nBody\n');
      await fs.writeFile(path.join(src, "logo.png"), PNG);
      const files = new Map([["hex", { readme: path.join(src, "README.md"), logo: { ext: "png" as const, file: path.join(src, "logo.png") } }]]);
      await stageMarketplace(path.join(dir, "a"), files, "/index-repo");
      expect(await fs.readFile(path.join(dir, "a/marketplace-docs/hex/readme.md"), "utf8")).toBe(
        '# hex\n\n<img src="/index-repo/marketplace/logos/hex.png" alt="hex" width="96">\n\nBody\n',
      );
      await stageMarketplace(path.join(dir, "b"), new Map([["hex", { readme: path.join(src, "README.md") }]]));
      expect(await fs.readFile(path.join(dir, "b/marketplace-docs/hex/readme.md"), "utf8")).not.toContain("<img");
    }));

  it("drops the README's logo line when the plugin has no valid logo to serve", () =>
    withDir(async (dir, src) => {
      await fs.writeFile(path.join(src, "README.md"), "![hex](assets/logo.png)\n# Hex\n");
      await stageMarketplace(dir, new Map([["hex", { readme: path.join(src, "README.md") }]]));
      expect(await fs.readFile(path.join(dir, "marketplace-docs/hex/readme.md"), "utf8")).toBe("# Hex\n");
    }));

  it("refuses a file that changed after it was validated: a symlink, an oversized doc, a logo that is no longer one", () =>
    withDir(async (dir, src) => {
      const secret = path.join(dir, "secret");
      await fs.writeFile(secret, "x");
      await fs.symlink(secret, path.join(src, "README.md"));
      await expect(stageMarketplace(path.join(dir, "s1"), new Map([["hex", { readme: path.join(src, "README.md") }]]))).rejects.toThrow(/README/);

      await fs.writeFile(path.join(src, "CHANGELOG.md"), Buffer.alloc(2 * 1024 * 1024, "a"));
      await expect(stageMarketplace(path.join(dir, "s2"), new Map([["hex", { changelog: path.join(src, "CHANGELOG.md") }]]))).rejects.toThrow(/CHANGELOG/);

      await fs.writeFile(path.join(src, "logo.png"), "<html><script>alert(1)</script></html>");
      await expect(
        stageMarketplace(path.join(dir, "s3"), new Map([["hex", { logo: { ext: "png" as const, file: path.join(src, "logo.png") } }]])),
      ).rejects.toThrow(/logo/);
      await expect(fs.stat(path.join(dir, "s3/public/marketplace/logos/hex.png"))).rejects.toThrow();
    }));
});

describe("an index whose marketplace only imports through a GUI (cursor)", () => {
  let built: Built;

  beforeAll(async () => {
    built = await render(SUB_SITE, {}, async (root) => {
      await fs.writeFile(path.join(root, "marketplace.toml"), '[marketplace]\nname = "acme-plugins"\n');
      const dir = path.join(root, "enrich/marketplace");
      await fs.mkdir(path.join(dir, "export/.cursor-plugin"), { recursive: true });
      await fs.writeFile(
        path.join(dir, "export/.cursor-plugin/marketplace.json"),
        JSON.stringify({ name: "acme-plugins", plugins: [{ name: "hex", description: "Swarm", source: "./cursor/hex" }] }),
      );
      await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify({ clients: ["cursor"], members: {} }));
    });
  }, 300_000);
  afterAll(async () => {
    await fs.rm(built.root, { recursive: true, force: true });
  });

  it("lists no plugin URL whose page does not exist", async () => {
    const locs = await sitemapLocs(built);
    expect(locs.filter((l) => l.includes("/marketplace/") && l !== `${SUB_SITE}/marketplace/`)).toEqual([]);
    await expect(built.read("marketplace/hex/index.html")).rejects.toThrow();
  });
});

describe("an index with packages and a marketplace (mode both)", () => {
  let built: Built;

  beforeAll(async () => {
    built = await render(SUB_SITE, {}, writeExport);
  }, 300_000);
  afterAll(async () => {
    await fs.rm(built.root, { recursive: true, force: true });
  });

  it("lists /marketplace/ and each plugin page after the packages, absolute and under the base path", async () => {
    const locs = await sitemapLocs(built);
    expect(locs).toContain(`${SUB_SITE}/`);
    expect(locs).toContain(`${SUB_SITE}/marketplace/`);
    expect(locs).toContain(`${SUB_SITE}/marketplace/hex/`);
    expect(locs).toContain(`${SUB_SITE}/marketplace/plain/`);
    expect(locs).toContain(`${SUB_SITE}/browse/1/`);
    expect(locs).toHaveLength(FIXTURE_PACKAGES.length + 5);
  });

  it("publishes the validated logo under /marketplace/logos/<plugin>.<ext>, and only that one", async () => {
    expect((await built.read("marketplace/logos/hex.png")).length).toBeGreaterThan(0);
    expect(await fs.readdir(path.join(built.outDir, "marketplace/logos"))).toEqual(["hex.png"]);
  });

  it("renders the README's own logo link at the served logo, under the base path", async () => {
    const page = await built.read("marketplace/hex/index.html");
    expect(page).toContain(`<img src="${SUB_BASE}/marketplace/logos/hex.png" alt="hex">`);
    expect(page).not.toContain("assets/logo.png");
  });

  it("gives every page, plugin pages included, its policy, and marks the plugin's markdown", async () => {
    for (const rel of await htmlPages(built)) expectPolicy(rel, await built.read(rel));
    const hex = elements(await built.read("marketplace/hex/index.html"));
    const readme = hex.find((el) => attr(el, "id") === "tab-readme");
    expect(attr(readme!, "data-grim-markdown")).toBeDefined();
  });

  // Needs the marketplace pages (I3): the record file is built from the data.
  it("hands the plugin its site logo path in the data", async () => {
    const records = JSON.parse(await built.read("marketplace/all.json"));
    expect(records).toEqual([
      expect.objectContaining({ name: "hex", logo: "/marketplace/logos/hex.png" }),
      expect.objectContaining({ name: "plain" }),
    ]);
    expect(records[1].logo).toBeUndefined();
  });
});

describe("a marketplace-only index (mode marketplace)", () => {
  let built: Built;

  beforeAll(async () => {
    built = await render("https://index.example.test", {}, async (root) => {
      await writeExport(root);
      await fs.writeFile(path.join(root, "dist/all.json"), "[]\n");
    });
  }, 300_000);
  afterAll(async () => {
    await fs.rm(built.root, { recursive: true, force: true });
  });

  it("lists / and the plugin pages, and has no /marketplace/ page or entry", async () => {
    expect(await sitemapLocs(built)).toEqual([
      "https://index.example.test/",
      "https://index.example.test/marketplace/hex/",
      "https://index.example.test/marketplace/plain/",
    ]);
    await expect(built.read("marketplace/index.html")).rejects.toThrow();
  });

  it("still publishes the logo", async () => {
    expect((await built.read("marketplace/logos/hex.png")).length).toBeGreaterThan(0);
  });
});
