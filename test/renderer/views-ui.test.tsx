// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

/**
 * Index views in the catalog island (design § 5.5, § 5.6, § 13 "Indexer, site"):
 * the tab strip, picker, notices, filtering, URL and storage wiring, the editor
 * panel and the header command bar. The view list is served by a fake `fetch`;
 * the packages are the rows of the layered fixture.
 */
import { createHash } from "node:crypto";
import { Blob as NodeBlob } from "node:buffer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Catalog from "../../src/renderer/astro/components/Catalog.js";
import type { CatalogPackage } from "../../src/renderer/types.js";

(globalThis as Record<string, unknown>).__GRIMOIRE_BASE__ = "/";

const BUILT_AT = "2026-01-01T00:00:00Z";
const golden = JSON.parse(
  readFileSync(resolve("test/views/fixtures/layered.list.json"), "utf8"),
) as Record<string, unknown>;

const ROWS = (
  JSON.parse(readFileSync(resolve("test/views/fixtures/layered.rows.json"), "utf8")) as { ref: string }[]
).map((r) => ({
  ref: r.ref,
  namespace: "github.com/acme",
  name: r.ref.split("/").at(-1)!,
  kind: "skill",
  logo: `/${r.ref.split("/").at(-1)}.svg`,
})) as unknown as CatalogPackage[];
const TOTAL = ROWS.length;

const blob = (list: unknown) => {
  const bytes = Buffer.from(JSON.stringify(list));
  return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, wire: gzipSync(bytes) };
};
const WITH_DEFAULT = blob(golden);
const NO_DEFAULT = blob({ ...golden, default: null });

/** Serves one list blob; every other URL is a 404 (a view icon, the home page). */
function serve(b: { sha256: string; wire: Buffer } | null) {
  // jsdom's Blob has no `stream()`, which the loader inflates through.
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      b && url === `/c/v/sha256/${b.sha256}.json.gz` ? new Response(new Uint8Array(b.wire)) : new Response("", { status: 404 }),
    ),
  );
}

const mounted: HTMLElement[] = [];
function mount(
  url: string,
  opts: { list?: typeof NO_DEFAULT | null; withDefault?: boolean; registry?: boolean; packages?: CatalogPackage[]; fail?: boolean; href?: string; searchDigest?: string } = {},
): HTMLElement {
  const { list = opts.withDefault ? WITH_DEFAULT : NO_DEFAULT, withDefault = false, registry = false } = opts;
  history.replaceState({}, "", url);
  if (list) {
    // Without a default the island reads the digest off the page, as it does in production.
    if (!withDefault) {
      const el = document.createElement("div");
      el.id = "grim-digests";
      el.dataset.grimViews = list.sha256;
      el.dataset.grimViewsSize = String(list.size);
      document.body.append(el);
    }
    serve(opts.fail ? null : list);
  } else serve(null);
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(host);
  const props = (
    <Catalog
      packages={opts.packages ?? ROWS}
      vscodeExtension={registry ? "grim.ext" : null}
      builtAt={BUILT_AT}
      views={withDefault && list ? { sha256: list.sha256, size: list.size, default: "fraud", defaultCount: 4, defaultName: "Fraud", defaultIcon: null } : undefined}
      registry={registry ? { alias: "acme", index: "https://idx.example" } : undefined}
      href={opts.href}
      searchDigest={opts.searchDigest}
    />
  );
  act(() => render(props, host));
  return host;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
/** The list load is a few awaits and a digest; poll for what it produces rather than guess a delay. */
// Not inside `act`: it holds renders back until it returns, and the load is what this waits for.
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const names = (host: HTMLElement) => [...host.querySelectorAll("li.card h2 a")].map((a) => a.textContent?.trim());
const notice = (host: HTMLElement) => host.querySelector(".view-notices")?.textContent ?? "";
/** The count line: what the list holds and what the view says about it. */
const countLine = (host: HTMLElement) => host.querySelector(".meta-row")?.textContent ?? "";
const strip = (host: HTMLElement) => [...host.querySelectorAll(".vt-item .vt-tab")].map((t) => t.textContent?.trim());
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());

/** The header's server-rendered registry bar, which the island reads and never rewrites. */
const bar = () => {
  document.body.insertAdjacentHTML(
    "afterbegin",
    `<div class="cmd-bar" data-os-switch data-os-noun="registry add command">
       <details class="os-menu"><summary></summary><ul>
         <li><button type="button" role="menuitemradio" aria-checked="true" data-os-pick="old global" data-os-name="Global"></button></li>
         <li><button type="button" role="menuitemradio" aria-checked="false" data-os-pick="old project" data-os-name="Project"></button></li>
       </ul></details>
       <button type="button" class="cmd-field" data-copy="old global"><code>old global</code></button>
       <a data-os-link href="vscode://old" title="Add this index via VS Code"></a>
     </div>`,
  );
  return {
    code: () => document.querySelector("code")!.textContent,
    link: () => document.querySelector<HTMLAnchorElement>("a[data-os-link]")!,
    field: () => document.querySelector<HTMLElement>(".cmd-field")!.dataset.copy,
  };
};
const button = (host: ParentNode, text: string) =>
  [...host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === text);
const tab = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll<HTMLElement>(".vt-tab")].find((b) => b.textContent?.includes(text));
const BOOKMARKS_KEY = "grim.views.v1:/:tabs";
const PINS_KEY = "grim.views.v1:/:pins";
const SAVED_KEY = "grim.views.v1:/:saved";
const LAST_KEY = "grim.views.v1:/:last";

/** jsdom has no popover API, so the picker is opened by the event a browser would send. */
const openPicker = (host: HTMLElement) =>
  act(() => {
    host.querySelector(".view-picker")!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
  });

/** Waits for the picker's chunk and the list, then opens it. */
async function opened(host: HTMLElement) {
  await until(() => expect(host.querySelector(".view-picker")).not.toBeNull());
  openPicker(host);
  await until(() => expect(host.querySelectorAll(".vp-name").length).toBeGreaterThan(0));
}

