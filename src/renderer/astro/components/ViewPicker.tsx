// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The view picker and the menu behind a bookmarked view's chevron: popovers
// listing views as rows, the menu with actions on top. The picker holds the index's published views as a tree,
// then the reader's saved views, then a footer to start an empty one. Row
// actions show on hover or keyboard focus. Names and descriptions are text nodes only.
import { Check, ChevronDown, ChevronRight, Copy, type LucideIcon, Pencil, Plus, Share2, Star, StarOff } from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

import type { PublishedView, PublishedViewList } from "../../../views/types.js";
import type { SavedView } from "../lib/views.js";
import ViewIcon, { type IndexIcons } from "./ViewIcon.js";
import { FORMS, type TabForms, walkMenu } from "./viewforms.js";
import { ALL_KEY, PICKER_ID, tabMenuId } from "./ViewTabs.js";

/** What a row can do; every callback takes the row's key (`all`, `p:<id>`, `s:<id>`, or `adhoc`). */
export interface RowActions {
  tabs: string[];
  tabsFull: boolean;
  /** The checked row, or `null` while the editor is open. */
  selectedKey: string | null;
  indexIcons: IndexIcons | null;
  /** Rows the view shows, or `null` when that is not known. */
  countOf: (key: string) => number | null;
  onPick: (key: string) => void;
  onEdit: (id: string) => void;
  onNewFrom: (key: string) => void;
  onCopyLink: (key: string) => void;
  /** Why the link of `key` cannot be offered, or `null`. */
  linkReason: (key: string) => string | null;
  onToggleTab: (key: string) => void;
}

export interface ViewPickerProps extends RowActions {
  list: PublishedViewList | null;
  saved: SavedView[];
  /** A view from a shared link, offered so it can be turned into a saved one. */
  adhoc: { name: string; icon: string | null } | null;
  onNewEmpty: () => void;
}

export interface TabMenuProps extends RowActions {
  /** `null` while the index publishes no list; a saved root needs none. */
  list: PublishedViewList | null;
  saved: SavedView[];
  /** The bookmarked view this menu belongs to, `p:<id>` or `s:<id>`. */
  root: string;
  onPickIn: (root: string, key: string) => void;
  /** The copy forms of a tab's view; called only while its menu is open. */
  formsOf: (key: string) => TabForms;
}

interface Row {
  key: string;
  name: string;
  icon: string | null;
  description: string | null;
  depth: number;
  note: string;
  saved: boolean;
  /** Saved view this row edits. */
  editId: string | null;
  /** The default view and All are tabs already. */
  bookmarkable: boolean;
  /** `null` for a row that is no parent; otherwise whether its branch is open. */
  branch: { open: boolean; flip: () => void } | null;
}

/** Seats `panel` under the tab item holding `trigger`, inside the viewport. */
function seatPanel(panel: HTMLElement | null, trigger: Element | null, rems: number, align: "start" | "end") {
  if (!panel || !trigger) return;
  const gap = 8;
  const anchor = (trigger.closest(".vt-item") ?? trigger).getBoundingClientRect();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const width = Math.min(rems * rem, window.innerWidth - 2 * gap);
  const wanted = align === "end" ? anchor.right - width : anchor.left;
  panel.style.width = `${width}px`;
  panel.style.left = `${Math.max(gap, Math.min(wanted, window.innerWidth - width - gap))}px`;
  panel.style.top = `${anchor.bottom + 4}px`;
  panel.style.maxHeight = `${Math.max(120, window.innerHeight - anchor.bottom - gap * 3)}px`;
}

/** The popover plumbing both panels share: filled and seated before it shows, emptied once closed. */
function usePanel(id: string, rems: number, align: "start" | "end", onClosed?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const trigger = () => document.querySelector(`[popovertarget="${id}"]`);
  const seat = () => seatPanel(ref.current, trigger(), rems, align);
  const opening = (e: Event) => (e as Event & { newState?: string }).newState === "open";
  return {
    ref,
    open,
    trigger,
    hide: () => ref.current?.hidePopover?.(),
    popover: {
      id,
      popover: "auto" as const,
      role: "dialog" as const,
      "aria-label": "Views",
      onBeforeToggle: (e: Event) => {
        if (!opening(e)) return;
        setOpen(true);
        seat();
      },
      onToggle: (e: Event) => {
        const item = trigger()?.closest(".vt-item");
        if (opening(e)) {
          setOpen(true); // already set by beforetoggle where the browser fires it
          seat();
          item?.setAttribute("data-open", "");
          return ref.current?.querySelector<HTMLElement>(".vp-search, .vm-actions .ve-item, .vp-pick")?.focus();
        }
        setOpen(false);
        item?.removeAttribute("data-open");
        onClosed?.();
      },
      onKeyDown: (event: KeyboardEvent) => {
        // Escape is the popover's own; it stays off the document's clear-the-filters handler.
        if (event.key === "Escape") return event.stopPropagation();
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const picks = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".vp-search, .vp-pick, .vp-new")];
        const at = picks.indexOf(document.activeElement as HTMLElement);
        const next = event.key === "ArrowDown" ? Math.min(picks.length - 1, at + 1) : Math.max(0, at - 1);
        event.preventDefault();
        picks[next]?.focus();
      },
    },
  };
}

