// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The view editor: a panel beside the live list. One button per folder cycles
// its mark, the rules the tree cannot show become pills, and every edit reaches the island at once
// (design § 5.9). Pattern and name text is only ever a text node.
import {
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Save,
  Trash2,
  X,
} from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";

import { BUILTIN_ICONS, MAX_NAME, textProblem } from "../../../views/rules.js";
import { skimScore } from "../lib/search.js";
import { buildTree, flatten, marksFromRules, rulesFromMarks, shownCounts, statusMap, type Mark, type MarkState } from "../lib/viewtree.js";
import ViewIcon from "./ViewIcon.js";
import { type CopyKey, FORMS, walkMenu } from "./viewforms.js";

export interface ViewDraft {
  name: string;
  icon: string | null;
  include: string[];
  exclude: string[];
  base: string | null;
  savedId: string | null;
}
/**
 * What `run` returns: a string is a problem for the status line; a copy returns a promise of
 * `true` (done), a string (done, said that way) or `false` (the clipboard refused).
 */
export interface EditorAction {
  run: () => void | string | null | Promise<boolean | string>;
  /** Why the action cannot run; the button keeps its tooltip and says it on a press. */
  disabledReason?: string | null;
}
export interface ViewEditorProps {
  draft: ViewDraft;
  /** Every row's repository; `null` while the search file loads. */
  repositories: string[] | null;
  /** The repositories the counts cover (the list's own set); defaults to every row. */
  counted?: string[] | null;
  /** Every edit, live. */
  onChange: (draft: ViewDraft) => void;
  indexIcons: Record<string, { path: string; type: string }> | null;
  /** The VS Code link for this view; `url` is null when none works, and `reason` says why. */
  vscode: { url: string | null; reason: string | null };
  actions: {
    save: EditorAction;
    delete: EditorAction | null;
    close: EditorAction;
    shareLink: EditorAction;
    indexEntry: EditorAction;
    aiPrompt: EditorAction;
    copyGlobal: EditorAction;
    copyProject: EditorAction;
  };
}

const SHORT_ROW = ["building", "users", "layers", "box", "shield", "rocket", "code", "star"];
const NEXT_MARK: Record<string, "include" | "exclude" | null> = { none: "include", include: "exclude", exclude: null };

/** The name as the field takes it: lower case, words joined with `-`, nothing else. */
const slug = (t: string): string => t.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "");

type Copy = CopyKey;
const FOOTER = FORMS;
/** The two commands that stay in the footer, as icon buttons. */
const BAR: ReadonlySet<Copy | "vscode"> = new Set(["copyGlobal", "copyProject"]);
const MORE_LABEL = "More ways to add or share this view";