/** Opens the picker and shows every branch by searching for `name`, then returns that row's pick button. */
async function find(host: HTMLElement, name: string) {
  await opened(host);
  const input = host.querySelector<HTMLInputElement>(".vp-search")!;
  act(() => {
    input.value = name;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  return [...host.querySelectorAll<HTMLElement>(".view-picker .vp-pick")].find((b) => b.querySelector(".vp-name")?.textContent === name);
}

/** Opens the picker, then starts an empty view from its footer. */
async function newEmpty(host: HTMLElement) {
  await opened(host);
  click(host.querySelector(".vp-new"));
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  act(() => {
    for (const host of mounted.splice(0)) render(null, host);
  });
  document.body.innerHTML = "";
  history.replaceState({}, "", "/");
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("first render", () => {
  it("is the server's markup whatever the URL, default view or not", () => {
    for (const withDefault of [false, true]) {
      const server = document.createElement("div");
      history.replaceState({}, "", "/");
      render(
        <Catalog packages={ROWS} vscodeExtension={null} builtAt={BUILT_AT} views={withDefault ? { sha256: WITH_DEFAULT.sha256, size: WITH_DEFAULT.size, default: "fraud", defaultCount: 4, defaultName: "Fraud", defaultIcon: null } : undefined} />,
        server,
      );
      const first = server.innerHTML;
      render(null, server);
      history.replaceState({}, "", "/?view=cards&include=acme/*");
      const again = document.createElement("div");
      render(
        <Catalog packages={ROWS} vscodeExtension={null} builtAt={BUILT_AT} views={withDefault ? { sha256: WITH_DEFAULT.sha256, size: WITH_DEFAULT.size, default: "fraud", defaultCount: 4, defaultName: "Fraud", defaultIcon: null } : undefined} />,
        again,
      );
      expect(again.innerHTML).toBe(first);
      render(null, again);
    }
  });

  it("draws the default view's tab, selected, before the list is in", () => {
    const host = mount("/", { withDefault: true });
    expect(strip(host)).toEqual(["All", "Fraud", "Pick a view"]);
    expect(tab(host, "Fraud")!.getAttribute("aria-pressed")).toBe("true");
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("filters every card by the default view's rules before the list is in", () => {
    // The dev server and a themed index hand the island every card, so its own first render is the filtered one.
    history.replaceState({}, "", "/");
    serve(WITH_DEFAULT);
    const host = document.createElement("div");
    document.body.append(host);
    mounted.push(host);
    const fraud = (golden.views as { id: string; effective: { include: string[]; exclude: string[] } }[]).find((v) => v.id === "fraud")!;
    act(() =>
      render(
        <Catalog
          packages={ROWS}
          vscodeExtension={null}
          builtAt={BUILT_AT}
          views={{ sha256: WITH_DEFAULT.sha256, size: WITH_DEFAULT.size, default: "fraud", defaultCount: 4, defaultName: "Fraud", defaultIcon: null }}
          defaultRules={fraud.effective}
        />,
        host,
      ),
    );
    expect(names(host).sort()).toEqual(["ledger", "lint", "model", "scorer"]);
    expect(countLine(host)).toContain(`4 of ${TOTAL} packages`);
  });

  it("shows a plain namespace line on every card, with no label in front", async () => {
    const host = mount("/", { list: null });
    await settle();
    const ns = host.querySelector("li.card .card-ns")!;
    expect(ns.textContent).toBe("github.com/acme");
    expect(ns.getAttribute("title")).toBe("github.com/acme");
    expect(host.textContent).not.toMatch(/owner/i);
  });

  it("draws the strip for an index without views: All, the combo and its picker, no plus button", async () => {
    const host = mount("/", { list: null });
    await settle();
    const bar = host.querySelector(".view-strip")!;
    expect(bar.querySelector(".vt-list")!.getAttribute("role")).toBe("group");
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("true");
    expect(tab(host, "Pick a view")).toBeDefined();
    expect(bar.querySelector('button[aria-label="Choose another view"]')).not.toBeNull();
    expect(bar.querySelector('button[aria-label="New view"], .vt-new')).toBeNull();
    await opened(host);
    const picker = host.querySelector(".view-picker")!;
    expect([...picker.querySelectorAll(".vp-cap")].map((c) => c.textContent)).toEqual(["published in this index", "saved in this browser"]);
    expect(picker.textContent).toContain("None yet.");
    expect(picker.querySelector(".vp-new")!.textContent).toBe("New view");
    expect(names(host)).toHaveLength(TOTAL);
  });

  it("draws no strip on a catalog that lists plugins, not packages", async () => {
    const host = mount("/", { list: null, href: "/m/{name}/" });
    await settle();
    expect(host.querySelector(".view-strip")).toBeNull();
  });
});

describe("the held list and count (data-view-wrong)", () => {
  const held = () => document.documentElement.dataset.viewWrong !== undefined;
  beforeEach(() => {
    document.documentElement.dataset.viewWrong = "";
  });
  afterEach(() => {
    delete document.documentElement.dataset.viewWrong;
  });

  it("stays while the list is out, and drops once the view it names is resolved", async () => {
    mount("/?view=payments", { withDefault: true });
    expect(held()).toBe(true);
    await until(() => expect(held()).toBe(false));
  });

  it("drops when the list fails", async () => {
    mount("/?view=payments", { withDefault: true, fail: true });
    await until(() => expect(held()).toBe(false));
  });

  it("drops for an unknown view", async () => {
    mount("/?view=nope", { withDefault: true });
    expect(held()).toBe(true);
    await until(() => expect(held()).toBe(false));
  });

  it("drops when the search file fails", async () => {
    const host = mount("/?view=payments", { withDefault: true, searchDigest: "a".repeat(64) });
    await until(() => expect(host.querySelector(".catalog-list")).not.toBeNull());
    await until(() => expect(held()).toBe(false));
    expect(location.search).toBe("?view=payments");
  });
});

describe("strip accessibility", () => {
  it("is a labelled group of named toggle buttons, not a tablist holding non-tabs", async () => {
    localStorage.setItem(LAST_KEY, JSON.stringify("p:cards"));
    const host = mount("/");
    await until(() => expect(tab(host, "Cards")).toBeDefined());
    const bar = host.querySelector(".view-strip")!;
    expect(bar.querySelector('[role="tablist"], [role="tab"]')).toBeNull();
    expect(bar.querySelector(".vt-list")!.getAttribute("role")).toBe("group");
    for (const b of bar.querySelectorAll("button")) {
      expect((b.getAttribute("aria-label") ?? b.textContent ?? "").trim()).not.toBe("");
    }
  });

  it("gives every picker control a name and every action button a 24px tap target", async () => {
    const host = mount("/");
    await opened(host);
    for (const b of host.querySelectorAll(".view-picker button")) {
      expect((b.getAttribute("aria-label") ?? b.textContent ?? "").trim()).not.toBe("");
    }
    expect(host.querySelector(".view-picker")!.getAttribute("role")).toBe("dialog");
    expect(host.querySelector(".view-picker [role=menu], .view-picker [role=menuitem]")).toBeNull();
    const css = readFileSync(resolve("src/renderer/astro/styles/views.css"), "utf8");
    for (const sel of [".vp-act", ".vp-flip", ".vt-drop"]) {
      expect(css.match(new RegExp(`\\${sel}\\s*\\{[^}]*width: 1\\.5rem`))).not.toBeNull();
    }
  });
});

describe("selection from the URL", () => {
  it("a stored last pick shows in the combo tab, unselected, and does not select", async () => {
    localStorage.setItem(LAST_KEY, JSON.stringify("p:cards"));
    const host = mount("/");
    await until(() => expect(tab(host, "Cards")).toBeDefined());
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("true");
    const combo = tab(host, "Cards")!;
    expect(combo.getAttribute("aria-pressed")).toBe("false");
    expect(combo.closest(".vt-combo")).not.toBeNull();
    expect(names(host)).toHaveLength(TOTAL);
    expect(notice(host)).toBe("");
  });

  it("?view=cards selects it as the combo tab and says how much it hides in the count line, with no notice bar", async () => {
    const host = mount("/?view=cards");
    await until(() => expect(countLine(host)).toContain(`2 of ${TOTAL} packages`));
    expect(names(host)).toEqual(["ledger", "lint"]);
    expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true");
    expect(tab(host, "Cards")!.closest(".vt-combo")).not.toBeNull();
    expect(countLine(host)).toContain("show all packages");
    expect(countLine(host)).not.toContain("default view of this index");
    expect(host.querySelector(".view-notices")).toBeNull();
    expect(host.textContent).not.toContain("Showing view");
    expect(location.search).toBe("?view=cards");
  });

  it("the combo tab's name opens the picker once its view is the selected one", async () => {
    localStorage.setItem(LAST_KEY, JSON.stringify("p:cards"));
    const host = mount("/");
    await until(() => expect(tab(host, "Cards")).toBeDefined());
    let opens = 0;
    host.querySelector('[aria-label="Choose another view"]')!.addEventListener("click", () => opens++);
    // Not selected yet: the name selects the view and leaves the picker alone.
    click(tab(host, "Cards"));
    await until(() => expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true"));
    expect(opens).toBe(0);
    // Selected: the name now does what the chevron does.
    click(tab(host, "Cards"));
    expect(opens).toBe(1);
    expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("the default view is a tab after All, says so in the count line, and show all packages selects All", async () => {
    const host = mount("/", { withDefault: true });
    await until(() => expect(countLine(host)).toContain(`4 of ${TOTAL} packages`));
    expect(strip(host)).toEqual(["All", "Fraud", "Pick a view"]);
    expect(tab(host, "Fraud")!.getAttribute("aria-pressed")).toBe("true");
    expect(countLine(host)).toContain("default view of this index");
    // The address names the default view once it is resolved; a bare link still opens it.
    await until(() => expect(location.search).toBe("?view=fraud"));
    click(button(host, "show all packages"));
    await settle();
    expect(names(host)).toHaveLength(TOTAL);
    expect(location.search).toBe("?view=all");
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("true");
    expect(countLine(host)).not.toContain("show all packages");
    expect(countLine(host)).not.toContain("default view of this index");
  });

  it("drops an unknown view from the URL and says so", async () => {
    const host = mount("/?view=nope&q=lint");
    await until(() => expect(notice(host)).toContain("does not exist"));
    expect(notice(host)).toContain('view "nope" does not exist in this index');
    expect(location.search).toBe("?q=lint");
  });

  it("a rules link applies as a Shared link", async () => {
    const host = mount("/?include=acme/payments/*&name=Mine");
    await settle();
    expect(names(host)).toEqual(["ledger"]);
    // A link's view is the combo tab, named; the notice bar is gone.
    expect(tab(host, "Mine")!.closest(".vt-combo")).not.toBeNull();
    expect(tab(host, "Mine")!.getAttribute("aria-pressed")).toBe("true");
    expect(notice(host)).toBe("");
    expect(location.search).toBe("?include=acme/payments/*&name=Mine");
  });

  it("an invalid link applies nothing and names the first failing pattern", async () => {
    const host = mount("/?include=ok&include=bad%20one");
    await settle();
    // `ok` is #1; the second pattern holds a space.
    expect(notice(host)).toContain("this link's view was not applied: include #2: character not allowed");
    expect(names(host)).toHaveLength(TOTAL);
    expect(notice(host)).not.toContain("bad");
  });

  it("a failed list fetch shows 'views are unavailable' and All", async () => {
    const host = mount("/?view=cards", { fail: true });
    await until(() => expect(notice(host)).toContain("views are unavailable"));
    expect(names(host)).toHaveLength(TOTAL);
  });
});

describe("filtering", () => {
  it("a zero-hit search inside a view offers the matches in All", async () => {
    const host = mount("/?view=cards");
    await until(() => expect(countLine(host)).toContain("show all packages"));
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      input.value = "legacy";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(host.querySelector(".empty")?.textContent).toContain("1 matches in All");
    click(button(host.querySelector(".empty")!, "1 matches in All"));
    await settle();
    expect(names(host)).toEqual(["legacy-tool"]);
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("picker, bookmarks and storage", () => {
  it("picking writes the last pick and nothing else", async () => {
    const host = mount("/");
    click(await find(host, "Payments"));
    await settle();
    expect(Object.keys(localStorage)).toEqual([LAST_KEY]);
    expect(JSON.parse(localStorage.getItem(LAST_KEY)!)).toBe("p:payments");
    expect(tab(host, "Payments")!.getAttribute("aria-pressed")).toBe("true");
    // With no tab of its own it became the combo tab.
    expect(tab(host, "Payments")!.closest(".vt-combo")).not.toBeNull();
  });

  it("lists All, then the published views as an open tree, with counts and actions", async () => {
    const host = mount("/?view=cards");
    await until(() => expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true"));
    await opened(host);
    const rows = [...host.querySelectorAll(".view-picker .vp-row")];
    expect(rows.map((r) => r.querySelector(".vp-name")!.textContent)).toEqual(["All", "Acme", "Payments", "Cards", "Fraud"]);
    // Every row has a count, and the checked one is marked.
    expect(rows.every((r) => /^\d+$/.test(r.querySelector(".vp-count")!.textContent!))).toBe(true);
    expect(rows[3]!.querySelector(".vp-pick")!.getAttribute("aria-current")).toBe("true");
    // Parents carry an expand control; All has none.
    expect(rows[1]!.querySelector("button.vp-flip")).not.toBeNull();
    expect(rows[0]!.querySelector("button.vp-flip")).toBeNull();
    // Bookmark, new-from, link: no edit on a published view.
    expect([...rows[2]!.querySelectorAll(".vp-act")].map((a) => a.getAttribute("aria-label"))).toEqual([
      "Bookmark Payments",
      "New view from Payments",
      "Copy a link to Payments",
    ]);
  });

  it("collapses and expands a branch, and a search opens every branch", async () => {
    const host = mount("/");
    await opened(host);
    // Open to begin with, so a narrower view shows under its parent at once.
    expect([...host.querySelectorAll(".vp-name")].map((n) => n.textContent)).toEqual(["All", "Acme", "Payments", "Cards", "Fraud"]);
    click(host.querySelector('.view-picker button[aria-label="Expand or collapse Acme"]'));
    await settle();
    expect([...host.querySelectorAll(".vp-name")].map((n) => n.textContent)).toEqual(["All", "Acme"]);
    const input = host.querySelector<HTMLInputElement>(".vp-search")!;
    act(() => {
      input.value = "fraud";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect([...host.querySelectorAll(".vp-name")].map((n) => n.textContent)).toEqual(["Acme", "Payments", "Cards", "Fraud"]);
    act(() => {
      input.value = "zzz";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(host.querySelector(".view-picker")!.textContent).toContain("No published view matches.");
    expect(host.querySelector(".view-picker")!.textContent).toContain("None yet.");
  });

  it("a view the index marks collapsed starts closed; its control and a search open it", async () => {
    const views = (golden.views as { id: string }[]).map((v) => (v.id === "payments" ? { ...v, collapsed: true } : v));
    const host = mount("/", { list: blob({ ...golden, default: null, views }) });
    await opened(host);
    const names = () => [...host.querySelectorAll(".vp-name")].map((n) => n.textContent);
    expect(names()).toEqual(["All", "Acme", "Payments"]);
    click(host.querySelector('.view-picker button[aria-label="Expand or collapse Payments"]'));
    await settle();
    expect(names()).toEqual(["All", "Acme", "Payments", "Cards", "Fraud"]);
  });

  it("a storage event refreshes the picker", async () => {
    const host = mount("/");
    await opened(host);
    expect(host.querySelector(".view-picker")!.textContent).not.toContain("Elsewhere");
    localStorage.setItem(
      SAVED_KEY,
      JSON.stringify([{ id: "s-0a0b0c0d", name: "Elsewhere", icon: null, base: null, include: ["acme/*"], exclude: [], updated: "2026-01-01T00:00:00Z" }]),
    );
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: SAVED_KEY }));
    });
    await settle();
    expect(host.querySelector(".view-picker")!.textContent).toContain("Elsewhere");
  });

  it("the star bookmarks a view into a tab and takes it out again; the view switch itself writes no tabs", async () => {
    const host = mount("/");
    await find(host, "Cards");
    expect(localStorage.getItem(BOOKMARKS_KEY)).toBeNull();
    const star = () => host.querySelector<HTMLElement>('.view-picker button[aria-label="Bookmark Cards"]');
    expect(star()!.getAttribute("aria-pressed")).toBe("false");
    click(star());
    await settle();
    expect(JSON.parse(localStorage.getItem(BOOKMARKS_KEY)!)).toEqual(["p:cards"]);
    expect(strip(host)).toEqual(["All", "Cards", "Pick a view"]);
    expect(star()!.getAttribute("aria-pressed")).toBe("true");
    expect(star()!.querySelector("svg")!.getAttribute("fill")).toBe("currentColor");
    click(star());
    await settle();
    expect(JSON.parse(localStorage.getItem(BOOKMARKS_KEY)!)).toEqual([]);
    expect(strip(host)).toEqual(["All", "Pick a view"]);
  });

  it("orders the tabs: All, the default view, then the bookmarks; a bookmark of the default adds nothing", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:payments", "p:fraud", "p:acme"]));
    const host = mount("/", { withDefault: true });
    await until(() => expect(strip(host)).toEqual(["All", "Fraud", "Payments", "Acme", "Pick a view"]));
    expect(tab(host, "Fraud")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("a view with a tab is just selected; a view without one is remembered as the combo's pick", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:acme"]));
    const host = mount("/");
    click(await find(host, "Acme"));
    await settle();
    expect(localStorage.getItem(LAST_KEY)).toBeNull();
    expect(tab(host, "Acme")!.getAttribute("aria-pressed")).toBe("true");
    // Cards is no tab: picking it remembers it, and the combo keeps offering it after All is chosen.
    click(await find(host, "Cards"));
    await settle();
    expect(JSON.parse(localStorage.getItem(LAST_KEY)!)).toBe("p:cards");
    click(tab(host, "All"));
    await settle();
    expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("false");
    click(tab(host, "Cards"));
    await settle();
    expect(names(host)).toEqual(["ledger", "lint"]);
  });

  it("a bookmarked view with narrower views has its own menu; a pick there reads Root › Child and is remembered", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:payments"]));
    const host = mount("/");
    await until(() => expect(tab(host, "Payments")).toBeDefined());
    expect(host.querySelector('button[aria-label="Actions for Payments"]')).not.toBeNull();
    // Only a bookmark has a menu: All has none.
    expect(host.querySelectorAll(".vt-list .vt-drop")).toHaveLength(2);
    await until(() => expect(host.querySelector(".view-menu")).not.toBeNull());
    act(() => {
      host.querySelector(".view-menu")!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
    });
    await until(() => expect([...host.querySelectorAll(".view-menu .vp-name")].map((n) => n.textContent)).toEqual(["Payments", "Cards", "Fraud"]));
    click([...host.querySelectorAll<HTMLElement>(".view-menu .vp-pick")].find((b) => b.textContent?.includes("Cards")));
    await settle();
    expect(strip(host)).toContain("Payments › Cards");
    expect(tab(host, "Payments › Cards")!.getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem(PINS_KEY)!)).toEqual({ "p:payments": "p:cards" });
    expect(localStorage.getItem(LAST_KEY)).toBeNull();
    expect(names(host)).toEqual(["ledger", "lint"]);
    // Another view, then back by the tab: it returns to the remembered child.
    click(tab(host, "All"));
    await settle();
    expect(names(host)).toHaveLength(TOTAL);
    click(tab(host, "Payments › Cards"));
    await settle();
    expect(names(host)).toEqual(["ledger", "lint"]);
  });

  /** Opens the menu behind a bookmarked tab's chevron, as the browser would on a click. */
  const openMenu = async (host: HTMLElement, root: string) => {
    const id = `grim-view-menu-${root.replace(":", "-")}`;
    await until(() => expect(host.querySelector(`#${id}`)).not.toBeNull());
    act(() => void host.querySelector(`#${id}`)!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" })));
    await until(() => expect(host.querySelectorAll(`#${id} .vm-actions [role=menuitem]`).length).toBeGreaterThan(0));
    return host.querySelector<HTMLElement>(`#${id}`)!;
  };
  const items = (menu: HTMLElement) => [...menu.querySelectorAll('.vm-actions [role="menuitem"]')].map((n) => n.textContent?.trim());
  const item = (menu: HTMLElement, text: string) =>
    [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((n) => n.textContent?.trim() === text)!;
  const PUBLISHED_ITEMS = ["Remove bookmark", "New view from this", "Global command", "Project command", "Open in VS Code", "Share link"];
  const MINE = { id: "s-0a0b0c0d", name: "Mine", icon: null, base: null, include: ["acme/payments/*"], exclude: [], updated: "2026-01-01T00:00:00Z" };

  it("a second click on the selected bookmarked tab opens its menu, as the combo's does; the first only selects", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:cards"]));
    const host = mount("/");
    await until(() => expect(tab(host, "Cards")).toBeDefined());
    let opens = 0;
    host.querySelector('[aria-label="Actions for Cards"]')!.addEventListener("click", () => opens++);
    click(tab(host, "Cards"));
    await until(() => expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true"));
    expect(opens).toBe(0);
    click(tab(host, "Cards"));
    expect(opens).toBe(1);
    expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true");
    // The press that leads to a click already closed an open menu, so that click must not open it again.
    const menu = host.querySelector<HTMLElement>("#grim-view-menu-p-cards")!;
    vi.spyOn(menu, "matches").mockReturnValue(true);
    act(() => void tab(host, "Cards")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    click(tab(host, "Cards"));
    expect(opens).toBe(1);
  });

  it("a bookmarked published view without narrower views lists the view's actions and the copy forms; Remove bookmark removes it and keeps focus on a tab", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:fraud", "p:payments"]));
    const host = mount("/");
    await until(() => expect(tab(host, "Fraud")).toBeDefined());
    expect(host.querySelector('button[aria-label="Actions for Fraud"]')!.getAttribute("aria-haspopup")).toBe("menu");
    const menu = await openMenu(host, "p:fraud");
    expect(items(menu)).toEqual(PUBLISHED_ITEMS);
    expect(menu.querySelector(".vm-actions")!.getAttribute("role")).toBe("menu");
    expect(menu.querySelectorAll('.vm-actions [role="separator"]')).toHaveLength(1);
    expect(menu.textContent).not.toContain("Views inside");
    expect(menu.querySelector(".vp-row")).toBeNull();
    click(item(menu, "Remove bookmark"));
    await settle();
    expect(tab(host, "Fraud")).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(BOOKMARKS_KEY)!)).toEqual(["p:payments"]);
    expect(document.activeElement?.classList.contains("vt-tab")).toBe(true);
  });

  it("a published bookmark with narrower views adds a Views inside group; picking a child selects it inside the tab", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:payments"]));
    const host = mount("/");
    await until(() => expect(tab(host, "Payments")).toBeDefined());
    const menu = await openMenu(host, "p:payments");
    expect(items(menu)).toEqual(PUBLISHED_ITEMS);
    expect(menu.querySelector(".vp-cap")!.textContent).toBe("Views inside");
    expect([...menu.querySelectorAll(".vp-name")].map((n) => n.textContent)).toEqual(["Payments", "Cards", "Fraud"]);
    expect(menu.querySelector('button[aria-label="Bookmark Payments"]')).not.toBeNull();
    click([...menu.querySelectorAll<HTMLElement>(".vp-pick")].find((b) => b.textContent?.includes("Cards")));
    await settle();
    expect(tab(host, "Payments › Cards")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("a bookmarked saved view offers Edit view, the index forms too, and Edit view opens the editor on it", async () => {
    localStorage.setItem(SAVED_KEY, JSON.stringify([MINE]));
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["s:s-0a0b0c0d"]));
    const host = mount("/", { registry: true });
    await until(() => expect(tab(host, "Mine")).toBeDefined());
    expect(host.querySelector('button[aria-label="Actions for Mine"]')).not.toBeNull();
    const menu = await openMenu(host, "s:s-0a0b0c0d");
    expect(items(menu)).toEqual(["Remove bookmark", "Edit view", "Global command", "Project command", "Open in VS Code", "Share link", "Index entry", "AI prompt"]);
    expect(menu.textContent).not.toContain("Views inside");
    click(item(menu, "Edit view"));
    await vi.waitFor(() => expect(host.querySelector(".view-editor")).not.toBeNull());
    expect(host.querySelector<HTMLInputElement>('.view-editor input[type="text"]')?.value).toBe("Mine");
  });

  it("Global command copies that view's command and raises the page toast, and the header bar keeps the index's own", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const copied = vi.fn();
    document.addEventListener("grimoire:copied", copied);
    const b = bar();
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:fraud"]));
    const host = mount("/", { registry: true });
    await until(() => expect(tab(host, "Fraud")).toBeDefined());
    const menu = await openMenu(host, "p:fraud");
    const hide = vi.fn();
    menu.hidePopover = hide;
    click(item(menu, "Global command"));
    await until(() => expect(copied).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^grim --global config registry add fraud --index https:\/\/idx\.example --include=/));
    click(tab(host, "Fraud"));
    await settle();
    expect(b.code()).toBe("old global");
    expect((copied.mock.calls[0]![0] as CustomEvent).detail.name).toBe("global registry add command");
    expect(hide).toHaveBeenCalledTimes(1);
    document.removeEventListener("grimoire:copied", copied);
  });

  it("a tab menu reads the alias and index from the bar's own command when the page passes no registry", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    bar();
    document.querySelector<HTMLElement>('[data-os-name="Project"]')!.dataset.osPick = "grim config registry add acme --index https://idx.example";
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:fraud"]));
    const host = mount("/", { registry: false });
    await until(() => expect(tab(host, "Fraud")).toBeDefined());
    const menu = await openMenu(host, "p:fraud");
    menu.hidePopover = vi.fn();
    click(item(menu, "Global command"));
    await until(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^grim --global config registry add fraud --index https:\/\/idx\.example --include=/)));
  });

  it("a form that cannot run stays in the list as aria-disabled with its reason and does nothing", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:fraud"]));
    const host = mount("/");
    await until(() => expect(tab(host, "Fraud")).toBeDefined());
    const menu = await openMenu(host, "p:fraud");
    const hide = vi.fn();
    menu.hidePopover = hide;
    const global = item(menu, "Global command");
    expect(global.getAttribute("aria-disabled")).toBe("true");
    expect(global.title).toContain("this index has no registry address");
    click(global);
    expect(writeText).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
    expect(item(menu, "Open in VS Code").getAttribute("aria-disabled")).toBe("true");
  });

  it("focus lands on the first item; arrows and Home/End walk the actions and Escape closes and returns to the chevron", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:fraud"]));
    const host = mount("/");
    await until(() => expect(tab(host, "Fraud")).toBeDefined());
    const menu = await openMenu(host, "p:fraud");
    const all = [...menu.querySelectorAll<HTMLElement>('.vm-actions [role="menuitem"]')];
    await until(() => expect(document.activeElement).toBe(all[0]));
    const press = (k: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
    press("ArrowDown");
    expect(document.activeElement).toBe(all[1]);
    press("End");
    expect(document.activeElement).toBe(all[all.length - 1]);
    press("ArrowDown");
    expect(document.activeElement).toBe(all[0]);
    press("ArrowUp");
    expect(document.activeElement).toBe(all[all.length - 1]);
    press("Home");
    expect(document.activeElement).toBe(all[0]);
    const hide = vi.fn();
    menu.hidePopover = hide;
    press("Escape");
    expect(hide).toHaveBeenCalled();
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Actions for Fraud"]'));
  });

  it("All and the default view's tab have no chevron", async () => {
    const host = mount("/", { withDefault: true });
    await until(() => expect(tab(host, "Fraud")).toBeDefined());
    expect(host.querySelectorAll(".vt-list .vt-drop")).toHaveLength(1);
  });

  it("restores a remembered child after a reload", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:payments"]));
    localStorage.setItem(PINS_KEY, JSON.stringify({ "p:payments": "p:cards" }));
    const host = mount("/");
    await until(() => expect(strip(host)).toContain("Payments › Cards"));
  });

  it("says nothing about the view in a notice bar, and counts each saved view in the picker", async () => {
    localStorage.setItem(
      SAVED_KEY,
      JSON.stringify([{ id: "s-0a0b0c0d", name: "Mine", icon: null, base: null, include: ["acme/payments/*"], exclude: [], updated: "2026-01-01T00:00:00Z" }]),
    );
    const host = mount("/");
    await opened(host);
    const mine = [...host.querySelectorAll(".view-picker .vp-row")].find((r) => r.textContent?.includes("Mine"))!;
    expect(mine.querySelector(".vp-count")!.textContent).toBe("1");
    expect(mine.hasAttribute("data-saved")).toBe(true);
    // A saved view can be edited; a published one cannot.
    expect(mine.querySelector('button[aria-label="Edit Mine"]')).not.toBeNull();
    expect(host.querySelector('.view-picker button[aria-label="Edit Acme"]')).toBeNull();
  });
});

describe("the strip's underline and reorder", () => {
  const withMarks = async (marks = ["p:payments", "p:acme"]) => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(marks));
    const host = mount("/");
    await until(() => expect(strip(host)).toEqual(["All", ...marks.map((m) => (m === "p:payments" ? "Payments" : "Acme")), "Pick a view"]));
    return host;
  };
  const stored = () => JSON.parse(localStorage.getItem(BOOKMARKS_KEY)!) as string[];
  const live = (host: HTMLElement) => host.querySelector(".view-strip [role=status]")!.textContent;
  const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
    act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init })));
  /** jsdom has no PointerEvent with coordinates everywhere, so a mouse event carries the pointer fields. */
  const pointer = (el: Element, type: string, clientX: number, pointerType = "mouse") =>
    act(() => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
      Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
      el.dispatchEvent(e);
    });
  const lay = (host: HTMLElement) => {
    const items = [...host.querySelectorAll<HTMLElement>(".vt-item[data-movable]")];
    items.forEach((el, i) => {
      el.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, width: 100, top: 0, bottom: 30, height: 30, x: i * 100, y: 0, toJSON() {} }) as DOMRect;
    });
  };

  it("draws one underline element and marks the list once it has measured; a switch keeps exactly one", async () => {
    const host = await withMarks();
    const list = host.querySelector<HTMLElement>(".vt-list")!;
    expect(list.getAttribute("data-ink")).toBe("still");
    expect(list.querySelectorAll(".vt-ink")).toHaveLength(1);
    expect(list.querySelector(".vt-ink")!.getAttribute("aria-hidden")).toBe("true");
    click(tab(host, "Acme"));
    await settle();
    expect(["still", "move"]).toContain(list.getAttribute("data-ink"));
    expect(list.querySelectorAll(".vt-ink")).toHaveLength(1);
    expect(list.querySelector(".vt-ink")!.parentElement).toBe(list);
  });

  it("Alt+ArrowRight moves a bookmark one place right, writes it, keeps focus and says so", async () => {
    const host = await withMarks();
    const payments = tab(host, "Payments")!;
    payments.focus();
    key(payments, "ArrowRight", { altKey: true });
    await settle();
    expect(strip(host)).toEqual(["All", "Acme", "Payments", "Pick a view"]);
    expect(stored()).toEqual(["p:acme", "p:payments"]);
    expect(document.activeElement).toBe(tab(host, "Payments"));
    expect(live(host)).toBe("Moved Payments to position 2 of 2");
    // Already last: nothing moves.
    key(tab(host, "Payments")!, "ArrowRight", { altKey: true });
    await settle();
    expect(stored()).toEqual(["p:acme", "p:payments"]);
    key(tab(host, "Payments")!, "ArrowLeft", { altKey: true });
    await settle();
    expect(stored()).toEqual(["p:payments", "p:acme"]);
    expect(live(host)).toBe("Moved Payments to position 1 of 2");
  });

  it("keeps a hidden default-view entry in its place in storage", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:payments", "p:fraud", "p:acme"]));
    const host = mount("/", { withDefault: true });
    await until(() => expect(strip(host)).toEqual(["All", "Fraud", "Payments", "Acme", "Pick a view"]));
    key(tab(host, "Payments")!, "ArrowRight", { altKey: true });
    await settle();
    expect(stored()).toEqual(["p:acme", "p:fraud", "p:payments"]);
  });

  it("All, the default view and the combo do not move with Alt+Arrow", async () => {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(["p:payments"]));
    const host = mount("/", { withDefault: true });
    await until(() => expect(strip(host)).toEqual(["All", "Fraud", "Payments", "Pick a view"]));
    for (const name of ["All", "Fraud", "Pick a view"]) {
      key(tab(host, name)!, "ArrowRight", { altKey: true });
      key(tab(host, name)!, "ArrowLeft", { altKey: true });
    }
    await settle();
    expect(strip(host)).toEqual(["All", "Fraud", "Payments", "Pick a view"]);
    expect(stored()).toEqual(["p:payments"]);
    expect(live(host)).toBe("");
  });

  it("a plain arrow key does nothing to the order", async () => {
    const host = await withMarks();
    key(tab(host, "Payments")!, "ArrowRight");
    await settle();
    expect(stored()).toEqual(["p:payments", "p:acme"]);
  });

  it("a drag past a neighbour reorders on release, and the click that follows does not select", async () => {
    const host = await withMarks();
    lay(host);
    const payments = tab(host, "Payments")!;
    pointer(payments, "pointerdown", 50);
    pointer(payments, "pointermove", 60);
    expect(host.querySelector(".vt-item[data-dragging]")).not.toBeNull();
    pointer(payments, "pointermove", 170);
    // Live: the neighbour has moved over, the order is only written on release.
    expect(stored()).toEqual(["p:payments", "p:acme"]);
    pointer(payments, "pointerup", 170);
    click(payments);
    await settle();
    expect(strip(host)).toEqual(["All", "Acme", "Payments", "Pick a view"]);
    expect(stored()).toEqual(["p:acme", "p:payments"]);
    expect(host.querySelector(".vt-item[data-dragging]")).toBeNull();
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("true");
    expect(tab(host, "Payments")!.getAttribute("aria-pressed")).toBe("false");
    // The next click is an ordinary one.
    click(tab(host, "Payments"));
    await settle();
    expect(tab(host, "Payments")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("Escape during a drag restores the order and writes nothing", async () => {
    const host = await withMarks();
    lay(host);
    const payments = tab(host, "Payments")!;
    pointer(payments, "pointerdown", 50);
    pointer(payments, "pointermove", 170);
    key(document.body, "Escape");
    pointer(payments, "pointerup", 170);
    await settle();
    expect(strip(host)).toEqual(["All", "Payments", "Acme", "Pick a view"]);
    expect(stored()).toEqual(["p:payments", "p:acme"]);
    expect(host.querySelector(".vt-item[data-dragging]")).toBeNull();
  });

  it("a press that never moves is a normal click, and a touch never drags", async () => {
    const host = await withMarks();
    lay(host);
    const payments = tab(host, "Payments")!;
    pointer(payments, "pointerdown", 50);
    pointer(payments, "pointermove", 53);
    pointer(payments, "pointerup", 53);
    click(payments);
    await settle();
    expect(tab(host, "Payments")!.getAttribute("aria-pressed")).toBe("true");
    const acme = tab(host, "Acme")!;
    pointer(acme, "pointerdown", 150, "touch");
    pointer(acme, "pointermove", 20, "touch");
    expect(host.querySelector(".vt-item[data-dragging]")).toBeNull();
    pointer(acme, "pointerup", 20, "touch");
    expect(stored()).toEqual(["p:payments", "p:acme"]);
  });

  it("a blocked write says so and leaves the strip as it was", async () => {
    const host = await withMarks();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    key(tab(host, "Payments")!, "ArrowRight", { altKey: true });
    await settle();
    expect(notice(host)).toContain("not stored");
    expect(strip(host)).toEqual(["All", "Payments", "Acme", "Pick a view"]);
  });
});

describe("the editor", () => {
  const importLink = async () => {
    const host = mount("/?include=acme/*&name=Mine");
    await settle();
    // The link's view is offered in the picker, where "New view from this one" opens it in the editor.
    await opened(host);
    click(host.querySelector('.view-picker button[aria-label="New view from Mine"]'));
    await vi.waitFor(() => expect(host.querySelector(".view-editor")).not.toBeNull());
    return host;
  };
  const action = (host: HTMLElement, label: string) => host.querySelector(`.view-editor button[aria-label="${label}"]`);
  const status = (host: HTMLElement) => host.querySelector('.view-editor [role="status"]')?.textContent;

  it("opens left of the list, the toolbar keeping the page width", async () => {
    const host = await importLink();
    const body = host.querySelector(".catalog-body")!;
    expect(body.hasAttribute("data-editing")).toBe(true);
    expect(body.querySelector(".catalog-list .grid")).not.toBeNull();
    expect(body.firstElementChild).toBe(body.querySelector(":scope > .view-editor"));
    expect(body.contains(host.querySelector(".controls"))).toBe(false);
  });

  it("saving an imported link writes one saved entry with no base", async () => {
    const host = await importLink();
    expect(Object.keys(localStorage)).toEqual([]);
    click(action(host, "Save in this browser"));
    await settle();
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY)!) as Record<string, unknown>[];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "Mine", base: null, include: ["acme/*"], exclude: [] });
    // Saving closes the editor and selects the saved view.
    expect(host.querySelector(".view-editor")).toBeNull();
    expect(tab(host, "Mine")!.closest(".vt-combo")).not.toBeNull();
  });

  it("blocked storage says so in the editor's status line", async () => {
    const host = await importLink();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    click(action(host, "Save in this browser"));
    await settle();
    expect(status(host)).toBe("saved views are not stored in this browser");
    expect(host.querySelector(".view-editor")).not.toBeNull();
  });

  it("the 51st saved view is refused in the status line", async () => {
    localStorage.setItem(
      SAVED_KEY,
      JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ id: `s-${i.toString(16).padStart(8, "0")}`, name: `v${i}`, icon: null, base: null, include: [], exclude: [], updated: "2026-01-01T00:00:00Z" }))),
    );
    const host = await importLink();
    click(action(host, "Save in this browser"));
    await settle();
    expect(status(host)).toBe("50 saved views reached; delete one first");
  });

  it("an empty new view opens the editor and filters live as it is edited", async () => {
    const host = mount("/");
    await newEmpty(host);
    await vi.waitFor(() => expect(host.querySelector(".view-editor")).not.toBeNull());
    expect(tab(host, "editing new view")!.getAttribute("aria-pressed")).toBe("true");
    click(host.querySelector('.view-editor [aria-label="Expand or collapse acme/payments"]'));
    click(host.querySelector('.view-editor [aria-label^="acme/payments/ledger, not set"]'));
    await settle();
    expect(names(host)).toEqual(["ledger"]);
  });
});

