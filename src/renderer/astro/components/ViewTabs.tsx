// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// The view strip above the search row: "All", the index's default
// view, then the bookmarked views, and at the right end one combo tab that
// holds the last view picked (or the one being edited) with the picker behind
// its chevron, and behind its name once that view is the selected one. Every bookmarked view has its own three-dot menu, which opens the same way; the styles show the dots on the selected or focused bookmark only. Names
// are only ever text nodes. It filters one list rather than switching panels,
// so it is a labelled group of toggle buttons (aria-pressed), not an ARIA tablist.
import { ChevronDown, Ellipsis, Layers, ListTree } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

import ViewIcon, { type IndexIcons } from "./ViewIcon.js";

export const PICKER_ID = "grim-view-picker";
/** The popover of the tab whose view is `key`; ids only ever carry the characters of a view id. */
export const tabMenuId = (key: string) => `grim-view-menu-${key.replace(":", "-")}`;
/** The picker's key for "All", which is no stored pick. */
export const ALL_KEY = "all";

export interface TabItem {
  /** What a click selects: `all`, or `p:<id>` / `s:<id>`, the storage form of a pick. */
  key: string;
  /** The tab's own root, which differs from `key` once a narrower view was picked inside it. */
  root: string;
  /** `Root` or `Root › Child`. */
  title: string;
  rootTitle: string;
  icon: string | null;
  tip: string | null;
  selected: boolean;
  /** Whether the tab has a three-dot menu: every bookmark does. */
  hasMenu: boolean;
  /** A bookmark: the only tabs that reorder, because their order comes from storage and the rest is server markup. */
  movable: boolean;
}

export interface ComboItem {
  /** The pick this tab selects, or `null` for a view that is not in the list (a link, a draft). */
  key: string | null;
  title: string;
  icon: string | null;
  tip: string;
  selected: boolean;
}

export interface ViewTabsProps {
  tabs: TabItem[];
  /** `null` is the bare "Pick a view". */
  combo: ComboItem | null;
  indexIcons: IndexIcons | null;
  triggerRef: { current: HTMLButtonElement | null };
  onTab: (key: string) => void;
  /** The movable tabs' roots in their new order, after a drag or Alt+Arrow. */
  onReorder: (roots: string[]) => void;
  /** The picker and the tab menus, rendered beside the tab list. */
  menus: ComponentChildren;
}

/** Horizontal travel before a press becomes a drag, so a click with a shaky hand still selects. */
const DRAG_THRESHOLD = 6;

interface Drag {
  root: string;
  item: HTMLElement;
  pointerId: number;
  startX: number;
  active: boolean;
  /** The other movable tabs in strip order, with their midpoints taken when the drag began. */
  others: { root: string; el: HTMLElement; mid: number }[];
  from: number;
  mid: number;
  width: number;
  to: number;
  /** The Escape listener, kept here because each render builds new handlers. */
  onKey: ((e: KeyboardEvent) => void) | null;
}

