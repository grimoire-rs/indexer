// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

import { render } from "preact";
import { useState } from "preact/hooks";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import ViewEditor, { type ViewDraft, type ViewEditorProps } from "../../src/renderer/astro/components/ViewEditor.js";

(globalThis as Record<string, unknown>).__GRIMOIRE_BASE__ = "/";

const REPOS = ["acme/payments/api", "acme/payments/web", "acme/legacy-tool", "acme/deep/a/b", "zed/lib"];
const EMPTY: ViewDraft = { name: "Mine", icon: null, include: [], exclude: [], base: null, savedId: null };

const root = document.createElement("div");
document.body.append(root);
afterEach(() => render(null, root));

const ok = () => ({ run: vi.fn() });
function actions(over: Partial<ViewEditorProps["actions"]> = {}): ViewEditorProps["actions"] {
  return {
    save: ok(), delete: ok(), close: ok(), shareLink: ok(), indexEntry: ok(), aiPrompt: ok(),
    copyGlobal: ok(), copyProject: ok(), ...over,
  };
}

/** Mounts the editor over a draft it keeps, the way the island does; returns every draft it saw. */
function mount(draft: ViewDraft = EMPTY, over: Partial<ViewEditorProps> = {}) {
  const seen: ViewDraft[] = [];
  function Host() {
    const [d, set] = useState(draft);
    return (
      <ViewEditor
        draft={d}
        repositories={REPOS}
        indexIcons={null}
        vscode={{ url: "vscode://grim.ext/add-registry?x=1", reason: null }}
        actions={actions()}
        {...over}
        onChange={(n) => {
          seen.push(n);
          set(n);
        }}
      />
    );
  }
  act(() => render(<Host />, root));
  return seen;
}