describe("local views without a published list", () => {
  it("creates, saves, selects and deletes a view kept in the browser", async () => {
    const host = mount("/", { list: null });
    await newEmpty(host);
    await vi.waitFor(() => expect(host.querySelector(".view-editor")).not.toBeNull());
    const type = (label: string, value: string) => {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      act(() => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      return input;
    };
    type("View name", "Payments");
    click(host.querySelector('.view-editor [aria-label="Expand or collapse acme/payments"]'));
    click(host.querySelector('.view-editor [aria-label^="acme/payments/ledger, not set"]'));
    await settle();
    click(host.querySelector('.view-editor button[aria-label="Save in this browser"]'));
    await settle();
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY)!) as Record<string, unknown>[];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "payments", include: ["acme/payments/ledger"] });
    expect(names(host)).toEqual(["ledger"]);
    // The saved view is the combo tab, selected.
    expect(tab(host, "payments")!.closest(".vt-combo")).not.toBeNull();
    expect(tab(host, "payments")!.getAttribute("aria-pressed")).toBe("true");

    // Edit it from the picker, then delete it.
    await opened(host);
    click(host.querySelector('.view-picker button[aria-label="Edit payments"]'));
    await vi.waitFor(() => expect(host.querySelector(".view-editor")).not.toBeNull());
    click(host.querySelector('.view-editor button[aria-label="Delete this saved view"]'));
    await settle();
    expect(JSON.parse(localStorage.getItem(SAVED_KEY) ?? "[]")).toEqual([]);
    expect(host.querySelector(".view-editor")).toBeNull();
    expect(tab(host, "All")!.getAttribute("aria-pressed")).toBe("true");
    expect(names(host)).toHaveLength(TOTAL);
  });
});

describe("the header command bar", () => {
  it("keeps the index's own entry whatever view is selected: command, field and VS Code link", async () => {
    const b = bar();
    const host = mount("/?view=cards", { registry: true });
    await until(() => expect(tab(host, "Cards")!.getAttribute("aria-pressed")).toBe("true"));
    await settle();
    expect(b.code()).toBe("old global");
    expect(b.field()).toBe("old global");
    expect(document.querySelector<HTMLElement>('[data-os-name="Project"]')!.dataset.osPick).toBe("old project");
    expect(b.link().getAttribute("href")).toBe("vscode://old");
    expect(b.link().title).toBe("Add this index via VS Code");
  });
});