/** A menu button and the menu above it; the same open/close shape as the icon row's dropdown, plus outside click and arrow keys. */
function FooterMenu({ children }: { children: (close: () => void) => ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () => [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      return close(true);
    }
    walkMenu(e, items());
  };
  return (
    <div
      class="ve-more-foot"
      ref={wrap}
      onKeyDown={onKeyDown}
      onFocusOut={(e) => {
        if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        class="ve-btn"
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        title={MORE_LABEL}
        aria-label={MORE_LABEL}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      {open && (
        <div class="ve-menu" role="menu" aria-label={MORE_LABEL}>
          {children(() => close(true))}
        </div>
      )}
    </div>
  );
}

/** From this many icons on, the full list gets a search field. */
const SEARCH_FROM = 40;

function IconRow({ draft, indexIcons, onPick }: { draft: ViewDraft; indexIcons: ViewEditorProps["indexIcons"]; onPick: (icon: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // A press or a focus outside the row closes the list, as it does for the footer menu.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (wrap.current?.contains(e.target as Node)) return;
      setOpen(false);
      setQuery("");
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [open]);
  // The built-in set fits in the list at a glance; only an index with many icons of its own needs a search.
  const searchable = BUILTIN_ICONS.length + Object.keys(indexIcons ?? {}).length > SEARCH_FROM;
  const names = useMemo(() => {
    const all = [...BUILTIN_ICONS, ...Object.keys(indexIcons ?? {}).sort()];
    if (!query) return all;
    return all
      .map((n) => [n, skimScore(n, query)] as const)
      .filter((e): e is readonly [string, number] => e[1] !== null)
      .sort((a, b) => b[1] - a[1])
      .map(([n]) => n);
  }, [query, indexIcons]);
  // The chosen icon always shows in the short row, also when it came from the full list.
  const quick = draft.icon && !SHORT_ROW.includes(draft.icon) ? [draft.icon, ...SHORT_ROW.slice(0, -1)] : SHORT_ROW;
  const pick = (n: string) => {
    onPick(n);
    setOpen(false);
    setQuery("");
  };
  const button = (n: string) => (
    <button type="button" class="ve-icon" aria-pressed={draft.icon === n} title={n} aria-label={`Use the ${n} icon`} onClick={() => pick(n)}>
      <ViewIcon name={n} indexIcons={indexIcons} size={14} />
    </button>
  );
  return (
    <div
      class="ve-band ve-iconrow"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <div class="ve-icons" role="group" aria-label="Icon">
        {quick.map((n) => button(n))}
        <button
          type="button"
          class="ve-icon ve-more-toggle"
          ref={trigger}
          aria-expanded={open}
          title="More icons"
          aria-label="More icons"
          onClick={() => setOpen(!open)}
        >
          <Ellipsis size={14} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div class="ve-more">
          {searchable && (
            <input
              type="search"
              class="ve-input"
              aria-label="Search icons"
              placeholder="Search icons"
              autoFocus
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          )}
          <div class="ve-more-list" role="group" aria-label="All icons">
            {names.map((n) => button(n))}
            {names.length === 0 && <span class="ve-hint">No icon matches.</span>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function ViewEditor({ draft, repositories, onChange: change, counted, indexIcons, vscode, actions }: ViewEditorProps) {
  const nodes = useMemo(() => buildTree(repositories ?? []), [repositories]);
  const flat = useMemo(() => flatten(nodes), [nodes]);
  const rules = { include: draft.include, exclude: draft.exclude };
  const { marks, pills } = useMemo(() => marksFromRules(rules, nodes), [draft.include, draft.exclude, nodes]);
  const status = useMemo(() => statusMap(rules, repositories ?? []), [draft.include, draft.exclude, repositories]);
  const countSet = counted ?? repositories;
  const counts = useMemo(() => shownCounts(rules, countSet ?? []), [draft.include, draft.exclude, countSet]);

  // The footer's one line: what a copy did, or why an action did not. Any edit clears it.
  const [said, setSaid] = useState<{ text: string; done: Copy | null }>({ text: "", done: null });
  const onChange = (next: ViewDraft) => {
    setSaid({ text: "", done: null });
    change(next);
  };

  // Folders below the second level start collapsed; null until the reader toggles one.
  const [toggled, setToggled] = useState<Set<string> | null>(null);
  const open = toggled ?? new Set(flat.filter((n) => n.depth < 2).map((n) => n.path));
  const [filter, setFilter] = useState("");

  const visible = useMemo(() => {
    if (!filter) {
      return flat.filter((n) => {
        const parts = n.path.split("/");
        return parts.slice(0, -1).every((_, i) => open.has(parts.slice(0, i + 1).join("/")));
      });
    }
    const keep = new Set<string>();
    for (const n of flat) {
      if (skimScore(n.path, filter) === null) continue;
      const parts = n.path.split("/");
      for (let i = 1; i <= parts.length; i++) keep.add(parts.slice(0, i).join("/"));
    }
    return flat.filter((n) => keep.has(n.path));
  }, [filter, flat, toggled]);

  const commit = (next: Map<string, MarkState>) =>
    onChange({
      ...draft,
      ...rulesFromMarks(rules, next, pills.filter((p) => p.node === null)),
    });
  const cycle = (path: string) => {
    const next = new Map(marks);
    const to = NEXT_MARK[marks.get(path)?.mark ?? "none"];
    if (to) next.set(path, { mark: to, folderOnly: false });
    else next.delete(path);
    commit(next);
  };
  const toggleOpen = (path: string) => {
    const next = new Set(open);
    if (!next.delete(path)) next.add(path);
    setToggled(next);
  };
  const removeRule = (list: Mark, pattern: string) => onChange({ ...draft, [list]: draft[list].filter((p) => p !== pattern) });

  const canSave = textProblem(draft.name, MAX_NAME) === null;
  const perform = (action: EditorAction, done: Copy | null) => {
    if (action.disabledReason) return setSaid({ text: action.disabledReason, done: null });
    const result = action.run();
    if (typeof result === "string") setSaid({ text: result, done: null });
    else if (result instanceof Promise) {
      // A plain success is the page's toast alone; the footer speaks only for a note or a failure.
      void result.then((ok) => {
        setSaid(ok ? { text: typeof ok === "string" ? ok : "", done } : { text: "Could not copy.", done: null });
        // The check goes back to the icon, as on every other copy button.
        if (ok && done) setTimeout(() => setSaid((now) => (now.done === done ? { ...now, done: null } : now)), 1500);
      });
    }
  };

  // The tree's checkboxes remove the rules it shows; only a rule it cannot show needs a pill of its own.
  const loose = pills.filter((p) => p.node === null);
  const ruleCount = pills.length;
  const note =
    repositories === null
      ? ""
      : `${counts.shown} of ${countSet?.length ?? 0} packages · ${ruleCount === 0 ? "no rules, so everything shows" : `${ruleCount} ${ruleCount === 1 ? "rule" : "rules"}`}`;

  /** One footer action as a bar button (icon only) or a menu row (icon and short text); both run the same `perform`. */
  const entry = ({ key, title, label, text, Icon }: (typeof FOOTER)[number], as: "bar" | "item", close?: () => void) => {
    const item = as === "item";
    const cls = item ? "ve-item" : "ve-btn ve-cmd";
    const role = item ? "menuitem" : undefined;
    const tabIndex = item ? -1 : undefined;
    const icon = <Icon size={16} aria-hidden="true" />;
    const body = (
      <>
        {/* Both icons share one cell, so the check fades in where the icon was. */}
        <span class="ve-swap" data-done={said.done === key ? "" : undefined}>
          {icon}
          <Check size={16} aria-hidden="true" class="ve-done" />
        </span>
        {item && <span>{text}</span>}
      </>
    );
    if (key === "vscode") {
      return vscode.url ? (
        <a key={key} class={cls} role={role} tabIndex={tabIndex} href={vscode.url} title={title} aria-label={item ? undefined : label} onClick={close}>
          {body}
        </a>
      ) : (
        <button
          key={key}
          type="button"
          class={cls}
          role={role} tabIndex={tabIndex}
          title={vscode.reason ? `${title}: ${vscode.reason}` : title}
          aria-label={item ? undefined : label}
          aria-disabled="true"
          onClick={() => {
            setSaid({ text: vscode.reason ?? "This index has no VS Code link.", done: null });
            close?.();
          }}
        >
          {body}
        </button>
      );
    }
    const action = actions[key];
    return (
      <button
        key={key}
        type="button"
        class={cls}
        role={role} tabIndex={tabIndex}
        title={action.disabledReason ? `${title}: ${action.disabledReason}` : title}
        aria-label={item ? undefined : label}
        aria-disabled={action.disabledReason ? "true" : undefined}
        onClick={() => {
          perform(action, key);
          close?.();
        }}
      >
        {body}
      </button>
    );
  };

  return (
    <aside class="view-editor" aria-label="View editor">
      <div class="ve-band ve-head">
        <input
          type="text"
          class="ve-input ve-name"
          aria-label="View name"
          placeholder="view-name"
          maxLength={MAX_NAME}
          value={draft.name}
          onInput={(e) => onChange({ ...draft, name: slug(e.currentTarget.value) })}
        />
        <button
          type="button"
          class="ve-btn ve-save"
          title="Save in this browser"
          aria-label="Save in this browser"
          disabled={!canSave}
          onClick={() => perform(actions.save, null)}
        >
          <Save size={16} aria-hidden="true" />
        </button>
        {actions.delete && (
          <button type="button" class="ve-btn" title="Delete this saved view" aria-label="Delete this saved view" onClick={() => perform(actions.delete!, null)}>
            <Trash2 size={16} aria-hidden="true" />
          </button>
        )}
        <button type="button" class="ve-btn" title="Close without saving" aria-label="Close without saving" onClick={() => perform(actions.close, null)}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <IconRow draft={draft} indexIcons={indexIcons} onPick={(icon) => onChange({ ...draft, icon })} />

      <input
        type="search"
        class="ve-input ve-filter"
        aria-label="Filter folders"
        placeholder="Filter folders"
        value={filter}
        onInput={(e) => setFilter(e.currentTarget.value)}
      />

      <div class="ve-tree" role="group" aria-label="Package tree">
        {repositories === null ? (
          <span class="ve-hint">Loading folders…</span>
        ) : (
          visible.map((n) => {
            const m = marks.get(n.path);
            const c = counts.nodes.get(n.path) ?? { rows: 0, shown: 0 };
            const partial = c.shown > 0 && c.shown < c.rows;
            const isOpen = filter !== "" || open.has(n.path);
            const inside = [...marks.keys()].filter((k) => k.startsWith(`${n.path}/`)).length;
            const state = m ? (m.mark === "include" ? "included" : "excluded") : "not set";
            return (
              <div
                key={n.path}
                class="ve-node"
                data-node={n.path}
                data-status={status.get(n.path) ?? "shown"}
                style={{ paddingInlineStart: `${0.5 + (n.depth - 1) * 1.1}rem` }}
              >
                {n.children.length > 0 ? (
                  <button
                    type="button"
                    class="ve-flip"
                    aria-expanded={isOpen}
                    aria-label={`Expand or collapse ${n.path}`}
                    onClick={() => toggleOpen(n.path)}
                  >
                    {isOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  </button>
                ) : (
                  <span class="ve-flip" aria-hidden="true" />
                )}
                <button
                  type="button"
                  class="ve-row"
                  data-mark={m?.mark ?? "none"}
                  data-partial={partial ? "true" : undefined}
                  data-empty={c.shown === 0 ? "true" : undefined}
                  aria-label={`${n.path}, ${state}${partial ? ", partly shown" : ""}. Click to change.`}
                  onClick={() => cycle(n.path)}
                >
                  <span class="ve-box" aria-hidden="true">
                    {m?.mark === "exclude" ? (
                      <X size={12} strokeWidth={3} />
                    ) : partial ? (
                      <span class="ve-dash" />
                    ) : m ? (
                      <Check size={12} strokeWidth={3} />
                    ) : null}
                  </span>
                  <span class="ve-label">{n.name}</span>
                  {!isOpen && inside > 0 && <span class="ve-inside">{`${inside} set inside`}</span>}
                  <span class="ve-count">{c.shown === c.rows ? String(c.rows) : `${c.shown}/${c.rows}`}</span>
                </button>
              </div>
            );
          })
        )}
        {repositories !== null && visible.length === 0 && <span class="ve-hint">No folder matches.</span>}
      </div>

      <div class="ve-rules">
        <span class="ve-note">{note}</span>
        {loose.length > 0 && (
          <div class="ve-pills">
            {loose.map((p) => (
              <span class="ve-pill" data-list={p.list} key={`${p.list}:${p.pattern}`}>
                <span class="ve-pill-show">
                  <span class="ve-dot" aria-hidden="true">
                    {p.list === "include" ? <Check size={8} strokeWidth={4} /> : <X size={8} strokeWidth={4} />}
                  </span>
                  <span>{p.pattern}</span>
                </span>
                <button
                  type="button"
                  class="ve-pill-drop"
                  title="Remove this rule"
                  aria-label={`Remove the ${p.list} rule for ${p.pattern}`}
                  onClick={() => removeRule(p.list, p.pattern)}
                >
                  <X size={10} strokeWidth={2.5} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div class="ve-band ve-foot">
        {FOOTER.filter((f) => BAR.has(f.key)).map((f) => entry(f, "bar"))}
        <span class="ve-status" role="status" title={said.text || undefined}>
          {said.text}
        </span>
        <FooterMenu>{(close) => FOOTER.map((f) => entry(f, "item", close))}</FooterMenu>
      </div>
    </aside>
  );
}