/** The panel's actions, each closing the panel once it has run (a link copy stays open to show its check). */
function useClosing(a: RowActions, hide: () => void) {
  const [copied, setCopied] = useState<string | null>(null);
  const then =
    <T,>(fn: (arg: T) => void) =>
    (arg: T) => {
      fn(arg);
      hide();
    };
  return {
    copied,
    reset: () => setCopied(null),
    actions: {
      ...a,
      onPick: then(a.onPick),
      onEdit: then(a.onEdit),
      onNewFrom: then(a.onNewFrom),
      onCopyLink: (key: string) => {
        a.onCopyLink(key);
        setCopied(key);
      },
    },
  };
}

function RowItem({ row, a, copied }: { row: Row; a: RowActions; copied: boolean }) {
  const { key, name } = row;
  const reason = a.linkReason(key);
  const booked = a.tabs.includes(key);
  const count = a.countOf(key);
  return (
    <li class="vp-row" data-selected={key === a.selectedKey ? "" : undefined} data-saved={row.saved ? "" : undefined}>
      <span class="vp-indent" style={{ width: `calc(${row.depth} * 0.8rem)` }} aria-hidden="true" />
      {row.branch ? (
        <button
          type="button"
          class="vp-flip"
          aria-label={`Expand or collapse ${name}`}
          aria-expanded={row.branch.open}
          onClick={row.branch.flip}
        >
          {row.branch.open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
        </button>
      ) : (
        <span class="vp-flip" aria-hidden="true" />
      )}
      <button
        type="button"
        class="vp-pick"
        title={row.description ?? name}
        aria-current={key === a.selectedKey ? "true" : undefined}
        onClick={() => a.onPick(key)}
      >
        <ViewIcon name={row.icon} indexIcons={a.indexIcons} size={14} />
        <span class="vp-name">{name}</span>
        <span class="vp-note">{row.note}</span>
      </button>
      <span class="vp-actions" role="group" aria-label={`Actions for ${name}`}>
        {row.bookmarkable && (
          <button
            type="button"
            class="vp-act"
            data-on={booked ? "" : undefined}
            aria-label={`Bookmark ${name}`}
            title={!booked && a.tabsFull ? "The tab strip is full" : "Bookmark"}
            aria-pressed={booked}
            aria-disabled={!booked && a.tabsFull ? "true" : undefined}
            onClick={() => {
              if (booked || !a.tabsFull) a.onToggleTab(key);
            }}
          >
            <Star size={14} aria-hidden="true" fill={booked ? "currentColor" : "none"} />
          </button>
        )}
        {row.editId !== null && (
          <button type="button" class="vp-act" aria-label={`Edit ${name}`} title="Edit this view" onClick={() => a.onEdit(row.editId!)}>
            <Pencil size={14} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          class="vp-act"
          aria-label={`New view from ${name}`}
          title="New view from this one"
          onClick={() => a.onNewFrom(key)}
        >
          <Copy size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          class="vp-act"
          aria-label={`Copy a link to ${name}`}
          title={reason ? `Copy a link: ${reason}` : "Copy a link to this view"}
          aria-disabled={reason ? "true" : undefined}
          onClick={() => {
            if (!reason) a.onCopyLink(key);
          }}
        >
          {copied && !reason ? <Check size={14} aria-hidden="true" /> : <Share2 size={14} aria-hidden="true" />}
        </button>
      </span>
      <small class="vp-count">{count ?? ""}</small>
    </li>
  );
}

const publishedRow = (v: PublishedView, depth: number, isDefault: boolean, branch: Row["branch"]): Row => ({
  key: `p:${v.id}`,
  name: v.name,
  icon: v.icon,
  description: v.description,
  depth,
  note: isDefault ? "default" : "",
  saved: false,
  editId: null,
  bookmarkable: !isDefault,
  branch,
});

const savedRow = (s: SavedView): Row => ({ key: `s:${s.id}`, name: s.name, icon: s.icon, description: null, depth: 0, note: "", saved: true, editId: s.id, bookmarkable: true, branch: null });

/** Children by parent id, in file order. */
function childrenOf(list: PublishedViewList | null): Map<string | null, PublishedView[]> {
  const kids = new Map<string | null, PublishedView[]>();
  for (const v of list?.views ?? []) kids.set(v.parent, [...(kids.get(v.parent) ?? []), v]);
  return kids;
}

export default function ViewPicker(props: ViewPickerProps) {
  const { list, saved, adhoc } = props;
  const panel = usePanel(PICKER_ID, 20, "end", () => {
    setQuery("");
    setBranches({});
    closing.reset();
  });
  const closing = useClosing(props, panel.hide);
  const [query, setQuery] = useState("");
  const [branches, setBranches] = useState<Record<string, boolean>>({});
  const kids = useMemo(() => childrenOf(list), [list]);

  const rows = ((): { published: Row[]; saved: Row[] } => {
    if (!panel.open) return { published: [], saved: [] };
    const needle = query.trim().toLowerCase();
    const hit = (name: string) => needle === "" || name.toLowerCase().includes(needle);
    const subtree = (v: PublishedView): boolean => hit(v.name) || (kids.get(v.id) ?? []).some(subtree);
    // Branches start open, so a narrower view shows under its parent at once; a search opens every branch.
    const isOpen = (id: string) => needle !== "" || (branches[id] ?? true);
    const published: Row[] = [];
    if (hit("All")) {
      published.push({ key: ALL_KEY, name: "All", icon: "layers", description: null, depth: 0, note: "", saved: false, editId: null, bookmarkable: false, branch: null });
    }
    const walk = (v: PublishedView, depth: number) => {
      if (!subtree(v)) return;
      const children = kids.get(v.id) ?? [];
      const open = isOpen(v.id);
      const branch = children.length > 0 ? { open, flip: () => setBranches({ ...branches, [v.id]: !open }) } : null;
      published.push(publishedRow(v, depth, v.id === list?.default, branch));
      if (open) for (const c of children) walk(c, depth + 1);
    };
    for (const v of kids.get(null) ?? []) walk(v, 0);
    const own = saved
      .filter((s) => hit(s.name))
      .map(savedRow);
    return { published, saved: own };
  })();

  const a = closing.actions;
  const copied = (key: string) => closing.copied === key;
  return (
    <div class="view-picker" ref={panel.ref} {...panel.popover}>
      <input
        type="text"
        class="vp-search"
        placeholder="Search views"
        aria-label="Search views"
        value={query}
        onInput={(e) => setQuery(e.currentTarget.value)}
      />
      {panel.open && (
        <div class="vp-scroll">
          <p class="vp-cap" id="grim-vp-published">published in this index</p>
          {rows.published.length > 0 ? (
            <ul class="vp-list" aria-labelledby="grim-vp-published">
              {rows.published.map((r) => <RowItem key={r.key} row={r} a={a} copied={copied(r.key)} />)}
            </ul>
          ) : (
            <p class="vp-empty">No published view matches.</p>
          )}
          <p class="vp-cap" id="grim-vp-saved" data-rule="">saved in this browser</p>
          {rows.saved.length > 0 ? (
            <ul class="vp-list" aria-labelledby="grim-vp-saved">
              {rows.saved.map((r) => <RowItem key={r.key} row={r} a={a} copied={copied(r.key)} />)}
            </ul>
          ) : (
            <p class="vp-empty">{saved.length === 0 ? "None yet." : "No saved view matches."}</p>
          )}
          {adhoc && (
            <>
              <p class="vp-cap" id="grim-vp-link" data-rule="">from a shared link</p>
              <ul class="vp-list" aria-labelledby="grim-vp-link">
                <RowItem
                  row={{ key: "adhoc", name: adhoc.name, icon: adhoc.icon, description: null, depth: 0, note: "", saved: true, editId: null, bookmarkable: false, branch: null }}
                  a={a}
                  copied={copied("adhoc")}
                />
              </ul>
            </>
          )}
        </div>
      )}
      <div class="vp-foot">
        <button
          type="button"
          class="vp-new"
          onClick={() => {
            props.onNewEmpty();
            panel.hide();
          }}
        >
          <Plus size={14} aria-hidden="true" />
          <span>New view</span>
        </button>
      </div>
    </div>
  );
}

/** One action of a tab menu; a disabled one stays in the list, says why in its title, and does nothing when chosen. */
function MenuItem(p: { Icon: LucideIcon; text: string; title: string; reason?: string | null; href?: string | null; onChoose: () => void }) {
  const title = p.reason ? `${p.title}: ${p.reason}` : p.title;
  const body = (
    <>
      <p.Icon size={16} aria-hidden="true" />
      <span>{p.text}</span>
    </>
  );
  return p.href && !p.reason ? (
    <a class="ve-item" role="menuitem" tabIndex={-1} href={p.href} title={title} onClick={p.onChoose}>
      {body}
    </a>
  ) : (
    <button
      type="button"
      class="ve-item"
      role="menuitem"
      tabIndex={-1}
      title={title}
      aria-disabled={p.reason ? "true" : undefined}
      onClick={() => {
        if (!p.reason) p.onChoose();
      }}
    >
      {body}
    </button>
  );
}

/** A bookmarked view's menu, as the strip's chevron opens it: actions for the view like a context menu, then what narrows it. */
export function TabMenu(props: TabMenuProps) {
  const { list, root, saved } = props;
  const panel = usePanel(tabMenuId(root), 12, "start", () => closing.reset());
  const closing = useClosing(props, panel.hide);
  const kids = useMemo(() => childrenOf(list), [list]);
  const rows: Row[] = [];
  const start = list?.views.find((v) => `p:${v.id}` === root);
  const own = saved.find((x) => `s:${x.id}` === root);
  if (panel.open && start) {
    const walk = (v: PublishedView, depth: number) => {
      rows.push(publishedRow(v, depth, v.id === list?.default, null));
      for (const c of kids.get(v.id) ?? []) walk(c, depth + 1);
    };
    walk(start, 0);
  }
  const a: RowActions = { ...closing.actions, onPick: (key) => { props.onPickIn(root, key); panel.hide(); } };
  const forms = panel.open ? props.formsOf(root) : null;
  // The items render after the popover opens, so the toggle handler can come too early to find one.
  useEffect(() => {
    if (panel.open) panel.ref.current?.querySelector<HTMLElement>(".vm-actions .ve-item")?.focus();
  }, [panel.open]);
  const choose = (run: () => void) => () => {
    panel.hide();
    run();
  };
  const name = start?.name ?? own?.name ?? root;
  const onKeyDown = (event: KeyboardEvent) => {
    const inMenu = (event.target as HTMLElement).closest(".vm-actions");
    if (event.key === "Escape") {
      event.stopPropagation();
      panel.hide();
      return void (panel.trigger() as HTMLElement | null)?.focus();
    }
    if (inMenu && walkMenu(event, [...panel.ref.current!.querySelectorAll<HTMLElement>('.vm-actions [role="menuitem"]')])) return;
    if (!inMenu) panel.popover.onKeyDown(event);
  };
  return (
    <div class="view-picker view-menu" ref={panel.ref} {...panel.popover} aria-label={`Actions for ${name}`} onKeyDown={onKeyDown}>
      {panel.open && forms && (
        <>
          <div class="vm-actions" role="menu" aria-label={`Actions for ${name}`}>
            <MenuItem Icon={StarOff} text="Remove bookmark" title="Remove this view's tab" onChoose={choose(() => props.onToggleTab(root))} />
            {own ? (
              <MenuItem Icon={Pencil} text="Edit view" title="Edit this view" onChoose={choose(() => props.onEdit(own.id))} />
            ) : (
              <MenuItem Icon={Copy} text="New view from this" title="New view from this one" onChoose={choose(() => props.onNewFrom(root))} />
            )}
            <div class="vm-sep" role="separator" />
            {FORMS.map(({ key, Icon, text, title }) => {
              if (key === "vscode") {
                return (
                <MenuItem key={key} Icon={Icon} text={text} title={title} href={forms.vscode.url} reason={forms.vscode.url ? null : forms.vscode.reason ?? "this index has no VS Code link"} onChoose={choose(() => {})} />
                );
              }
              const action = forms.actions[key];
              return (
                action && (
                  <MenuItem key={key} Icon={Icon} text={text} title={title} reason={action.disabledReason} onChoose={choose(() => void action.run())} />
                )
              );
            })}
          </div>
          {rows.length > 1 && (
            <>
              <p class="vp-cap" data-rule="" id={`${tabMenuId(root)}-in`}>Views inside</p>
              <ul class="vp-list" aria-labelledby={`${tabMenuId(root)}-in`}>
                {rows.map((r) => <RowItem key={r.key} row={r} a={a} copied={closing.copied === r.key} />)}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