const node = (p: string) => root.querySelector<HTMLElement>(`[data-node="${p}"]`);
const click = (el: Element | null) => act(() => (el as HTMLElement).click());
const type = (el: Element | null, value: string) =>
  act(() => {
    (el as HTMLInputElement).value = value;
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
const field = (label: string) => root.querySelector(`input[aria-label="${label}"]`);
const button = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const row = (p: string) => node(p)!.querySelector<HTMLButtonElement>(".ve-row")!;
const status = () => root.querySelector('[role="status"]')!.textContent;
const note = () => root.querySelector(".ve-note")!.textContent;
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe("tree marks", () => {
  it("cycles not set, include, exclude, not set, writing the bare node path", () => {
    const seen = mount();
    click(row("acme/legacy-tool"));
    expect(seen.at(-1)).toMatchObject({ include: ["acme/legacy-tool"], exclude: [] });
    expect(row("acme/legacy-tool").getAttribute("aria-label")).toBe("acme/legacy-tool, included. Click to change.");
    click(row("acme/legacy-tool"));
    expect(seen.at(-1)).toMatchObject({ include: [], exclude: ["acme/legacy-tool"] });
    expect(row("acme/legacy-tool").getAttribute("aria-label")).toContain("excluded");
    click(row("acme/legacy-tool"));
    expect(seen.at(-1)).toMatchObject({ include: [], exclude: [] });
    expect(row("acme/legacy-tool").getAttribute("aria-label")).toContain("not set");
  });

  it("has no typed pattern fields and no folder-only toggle", () => {
    mount({ ...EMPTY, include: ["zed"] });
    expect(root.querySelector('input[aria-label^="Add "]')).toBeNull();
    expect(root.querySelector(".ve-only")).toBeNull();
    expect(root.textContent).not.toContain("name is empty");
  });

  it("shows partly shown, struck and muted states with shown/total counts", () => {
    mount({ ...EMPTY, include: ["acme"], exclude: ["acme/legacy-tool"] });
    expect(row("acme").getAttribute("data-partial")).toBe("true");
    expect(row("acme").getAttribute("aria-label")).toBe("acme, included, partly shown. Click to change.");
    expect(row("acme").querySelector(".ve-dash")).not.toBeNull();
    expect(row("acme").querySelector(".ve-count")!.textContent).toBe("3/4");
    // struck where an exclude removes it, count 0/1
    expect(node("acme/legacy-tool")!.getAttribute("data-status")).toBe("excluded");
    expect(row("acme/legacy-tool").getAttribute("data-empty")).toBe("true");
    expect(row("acme/legacy-tool").querySelector(".ve-count")!.textContent).toBe("0/1");
    // nothing below zed shows: muted but not struck
    expect(node("zed")!.getAttribute("data-status")).toBe("unreached");
    expect(row("zed").getAttribute("data-empty")).toBe("true");
    // a folder with every row showing carries the total alone
    expect(row("acme/payments").querySelector(".ve-count")!.textContent).toBe("2");
  });

  it("says how many marks sit inside a collapsed folder", () => {
    mount({ ...EMPTY, include: ["acme/payments/api"], exclude: ["acme/legacy-tool"] });
    expect(node("acme")!.querySelector(".ve-inside")).toBeNull();
    click(node("acme")!.querySelector(".ve-flip"));
    expect(node("acme")!.querySelector(".ve-inside")!.textContent).toBe("2 set inside");
    // the filter opens every branch, so the note goes
    type(field("Filter folders"), "payments");
    expect(node("acme")!.querySelector(".ve-inside")).toBeNull();
  });

  it("keeps an unlinked rule through a mark change", () => {
    const seen = mount({ ...EMPTY, exclude: ["**/legacy-*"] });
    click(row("zed"));
    expect(seen.at(-1)).toMatchObject({ include: ["zed"], exclude: ["**/legacy-*"] });
  });

  it("starts levels deeper than two collapsed", () => {
    mount();
    expect(node("acme/payments")).not.toBeNull();
    expect(node("acme/payments/api")).toBeNull();
    click(node("acme/payments")!.querySelector(".ve-flip"));
    expect(node("acme/payments/api")).not.toBeNull();
  });

  it("filters folders by fuzzy query, keeping ancestors, and says when none match", () => {
    mount();
    type(field("Filter folders"), "legacy");
    expect(node("acme/legacy-tool")).not.toBeNull();
    expect(node("acme")).not.toBeNull();
    expect(node("zed")).toBeNull();
    type(field("Filter folders"), "qqqq");
    expect(root.querySelector(".ve-tree")!.textContent).toContain("No folder matches.");
  });

  it("shows a loading line while the rows load", () => {
    mount(EMPTY, { repositories: null });
    expect(root.textContent).toContain("Loading folders");
  });
});

describe("rules", () => {
  it("states how many packages show and how many rules there are", () => {
    mount();
    expect(note()).toBe("5 of 5 packages · no rules, so everything shows");
    click(row("zed"));
    expect(note()).toBe("1 of 5 packages · 1 rule");
    click(row("acme/legacy-tool"));
    expect(note()).toBe("2 of 5 packages · 2 rules");
  });

  it("counts only the packages it is given, hidden ones count 0 and muted", () => {
    mount({ ...EMPTY, include: ["acme"] }, { counted: REPOS.filter((r) => r !== "acme/legacy-tool" && r !== "zed/lib") });
    expect(note()).toBe("3 of 3 packages · 1 rule");
    expect(row("acme").querySelector(".ve-count")!.textContent).toBe("3");
    expect(row("acme/legacy-tool").querySelector(".ve-count")!.textContent).toBe("0");
    expect(row("acme/legacy-tool").getAttribute("data-empty")).toBe("true");
    expect(node("zed")).not.toBeNull();
  });

  it("shows no pill for a rule the tree shows; the checkbox is where it is removed", () => {
    const seen = mount({ ...EMPTY, include: ["zed"], exclude: ["acme/deep/a/b"] });
    expect(root.querySelector(".ve-pills")).toBeNull();
    expect(root.querySelector(".ve-pill")).toBeNull();
    expect(note()).toBe("1 of 5 packages · 2 rules");
    // included, then excluded, then not set
    click(row("zed"));
    click(row("zed"));
    expect(seen.at(-1)!.include).toEqual([]);
    expect(seen.at(-1)!.exclude).toEqual(["acme/deep/a/b"]);
    expect(row("zed").getAttribute("aria-label")).toContain("not set");
  });

  it("shows a rule the tree cannot show as a pill with its text, removable, with no tree link", () => {
    const seen = mount({ ...EMPTY, include: ["acme/{a,b}"], exclude: ["**/old-*"] });
    const pills = [...root.querySelectorAll(".ve-pill")].map((p) => [p.getAttribute("data-list"), p.textContent]);
    expect(pills).toEqual([["include", "acme/{a,b}"], ["exclude", "**/old-*"]]);
    expect(root.querySelector('button[aria-label^="Show "]')).toBeNull();
    // The tree's own rules would not be pills: only these two show.
    expect(root.querySelectorAll(".ve-pill")).toHaveLength(2);
    click(button("Remove the exclude rule for **/old-*"));
    expect(seen.at(-1)!.exclude).toEqual([]);
    expect(seen.at(-1)!.include).toEqual(["acme/{a,b}"]);
    expect(root.querySelectorAll(".ve-pill")).toHaveLength(1);
    click(button("Remove the include rule for acme/{a,b}"));
    expect(seen.at(-1)!.include).toEqual([]);
    expect(root.querySelector(".ve-pills")).toBeNull();
  });
});

describe("name, save and icons", () => {
  it("slugs the typed name as it is written", () => {
    const seen = mount();
    type(field("View name"), "My Team: Ops!");
    expect(seen.at(-1)!.name).toBe("my-team-ops");
    expect((field("View name") as HTMLInputElement).placeholder).toBe("view-name");
  });

  it("disables save while the name is empty, and runs it otherwise", () => {
    const save = ok();
    mount({ ...EMPTY, name: "" }, { actions: actions({ save }) });
    expect(button("Save in this browser")!.disabled).toBe(true);
    click(button("Save in this browser"));
    expect(save.run).not.toHaveBeenCalled();
    type(field("View name"), "fraud");
    expect(button("Save in this browser")!.disabled).toBe(false);
    click(button("Save in this browser"));
    expect(save.run).toHaveBeenCalledOnce();
  });

  it("says a save problem in the status line", () => {
    mount(EMPTY, { actions: actions({ save: { run: () => "saved views are not stored in this browser" } }) });
    click(button("Save in this browser"));
    expect(status()).toBe("saved views are not stored in this browser");
  });

  it("offers delete only for a saved view, and close always", () => {
    const close = ok();
    mount(EMPTY, { actions: actions({ delete: null, close }) });
    expect(button("Delete this saved view")).toBeNull();
    click(button("Close without saving"));
    expect(close.run).toHaveBeenCalledOnce();
    render(null, root);
    const del = ok();
    mount(EMPTY, { actions: actions({ delete: del }) });
    click(button("Delete this saved view"));
    expect(del.run).toHaveBeenCalledOnce();
  });

  it("keeps the chosen icon in the short row, pressed", () => {
    mount({ ...EMPTY, icon: "bolt" });
    const group = root.querySelector('[role="group"][aria-label="Icon"]')!;
    const first = group.querySelector("button")!;
    expect(first.getAttribute("aria-label")).toBe("Use the bolt icon");
    expect(first.getAttribute("aria-pressed")).toBe("true");
  });

  it("puts the more control last in the icon row, an ellipsis with no text", () => {
    mount();
    const group = root.querySelector('[role="group"][aria-label="Icon"]')!;
    const last = group.lastElementChild as HTMLElement;
    expect(last).toBe(button("More icons"));
    expect(last.classList.contains("ve-icon")).toBe(true);
    expect(last.textContent).toBe("");
    expect(last.querySelector("svg")!.getAttribute("class")).toContain("lucide-ellipsis");
    expect(last.previousElementSibling!.getAttribute("aria-label")).toBe("Use the star icon");
    expect(last.getAttribute("aria-expanded")).toBe("false");
    click(last);
    expect(last.getAttribute("aria-expanded")).toBe("true");
  });

  it("the more list shows every icon without a search, picks one, and closes on Escape or a press outside", () => {
    const seen = mount(EMPTY, { indexIcons: { "x-acme": { path: "c/v/sha256/" + "0".repeat(64) + ".png", type: "image/png" } } });
    click(button("More icons"));
    const names = () => [...root.querySelectorAll(".ve-more-list .ve-icon")].map((b) => b.getAttribute("aria-label"));
    expect(names()).toContain("Use the x-acme icon");
    expect(names()).toHaveLength(25);
    expect(field("Search icons")).toBeNull();
    act(() => {
      button("More icons")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(root.querySelector(".ve-more")).toBeNull();
    click(button("More icons"));
    // a press inside the row keeps the list, one outside it closes it
    act(() => {
      root.querySelector(".ve-more-list")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(root.querySelector(".ve-more")).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(root.querySelector(".ve-more")).toBeNull();
    click(button("More icons"));
    click(root.querySelector('.ve-more-list [aria-label="Use the x-acme icon"]'));
    expect(seen.at(-1)!.icon).toBe("x-acme");
    expect(root.querySelector(".ve-more")).toBeNull();
  });

  it("an index with many icons of its own gets a fuzzy search over the list", () => {
    const indexIcons = Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`x-team${n}`, { path: "c/v/sha256/" + "0".repeat(64) + ".png", type: "image/png" }]));
    mount(EMPTY, { indexIcons });
    click(button("More icons"));
    const names = () => [...root.querySelectorAll(".ve-more-list .ve-icon")].map((b) => b.getAttribute("aria-label"));
    expect(names()).toHaveLength(44);
    type(field("Search icons"), "roc");
    expect(names()).toEqual(["Use the rocket icon"]);
    type(field("Search icons"), "qqq");
    expect(root.querySelector(".ve-more-list")!.textContent).toContain("No icon matches.");
  });
});

describe("footer", () => {
  const LABELS = [
    "Copy the command that adds this view at global scope",
    "Copy the command that adds this view at project scope",
    "Add this view via VS Code",
    "Copy a link to this view",
    "Copy the entry for the index repository",
    "Copy a prompt that asks an agent to add this view to the index repository",
  ];
  const MORE = "More ways to add or share this view";
  const menu = () => root.querySelector<HTMLElement>('[role="menu"]');
  const items = () => [...root.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

  it("shows Global and Project as icon buttons, then one ellipsis button; the long sentences are their name and title", () => {
    mount();
    const buttons = [...root.querySelectorAll(".ve-foot > .ve-cmd")];
    expect(buttons.map((b) => b.textContent)).toEqual(["", ""]);
    for (const b of buttons) expect(b.querySelector("svg")).not.toBeNull();
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([LABELS[0], LABELS[1]]);
    for (const b of buttons) expect(b.getAttribute("title")).toBeTruthy();
    const more = button(MORE)!;
    expect(more.getAttribute("title")).toBe(MORE);
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(menu()).toBeNull();
  });

  it("lists all six actions in a menu, in order, each with text and its long sentence as title", () => {
    mount();
    click(button(MORE));
    expect(button(MORE)!.getAttribute("aria-expanded")).toBe("true");
    expect(menu()).not.toBeNull();
    expect(items().map((i) => i.textContent)).toEqual(["Global command", "Project command", "Open in VS Code", "Share link", "Index entry", "AI prompt"]);
    expect(items().map((i) => i.getAttribute("title"))).toEqual([
      "Copy the command that adds this view for all your projects",
      "Copy the command that adds this view to this project",
      "Add this view via VS Code (needs the grim extension 0.3.0 or later)",
      "Copy a link to this view",
      "Copy the entry for the index repository",
      "Copy a prompt that asks an agent to add this view to the index repository",
    ]);
    expect(items()[2]!.getAttribute("href")).toBe("vscode://grim.ext/add-registry?x=1");
  });

  it("moves focus with the arrow keys, Home and End, and wraps", () => {
    mount();
    click(button(MORE));
    expect(document.activeElement).toBe(items()[0]);
    press(items()[0]!, "ArrowDown");
    expect(document.activeElement).toBe(items()[1]);
    press(items()[1]!, "End");
    expect(document.activeElement).toBe(items()[5]);
    press(items()[5]!, "ArrowDown");
    expect(document.activeElement).toBe(items()[0]);
    press(items()[0]!, "ArrowUp");
    expect(document.activeElement).toBe(items()[5]);
    press(items()[5]!, "Home");
    expect(document.activeElement).toBe(items()[0]);
  });

  it("closes on Escape with focus back on the button, and on a press outside", () => {
    mount();
    click(button(MORE));
    press(items()[1]!, "Escape");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button(MORE));
    click(button(MORE));
    act(() => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(menu()).toBeNull();
  });

  it("calls the matching action, says it, swaps in a check mark, and closes the menu with focus on its button", async () => {
    const acts = actions();
    const ran = (k: keyof typeof acts) => (acts[k] as { run: ReturnType<typeof vi.fn> }).run;
    for (const k of ["copyGlobal", "copyProject", "shareLink", "indexEntry", "aiPrompt"] as const) {
      (acts[k] as { run: unknown }).run = vi.fn(() => Promise.resolve(true));
    }
    mount(EMPTY, { actions: acts });
    const says: [string, keyof typeof acts, string][] = [
      // A success says nothing here: the page's toast is the one copy notice.
      ["Global command", "copyGlobal", ""],
      ["Project command", "copyProject", ""],
      ["Share link", "shareLink", ""],
      ["Index entry", "indexEntry", ""],
      ["AI prompt", "aiPrompt", ""],
    ];
    for (const [text, key, said] of says) {
      click(button(MORE));
      click(items().find((i) => i.textContent === text)!);
      await settle();
      expect(ran(key)).toHaveBeenCalledOnce();
      expect(status()).toBe(said);
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(button(MORE));
    }
    // another edit clears the line and the marks
    click(row("zed"));
    expect(status()).toBe("");
  });

  it("the Global and Project buttons copy straight from the footer, and show the check", async () => {
    const copyGlobal = { run: vi.fn(() => Promise.resolve(true)) };
    const copyProject = { run: vi.fn(() => Promise.resolve(true)) };
    mount(EMPTY, { actions: actions({ copyGlobal, copyProject }) });
    click(button(LABELS[0]!));
    await settle();
    expect(copyGlobal.run).toHaveBeenCalledOnce();
    expect(status()).toBe("");
    // the check fades in over the icon, in the same cell, and goes back after a moment
    const swap = () => button(LABELS[0]!)!.querySelector(".ve-swap")!;
    expect(swap().hasAttribute("data-done")).toBe(true);
    expect(swap().querySelector(".ve-done")!.getAttribute("class")).toContain("lucide-check");
    await new Promise((r) => setTimeout(r, 1600));
    await settle();
    expect(swap().hasAttribute("data-done")).toBe(false);
    click(button(LABELS[1]!));
    await settle();
    expect(copyProject.run).toHaveBeenCalledOnce();
    expect(status()).toBe("");
  });

  it("says why a copy did not happen", async () => {
    const shareLink = { run: vi.fn(() => Promise.resolve(false)) };
    const indexEntry = { run: vi.fn(), disabledReason: "a top-level view named x already exists" };
    mount(EMPTY, { actions: actions({ shareLink, indexEntry }) });
    click(button(MORE));
    click(items()[3]!);
    await settle();
    expect(status()).toBe("Could not copy.");
    click(button(MORE));
    expect(items()[4]!.getAttribute("aria-disabled")).toBe("true");
    click(items()[4]!);
    expect(indexEntry.run).not.toHaveBeenCalled();
    expect(status()).toBe("a top-level view named x already exists");
  });

  it("keeps the VS Code row but disabled, with its reason, when no link works", () => {
    mount(EMPTY, { vscode: { url: null, reason: "more than 10 include patterns" } });
    click(button(MORE));
    const b = items()[2]!;
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(b.getAttribute("title")).toContain("more than 10 include patterns");
    click(b);
    expect(status()).toBe("more than 10 include patterns");
    expect(menu()).toBeNull();
  });
});