export default function ViewTabs(props: ViewTabsProps) {
  const { tabs, combo, indexIcons, triggerRef } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const inkRef = useRef<HTMLSpanElement>(null);
  const inkItem = useRef<Element | null>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const focusAfter = useRef<string | null>(null);
  const [moved, setMoved] = useState("");
  const prevRoots = useRef<string[]>([]);

  // One underline under the selected item, measured from the DOM; the server markup keeps each tab's own border.
  const measure = (animate: boolean) => {
    const list = listRef.current;
    const ink = inkRef.current;
    if (!list || !ink) return;
    const tab = list.querySelector<HTMLElement>('.vt-tab[aria-pressed="true"]');
    const item = tab?.closest<HTMLElement>(".vt-item");
    if (!tab || !item) {
      list.dataset.ink = "none";
      inkItem.current = null;
      return;
    }
    const l = list.getBoundingClientRect();
    const i = item.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    ink.style.setProperty("--ink-x", `${i.left - l.left}px`);
    // The tab's own border is its bottom 2px, which overlaps the strip's hairline.
    ink.style.setProperty("--ink-y", `${t.bottom - 2 - l.top}px`);
    ink.style.setProperty("--ink-w", `${i.width}px`);
    list.dataset.ink = animate && inkItem.current && inkItem.current !== item ? "move" : "still";
    inkItem.current = item;
  };
  const measureNow = useRef(measure);
  measureNow.current = measure;

  useLayoutEffect(() => {
    measure(true);
    const list = listRef.current;
    // A tab that went away (its bookmark was removed from its menu) takes focus with it; hand it to the tab that took its place.
    const roots = tabs.map((t) => t.root);
    const gone = prevRoots.current.findIndex((r) => !roots.includes(r));
    prevRoots.current = roots;
    if (gone >= 0 && list && (!document.activeElement || document.activeElement === document.body)) {
      const btns = list.querySelectorAll<HTMLElement>(".vt-tab");
      btns[Math.min(gone, btns.length - 1)]?.focus();
    }
    if (focusAfter.current !== null) {
      const el = [...(list?.querySelectorAll<HTMLElement>(".vt-item[data-movable]") ?? [])].find((e) => e.dataset.movable === focusAfter.current);
      const tab = el?.querySelector<HTMLElement>(".vt-tab");
      if (tab && document.activeElement !== tab) tab.focus();
      focusAfter.current = null;
    }
  });
  useLayoutEffect(() => {
    // jsdom has no ResizeObserver; the every-render measure covers it there.
    if (typeof ResizeObserver === "undefined" || !listRef.current) return;
    const ro = new ResizeObserver(() => measureNow.current(false));
    ro.observe(listRef.current);
    return () => ro.disconnect();
  }, []);

  const endDrag = (commit: boolean) => {
    const d = drag.current;
    const list = listRef.current;
    if (!d || !list) return;
    drag.current = null;
    if (d.onKey) document.removeEventListener("keydown", d.onKey, true);
    list.removeAttribute("data-sorting");
    d.item.removeAttribute("data-dragging");
    for (const o of d.others) o.el.style.transform = "";
    d.item.style.transform = "";
    try {
      d.item.querySelector<HTMLElement>(".vt-tab")?.releasePointerCapture?.(d.pointerId);
    } catch {
      // Already released, or the pointer is gone.
    }
    if (d.active) {
      // The click that ends a real drag must not select the tab.
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      if (commit && d.to !== d.from) {
        const order = d.others.map((o) => o.root);
        order.splice(d.to, 0, d.root);
        props.onReorder(order);
      }
    }
    measure(false);
  };
  const press = (e: PointerEvent, t: TabItem) => {
    if (!t.movable || e.pointerType === "touch" || e.button !== 0) return;
    const item = (e.currentTarget as HTMLElement).closest<HTMLElement>(".vt-item")!;
    drag.current = { root: t.root, item, pointerId: e.pointerId, startX: e.clientX, active: false, others: [], from: 0, mid: 0, width: 0, to: 0, onKey: null };
    // Captured from the press, so a fast move that leaves the tab still reaches it.
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    const list = listRef.current;
    if (!d || !list || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.active) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      const all = [...list.querySelectorAll<HTMLElement>(".vt-item[data-movable]")].map((el) => {
        const r = el.getBoundingClientRect();
        return { root: el.dataset.movable!, el, mid: r.left + r.width / 2, width: r.width };
      });
      const me = all.find((o) => o.el === d.item);
      if (!me) return endDrag(false);
      d.active = true;
      d.from = all.indexOf(me);
      d.to = d.from;
      d.mid = me.mid;
      d.width = me.width;
      d.others = all.filter((o) => o !== me);
      list.setAttribute("data-sorting", "");
      d.item.setAttribute("data-dragging", "");
      d.onKey = (k) => {
        if (k.key !== "Escape") return;
        k.stopPropagation();
        endDrag(false);
      };
      document.addEventListener("keydown", d.onKey, true);
    }
    d.to = d.others.filter((o) => o.mid < d.mid + dx).length;
    d.item.style.transform = `translateX(${dx}px)`;
    d.others.forEach((o, i) => {
      // A tab the dragged one has passed moves over by the dragged tab's width.
      const shift = i < d.from && i >= d.to ? d.width : i >= d.from && i < d.to ? -d.width : 0;
      o.el.style.transform = shift ? `translateX(${shift}px)` : "";
    });
    measure(false);
  };
  const nudge = (e: KeyboardEvent, t: TabItem) => {
    if (!t.movable || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    // Alt+Arrow is the browser's back and forward.
    e.preventDefault();
    const roots = tabs.filter((x) => x.movable).map((x) => x.root);
    const at = roots.indexOf(t.root);
    const to = at + (e.key === "ArrowLeft" ? -1 : 1);
    if (to < 0 || to >= roots.length) return;
    roots.splice(at, 1);
    roots.splice(to, 0, t.root);
    focusAfter.current = t.root;
    setMoved(`Moved ${t.title} to position ${to + 1} of ${roots.length}`);
    props.onReorder(roots);
  };
  // The combo's name selects its view first; once that view is selected (or there is none), it opens the picker.
  const comboSelects = combo !== null && combo.key !== null && !combo.selected;
  const pickerWasOpen = useRef(false);
  // The same for a bookmarked tab's menu: its name opens it once that tab is the selected one.
  const menuWasOpen = useRef(false);
  return (
    <div class="view-strip">
      <div class="vt-list" role="group" aria-label="Views" ref={listRef}>
        <span class="vt-ink" aria-hidden="true" ref={inkRef} />
        {tabs.map((t) => (
          <span class="vt-item" key={t.root} data-menu={t.hasMenu ? tabMenuId(t.root) : undefined} data-movable={t.movable ? t.root : undefined}>
            <button
              type="button"
              class="vt-tab"
              aria-pressed={t.selected}
              title={t.tip ?? undefined}
              aria-haspopup={t.hasMenu && t.selected ? "menu" : undefined}
              onClick={(e) => {
                if (suppressClick.current) return void (suppressClick.current = false);
                const wasOpen = menuWasOpen.current;
                menuWasOpen.current = false;
                if (!t.hasMenu || !t.selected) return props.onTab(t.key);
                // The press that leads to this click already closed an open menu; opening it again would undo that.
                if (!wasOpen) (e.currentTarget as HTMLElement).closest(".vt-item")?.querySelector<HTMLElement>(".vt-drop")?.click();
              }}
              onPointerDown={(e) => {
                menuWasOpen.current = document.getElementById(tabMenuId(t.root))?.matches(":popover-open") ?? false;
                press(e, t);
              }}
              onPointerMove={move}
              onPointerUp={() => endDrag(true)}
              onPointerCancel={() => endDrag(false)}
              onKeyDown={(e) => nudge(e, t)}
              onDragStart={t.movable ? (e) => e.preventDefault() : undefined}
            >
              {t.root === ALL_KEY ? <Layers size={14} aria-hidden="true" /> : <ViewIcon name={t.icon} indexIcons={indexIcons} size={14} />}
              <span class="vt-name">{t.title}</span>
            </button>
            {t.hasMenu && (
              <button
                type="button"
                class="vt-drop"
                popovertarget={tabMenuId(t.root)}
                aria-haspopup="menu"
                aria-label={`Actions for ${t.rootTitle}`}
                title={`Actions for ${t.rootTitle}`}
              >
                <Ellipsis size={14} aria-hidden="true" />
              </button>
            )}
          </span>
        ))}
        <span class="vt-item vt-combo">
          <button
            type="button"
            class="vt-tab"
            aria-pressed={combo?.selected ?? false}
            title={combo?.tip ?? "Pick a view from the list"}
            aria-haspopup={comboSelects ? undefined : "dialog"}
            onPointerDown={() => {
              pickerWasOpen.current = document.getElementById(PICKER_ID)?.matches(":popover-open") ?? false;
            }}
            onClick={() => {
              // The press that leads to this click already closed an open picker; opening it again would undo that.
              const wasOpen = pickerWasOpen.current;
              pickerWasOpen.current = false;
              if (comboSelects) props.onTab(combo.key!);
              else if (!wasOpen) triggerRef.current?.click();
            }}
          >
            {combo ? <ViewIcon name={combo.icon} indexIcons={indexIcons} size={14} /> : <ListTree size={14} aria-hidden="true" />}
            <span class="vt-name">{combo ? combo.title : "Pick a view"}</span>
          </button>
          <button
            type="button"
            class="vt-drop"
            ref={triggerRef}
            popovertarget={PICKER_ID}
            aria-haspopup="dialog"
            aria-label="Choose another view"
            title="Choose another view"
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </span>
      </div>
      <span class="sr-only" role="status">
        {moved}
      </span>
      {props.menus}
    </div>
  );
}
