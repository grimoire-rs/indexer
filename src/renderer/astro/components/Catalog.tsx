import type { PublishedViewList, ViewFilter, ViewRules, ViewsDigest } from "../../../views/types.js";
import { compileFilter, matches, splitRef } from "../../../views/glob.js";
import { MAX_NAME } from "../../../views/rules.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
// Lucide (ISC) draws the toolbar. The brand marks and kind glyphs moved out
// with the card and the row that wear them.
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChevronDown,
  LayoutGrid,
  List,
  Rows3,
  Rows4,
  X,
} from "lucide-preact";
import { PackageCard } from "./PackageCard.js";
import ViewTabs, { ALL_KEY, type ComboItem, type TabItem } from "./ViewTabs.js";
// TYPE-ONLY: the picker and the editor fuzzy-search with `lib/search.js`, so they load
// with `await import()` the first time they are shown, like the matcher below.
import type { ViewDraft, ViewEditorProps } from "./ViewEditor.js";
import { type TabForms, walkMenu } from "./viewforms.js";
import { PackageRow } from "./PackageRow.js";
import { keywordFrequency, selectRailKeywords } from "../lib/keywordRail.js";
import {
  PACKAGE_HREF,
  HARNESS_NAME,
  cardPackage,
  indexAgo,
  validServes,
  type CardPackage,
} from "../lib/catalog.js";
import { withBase } from "../lib/base.js";
import {
  aiPrompt,
  indexEntry,
  registryCommand,
  shareLink,
  viewSlug,
  vscodeLink,
} from "../lib/viewexport.js";
import {
  MAX_SAVED,
  STORAGE_FAILED,
  loadViewList,
  newSavedId,
  onViewStorage,
  parseViewUrl,
  selectionRules,
  viewStore,
  writeViewUrl,
  zeroHitHint,
  type SavedView,
  type ViewSelection,
} from "../lib/views.js";
import type { CatalogPackage } from "../../types.js";
// TYPE-ONLY, and it has to stay that way: `../lib/search.js` (the matcher,
// and the `/all.json` fetch behind it) is loaded with `await import()` below
// so neither reaches a reader who never types. A value import here would
// fold it back into the island's own chunk.
import type { applyCutoff, Scores, SearchIndex } from "../lib/search.js";
import { compare, descending, NATURAL, type Dir, type Sort } from "../lib/order.js";

// Re-exported for the home page and for any theme component that sorts the way the catalog does.
export { compare, NATURAL, type Dir, type Sort };

// Known kinds get stable chip ordering + badge colors; unknown kinds
// (future schema growth) still render with a neutral badge.
export const KNOWN_KINDS = ["skill", "rule", "agent", "mcp", "bundle", "hook", "settings", "mod", "plugin"];

function kindOrder(kind: string): number {
  const i = KNOWN_KINDS.indexOf(kind);
  return i === -1 ? KNOWN_KINDS.length : i;
}

/** Roomy cards, or the same packages as a scannable list. */
export type View = "cards" | "table";

/**
 * How many keyword chips the rail shows at once, actives included.
 *
 * Everything past it goes behind the overflow menu. The cap is the point:
 * this catalog's keyword vocabulary is open-ended, and a rail that renders
 * all of it is a wall of chips nobody reads.
 */
const KEYWORD_CHIP_LIMIT = 8;

/**
 * How many packages the catalog builds at a time. See `limit` in `Catalog`.
 * Exported because the home page serves exactly one window of cards.
 */
export const WINDOW = 48;

/**
 * `popovertarget` needs an id, and the catalog is a singleton on its page —
 * one island, one toolbar, one overflow menu — so this is a constant rather
 * than something generated per mount.
 */
const KEYWORD_MENU_ID = "grim-keyword-overflow";
/** Same reason, for the sort field's menu. */
const SORT_MENU_ID = "grim-sort-menu";


// The two install scopes previously wore the VS Code extension's own
// codicons so "project" and "global" read identically in both. That parity
// is gone on purpose: every icon now comes from one set. `FolderRoot` and
// `Globe` are the nearest Lucide equivalents and carry the same meaning.

/**
 * The reader's own preferences, kept out of the URL.
 *
 * The split is deliberate and matches grim: `q`, `kind` and `kw` are *what
 * you are looking at* — a keyword chip on a package page links to
 * `/?kw=<keyword>`, so that half has to stay shareable — while sort,
 * direction, deprecated visibility and the cards/table choice are *how you
 * like the catalog arranged*, the same answer on every visit. grim keeps
 * `show_deprecated` in its config file for exactly that reason.
 *
 * Both accessors swallow: reading `localStorage` throws outright, not
 * returns null, in a browser set to block site data, and a catalog is not
 * worth a blank page. A reader who blocks it browses without preferences.
 */
const PREF = "grim.catalog.";

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(PREF + key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(PREF + key);
    else localStorage.setItem(PREF + key, value);
  } catch {
    // Nothing to do and nothing to report: preferences are a convenience.
  }
}

/**
 * A comma-joined URL parameter, back into the list it was.
 *
 * Empty and absent are the same answer — `?kind=` is a reader who cleared
 * the filter, not a request for the kind named "". Duplicates collapse so a
 * hand-edited `?kw=a,a` cannot render the same chip twice.
 */
function list(value: string | null): string[] {
  return [...new Set((value ?? "").split(",").filter(Boolean))];
}

/** Typing inside one of these means a bare keystroke is text, not a shortcut. */
function isTyping(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node) return false;
  return (
    node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)
  );
}

/**
 * How many cards the grid actually laid out per row.
 *
 * Measured, not read from CSS: the track list is `auto-fill` with a minimum
 * width, so the count is a layout outcome that depends on the viewport. The
 * first card whose top edge drops below the first row's starts row two.
 *
 * The table view needs no branch of its own — its rows stack, so the second
 * one is already below the first and this measures the 1 that makes every
 * arrow key move by a single row.
 */
function columnCount(cards: HTMLElement[]): number {
  if (cards.length < 2) return 1;
  const top = cards[0]!.offsetTop;
  const wrapped = cards.findIndex((card) => card.offsetTop > top);
  return wrapped === -1 ? cards.length : wrapped;
}

/**
 * Seat a popover panel under its trigger.
 *
 * A popover lives in the top layer and is positioned against the viewport
 * rather than against any ancestor — which is the point (`.filter-row` is a
 * scroll container and used to crop the keyword menu). That leaves the seat
 * to us.
 *
 * It always opens downward: the toolbar sits at the top of the page, and a
 * flip would only ever fire on a viewport short enough that the panel has
 * nowhere to go either way. What does not fit becomes `max-height` and
 * scrolls inside the list.
 *
 * Called twice per open, from `beforetoggle` and again from `toggle`. The
 * first runs while the panel is still `display: none`, so its measured width
 * is 0 and the horizontal clamp is a no-op — but the vertical seat is right,
 * which is what stops it appearing in the wrong place for a frame. The
 * second has a real width and finishes the clamp.
 */
function seatPopover(panel: HTMLElement | null, trigger: HTMLElement | null) {
  if (!panel || !trigger) return;
  const seat = trigger.getBoundingClientRect();
  const gap = 8;
  const width = panel.getBoundingClientRect().width;
  panel.style.left = `${Math.max(gap, Math.min(seat.left, window.innerWidth - width - gap))}px`;
  panel.style.top = `${seat.bottom + gap}px`;
  panel.style.maxHeight = `${Math.max(120, window.innerHeight - seat.bottom - gap * 3)}px`;
}

/**
 * Arrow keys, Home and End walk a menu's items, wrapping — the keyboard half
 * of the `menu` role; Enter and Space are the items' own, as buttons. Tab is left alone: it leaves the menu, and the popover
 * light-dismisses behind it.
 */
function moveMenuFocus(event: KeyboardEvent) {
  // Escape is the popover's own: it closes the menu. Kept off the document,
  // whose Escape handler would otherwise also clear the reader's filters.
  if (event.key === "Escape") {
    event.stopPropagation();
    return;
  }
  walkMenu(event, [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role=menuitemradio]")]);
}

/**
 * The same packages as a list, for reading down a column rather than across
 * a grid.
 *
 * **A row is an anchor, and there is no `<table>`.** Two reasons, and the
 * first is the load-bearing one: a header row that cannot sort is a header
 * row that *looks* like it sorts — every reader who has met a data table
 * clicks it once. Sorting lives in the toolbar, so the table has no headers,
 * and a headerless table has no column semantics left to justify the element.
 * What remains is a list of links, which is what this is. A CSS grid with
 * `subgrid` rows keeps the columns aligned without the markup.
 *
 * The anchor is also what makes the whole row clickable, focusable and
 * middle-clickable for free — no stretched-link overlay, no synthetic Enter
 * handler. A row carries no controls of its own: the install buttons and the
 * vote links are what the card exists for, and repeating them per row would
 * be five columns of icons. The detail page has all of them.
 *
 * Columns are fixed, unlike the keyword rail above — deliberately. A column
 * is a slot the eye tracks down; one that appears and disappears as the
 * filters change destroys the alignment the table exists to give. The rating
 * column is the one exception, and it is decided once per index rather than
 * per filter.
 */
function PackageTable({
  packages,
  hasRatings,
  hasDownloads,
  href,
  busy,
  onKeyDown,
  rootRef,
}: {
  packages: CardPackage[];
  hasRatings: boolean;
  hasDownloads: boolean;
  href: string;
  busy: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  rootRef: { current: HTMLElement | null };
}) {
  return (
    <div
      class={["table", hasDownloads && "counted", hasRatings && "rated"]
        .filter(Boolean)
        .join(" ")}
      data-slot="package-table"
      aria-busy={busy || undefined}
      ref={(el) => {
        rootRef.current = el;
      }}
    >
      {packages.map((p) => (
        <PackageRow
          key={`${p.namespace}/${p.name}`}
          pkg={p}
          hasRatings={hasRatings}
          hasDownloads={hasDownloads}
          href={href}
          onKeyDown={onKeyDown}
        />
      ))}
    </div>
  );
}

// One `import()` shared by both loads, which can start in the same tick.
let digestfetchModule: Promise<typeof import("../lib/digestfetch.js")> | undefined;
const digestfetch = () => (digestfetchModule ??= import("../lib/digestfetch.js"));

/** Inflated bytes. A stats blob past this is not loaded and the cards show no figures from it. */
const STATS_CAP = 128 * 1024 * 1024;

/** The two stats a card draws, as the stats blob carries them per ref. */
interface StatEntry {
  rating?: { up?: unknown; url?: unknown };
  downloads?: { total?: unknown };
}

/**
 * The stats blob's `entries`, as a `Map`: refs come off the wire, and a plain
 * object keyed by them would let `__proto__` or `constructor` read the wrong
 * thing.
 */
function decodeStats(value: unknown): ReadonlyMap<string, StatEntry> {
  const entries = (value as { entries?: unknown } | null)?.entries;
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
    throw new Error("stats blob has no entries");
  }
  return new Map(Object.entries(entries as Record<string, StatEntry>));
}

/**
 * Join the stats blob onto a package: the same two figures the build joins
 * into `all.json`. A figure the blob lacks, or carries as something other than
 * a number, leaves what the package already had.
 */
export function withStats(p: CardPackage, stats: ReadonlyMap<string, StatEntry>): CardPackage {
  const entry = stats.get(p.ref);
  const up = entry?.rating?.up;
  const total = entry?.downloads?.total;
  if (typeof up !== "number" && typeof total !== "number") return p;
  const url = entry?.rating?.url;
  return {
    ...p,
    ...(typeof up === "number" && { rating: typeof url === "string" ? { up, url } : { up } }),
    ...(typeof total === "number" && { downloads: { total } }),
  };
}

/** One kind's size in the whole catalog; `deprecated` of `total` are retired. */
export interface KindCount {
  total: number;
  deprecated: number;
}

/** Which controls the whole catalog earns, and how many of it is retired. */
export interface CatalogFlags {
  hasDeprecated: boolean;
  hasRatings: boolean;
  hasDownloads: boolean;
  deprecated: number;
}

// ---------------------------------------------------------------------------
// Index views. Every identifier here carries the `indexView` prefix, apart from
// the module-level helpers, which are plain functions of their arguments.

const indexViewPicker = () => import("./ViewPicker.js");
const indexViewEditor = () => import("./ViewEditor.js");

/** The view list's digest: the island's prop, else what the page puts on `#grim-digests`. */
function indexViewDigest(views: ViewsDigest | null | undefined): { sha256: string; size: number } | null {
  if (views) return { sha256: views.sha256, size: views.size };
  const at = document.getElementById("grim-digests")?.dataset;
  const size = Number(at?.grimViewsSize);
  return at?.grimViews && Number.isInteger(size) ? { sha256: at.grimViews, size } : null;
}

/** Copy through the page's toast, the way a card's copy button does. */
function indexViewCopy(text: string, name: string): Promise<boolean> {
  return navigator.clipboard.writeText(text).then(
    () => {
      document.dispatchEvent(new CustomEvent("grimoire:copied", { detail: { name, value: text } }));
      return true;
    },
    () => false,
  );
}

/**
 * The index a command names. An index with no configured address hands out the
 * one the visitor loaded the page from (the layout's `__grimDeriveIndex`); the
 * same rule here keeps the view's command beside the page's own.
 */
function indexViewIndex(built: string): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="grim-index"]');
  if (!meta || meta.content !== built || !/^https?:$/.test(location.protocol)) return built;
  try {
    return (location.origin + new URL(built).pathname).replace(/\/+$/, "");
  } catch {
    return built;
  }
}

/**
 * The alias and index the header's "add registry" bar names, read from its
 * server-rendered Project command, so the page carries no second copy of them.
 */
function indexViewBarRegistry(): { alias: string; index: string } | null {
  const pick = document.querySelector<HTMLElement>(
    '[data-os-switch][data-os-noun="registry add command"] [data-os-pick][data-os-name="Project"]',
  );
  const m = /^grim config registry add (\S+) --index (\S+)$/.exec(pick?.dataset.osPick ?? "");
  return m ? { alias: m[1]!, index: m[2]! } : null;
}

/** The scope the header's "add registry" bar currently shows, which a tab menu's VS Code link follows. */
function indexViewBarScope(): "global" | "project" {
  const checked = document.querySelector<HTMLElement>(
    '[data-os-switch][data-os-noun="registry add command"] [data-os-pick][aria-checked="true"]',
  );
  return checked?.dataset.osName === "Project" ? "project" : "global";
}

const INDEX_VIEW_NONE: ViewSelection = { kind: "all" };

// `vscodeExtension` arrives as a prop, not from lib/data: this island
// hydrates in the browser, so importing the build-time payload here would
// ship the whole catalog twice.
export default function Catalog({
  packages,
  vscodeExtension,
  builtAt,
  total,
  kindCounts,
  flags,
  searchDigest,
  statsDigest,
  views,
  defaultRules,
  registry: registryProp = null,
  repoUrl = null,
  searchUrl = "/all.json",
  href = PACKAGE_HREF,
}: {
  packages: CardPackage[];
  vscodeExtension: string | null;
  /** The catalog's size when `packages` is only its first screenful. Absent: `packages` is all of it. */
  total?: number;
  /** Per kind, over the whole catalog. Replaces counting `packages` for the kind chips. */
  kindCounts?: Record<string, KindCount>;
  /** Over the whole catalog. Replaces scanning `packages` for the toggle and the rating and download sorts. */
  flags?: CatalogFlags;
  /** SHA-256 of the published search file; `null` when the build published none. */
  searchDigest?: string | null;
  /** SHA-256 of the published stats blob; `null` when the build published none. */
  statsDigest?: string | null;
  /** The published view list `index.html` names; absent or `null` when there is none. */
  views?: ViewsDigest | null;
  /** The default view's rules, when every card is in `packages`: the first render filters by them before the list is in. */
  defaultRules?: { include: string[]; exclude: string[] } | null;
  /** The index's registry alias and address, for a view's copyable command; absent, read from the header bar. */
  registry?: { alias: string; index: string } | null;
  /** The index repository, named in the AI prompt for a new view. */
  repoUrl?: string | null;
  /** Site-root URL of the record array the search matcher loads; the marketplace serves its own. */
  searchUrl?: string;
  /** Card and row link template, see `packageHref`. */
  href?: string;
  /** When this site was rendered, RFC 3339 UTC. See `GrimoireData.builtAt`. */
  builtAt: string;
}) {
  // Empty on the first render, ALWAYS — `?q=…` is applied a beat later, in
  // the layout effect below. This is not a style preference, it is the one
  // rule this island has to obey.
  //
  // Preact does not diff props while hydrating; its own source says so, and
  // only re-applies props whose value is a function. Text children *are*
  // diffed. So when the first client render disagrees with the server's, you
  // get cards whose text is right and whose every attribute belongs to
  // whichever package the server put at that position: one package's logo
  // over another's name, and a link that opens the wrong page. Nothing
  // throws. This used to seed from `location` here, and did exactly that.
  const [query, setQuery] = useState("");
  // Whether the URL's query has been applied. Gates the reveal below, so the
  // catalog is never unhidden while it still shows the unfiltered list.
  const [seeded, setSeeded] = useState(false);
  const [registry, setRegistry] = useState(registryProp);
  // Before the bar sync below rewrites the bar, so the read sees the server's own command.
  useLayoutEffect(() => {
    if (!registryProp) setRegistry(indexViewBarRegistry());
  }, []);
  /**
   * How much room the page gives itself. Moves the space scale alone (see
   * `tokens.css`), so it is spelled on `<html>` rather than held in a class
   * here — the detail pages honour the same preference, and the head script
   * stamps it before first paint so a stored `compact` never relayouts in
   * front of the reader.
   */
  const [density, setDensity] = useState<"comfortable" | "compact">(
    "comfortable",
  );
  // Kinds combine with OR, keywords with AND, and the two groups with each
  // other. That is not an inconsistency, it follows from the data: a package
  // has exactly one kind, so requiring both of two kinds always yields
  // nothing, while it carries many keywords, so requiring both of two is the
  // only reading under which a second click narrows. A facet whose second
  // click *widens* the result set reads as broken.
  const [kinds, setKinds] = useState<string[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  // Harnesses combine with OR, like kinds: a package serves several, and
  // asking for two should widen to either, not demand both.
  const [harnesses, setHarnesses] = useState<string[]>([]);
  const [sort, setSort] = useState<Sort>("name");
  // Direction, not "reversed": what the arrow draws is the order itself.
  const [dir, setDir] = useState<Dir>(NATURAL.name);
  // Deprecated packages are hidden until asked for: a retired package is
  // noise for someone browsing what to install, and the publisher already
  // said as much by deprecating it.
  const [showDeprecated, setShowDeprecated] = useState(false);
  const [view, setView] = useState<View>("cards");
  // Local to the overflow menu and deliberately not shareable: it narrows
  // the list of keywords, not the catalog.
  const [keywordFilter, setKeywordFilter] = useState("");
  // The matcher, once it has been fetched. `null` is the normal state
  // for most of a visit — see the loader below — and every consumer treats
  // it as "fall back to the substring filter", never as an error.
  const [index, setIndex] = useState<SearchIndex | null>(null);
  // The matcher chunk's relevance cutoff, held beside the index because the
  // chunk is only ever reached through `await import()`.
  const [cutoff, setCutoff] = useState<typeof applyCutoff | null>(null);
  // The query the reader asked to see weaker matches for. Keyed on the query
  // rather than a boolean so the next query starts cut again, with no effect
  // to reset it.
  const [weakFor, setWeakFor] = useState<string | null>(null);
  // Scale mode: `packages` is one window of a larger catalog and
  // `searchDigest` names the file holding the rest. `null` is a build that
  // published no file, which is still scale mode — the page is still a window.
  const scale = searchDigest !== undefined;
  // The whole catalog, once the search file is in.
  const [rows, setRows] = useState<CardPackage[] | null>(null);
  const [load, setLoad] = useState<"idle" | "loading" | "failed">("idle");
  // The stats blob, once it is in; `null` until then and for good if it fails.
  const [stats, setStats] = useState<ReadonlyMap<string, StatEntry> | null>(null);
  // The keywords the loaded rows carry; `null` until then.
  const vocabulary = useRef<ReadonlySet<string> | null>(null);
  // Same for the harness names the loaded rows serve.
  const harnessVocabulary = useRef<ReadonlySet<string> | null>(null);

  // Index views. The FIRST render must match the server's, so the selection starts as
  // the server filtered by (the default view, else All) and nothing here reads the URL,
  // storage or the DOM until the layout effect below.
  const indexViewDefault = views?.default ?? null;
  const [indexViewList, setIndexViewList] = useState<PublishedViewList | null>(null);
  // `none`: the index publishes no views. `loading` until the list arrives or fails.
  const [indexViewState, setIndexViewState] = useState<"none" | "loading" | "ready" | "failed">("none");
  const [indexViewSaved, setIndexViewSaved] = useState<SavedView[]>([]);
  const [indexViewTabs, setIndexViewTabs] = useState<string[]>([]);
  const [indexViewLast, setIndexViewLast] = useState<string | null>(null);
  const [indexViewPins, setIndexViewPins] = useState<Record<string, string>>({});
  const indexViewHome: ViewSelection = indexViewDefault ? { kind: "published", id: indexViewDefault } : INDEX_VIEW_NONE;
  const [indexViewSelection, setIndexViewSelection] = useState<ViewSelection>(indexViewHome);
  const [indexViewDraft, setIndexViewDraftNow] = useState<ViewDraft | null>(null);
  const indexViewDraftOpen = useRef(false);
  // Opening or closing the editor moves every card. Where the browser has view transitions, that move is animated.
  const setIndexViewDraft = (next: ViewDraft | null) => {
    const flips = (next !== null) !== indexViewDraftOpen.current;
    indexViewDraftOpen.current = next !== null;
    if (!flips || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return setIndexViewDraftNow(next);
    const run = () => {
      const root = document.documentElement;
      // The transition names apply only while this is set, so nothing is captured at any other time.
      root.dataset.viewShift = "";
      const shift = document.startViewTransition(() => {
        setIndexViewDraftNow(next);
        // Preact renders in a microtask; the browser takes the new picture once this resolves.
        return new Promise<void>((done) => setTimeout(done));
      });
      void shift.finished.finally(() => delete root.dataset.viewShift);
    };
    if (next === null || IndexViewEditor) return run();
    // The editor's code loads on first use; the transition waits for it, or the new picture would have no panel.
    void indexViewEditor().then(
      (m) => {
        setIndexViewEditor(() => m.default);
        if (indexViewDraftOpen.current) run();
      },
      () => setIndexViewDraftNow(next),
    );
  };
  const [indexViewUrlNotice, setIndexViewUrlNotice] = useState<string | null>(null);
  const [indexViewListNotice, setIndexViewListNotice] = useState<string | null>(null);
  const [indexViewStorageFailed, setIndexViewStorageFailed] = useState(false);
  // The picker and the editor, once their chunk is in.
  const [IndexViewPicker, setIndexViewPicker] = useState<typeof import("./ViewPicker.js") | null>(null);
  const [IndexViewEditor, setIndexViewEditor] = useState<(typeof import("./ViewEditor.js"))["default"] | null>(null);
  // The `popstate` handler is registered once, so it reads these rather than state.
  const indexViewListRef = useRef<PublishedViewList | null>(null);
  const indexViewSavedRef = useRef<SavedView[]>([]);
  const indexViewStateRef = useRef<"none" | "loading" | "ready" | "failed">("none");
  // A choice by the reader beats the URL the list load would otherwise re-resolve.
  const indexViewTouched = useRef(false);
  const indexViewTriggerRef = useRef<HTMLButtonElement>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);

  // Both views, one selector: a table row is the Tab stop its card is, so
  // every keyboard path below — the search hatch, ArrowDown out of the
  // chips, Escape's blur — works in either without knowing which is up.
  const cardsOf = () => [
    ...(gridRef.current?.querySelectorAll<HTMLElement>("li.card, a.row") ?? []),
  ];
  // Clipped keyword chips are excluded: they are drawn as nothing, so an
  // arrow key that landed on one would move focus somewhere the reader
  // cannot see it.
  const chipsOf = () => [
    ...(controlsRef.current?.querySelectorAll<HTMLElement>(
      'button.chip:not([aria-hidden="true"])',
    ) ?? []),
  ];

  const railRefs = useRef(new Map<string, HTMLElement>());
  /**
   * Where each chip sat at the last commit, as `offsetLeft`/`offsetTop`.
   *
   * Layout positions, deliberately, not `getBoundingClientRect`: the offsets
   * ignore transforms and page scroll, so a chip measured mid-slide reports
   * the seat it is animating towards rather than the box it is drawn in this
   * frame. See the FLIP effect below for why that distinction is the whole
   * fix.
   */
  const railSeats = useRef(new Map<string, { x: number; y: number }>());
  /** The slide each chip is currently running, so a new one can replace it. */
  const railSlides = useRef(new WeakMap<HTMLElement, Animation>());
  const railRef = useRef<HTMLDivElement>(null);
  /**
   * Which chips are up, in order, as of the current render — written below,
   * once `visibleKeywords` exists, and read by the two layout effects.
   *
   * Both of those effects measure geometry, and a geometry read forces a
   * synchronous style and layout pass over the WHOLE document. Neither had a
   * dependency array, so both ran on every commit — including a commit that
   * changed no chip at all. Switching to the list view is that commit, and at
   * 500 packages it paid two forced layouts over several hundred rows Preact
   * had just mounted: a 600ms task, most of it in `ForcedStyleAndLayout`.
   *
   * A ref rather than a dependency array because the chip list is computed
   * hundreds of lines below these hooks, and a value cannot be a dependency
   * before it exists. Writing a ref during render is safe — it is not state,
   * nothing re-renders from it, and an effect body always runs after the
   * render that wrote it.
   */
  const railSignature = useRef("");
  /** What `railSignature` was when each effect last did its reads. */
  const railMeasured = useRef<string | null>(null);
  const railFlipped = useRef<string | null>(null);

  const kwMenuRef = useRef<HTMLDivElement>(null);
  const kwTriggerRef = useRef<HTMLButtonElement>(null);
  // Drives the trigger's own `aria-expanded` and its open styling. The panel's
  // visibility is the popover's business, not this flag's.
  const [kwMenuOpen, setKwMenuOpen] = useState(false);

  const placeKwMenu = () => seatPopover(kwMenuRef.current, kwTriggerRef.current);

  // The sort field's menu: the same popover, seated the same way. It replaced
  // a native `<select>`, whose open list the OS draws — rounded and in the
  // OS's colours on Windows and macOS, with no way to restyle it in Firefox.
  // A popover is ours to draw, in every engine.
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const sortTriggerRef = useRef<HTMLButtonElement>(null);
  const placeSortMenu = () => seatPopover(sortMenuRef.current, sortTriggerRef.current);

  const pickSort = (next: Sort) => {
    setSort(next);
    // Picking a field takes that field's own direction. Carrying the previous
    // one over lands the reader on "oldest first" because they had asked for
    // Z→A a moment ago.
    setDir(NATURAL[next]);
    // Optional call: jsdom has no popover API. In a browser, hiding a popover
    // that holds focus hands it back to the trigger.
    sortMenuRef.current?.hidePopover?.();
  };

  // A fixed panel does not travel with the trigger, so it is re-seated rather
  // than left behind. Only while open — there is nothing to follow otherwise.
  useEffect(() => {
    if (!kwMenuOpen && !sortMenuOpen) return;
    const reseat = () => {
      placeKwMenu();
      placeSortMenu();
    };
    // Capturing: the scroll may be any ancestor's, including `.filter-row`'s.
    window.addEventListener("scroll", reseat, { capture: true, passive: true });
    window.addEventListener("resize", reseat);
    return () => {
      window.removeEventListener("scroll", reseat, { capture: true });
      window.removeEventListener("resize", reseat);
    };
  }, [kwMenuOpen, sortMenuOpen]);

  /**
   * How many keyword chips actually fit on the row, measured.
   *
   * Not a constant, because the answer is a layout outcome: the rail is the
   * one flexible child of the filter row, so its width is whatever the kinds,
   * the overflow menu and the deprecated toggle left, and the chips are as
   * wide as the words publishers wrote. `KEYWORD_CHIP_LIMIT` bounds how many
   * are *offered*; this is how many are shown.
   *
   * The rule it enforces: the rail never wraps and never scrolls. A second
   * row makes the toolbar a different height on every filter click, and a
   * scrollbar hides the chips behind a gesture nobody looks for — it also
   * pushed the overflow menu off the end of the row entirely.
   *
   * Every chip stays in the flow whatever this says; the ones past it are
   * drawn as nothing (see `.chip.kw.clipped`). Taking them out of the flow
   * would free the width that excluded them, which is a measurement that
   * disagrees with itself on every other frame.
   */
  const [railFit, setRailFit] = useState(KEYWORD_CHIP_LIMIT);

  const measureRail = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    // Layout offsets, not `getBoundingClientRect`, for the reason the FLIP
    // seats below use them: a rect includes the slide's `translate`. The
    // resize observer fires mid-slide — a click that pins a chip also mounts
    // `clear N` and shrinks the rail — and measured drawn boxes, so a chip
    // still animating in from the left counted as fitting and stayed up
    // half-cut behind the controls, with no later pass to correct it.
    // The rail is the chips' offset parent (`position: relative`).
    // ponytail: offsets are whole pixels, so a chip over the edge by less
    // than one can pass; a hairline, not a cut word.
    const edge = rail.clientWidth;
    let fits = 0;
    for (const chip of rail.children as HTMLCollectionOf<HTMLElement>) {
      if (chip.offsetLeft + chip.offsetWidth > edge) break;
      fits += 1;
    }
    // Zero is an answer: a rail too narrow for its first chip shows none, and
    // the chip is in the overflow menu like every other one that did not fit.
    // Showing it anyway put a cut-off word behind the controls.
    setRailFit(fits);
  }, []);

  /**
   * The rail's own `ref`, so the resize observer is attached exactly when the
   * element exists. It is conditionally rendered — no keywords, no rail — and
   * a `[]`-dependency effect would miss it appearing later.
   *
   * This also stops the observer being torn down and rebuilt on every commit,
   * which was not free: `observe()` delivers an initial callback, so a rebuild
   * per commit meant a measurement per commit no matter what gated the effect.
   *
   * Guarded rather than assumed: this runs under the test renderer too, whose
   * DOM has no `ResizeObserver` — and a missing one costs only re-measurement
   * on viewport resize, which is not worth throwing during a render over.
   */
  const railObserver = useRef<ResizeObserver | null>(null);
  const attachRail = useCallback(
    (el: HTMLDivElement | null) => {
      railRef.current = el;
      railObserver.current?.disconnect();
      railObserver.current = null;
      if (!el || typeof ResizeObserver === "undefined") return;
      railObserver.current = new ResizeObserver(measureRail);
      railObserver.current.observe(el);
    },
    [measureRail],
  );

  // Re-measured when the chips change, and only then — a rescore can swap a
  // short word for a long one at the same width, which the observer above
  // would never see. See `railSignature` for why the guard is a ref.
  useLayoutEffect(() => {
    if (railSignature.current === railMeasured.current) return;
    railMeasured.current = railSignature.current;
    measureRail();
  });

  /**
   * FLIP for the keyword rail: chips slide to their new places instead of
   * teleporting.
   *
   * The rail is rescored against the current result set, so it reorders on
   * every click — the chip just picked moves to the front and the rest flow
   * around it. Animating that is not decoration: a rail whose contents change
   * between two frames reads as having been *replaced*, and a reader who
   * cannot see that a chip moved has no reason to believe it is the same one.
   *
   * Two choices carry the whole thing, and both are here because the shape
   * they replace — an inline `translate` under the stylesheet's transition,
   * dropped again on a `requestAnimationFrame` — could leave a chip stopped
   * off its seat with no path back:
   *
   * - **Seats come from `offsetLeft`/`offsetTop`, never from
   *   `getBoundingClientRect`.** The offsets are layout positions and ignore
   *   both transforms and scroll; a rect is where the chip is *drawn*, so a
   *   chip measured mid-slide recorded its animated box and the next
   *   inversion compounded that error — the stutter. Mid-slide is the common
   *   case, not a rare one: the fit measurement above commits a second time
   *   whenever a rescore changes how many chips fit, and that commit lands
   *   inside the previous slide. Because the offsets are transform-blind,
   *   that second commit now measures the same seats and starts nothing.
   * - **The slide is a Web Animation, not an inline style.** It needs no
   *   frame to start, so no commit can land between an invert and its play
   *   and freeze a chip at the offset. It writes nothing to `style`, so
   *   there is nothing left to strip when a chip unmounts or a pass is
   *   superseded. And it clears itself the instant it finishes or is
   *   cancelled, which makes "the rail always ends up in its real state" a
   *   property of the mechanism rather than of a cleanup remembering to run.
   */
  useLayoutEffect(() => {
    // Same guard as the fit measurement, for the same reason: `offsetLeft`
    // forces layout, and a commit that moved no chip has nothing to animate.
    //
    // The seats it leaves behind are therefore from the last chip change
    // rather than from the last commit, which is what FLIP wants. The one
    // case that costs: a viewport resize between two chip changes moves the
    // chips without changing the signature, so the next slide starts from
    // pre-resize seats. One slightly-off slide after a resize, against two
    // forced layouts on every commit — including every keystroke and every
    // view switch — which is the trade this makes.
    if (railSignature.current === railFlipped.current) return;
    railFlipped.current = railSignature.current;
    const previous = railSeats.current;
    const current = new Map<string, { x: number; y: number }>();
    const moved: { el: HTMLElement; dx: number; dy: number }[] = [];
    for (const [keyword, el] of railRefs.current) {
      const x = el.offsetLeft;
      const y = el.offsetTop;
      current.set(keyword, { x, y });
      const was = previous.get(keyword);
      if (!was) continue;
      const dx = was.x - x;
      const dy = was.y - y;
      if (dx !== 0 || dy !== 0) moved.push({ el, dx, dy });
    }
    // Rebuilt from `railRefs` every pass, so a chip that left the rail leaves
    // this map with it and cannot seed a slide if it comes back elsewhere.
    railSeats.current = current;
    if (moved.length === 0) return;
    const rail = railRef.current;
    // Guarded rather than assumed, like the fit observer above: the test
    // renderer's DOM has no Web Animations API, and a rail that does not
    // slide is not worth throwing during a render over.
    if (!rail || typeof rail.animate !== "function") return;
    // The motion is the ornament here — the filtering works identically
    // without it — so a reader who asked for less of it gets none.
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // The stylesheet stays the source of truth for how long a slide runs:
    // `--grim-duration-slow` is written in milliseconds and that is the unit
    // the Web Animations API takes, so the token survives the move out of CSS.
    // Read once, after every seat above, so the reads and the writes below
    // stay in two passes rather than interleaving per chip.
    const ms = Number.parseFloat(
      getComputedStyle(rail).getPropertyValue("--grim-duration-slow"),
    );
    for (const { el, dx, dy } of moved) {
      // One slide per chip. A chip that moves again mid-slide takes the new
      // delta from its layout seat, which starts the second slide a step off
      // where the first had drawn it — a jump measured in the pixels one
      // frame of easing covers, and it is bounded, unlike two animations
      // compositing the same property against each other.
      // ponytail: not blended with the in-flight offset, which would cost a
      // computed-style read per chip in the middle of the write pass.
      railSlides.current.get(el)?.cancel();
      railSlides.current.set(
        el,
        el.animate(
          { translate: [`${dx}px ${dy}px`, "none"] },
          { duration: Number.isFinite(ms) ? ms : 200, easing: "ease-out" },
        ),
      );
    }
  });

  /** Move focus `delta` cards along, clamping at both ends rather than wrapping. */
  const focusCard = (from: number, delta: number) => {
    const cards = cardsOf();
    if (cards.length === 0) return;
    const next = Math.min(cards.length - 1, Math.max(0, from + delta));
    cards[next]?.focus();
  };

  /**
   * Focus the search box and bring it to the top of the viewport, so the
   * results — not whatever was on screen before — are what you are looking
   * at while typing. `scroll-margin-top` on the field supplies the gap.
   *
   * Used by every path that moves focus there deliberately (`/`, arrowing up
   * out of the chips, Escape). A plain mouse click is left alone: scrolling
   * the page under a reader who just clicked a visible field is a jolt, not
   * a help.
   */
  const focusSearch = () => {
    const input = searchRef.current;
    if (!input) return;
    input.focus();
    input.select();
    input.scrollIntoView({
      block: "start",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  };

  /**
   * Put the reader's view into state — the query from the URL, the
   * preferences from storage. Neither half was there before, and the missing
   * preference half is what made a deprecated package unreachable by Back:
   * you turned the toggle on, opened the package, came back, and the
   * remounted catalog knew nothing about it, so the card you had just been
   * looking at was hidden again.
   *
   * Unknown values are dropped rather than trusted at both doors: `kind`
   * reaches a class name, `kw` reaches a chip that stays on screen until it
   * is clicked off, and `sort` selects a comparator, so none of them follows
   * a hand-typed URL or a hand-edited storage entry anywhere the controls
   * cannot go. `kw` is checked against the catalog's own vocabulary rather
   * than a fixed list, since keywords are whatever publishers wrote.
   */
  const applyView = () => {
    const params = new URLSearchParams(location.search);
    const s = readPref("sort");
    const d = readPref("dir");
    const v = readPref("view");
    const field: Sort =
      s === "updated" || s === "rating" || s === "downloads" ? s : "name";
    // In scale mode the rendered cards are not the vocabulary: a keyword
    // outside them is kept as asked until the rows land and decide, and for
    // good when none do (no search file, or its load failed).
    const published = scale
      ? vocabulary.current
      : new Set(packages.flatMap((p) => p.keywords ?? []));
    setQuery(params.get("q") ?? "");
    setKinds(list(params.get("kind")).filter((k) => KNOWN_KINDS.includes(k)));
    setKeywords(list(params.get("kw")).filter((k) => !published || published.has(k)));
    const serving = scale
      ? harnessVocabulary.current
      : new Set(packages.flatMap((p) => validServes(p.serves) ?? []));
    setHarnesses(
      list(params.get("harness")).filter(
        (h) => HARNESS_NAME.test(h) && (!serving || serving.has(h)),
      ),
    );
    setSort(field);
    setDir(d === "asc" || d === "desc" ? d : NATURAL[field]);
    // A flag: stored at all means on.
    setShowDeprecated(readPref("deprecated") !== null);
    setView(v === "table" ? "table" : "cards");
    setDensity(readPref("density") === "compact" ? "compact" : "comfortable");
    indexViewApplyUrl();
  };

  // ---- Index views: state from the URL and storage, loading, and every action ----

  const indexViewBase = () => withBase("/");
  const indexViewCtx = () => ({
    defaultId: indexViewDefault ?? indexViewListRef.current?.default ?? null,
    saved: indexViewSavedRef.current,
  });

  /** Saved views, tabs and the last pick from storage; the saved list is returned and kept in the ref. */
  const indexViewRead = (list: PublishedViewList | null): SavedView[] => {
    const store = viewStore(indexViewBase());
    const saved = store.readSaved(list);
    indexViewSavedRef.current = saved;
    setIndexViewSaved(saved);
    setIndexViewTabs(store.readTabs(list, saved));
    setIndexViewLast(store.readLast(list, saved));
    setIndexViewPins(store.readPins(list, saved));
    return saved;
  };

  /** Put the URL's selection into state; an unknown `view` leaves the URL here, not at the next write. */
  const indexViewApplyUrl = () => {
    const result = parseViewUrl(location.search, {
      list: indexViewListRef.current,
      saved: indexViewSavedRef.current,
      pending: indexViewStateRef.current === "loading",
      defaultId: indexViewDefault,
    });
    setIndexViewSelection(result.selection);
    setIndexViewUrlNotice(result.notice);
    if (result.dropView) {
      const search = writeViewUrl(location.search, result.selection, indexViewCtx());
      history.replaceState(history.state, "", `${location.pathname}${search}${location.hash}`);
    }
  };

  /** Seeds the island's view state once hydration is done: storage, then the URL (via `applyView`). */
  const indexViewInit = () => {
    const state = indexViewDigest(views) ? "loading" : "none";
    indexViewStateRef.current = state;
    setIndexViewState(state);
    indexViewRead(null);
  };

  // The list loads once, after the first paint's worth of work; a reader's own choice
  // while it loads is kept, anything else is re-resolved against the list.
  useEffect(() => {
    const digest = indexViewDigest(views);
    if (!digest) return;
    let live = true;
    void loadViewList(digest).then(({ list, notice }) => {
      if (!live) return;
      const state = list ? "ready" : "failed";
      indexViewListRef.current = list;
      indexViewStateRef.current = state;
      setIndexViewList(list);
      setIndexViewState(state);
      setIndexViewListNotice(notice);
      indexViewRead(list);
      if (!indexViewTouched.current) indexViewApplyUrl();
    });
    return () => {
      live = false;
    };
  }, []);

  // Another tab saved, deleted or bookmarked.
  useEffect(
    () =>
      onViewStorage(indexViewBase(), () => {
        const saved = indexViewRead(indexViewListRef.current);
        setIndexViewSelection((sel) => (sel.kind === "saved" && !saved.some((s) => s.id === sel.id) ? indexViewHome : sel));
      }),
    [],
  );

  const indexViewChoose = (selection: ViewSelection) => {
    indexViewTouched.current = true;
    setIndexViewSelection(selection);
    setIndexViewUrlNotice(null);
    setIndexViewDraft(null);
  };
  const indexViewOf = (key: string): ViewSelection =>
    key === ALL_KEY ? INDEX_VIEW_NONE
    : key === "adhoc" ? indexViewSelection
    : key.startsWith("p:") ? { kind: "published", id: key.slice(2) }
    : { kind: "saved", id: key.slice(2) };
  /** A view with a tab of its own is just selected; any other becomes the combo's remembered pick. */
  const indexViewPick = (key: string) => {
    indexViewChoose(indexViewOf(key));
    if (!indexViewTabKeys.includes(key) && viewStore(indexViewBase()).writeLast(key)) setIndexViewLast(key);
  };
  /** A pick made inside a bookmarked view's menu: the tab keeps it and reads `Root › Child`. */
  const indexViewPickIn = (root: string, key: string) => {
    indexViewChoose(indexViewOf(key));
    const store = viewStore(indexViewBase());
    if (store.setPin(root, key)) setIndexViewPins(store.readPins(indexViewList, indexViewSaved));
  };
  // Only the bookmarks the strip shows are reordered; an entry it hides (the default view's, an unknown one) keeps its place in storage.
  const indexViewReorder = (roots: string[]) => {
    const moving = new Set(roots);
    let at = 0;
    const next = indexViewTabs.map((k) => (moving.has(k) ? roots[at++]! : k));
    const store = viewStore(indexViewBase());
    if (!store.writeTabs(next)) return setIndexViewStorageFailed(true);
    setIndexViewTabs(store.readTabs(indexViewList, indexViewSaved));
  };
  const indexViewToggleTab = (key: string) => {
    const store = viewStore(indexViewBase());
    if (!store.setTab(key, !indexViewTabs.includes(key))) return setIndexViewStorageFailed(true);
    setIndexViewTabs(store.readTabs(indexViewList, indexViewSaved));
  };

  // A copy opens under "<name>-copy", cut so the suffix always fits.
  const indexViewCopyName = (name: string) => `${name.slice(0, MAX_NAME - 5)}-copy`;
  const indexViewNewFrom = (key: string) => {
    if (key === ALL_KEY) {
      setIndexViewDraft({ name: "", icon: null, include: [], exclude: [], base: null, savedId: null });
    } else if (key === "adhoc") {
      if (indexViewSelection.kind === "adhoc") indexViewImport(indexViewSelection);
    } else if (key.startsWith("p:")) {
      const v = indexViewList?.views.find((x) => x.id === key.slice(2));
      if (!v) return;
      setIndexViewDraft({
        name: indexViewCopyName(v.id),
        icon: v.icon,
        include: [...v.effective.include],
        exclude: [...v.effective.exclude],
        base: v.id,
        savedId: null,
      });
    } else {
      const s = indexViewSaved.find((x) => x.id === key.slice(2));
      if (!s) return;
      setIndexViewDraft({
        name: indexViewCopyName(s.name),
        icon: s.icon,
        include: [...s.include],
        exclude: [...s.exclude],
        base: s.base,
        savedId: null,
      });
    }
  };
  const indexViewEdit = (id: string) => {
    const s = indexViewSaved.find((x) => x.id === id);
    if (!s) return;
    indexViewTouched.current = true;
    setIndexViewSelection({ kind: "saved", id });
    setIndexViewDraft({ name: s.name, icon: s.icon, include: [...s.include], exclude: [...s.exclude], base: s.base, savedId: id });
  };
  const indexViewNewEmpty = () =>
    setIndexViewDraft({ name: "", icon: null, include: [], exclude: [], base: null, savedId: null });
  /** A link's view, opened in the editor so it can be named and saved. */
  const indexViewImport = (sel: Extract<ViewSelection, { kind: "adhoc" }>) =>
    setIndexViewDraft({
      name: sel.name ?? "",
      icon: sel.icon,
      include: [...sel.include],
      exclude: [...sel.exclude],
      base: null,
      savedId: null,
    });

  // Views filter package refs, so only a package catalog has the strip: the marketplace's plugin list does not.
  const indexViewShowStrip = href === PACKAGE_HREF;
  // The picker is always on the strip, so its chunk follows the first paint.
  useEffect(() => {
    if (!seeded || !indexViewShowStrip || IndexViewPicker) return;
    void indexViewPicker().then((m) => setIndexViewPicker(m));
  }, [seeded, indexViewShowStrip]);
  // Fetch the editor's chunk once the page is idle, so the first Edit click does not wait for it.
  useEffect(() => {
    if (!IndexViewPicker) return;
    const warm = () => void indexViewEditor().catch(() => {});
    if (typeof requestIdleCallback !== "function") {
      const t = setTimeout(warm, 2000);
      return () => clearTimeout(t);
    }
    const id = requestIdleCallback(warm);
    return () => cancelIdleCallback(id);
  }, [IndexViewPicker !== null]);
  useEffect(() => {
    if (!indexViewDraft || IndexViewEditor) return;
    void indexViewEditor().then((m) => setIndexViewEditor(() => m.default));
  }, [indexViewDraft !== null]);

  // Apply the URL's view, now that hydration has matched the server's markup
  // and Preact owns the tree. A layout effect rather than a plain one: the
  // resulting render must land before the browser paints, or a `?q=` visitor
  // sees the whole catalog flash past on the way to their results.
  useLayoutEffect(() => {
    indexViewInit();
    applyView();
    setSeeded(true);
  }, []);

  // Back and Forward within the catalog — a keyword chip on a package page
  // links to `/?q=…`, so the reader can land here more than once without a
  // reload, and `popstate` is the only notice of it.
  useEffect(() => {
    const onPop = () => {
      applyView();
      setIndexViewDraft(null);
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  // Keeps the index-updated stamp honest on a tab left open. Nothing but a
  // re-render is wanted, so the state is a counter nothing reads — `indexAgo`
  // is recomputed from `builtAt` in the render below.
  //
  // A minute is the label's granularity (see `indexAgo`), so half a minute
  // bounds how long it can sit on the wrong side of a boundary. It has to be
  // shorter than the unit, not equal to it: at one tick per minute a stamp
  // that turned "1 minute ago" at t=61s kept reading "less than a minute ago"
  // until t=120s, which is a label that looks frozen because it is.
  // Cleared on unmount — an interval outliving its component keeps calling
  // `setState` on a dead tree.
  //
  // Hydration needs no help here. This island's first client render is
  // deliberately not seeded from `location` (see `query` above) because Preact
  // does not diff props while hydrating — but it DOES diff text children, and
  // this stamp is a text child. A page served from cache hours after the build
  // renders the server's "now" and corrects itself on hydration.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  // The query, into the URL — so it can be shared, and so Back lands on the
  // search the reader left. `replaceState`, not `pushState`: a history entry
  // per keystroke would make Back mean "undo one letter" rather than "the
  // page I came from". Gated on `seeded`, since writing before the URL has
  // been read would erase a deep link on arrival.
  useEffect(() => {
    if (!seeded) return;
    const params = new URLSearchParams(location.search);
    const set = (key: string, value: string | null) =>
      value === null ? params.delete(key) : params.set(key, value);
    set("q", query || null);
    set("kind", kinds.length > 0 ? kinds.join(",") : null);
    set("kw", keywords.length > 0 ? keywords.join(",") : null);
    set("harness", harnesses.length > 0 ? harnesses.join(",") : null);
    // The view keys last, from the selection. Until the list has loaded the URL's own
    // view keys stay as they are: an icon or a view id the list has not vouched for yet
    // would otherwise be dropped from a link on arrival.
    const search =
      indexViewState === "loading"
        ? params.toString()
        : writeViewUrl(params.toString(), indexViewSelection, {
            defaultId: indexViewDefault ?? indexViewList?.default ?? null,
            saved: indexViewSaved,
          }).replace(/^\?/, "");
    const next = `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) {
      history.replaceState(history.state, "", next);
    }
    // `keywords` is compared by identity, which is what we want: the array is
    // replaced on every toggle and never mutated in place.
  }, [seeded, query, kinds, keywords, harnesses, indexViewState, indexViewSelection, indexViewSaved, indexViewList]);

  // The preferences, into storage — so the next visit opens the way this one
  // ended. Each is stored only when it is not the default, so a reader who
  // never touched a control leaves nothing behind.
  useEffect(() => {
    if (!seeded) return;
    writePref("sort", sort === "name" ? null : sort);
    writePref("dir", dir === NATURAL[sort] ? null : dir);
    writePref("deprecated", showDeprecated ? "1" : null);
    writePref("view", view === "cards" ? null : view);
    writePref("density", density === "comfortable" ? null : density);
  }, [seeded, sort, dir, showDeprecated, view, density]);

  // The attribute the tokens key on. Written here as well as in the head
  // script because the head only runs on load: a reader who switches density
  // has to see it without one. Ungated by `seeded` — the head already
  // stamped the stored value, and this only ever agrees with it until the
  // reader clicks.
  useEffect(() => {
    const root = document.documentElement;
    if (density === "compact") root.dataset.density = "compact";
    else delete root.dataset.density;
  }, [density]);

  // Base.astro hides the catalog before first paint when the URL carries a
  // query. Reveal it only once the filtered render is in the DOM — keyed on
  // `seeded`, so the unfiltered first render is never the one revealed.
  useLayoutEffect(() => {
    if (!seeded) return;
    // The input's `value` prop was skipped during hydration for the same
    // reason every other prop was, and the render that applied the query is
    // a normal diff — but write it anyway: this effect is also what runs on
    // a `?q=`-less load, where no second render is queued at all.
    const input = searchRef.current;
    if (input && input.value !== query) input.value = query;
    delete document.documentElement.dataset.query;
  }, [seeded]);

  // `/` jumps to the search box, the convention every package registry
  // shares. Bound on the document so it works wherever the reader is.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
        return;
      if (isTyping(event.target)) return;
      event.preventDefault();
      focusSearch();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  /**
   * Escape drops the selection, from wherever the reader is — the search
   * box, a chip, a card. "Selection" is both halves of it: the active
   * filters, and the card currently holding focus, which wears the accent
   * border and reads as picked. Clearing one and leaving the other visibly
   * selected is the wrong half.
   *
   * The card is blurred rather than handed back to the search box: Escape
   * means "never mind", not "go here instead", and `/` reaches search from
   * anywhere. It matches what a second Escape in the search box already does.
   *
   * Document-level for the same reason `/` is: this is one piece of state,
   * so the key that clears it should not depend on what happens to hold
   * focus. Bailing on `defaultPrevented` leaves the menus that close
   * themselves on Escape — the platform picker, the version popovers — to do
   * that first without also wiping the catalog.
   */
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      // Also true for a control *inside* a card, which is still the card
      // being selected as far as the reader is concerned.
      const card =
        active instanceof HTMLElement ? active.closest("li.card, a.row") : null;
      // Nothing selected: not our key.
      if (!query && kinds.length === 0 && keywords.length === 0 && harnesses.length === 0 && !card)
        return;
      event.preventDefault();
      setQuery("");
      setKinds([]);
      setKeywords([]);
      setHarnesses([]);
      if (card) (active as HTMLElement).blur();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [query, kinds, keywords, harnesses]);

  /** Both facets toggle the same way; only the relation between values differs. */
  const toggle =
    (set: (next: (was: string[]) => string[]) => void) => (value: string) =>
      set((was) =>
        was.includes(value) ? was.filter((v) => v !== value) : [...was, value],
      );
  const toggleKind = toggle(setKinds);
  const toggleHarness = toggle(setHarnesses);
  // Appends rather than inserts, so the pinned chips below stay in the order
  // they were picked — the rail reorders underneath them, the actives do not.
  const toggleKeyword = toggle(setKeywords);

  /**
   * Which cards are showing every keyword rather than the one clipped row.
   *
   * Held here, not in the card: a card is remounted by any filter, sort or
   * window change, and state inside it would collapse every open row each
   * time. Keyed by the ref, which is what `key` already keys the list on.
   * Not a preference — it is a per-visit disclosure, so nothing is stored.
   */
  const [expandedKeywords, setExpandedKeywords] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleKeywordsExpanded = (ref: string): void => {
    setExpandedKeywords((prev) => {
      const next = new Set(prev);
      if (!next.delete(ref)) next.add(ref);
      return next;
    });
  };

  /**
   * Arrow keys move *across* a rail the reader is already standing in. They
   * are not Tab's replacement, and this is the correction of a real defect:
   * the chips used to carry `tabIndex={-1}` whenever the grid had anything
   * in it, which left filtering reachable by pointer and arrow key only.
   * That is a WCAG 2.1.1 (A) failure — every control has to be operable from
   * the keyboard through the ordinary sequence, and an undocumented arrow
   * convention is not that sequence. The sibling `@ocx-sh/catalog` renderer
   * shipped the same shortcut and reverted it for the same reason.
   *
   * So the chips are ordinary Tab stops now, and ArrowUp/ArrowDown remain as
   * the faster way to cross a long rail or drop back into the grid.
   */
  const onChipKeyDown = (event: KeyboardEvent) => {
    const chips = chipsOf();
    const index = chips.indexOf(event.currentTarget as HTMLElement);
    if (index === -1) return;
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        return chips[Math.min(chips.length - 1, index + 1)]?.focus();
      case "ArrowLeft":
        event.preventDefault();
        return chips[Math.max(0, index - 1)]?.focus();
      case "ArrowDown":
        event.preventDefault();
        return cardsOf()[0]?.focus();
      case "ArrowUp":
        // Not Escape any more — that clears the filters now, from here as
        // much as anywhere else. ArrowUp is still the way back to search.
        event.preventDefault();
        return focusSearch();
      default:
        return;
    }
  };

  const onSearchKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      cardsOf()[0]?.focus();
    } else if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      // The hatch. Everything between the field and the grid — the view
      // toggle, every chip — sits after it in the DOM and is a real Tab
      // stop again, so plain Tab would walk the whole toolbar before
      // reaching a single package. Forward Tab skips to the results; the
      // toolbar stays reachable by Shift+Tab back out of the grid.
      //
      // Reordering the DOM instead would have put focus order at odds with
      // visual order, which is the worse defect of the two.
      //
      // With nothing to jump to — an empty result set — Tab is left alone
      // rather than swallowed: trapping focus in the field is worse than the
      // walk it was meant to save.
      const first = cardsOf()[0];
      if (!first) return;
      event.preventDefault();
      first.focus();
    } else if (
      event.key === "Escape" &&
      !query &&
      kinds.length === 0 &&
      keywords.length === 0 &&
      harnesses.length === 0
    ) {
      // Clearing is the document handler's job; this is only the second
      // press, once there is nothing left to clear — so Escape leaves the
      // field rather than being a dead key.
      searchRef.current?.blur();
    }
  };

  const onCardKeyDown = (event: KeyboardEvent) => {
    const card = event.currentTarget as HTMLElement;
    const index = cardsOf().indexOf(card);
    if (index === -1) return;

    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        return focusCard(index, 1);
      case "ArrowLeft":
        event.preventDefault();
        return focusCard(index, -1);
      case "ArrowDown":
        event.preventDefault();
        return focusCard(index, columnCount(cardsOf()));
      case "ArrowUp": {
        event.preventDefault();
        const columns = columnCount(cardsOf());
        // Up out of the first row lands on the control row that sits above
        // the grid — the chips, which have no other keyboard path. Search is
        // one more ArrowUp away, and `/` reaches it from anywhere.
        if (index < columns) {
          const chip = chipsOf()[0];
          if (chip) return chip.focus();
          return focusSearch();
        }
        return focusCard(index, -columns);
      }
      case "Home":
        event.preventDefault();
        return focusCard(index, -index);
      case "End":
        event.preventDefault();
        return focusCard(index, cardsOf().length);
      case "Enter":
      case " ":
        // Only when the card itself holds focus: an inner control reached by
        // mouse must keep its own Space/Enter behaviour.
        if (event.target !== card) return;
        // A table row *is* an anchor, so Enter is the browser's to handle —
        // swallowing it here would break activation rather than provide it.
        // Only the card needs its title link clicked on its behalf.
        if (card instanceof HTMLAnchorElement) return;
        event.preventDefault();
        card.querySelector<HTMLAnchorElement>("h2 a")?.click();
        return;
      default:
        return;
    }
  };

  // A view the URL names waits for the list that defines it; until then the server's window
  // is the one honest answer, however many rows have arrived.
  const indexViewPending = indexViewState === "loading" && indexViewSelection.kind === "published";
  // The rendered window, until the search file brings in the whole catalog.
  const base = (indexViewPending ? null : rows) ?? packages;
  const pool = useMemo(
    () => (stats ? base.map((p) => withStats(p, stats)) : base),
    [base, stats],
  );
  // The rules in force: the draft's while the editor is open (an empty draft is All), else the selection's.
  const indexViewRules = useMemo(() => {
    if (indexViewDraft) {
      const { include, exclude } = indexViewDraft;
      return include.length + exclude.length === 0 ? null : { include, exclude };
    }
    const rules = selectionRules(indexViewSelection, indexViewList, indexViewSaved);
    if (rules || indexViewList !== null) return rules;
    // The default view before the list is in, from the page's own props.
    return indexViewSelection.kind === "published" && indexViewSelection.id === indexViewDefault ? (defaultRules ?? null) : null;
  }, [indexViewDraft, indexViewSelection, indexViewList, indexViewSaved]);
  // Compiled once per change of rules, then matched per row.
  const indexViewFilter = useMemo<ViewFilter | null>(() => {
    if (!indexViewRules) return null;
    try {
      return compileFilter(indexViewRules.include, indexViewRules.exclude);
    } catch {
      // A pattern the matcher refuses never reaches here from a list, a link or storage; a draft is validated as typed.
      return null;
    }
  }, [indexViewRules]);
  // The view first, then every other filter: a row whose ref does not split is in no view but All.
  const viewed = useMemo(
    () =>
      indexViewFilter
        ? pool.filter((p) => {
            const parts = splitRef(p.ref);
            return parts !== null && matches(indexViewFilter, parts.registry, parts.repository);
          })
        : pool,
    [pool, indexViewFilter],
  );
  // The catalog as the kind chips and the search placeholder count it —
  // deprecated entries drop out of those totals too while they are hidden,
  // so no count ever promises more than the grid shows.
  const counted = useMemo(
    () => (showDeprecated ? viewed : viewed.filter((p) => !p.deprecated)),
    [viewed, showDeprecated],
  );

  // Which kinds this catalog publishes, in chip order. No counts on the
  // chips: they cost every chip the width of a number, which is width the
  // keyword rail beside them needs more, and the meta row already states how
  // many packages the filters left. A per-chip count is also the harder one
  // to read honestly — kinds are an OR group, so a count taken after the
  // filter says "3" about a chip that is about to reveal thirty.
  //
  // Read off `kindCounts` when the page sent them: `packages` is then one
  // screenful, and a kind it happens not to hold still has a chip.
  const kindNames = useMemo(() => {
    // The page's counts are the whole catalog's; with a view over the rows, the rows know better.
    const names = kindCounts && !(indexViewFilter && rows)
      ? Object.keys(kindCounts).filter((k) => {
          const c = kindCounts[k]!;
          return c.total - (showDeprecated ? 0 : c.deprecated) > 0;
        })
      : counted.map((p) => p.kind);
    return [...new Set(names)].sort(
      (a, b) => kindOrder(a) - kindOrder(b) || a.localeCompare(b),
    );
  }, [counted, kindCounts, showDeprecated, indexViewFilter, rows]);

  // The harness names the loaded data serves, sorted. Never a fixed list; the
  // filter shows only when at least one package serves any.
  const harnessNames = useMemo(
    () => [...new Set(pool.flatMap((p) => validServes(p.serves) ?? []))].sort(),
    [pool],
  );

  const q = query.trim().toLowerCase();

  /**
   * Fetch the matcher, once, the first time anyone searches.
   *
   * Not on mount: a reader who never types pays nothing — no search chunk,
   * no `/all.json`. Not per keystroke either; `tried` latches on the
   * first attempt, so a failed load degrades to the substring filter for the
   * rest of the visit rather than re-fetching on every letter.
   *
   * A failure is not shown to the reader on purpose. Search keeps working —
   * the substring path over the card's own fields is what the catalog did
   * before this existed — so an error banner would report a downgrade nobody
   * asked about, over a page that is doing what they asked. It goes to the
   * console with the error value itself, chain and stack intact.
   */
  const tried = useRef(false);
  useEffect(() => {
    // Scale mode builds its matcher from the search file, never from `/all.json`.
    if (scale || !q || tried.current) return;
    tried.current = true;
    // Self-catching, so the `void` attaches nothing it needs to: every await
    // on the path is inside the try.
    void (async () => {
      try {
        const search = await import("../lib/search.js");
        setCutoff(() => search.applyCutoff);
        setIndex(await search.loadSearchIndex(withBase(searchUrl)));
      } catch (err) {
        console.error("catalog: search index unavailable, using substring match", err);
      }
    })();
  }, [q]);

  /**
   * Scale mode: the page holds one window of cards, and everything else is
   * the search file, fetched once per page view by whichever interaction
   * first needs rows the window lacks.
   *
   * The latch is the promise itself, so triggers that arrive while the load
   * is in flight share it and a failed load is not retried on the next
   * keystroke. Everything it pulls in is `await import()`ed for the same
   * reason as the matcher above: a reader who never asks costs the page none
   * of it.
   */
  const rowsLoad = useRef<Promise<void> | null>(null);
  const ensureRows = () => {
    if (typeof searchDigest !== "string") return;
    const digest = searchDigest;
    rowsLoad.current ??= (async () => {
      setLoad("loading");
      try {
        const [{ loadDigest }, file, search] = await Promise.all([
          digestfetch(),
          import("../lib/searchfile.js"),
          import("../lib/search.js"),
        ]);
        const decoded = await loadDigest("q", digest, {
          cap: file.SEARCH_CAP,
          decode: file.decodeSearchFile,
          attr: "search",
        });
        // The file carries no stats, so the window's badges move across by ref.
        const onPage = new Map(packages.map((p) => [p.ref, p] as const));
        const cards = decoded.map((row) => {
          const card = cardPackage(row as CatalogPackage);
          const { rating, downloads } = onPage.get(card.ref) ?? {};
          return { ...card, ...(rating && { rating }), ...(downloads && { downloads }) };
        });
        const words = new Set(cards.flatMap((p) => p.keywords ?? []));
        vocabulary.current = words;
        // One synchronous run, so the rows and the matcher over them land in one render.
        setKeywords((was) => {
          const kept = was.filter((k) => words.has(k));
          return kept.length === was.length ? was : kept;
        });
        const serving = new Set(cards.flatMap((p) => validServes(p.serves) ?? []));
        harnessVocabulary.current = serving;
        setHarnesses((was) => {
          const kept = was.filter((h) => serving.has(h));
          return kept.length === was.length ? was : kept;
        });
        setCutoff(() => search.applyCutoff);
        setIndex(search.createSearchIndex(decoded));
        setRows(cards);
      } catch (err) {
        console.error("catalog: search file unavailable, using the rendered cards", err);
        setLoad("failed");
      }
    })();
  };
  // What the server rendered, and so what the window can answer: the default view, else All.
  const indexViewServerSelected =
    indexViewDraft === null &&
    (indexViewDefault !== null
      ? indexViewSelection.kind === "published" && indexViewSelection.id === indexViewDefault
      : indexViewSelection.kind === "all");
  // Asking for anything the window cannot answer: text, a chip, a sort, the
  // deprecated toggle. Read off state rather than wired into each handler, so
  // a view restored from the URL or storage is a request like any other.
  const asked =
    !indexViewServerSelected ||
    query !== "" ||
    kinds.length > 0 ||
    keywords.length > 0 ||
    harnesses.length > 0 ||
    sort !== "name" ||
    dir !== NATURAL[sort] ||
    showDeprecated;
  useEffect(() => {
    if (scale && asked) ensureRows();
  }, [scale, asked]);

  /**
   * What the current query scored against every package, or `null` when
   * there is no query or no matcher yet.
   *
   * Memoized on the pair: re-scoring the whole catalog is the one genuinely
   * expensive thing a keystroke triggers, and every consumer below reads it.
   */
  const scores: Scores | null = useMemo(
    () => (index && q ? index.search(q) : null),
    [index, q],
  );

  // Query and facets first, deprecation last — so the toggle can report how
  // many entries *it alone* is holding back, rather than a catalog-wide
  // number that has nothing to do with what is on screen.
  //
  // Memoized, and `shown` with it, for a reason beyond the scan's own cost:
  // an unmemoized `.filter().sort()` yields a NEW array on every render, so
  // anything downstream keyed on `shown` — the keyword rail's set-cover below
  // — could never hit its own cache. Both had to move together or neither
  // helped. Every dependency here is a primitive or a state array, so the
  // identity is stable exactly when the answer is.
  // The facets and the query, without the view: also what the zero-hit hint counts in All.
  const passes = (p: CardPackage): boolean => {
    if (kinds.length > 0 && !kinds.includes(p.kind)) return false;
    if (!keywords.every((kw) => p.keywords?.includes(kw))) return false;
    if (harnesses.length > 0) {
      const serves = validServes(p.serves);
      if (!serves || !harnesses.some((h) => serves.includes(h))) return false;
    }
    if (!q) return true;
    // The search index, once it is here: grim's relevance model —
    // multi-term, order-independent, abbreviation-tolerant on names, and
    // over fields `/all.json` carries that this island was never handed
    // (title, tags, vendor, authors, licence).
    if (scores) return scores.has(p.ref);
    // Until then, and if the fetch never lands: the substring pass over
    // the fields the card itself ships. Narrower on both axes, and the
    // reason the search box is never dead while a chunk downloads.
    return [
      p.name,
      p.description ?? "",
      p.namespace,
      p.kind,
      p.ref,
      p.summary ?? "",
      (p.keywords ?? []).join(" "),
    ].some((field) => field.toLowerCase().includes(q));
  };
  const matching = useMemo(
    () => viewed.filter(passes),
    [viewed, kinds, keywords, harnesses, q, scores],
  );
  const showWeak = weakFor === q;
  const [filtered, filteredWeak] = useMemo(() => {
    // `.filter()` already returns a fresh array, so sorting in place here
    // mutates nothing the memo above holds — except in the `showDeprecated`
    // branch, where `matching` IS that array. Copy before sorting.
    let list = showDeprecated
      ? [...matching]
      : matching.filter((p) => !p.deprecated);
    // The relevance cutoff: after every filter, and before the sort, so it
    // decides which packages a query returns whatever order they come in.
    let weak = 0;
    if (scores && cutoff) {
      const split = cutoff(list, scores);
      weak = split.weak;
      if (!showWeak) list = split.kept;
    }
    // A scored query ranks best match first, always; the chosen sort and
    // direction order only packages that scored the same. The score lives
    // here rather than in `compare` because it belongs to the query, not to
    // the package. Without scores — no query, or the index still loading —
    // the chosen sort is the whole order.
    list.sort(
      (a, b) =>
        (scores
          ? descending(scores.get(a.ref) ?? null, scores.get(b.ref) ?? null)
          : 0) || compare(a, b, sort, dir),
    );
    return [list, weak] as const;
  }, [matching, showDeprecated, showWeak, sort, dir, scores, cutoff]);

  // The window is all the page holds. `partial` while the rest has not
  // arrived, and `awaiting` once something has asked for it: the filters and
  // the sort are held back until the rows are in, so the cards stay as
  // rendered rather than being filtered or reordered as if the window were
  // the catalog.
  const searchable = typeof searchDigest === "string";
  // The rest never came, or the build published none: the window is all there
  // is to search, and the page says so rather than counting a catalog it
  // cannot search. With no file the notice needs no interaction to be true,
  // so it is up from mount whenever the window is not the whole catalog.
  const degraded = scale && rows === null && (load === "failed" || (!searchable && asked));
  const unsearchable = scale && !searchable && (total ?? packages.length) > packages.length;
  const partial = scale && rows === null && !degraded;
  const awaiting = partial && searchable && (load === "loading" || asked);
  const shown = awaiting ? packages : filtered;

  // Base.astro holds the strip, the list and the count back when the URL names a view the server
  // did not render. Dropped once the list has resolved the name and no row load is pending: the
  // rows are in, or the load failed (which leaves `awaiting` too).
  useLayoutEffect(() => {
    if (!seeded || indexViewState === "loading" || awaiting) return;
    delete document.documentElement.dataset.viewWrong;
  }, [seeded, indexViewState, awaiting]);
  const weaker = awaiting ? 0 : filteredWeak;
  // What the count calls the catalog: all of it, though only a window is built.
  const size = partial
    ? (total ?? packages.length) - (showDeprecated ? 0 : (flags?.deprecated ?? 0))
    : counted.length;

  // ---- Index views: what the strip, the notices and the editor show ----

  const indexViewNamed = (key: string) => {
    const id = key.slice(2);
    if (key.startsWith("p:")) {
      const v = indexViewList?.views.find((x) => x.id === id);
      if (v) return { name: v.name, icon: v.icon, description: v.description, saved: false };
      // The default's own tab, drawn from the page's props until the list is in.
      if (indexViewList === null && id === indexViewDefault && views?.defaultName) {
        return { name: views.defaultName, icon: views.defaultIcon ?? null, description: null, saved: false };
      }
      return null;
    }
    const s = indexViewSaved.find((x) => x.id === id);
    return s ? { name: s.name, icon: s.icon, description: null, saved: true } : null;
  };
  const indexViewKey: string | null =
    indexViewSelection.kind === "published" ? `p:${indexViewSelection.id}`
    : indexViewSelection.kind === "saved" ? `s:${indexViewSelection.id}`
    : null;
  const indexViewSelected =
    indexViewDraft !== null ? null : indexViewSelection.kind === "all" ? ALL_KEY : indexViewKey;
  const indexViewDefaultId = indexViewDefault ?? indexViewList?.default ?? null;
  const indexViewIsDefault =
    indexViewDraft === null && indexViewDefaultId !== null && indexViewSelection.kind === "published" && indexViewSelection.id === indexViewDefaultId;
  /** Whether the published view `key` sits somewhere below `root`. */
  const indexViewInside = (root: string, key: string): boolean => {
    if (!root.startsWith("p:") || !key.startsWith("p:")) return false;
    const byId = new Map(indexViewList?.views.map((v) => [v.id, v]));
    for (let at = byId.get(key.slice(2))?.parent; at; at = byId.get(at)?.parent) if (`p:${at}` === root) return true;
    return false;
  };
  // All first, the index's default view, then the bookmarks; a bookmarked view keeps its own last pick.
  const indexViewDefaultRoot =
    indexViewDefaultId !== null &&
    (indexViewList ? indexViewList.views.some((v) => v.id === indexViewDefaultId) : !!views?.defaultName)
      ? `p:${indexViewDefaultId}`
      : null;
  const indexViewRoots = [
    ALL_KEY,
    ...(indexViewDefaultRoot ? [indexViewDefaultRoot] : []),
    ...indexViewTabs.filter((k) => k !== indexViewDefaultRoot),
  ];
  const indexViewTabItems = indexViewRoots.flatMap((root): TabItem[] => {
    if (root === ALL_KEY) {
      const selected = indexViewDraft === null && indexViewSelection.kind === "all";
      return [{ key: ALL_KEY, root, title: "All", rootTitle: "All", icon: "layers", tip: "All packages", selected, hasMenu: false, movable: false }];
    }
    const own = indexViewNamed(root);
    if (!own) return [];
    const isDefault = root === indexViewDefaultRoot;
    const pin = isDefault ? undefined : indexViewPins[root];
    const inner = pin !== undefined && pin !== root && indexViewInside(root, pin) ? indexViewNamed(pin) : null;
    const key = inner ? pin! : root;
    const shown = inner ?? own;
    return [
      {
        key,
        root,
        title: inner ? `${own.name} › ${inner.name}` : own.name,
        rootTitle: own.name,
        icon: shown.icon,
        tip: shown.description,
        selected: indexViewDraft === null && key === indexViewKey,
        hasMenu: !isDefault,
        movable: !isDefault,
      },
    ];
  });
  const indexViewTabKeys = indexViewTabItems.map((t) => t.key);
  // The last view picked that has no tab, or the view in play when it has none: a draft, a link, a pick.
  const indexViewCombo = ((): ComboItem | null => {
    const sel = indexViewSelection;
    if (indexViewDraft) {
      return { key: null, title: `editing ${indexViewDraft.name || "new view"}`, icon: indexViewDraft.icon, tip: "The view in the editor", selected: true };
    }
    if (sel.kind === "adhoc") {
      return { key: null, title: sel.name ?? "Untitled view", icon: sel.icon, tip: "A view from a shared link", selected: true };
    }
    if (indexViewKey !== null && !indexViewTabKeys.includes(indexViewKey)) {
      const v = indexViewNamed(indexViewKey);
      if (v) return { key: indexViewKey, title: v.name, icon: v.icon, tip: v.description ?? v.name, selected: true };
    }
    const last = indexViewLast !== null && !indexViewTabKeys.includes(indexViewLast) ? indexViewNamed(indexViewLast) : null;
    return last ? { key: indexViewLast, title: last.name, icon: last.icon, tip: `Last view you picked: ${last.name}`, selected: false } : null;
  })();
  // All of the catalog the way `size` counts it, whatever the view: what a view's "N" is.
  const indexViewAll = partial
    ? kindCounts
      ? Object.values(kindCounts).reduce((n, c) => n + c.total - (showDeprecated ? 0 : c.deprecated), 0)
      : packages.length
    : (showDeprecated ? base : base.filter((p) => !p.deprecated)).length;
  // A view narrows the list, so the count says "of" the whole index, not of the view.
  // The server's own default view counts the same way before the list is in, so the line never changes under the reader.
  const indexViewOnDefault = indexViewDefault !== null && indexViewServerSelected;
  const countTotal = (indexViewFilter && !indexViewPending) || indexViewOnDefault ? indexViewAll : size;
  // What the picker's count column shows. A published view carries its build-time count; a view of the reader's
  // is counted here, once per change of rows, and only when every row is in.
  const indexViewOwnCounts = useMemo(() => new Map<string, number | null>(), [pool, indexViewSaved, showDeprecated, partial]);
  const indexViewCountOf = (key: string): number | null => {
    if (key === ALL_KEY) return indexViewAll;
    if (key.startsWith("p:")) return indexViewList?.views.find((v) => v.id === key.slice(2))?.count ?? null;
    const cached = indexViewOwnCounts.get(key);
    if (cached !== undefined) return cached;
    const rules = selectionRules(indexViewOf(key), indexViewList, indexViewSaved);
    let n: number | null = null;
    if (rules && !partial) {
      try {
        const filter = compileFilter(rules.include, rules.exclude);
        n = pool.filter((p) => {
          if (!showDeprecated && p.deprecated) return false;
          const parts = splitRef(p.ref);
          return parts !== null && matches(filter, parts.registry, parts.repository);
        }).length;
      } catch {
        n = null;
      }
    }
    indexViewOwnCounts.set(key, n);
    return n;
  };
  // A zero-hit search inside a view: what All would have answered.
  const indexViewAllHits =
    indexViewFilter && shown.length === 0 && !awaiting
      ? pool.filter((p) => (showDeprecated || !p.deprecated) && passes(p)).length
      : 0;

  /** One scope's command and VS Code link for a view's rules: what a tab menu copies. The header bar keeps the index's own entry. */
  const indexViewScoped = (alias: string, index: string, rules: ViewRules | null, scope: "global" | "project") => {
    const r = rules ?? { include: [], exclude: [] };
    return { ...registryCommand({ alias, index, rules: r, scope }), link: vscodeLink(vscodeExtension, { alias, index }, scope, r) };
  };
  const indexViewSite = () => location.origin + indexViewBase().replace(/\/$/, "");
  const indexViewLink = (sel: ViewSelection) =>
    shareLink(indexViewSite(), sel, { defaultId: indexViewDefault ?? indexViewList?.default ?? null, saved: indexViewSaved });
  const indexViewRowActions = {
    tabs: indexViewTabs,
    tabsFull: indexViewTabs.length >= 12,
    selectedKey: indexViewSelected,
    indexIcons: indexViewList?.icons ?? null,
    countOf: indexViewCountOf,
    onPick: indexViewPick,
    onEdit: indexViewEdit,
    onNewFrom: indexViewNewFrom,
    onCopyLink: (key: string) => {
      const url = indexViewLink(indexViewOf(key)).url;
      if (url) indexViewCopy(url, "share link");
    },
    linkReason: (key: string) => indexViewLink(indexViewOf(key)).reason,
    onToggleTab: indexViewToggleTab,
  };
  const indexViewRepositories = useMemo(() => {
    const source = scale ? rows : packages;
    return source === null
      ? null
      : [...new Set(source.flatMap((p) => splitRef(p.ref)?.repository ?? []))];
  }, [scale, rows, packages]);
  // The editor counts what the count line counts: repositories whose packages the deprecated toggle lets through.
  const indexViewCounted = useMemo(() => {
    const source = scale ? rows : packages;
    return source === null
      ? null
      : [...new Set(source.filter((p) => showDeprecated || !p.deprecated).flatMap((p) => splitRef(p.ref)?.repository ?? []))];
  }, [scale, rows, packages, showDeprecated]);

  /** Saves the draft and closes the editor; a string is the problem the editor's status line says. */
  const indexViewSave = (): string | null => {
    const d = indexViewDraft;
    if (!d) return null;
    const entry: SavedView = {
      id: d.savedId ?? newSavedId(),
      name: d.name,
      icon: d.icon,
      base: d.base,
      include: [...d.include],
      exclude: [...d.exclude],
      updated: new Date().toISOString(),
    };
    const store = viewStore(indexViewBase());
    if (!store.saveView(entry)) {
      return store.readSaved(null).length >= MAX_SAVED && !store.readSaved(null).some((s) => s.id === entry.id)
        ? `${MAX_SAVED} saved views reached; delete one first`
        : STORAGE_FAILED;
    }
    setIndexViewStorageFailed(false);
    indexViewRead(indexViewList);
    indexViewTouched.current = true;
    setIndexViewSelection({ kind: "saved", id: entry.id });
    setIndexViewDraft(null);
    return null;
  };
  const indexViewDelete = (): string | null => {
    const id = indexViewDraft?.savedId;
    if (!id) return null;
    const store = viewStore(indexViewBase());
    if (!store.deleteSaved(id)) return STORAGE_FAILED;
    if (!store.setTab(`s:${id}`, false)) setIndexViewStorageFailed(true);
    indexViewRead(indexViewList);
    indexViewChoose(indexViewHome);
    return null;
  };

  /** A command cmd.exe would refuse is copied as the config snippet instead, and the status line says so. */
  const indexViewCopyCommand = async (scope: "global" | "project", c: ReturnType<typeof registryCommand> | null) => {
    if (!c) return false;
    if (!c.tooLong || !c.toml) return indexViewCopy(c.command, `${scope} registry add command`);
    const ok = await indexViewCopy(c.toml.snippet, `${scope} registry config`);
    return ok && `The command is ${c.tooLong}; copied the snippet for ${c.toml.file} instead.`;
  };

  /** The editor's actions over its live draft; every copy form comes from `viewexport`. */
  const indexViewVscode = (d: ViewDraft): ViewEditorProps["vscode"] => {
    const rules = { include: d.include, exclude: d.exclude };
    const link = registry
      ? vscodeLink(vscodeExtension, { alias: viewSlug(d.name, registry.alias), index: indexViewIndex(registry.index) }, undefined, rules)
      : { url: null, reason: null };
    return { url: link.url, reason: link.reason ?? (link.url ? null : "this index has no VS Code link") };
  };
  const indexViewActions = (d: ViewDraft): ViewEditorProps["actions"] => {
    const rules = { include: d.include, exclude: d.exclude };
    const share = indexViewLink({ kind: "adhoc", name: d.name || null, icon: d.icon, ...rules });
    const entry = indexEntry({ name: d.name, icon: d.icon, rules, base: d.base, list: indexViewList, registryAlias: registry?.alias ?? null });
    const alias = viewSlug(d.name, registry?.alias ?? null);
    const command = (scope: "global" | "project") =>
      registry ? registryCommand({ alias, index: indexViewIndex(registry.index), rules, scope }) : null;
    const noRegistry = registry ? null : "this index has no registry address";
    const copyCommand = (scope: "global" | "project") => () => indexViewCopyCommand(scope, command(scope));
    return {
      save: { run: indexViewSave },
      delete: d.savedId ? { run: indexViewDelete } : null,
      close: { run: () => setIndexViewDraft(null) },
      shareLink: { run: () => (share.url ? indexViewCopy(share.url, "share link") : Promise.resolve(false)), disabledReason: share.reason },
      indexEntry: { run: () => (entry.toml ? indexViewCopy(entry.toml, "index entry") : Promise.resolve(false)), disabledReason: entry.reason },
      aiPrompt: {
        run: () => (entry.toml && entry.id ? indexViewCopy(aiPrompt({ toml: entry.toml, id: entry.id, repoUrl }), "AI prompt") : Promise.resolve(false)),
        disabledReason: entry.reason,
      },
      copyGlobal: { run: copyCommand("global"), disabledReason: noRegistry },
      copyProject: { run: copyCommand("project"), disabledReason: noRegistry },
    };
  };

  /**
   * The six forms of a tab's view for its menu. A published view gives its own command, under its id as the
   * alias, and what `onCopyLink` copies; a saved one gives what the editor footer gives for it.
   */
  const indexViewTabForms = (key: string): TabForms => {
    if (key.startsWith("s:")) {
      const s = indexViewSaved.find((x) => x.id === key.slice(2));
      if (!s) return { vscode: { url: null, reason: null }, actions: {} };
      const d: ViewDraft = { name: s.name, icon: s.icon, include: [...s.include], exclude: [...s.exclude], base: s.base, savedId: s.id };
      const { copyGlobal, copyProject, shareLink, indexEntry, aiPrompt } = indexViewActions(d);
      return { vscode: indexViewVscode(d), actions: { copyGlobal, copyProject, shareLink, indexEntry, aiPrompt } };
    }
    const rules = selectionRules(indexViewOf(key), indexViewList, indexViewSaved);
    const alias = key.slice(2);
    const scoped = (scope: "global" | "project") => (registry ? indexViewScoped(alias, indexViewIndex(registry.index), rules, scope) : null);
    const noRegistry = registry ? null : "this index has no registry address";
    const link = scoped(indexViewBarScope())?.link ?? { url: null, reason: null };
    const share = indexViewLink(indexViewOf(key));
    return {
      vscode: { url: link.url, reason: link.reason ?? (link.url ? null : "this index has no VS Code link") },
      actions: {
        copyGlobal: { run: () => indexViewCopyCommand("global", scoped("global")), disabledReason: noRegistry },
        copyProject: { run: () => indexViewCopyCommand("project", scoped("project")), disabledReason: noRegistry },
        shareLink: { run: () => (share.url ? indexViewCopy(share.url, "share link") : Promise.resolve(false)), disabledReason: share.reason },
      },
    };
  };

  /**
   * How many of `shown` are actually built.
   *
   * The island's cost is dominated by constructing components, not by drawing
   * them: `content-visibility` on the card and the row already means the
   * browser skips layout and paint for anything off screen, but Preact still
   * built every one. At 500 packages that was ~440 card components on
   * hydration and another ~440 row components the moment the view changed —
   * a 1.9s wait before a stored list view was on screen at all.
   *
   * So only a viewport's worth is built, and the slice GROWS as a sentinel
   * below the list comes into view. It never shrinks, which is the whole
   * reason this is a slice rather than true virtualization: an item that has
   * been built stays built, so scrolling back up can never meet a blank row,
   * and find-in-page keeps working over everything reached so far. The
   * worst case — a reader who scrolls to the bottom — is exactly today's
   * behaviour, and its paint is still bounded by `content-visibility`.
   *
   * 48 covers a tall viewport of either shape with room over: rows are 34px,
   * and the card grid is three or four across at 19rem minimum.
   */
  const [limit, setLimit] = useState(WINDOW);
  // A new query starts a new window — otherwise narrowing to 3 matches and
  // clearing the filter again would leave the whole catalog built. Keyed on
  // the query, not on `shown`: the same answer rebuilt (the stats landing)
  // must not collapse a reader who has scrolled past the first slice.
  const queryKey = JSON.stringify([q, kinds, keywords, harnesses, sort, dir, showDeprecated, showWeak]);
  const queryRef = useRef(queryKey);
  if (queryRef.current !== queryKey) {
    queryRef.current = queryKey;
    if (limit !== WINDOW) setLimit(WINDOW);
  }
  const visible = limit >= shown.length ? shown : shown.slice(0, limit);

  /**
   * Scale mode: the stats blob, fetched once, and only when a figure from it
   * could be seen or ordered by — a rating or downloads sort the index can
   * draw, or a row from the search file on screen (the rendered cards already
   * carry theirs). An index with no badge flag never asks.
   *
   * A failure leaves the figures out and the sort ordering the unrated last;
   * like the search file it is not retried.
   */
  const statsLoad = useRef<Promise<void> | null>(null);
  const ensureStats = () => {
    if (typeof statsDigest !== "string") return;
    const digest = statsDigest;
    statsLoad.current ??= (async () => {
      try {
        const { loadDigest } = await digestfetch();
        setStats(
          await loadDigest("f", digest, { cap: STATS_CAP, decode: decodeStats, attr: "stats" }),
        );
      } catch (err) {
        console.error("catalog: stats unavailable, showing no figures from them", err);
      }
    })();
  };
  const rendered = useMemo(() => new Set(packages.map((p) => p.ref)), [packages]);
  const ranked =
    (sort === "rating" && flags?.hasRatings === true) ||
    (sort === "downloads" && flags?.hasDownloads === true);
  const figured =
    (flags?.hasRatings === true || flags?.hasDownloads === true) &&
    visible.some((p) => !rendered.has(p.ref));
  useEffect(() => {
    if (ranked || figured) ensureStats();
  }, [ranked, figured]);

  /**
   * Grow the window when the sentinel below the list is reached.
   *
   * `rootMargin` is what keeps this invisible in use: the next slice is built
   * a screen and a half before the reader gets to it, so the list reads as
   * complete rather than as something that loads while you look at it. The
   * observer re-fires while the sentinel stays in view, so a fast scroll
   * keeps growing the window a slice per frame rather than stalling.
   */
  const sentinelRef = useRef<HTMLDivElement>(null);
  // Past the window there is either more of `shown` to build, or more of the
  // catalog to fetch.
  const more =
    visible.length < shown.length || (partial && searchable && size > shown.length);
  useEffect(() => {
    const el = sentinelRef.current;
    // Guarded like the rail's observer: the test renderer's DOM has neither.
    if (!el || typeof IntersectionObserver === "undefined") return;
    const grow = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit((l) => (l >= shown.length ? l : l + WINDOW));
      },
      { rootMargin: "150% 0px" },
    );
    // No margin: inside the wide one the sentinel is already "reached" at
    // mount in a list view or a tall viewport, and that would fetch the
    // search file for a reader who has not scrolled or asked for anything.
    const reach = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) ensureRows();
    });
    grow.observe(el);
    reach.observe(el);
    return () => {
      grow.disconnect();
      reach.disconnect();
    };
  }, [shown.length, more]);

  /**
   * The keyword rail, over what is on screen rather than over the catalog.
   *
   * Two decisions, both borrowed from `@ocx-sh/catalog` and both load-bearing:
   *
   * Active keywords are **pinned**, first and in the order they were clicked,
   * and never scored. A filter that scrolls out of the rail is a filter the
   * reader cannot lift. Their count is `shown.length` by construction — under
   * AND, every surviving package carries every active keyword.
   *
   * The rest are picked by splitting power over `shown`, not by frequency
   * over `packages`. A rail scored against the whole catalog keeps offering
   * keywords no surviving package carries, and under AND that is most of
   * them — every such chip is one click to an empty grid.
   *
   * The cost, accepted: the rail's contents move as the reader filters, which
   * is what the FLIP effect above animates. The set changing invisibly is
   * what would read as broken.
   */
  const pinned = keywords.map((keyword) => ({
    keyword,
    count: shown.length,
  }));
  // Memoized on `shown` alone, because that is the only thing the scan reads.
  // `selectRailKeywords` is a greedy set-cover over every keyword of every
  // shown package — it scales with catalog size, and unmemoized it ran on
  // EVERY render: each keystroke in the search box, each chip click, each
  // view toggle, and once more for every re-render none of those caused. At a
  // corporate-sized catalog that is the most expensive thing in the render
  // path, repeated for an answer that had not changed.
  const scored = useMemo(() => selectRailKeywords(shown, KEYWORD_CHIP_LIMIT), [shown]);
  const rail = scored
    // `selectRailKeywords` scores the actives like any other keyword, so
    // over-request and drop them rather than spend rail slots twice.
    .filter((k) => !keywords.includes(k.keyword))
    .slice(0, Math.max(0, KEYWORD_CHIP_LIMIT - pinned.length));
  const visibleKeywords = [...pinned, ...rail];
  // What the menu has to carry: everything the rail had no slot for, plus
  // everything it has a slot for but no ROOM for. The second half is why the
  // menu is built from `railFit` rather than from `KEYWORD_CHIP_LIMIT` — a
  // chip clipped at the rail's edge is one the reader cannot reach anywhere
  // else, and a "+N more" that does not count it is lying about where it is.
  const clippedKeywords = visibleKeywords.slice(railFit).map((k) => k.keyword);
  // What the two layout effects above compare against. In render order, so a
  // reorder counts as a change — the FLIP effect exists to animate exactly
  // that. NUL-joined because a keyword may contain anything but that.
  railSignature.current = visibleKeywords.map((k) => k.keyword).join("\u0000");
  const frequency = useMemo(() => keywordFrequency(shown), [shown]);
  const menuKeywords = frequency.filter(
    (k) =>
      clippedKeywords.includes(k.keyword) ||
      !visibleKeywords.some((v) => v.keyword === k.keyword),
  );
  // Plain substring, not a fuzzy match: this searches a list the reader is
  // looking at, and every entry in it is one short known word. Only while the
  // menu is open: closed, it would be one hidden button per catalog keyword.
  const menuShown = kwMenuOpen
    ? menuKeywords.filter((k) => k.keyword.toLowerCase().includes(keywordFilter.trim().toLowerCase()))
    : [];

  // A catalog with nothing deprecated gets no toggle — a control that can
  // only ever be a no-op is worse than its absence. An index that publishes
  // no ratings gets no rating chip for the same reason.
  const hasDeprecated = flags
    ? flags.hasDeprecated
    : packages.some((p) => p.deprecated);
  const hasRatings = flags ? flags.hasRatings : packages.some((p) => p.rating);
  const hasDownloads = flags
    ? flags.hasDownloads
    : packages.some((p) => p.downloads);
  // The sort fields on offer — a stat nobody publishes is not a choice.
  const sortFields: Sort[] = [
    "name",
    "updated",
    ...(hasRatings ? (["rating"] as const) : []),
    ...(hasDownloads ? (["downloads"] as const) : []),
  ];

  return (
    <section class="catalog" data-slot="catalog">
      {/* Right under the page banner, above the search line, which gains no control.
          Nothing here renders before the island has seeded itself, except where the server knows the
          selection: with a default view the strip, its tab and the default note are in the server's markup. */}
      {(seeded || indexViewDefault !== null) && indexViewShowStrip && (
        <ViewTabs
          tabs={indexViewTabItems}
          combo={indexViewCombo}
          indexIcons={indexViewList?.icons ?? null}
          triggerRef={indexViewTriggerRef}
          onTab={indexViewPick}
          onReorder={indexViewReorder}
          menus={
            IndexViewPicker && (
              <>
                <IndexViewPicker.default
                  list={indexViewList}
                  saved={indexViewSaved}
                  adhoc={indexViewSelection.kind === "adhoc" ? { name: indexViewSelection.name ?? "Untitled view", icon: indexViewSelection.icon } : null}
                  {...indexViewRowActions}
                  onNewEmpty={indexViewNewEmpty}
                />
                {indexViewTabItems
                  .filter((t) => t.hasMenu)
                  .map((t) => (
                    <IndexViewPicker.TabMenu
                      key={t.root}
                      list={indexViewList}
                      saved={indexViewSaved}
                      root={t.root}
                      onPickIn={indexViewPickIn}
                      formsOf={indexViewTabForms}
                      {...indexViewRowActions}
                    />
                  ))}
              </>
            )
          }
        />
      )}
      {seeded && (indexViewUrlNotice || indexViewListNotice || indexViewStorageFailed) && (
        // One live region for the problems a view can hit; the count line announces the switch itself.
        <div class="view-notices" role="status">
          {indexViewUrlNotice && <p class="view-notice view-notice-warn">{indexViewUrlNotice}</p>}
          {indexViewListNotice && <p class="view-notice view-notice-warn">{indexViewListNotice}</p>}
          {indexViewStorageFailed && <p class="view-notice view-notice-warn">{STORAGE_FAILED}</p>}
        </div>
      )}
      <div class="controls" data-slot="catalog-toolbar" ref={controlsRef}>
        <div class="search-row">
          {/* Ahead of the field, away from the chips: choosing an order is
              not filtering, and the arrangement row below had run out of
              room. Both halves take an ordinary tab stop; the field's menu
              owns its own arrow keys, so neither can join the chips' roving
              arrow ring. */}
          <div class="sort-group" role="group" aria-label="Sort by">
            {/* Left, because that is the order the pair reads in: "descending,
                by rating". The bars-and-arrow glyph draws the order itself —
                tall-to-short under a down arrow — rather than labelling a flag,
                so it stays right whichever field is selected. */}
            <button
              type="button"
              class="sort-dir"
              data-slot="filter-chip"
              title={
                dir === "asc"
                  ? "Ascending — click for descending"
                  : "Descending — click for ascending"
              }
              aria-label={
                dir === "asc"
                  ? "Sorted ascending; sort descending"
                  : "Sorted descending; sort ascending"
              }
              onClick={() => setDir((d) => (d === "asc" ? "desc" : "asc"))}
            >
              {dir === "asc" ? (
                <ArrowUpNarrowWide size={15} aria-hidden="true" />
              ) : (
                <ArrowDownWideNarrow size={15} aria-hidden="true" />
              )}
            </button>
            {/* A button and a popover menu, not a `<select>`: see
                `pickSort`. `value` carries the field, so the trigger reads
                back the way the select it replaced did. */}
            <button
              type="button"
              class="sort-field"
              data-slot="filter-chip"
              ref={sortTriggerRef}
              value={sort}
              popovertarget={SORT_MENU_ID}
              aria-haspopup="menu"
              aria-expanded={sortMenuOpen}
              aria-label={`Sort by ${sort}`}
            >
              {/* Every field's name, stacked in one grid cell with only the
                  current one visible, so the button is always as wide as the
                  longest and does not resize on a pick. `aria-label` names
                  the control, so the hidden ones are never read. */}
              <span class="sort-label">
                {sortFields.map((field) => (
                  <span key={field} data-current={field === sort || undefined}>
                    {field}
                  </span>
                ))}
              </span>
              <ChevronDown size={12} aria-hidden="true" />
            </button>
            <div
              class="sort-menu-panel"
              id={SORT_MENU_ID}
              popover="auto"
              role="menu"
              aria-label="Sort by"
              ref={sortMenuRef}
              onKeyDown={moveMenuFocus}
              onBeforeToggle={(e) => {
                setSortMenuOpen(e.newState === "open");
                placeSortMenu();
              }}
              onToggle={(e) => {
                setSortMenuOpen(e.newState === "open");
                placeSortMenu();
                // Opening lands on the current choice, the way a select's
                // list does, so the arrows start from where the reader is.
                if (e.newState === "open") {
                  sortMenuRef.current
                    ?.querySelector<HTMLElement>('[aria-checked="true"]')
                    ?.focus();
                }
              }}
            >
              {sortFields.map((field) => (
                <button
                  key={field}
                  type="button"
                  class="sort-menu-item"
                  role="menuitemradio"
                  value={field}
                  aria-checked={field === sort}
                  onClick={() => pickSort(field)}
                >
                  {field}
                </button>
              ))}
            </div>
          </div>
          <div class="search-field" data-slot="catalog-search">
            <input
              ref={searchRef}
              type="search"
              placeholder="Search packages — name, keyword, description…"
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={onSearchKeyDown}
              aria-label="Search packages"
              aria-keyshortcuts="/"
            />
            {/* Decorative: the shortcut is announced by aria-keyshortcuts, so
                repeating it here would be read twice. CSS hides it as soon as
                the field is focused or holds a query. */}
            <kbd class="search-hint" aria-hidden="true">
              /
            </kbd>
            {/* Ours, in the hint's own box and its own place — the browser's
                built-in `type="search"` clear button lands in the same corner
                wearing the UA's styling, which belongs to no theme this site
                has. It is hidden in CSS and this replaces it, so the corner
                holds exactly one control that looks like the rest of the
                toolbar: the key hint when the field is empty, the same box
                carrying an X when it is not.

                Focus goes back to the field rather than staying on a button
                that is about to unmount — the same thing Escape already does
                from in here. */}
            {query && (
              <button
                type="button"
                class="search-clear"
                aria-label="Clear search"
                title="Clear search"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {/* One row, three groups, in the order they narrow: what sort of
            thing, then what it is about, then what the catalog is
            withholding. Only the keyword group flexes and scrolls, so a
            narrow viewport shrinks IT rather than dropping the deprecated
            toggle onto a second line — no chip can shrink below its own
            longest word, and the rail's chip count is a constant, not a
            viewport reading. */}
        <div class="filter-row">
          <div
            class="chips kind-chips"
            role="group"
            aria-label="Filter by kind"
          >
            {/* "all" is the empty selection rendered as a chip, not a
                kind — so it is active exactly when nothing else is, and
                clicking it clears rather than selects. */}
            <button
              type="button"
              class={kinds.length === 0 ? "chip active" : "chip"}
              data-slot="filter-chip"
              aria-pressed={kinds.length === 0}
              onKeyDown={onChipKeyDown}
              onClick={() => setKinds([])}
            >
              all
            </button>
            {kindNames.map((k) => (
              <button
                key={k}
                type="button"
                class={
                  kinds.includes(k) ? `chip active kind-${k}` : `chip kind-${k}`
                }
                data-slot="filter-chip"
                aria-pressed={kinds.includes(k)}
                onKeyDown={onChipKeyDown}
                onClick={() => toggleKind(k)}
              >
                {k}
              </button>
            ))}
          </div>
          {harnessNames.length > 0 && (
            <div
              class="chips harness-chips"
              role="group"
              aria-label="Filter by harness"
            >
              {harnessNames.map((h) => (
                <button
                  key={h}
                  type="button"
                  class={harnesses.includes(h) ? "chip active" : "chip"}
                  data-slot="filter-chip"
                  data-harness={h}
                  aria-pressed={harnesses.includes(h)}
                  onKeyDown={onChipKeyDown}
                  onClick={() => toggleHarness(h)}
                >
                  {h}
                </button>
              ))}
            </div>
          )}
          {/* Divides "what sort of thing" from "about what" — two
              questions sharing a row. Decorative: each group carries its own
              aria-label, so this is drawn, not announced. */}
          {visibleKeywords.length > 0 && (
            <>
              {/* Hidden rather than unmounted when no chip fits, so its
                  width stays put and cannot tip the measurement back. */}
              <span
                class={railFit === 0 ? "filter-divider idle" : "filter-divider"}
                aria-hidden="true"
              />
              <div
                class="chips kw-rail"
                role="group"
                aria-label="Filter by keyword"
                ref={attachRail}
              >
                {visibleKeywords.map(({ keyword }, i) => {
                  // Past the measured fit: still laid out, so the measurement
                  // that decided this stays true on the next pass, but drawn
                  // as nothing and out of reach. Removing it from the flow
                  // instead would free the width that excluded it, which is
                  // the oscillation this shape exists to avoid.
                  const clipped = i >= railFit;
                  return (
                    <button
                      key={keyword}
                      ref={(el) => {
                        // The FLIP effect measures whatever is in this map, so
                        // a chip that leaves has to leave the map with it —
                        // Preact calls back with null on unmount for that.
                        if (el)
                          railRefs.current.set(keyword, el as HTMLElement);
                        else railRefs.current.delete(keyword);
                      }}
                      type="button"
                      class={[
                        "chip kw",
                        keywords.includes(keyword) ? "active" : "",
                        clipped ? "clipped" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      data-slot="filter-chip"
                      aria-pressed={keywords.includes(keyword)}
                      aria-hidden={clipped ? "true" : undefined}
                      tabIndex={clipped ? -1 : undefined}
                      onKeyDown={onChipKeyDown}
                      onClick={() => toggleKeyword(keyword)}
                    >
                      {keyword}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {menuKeywords.length > 0 && (
            // Everything the rail had no room for, behind a search box.
            // Not an "expand" that dumps the remaining chips inline: a
            // catalog's keyword vocabulary is open-ended, and a few hundred
            // chips at once is a wall, not a control.
            //
            // A popover, and not by preference: the panel used to be an
            // absolutely-positioned child of `.filter-row`, which is a scroll
            // container, so it was cropped to the row and stretched the row's
            // scroll extent — an invisible menu and two stray scrollbars. The
            // top layer is outside every ancestor's `overflow`. Escape and
            // light dismiss come with it; only the seat is ours to compute,
            // and that is `placeKwMenu` above.
            <div class="kw-menu">
              <button
                type="button"
                class="chip"
                data-slot="filter-chip"
                ref={kwTriggerRef}
                popovertarget={KEYWORD_MENU_ID}
                aria-expanded={kwMenuOpen}
              >
                +{menuKeywords.length} more
              </button>
              <div
                class="kw-menu-panel"
                id={KEYWORD_MENU_ID}
                popover="auto"
                ref={kwMenuRef}
                // Both, and in this order: `beforetoggle` runs synchronously
                // inside the show steps, so the panel is seated before it is
                // ever painted; `toggle` runs after, when its width can
                // actually be measured for the clamp.
                onBeforeToggle={(e) => {
                  setKwMenuOpen(e.newState === "open");
                  placeKwMenu();
                }}
                onToggle={(e) => {
                  setKwMenuOpen(e.newState === "open");
                  placeKwMenu();
                }}
              >
                <input
                  type="text"
                  class="kw-menu-search"
                  placeholder="Filter keywords…"
                  aria-label="Filter keywords"
                  value={keywordFilter}
                  onInput={(e) =>
                    setKeywordFilter((e.target as HTMLInputElement).value)
                  }
                />
                <div class="kw-menu-list">
                  {menuShown.map(({ keyword, count }) => (
                    <button
                      key={keyword}
                      type="button"
                      class="kw-menu-item"
                      onClick={() => toggleKeyword(keyword)}
                    >
                      <span>{keyword}</span>
                      <small>{count}</small>
                    </button>
                  ))}
                  {kwMenuOpen && menuShown.length === 0 && (
                    <p class="kw-menu-empty">No keyword matches.</p>
                  )}
                </div>
              </div>
            </div>
          )}
          {keywords.length > 0 && (
            // Lifts every keyword at once. Only rendered while there is
            // something to lift — a permanently visible control that does
            // nothing most of the time is a chip's width spent on nothing, and
            // this row is already the one that runs out of room first.
            //
            // Keywords only, deliberately. Escape clears the search and the
            // kinds along with them, and a button that quietly did the same
            // would undo a filter the reader did not ask about; the label
            // names exactly what it lifts.
            <button
              type="button"
              class="chip kw-clear"
              data-slot="filter-chip"
              title="Clear the keyword filters"
              onKeyDown={onChipKeyDown}
              onClick={(e) => {
                setKeywords([]);
                // This button is the last thing standing when it is pressed:
                // clearing the facets unmounts it, and focus would land on
                // `<body>`, sending a keyboard reader back to the top of the
                // document. `detail === 0` is a click synthesized by Enter or
                // Space, so a pointer user is left alone and a keyboard one
                // gets the toolbar's own anchor instead of nothing.
                if (e.detail === 0) searchRef.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
              clear {keywords.length}
            </button>
          )}
          {hasDeprecated && (
            // A toggle, not a filter: `aria-pressed` rather than the `active`
            // class alone, so it is announced as on/off instead of selected.
            //
            // No count, unlike the kind chips. Theirs is a fixed property of
            // the catalog; this one would be the number currently hidden, which
            // is zero once the toggle is on — so it vanished exactly when
            // pressed and the chip changed width under the pointer.
            <button
              type="button"
              class={
                showDeprecated
                  ? "chip deprecated-toggle active"
                  : "chip deprecated-toggle"
              }
              aria-pressed={showDeprecated}
              title={
                showDeprecated
                  ? "Hide deprecated packages"
                  : "Show deprecated packages"
              }
              onKeyDown={onChipKeyDown}
              onClick={() => setShowDeprecated((on) => !on)}
            >
              deprecated
            </button>
          )}
        </div>
        {/* The bottom line of the toolbar: what the filters above left, and
            the two toggles that arrange it. The count leads because it is
            the answer to everything above it; the controls are pushed to the
            far end because they are not. */}
        <div class="meta-row">
          {/* `role="status"` on the count alone. It re-announces "N of M
              packages" as the filters change; putting it on the grid would
              read the whole result list out on every keystroke. */}
          <p class="result-count" role="status" aria-atomic="true">
            {awaiting
              ? indexViewServerSelected
                ? `Loading ${size} packages…`
                : "Loading packages…"
              : shown.length === countTotal
                ? `${countTotal} packages`
                : `${shown.length} of ${countTotal} packages`}
            {/* Says why the order ignores the sort control while searching. */}
            {scores && shown.length > 1 && ", best match first"}
          </p>
          {/* The cutoff says what it hid, and lifts for this query only. Not
              inside the status region: the count there already changes when
              this is pressed, and announcing both reads it out twice. */}
          {weaker > 0 && (
            <button
              type="button"
              class="weak-toggle"
              aria-pressed={showWeak}
              onClick={() => setWeakFor(showWeak ? null : q)}
            >
              {showWeak
                ? `hide ${weaker} weaker ${weaker === 1 ? "match" : "matches"}`
                : `${weaker} weaker ${weaker === 1 ? "match" : "matches"} hidden`}
            </button>
          )}
          {/* When this site was rendered — the answer to "am I looking at a
              stale index?", which the per-package stamps cannot give.

              Outside the `role="status"` above deliberately: that region
              re-announces on every keystroke, and the build time has not
              changed. `datetime` and `title` carry the absolute instant, for
              a machine and for a reader who wants the exact time — and for
              anyone with JavaScript off, since the relative text is then
              frozen at whatever the build wrote. */}
          <time class="index-updated" datetime={builtAt} title={builtAt}>
            updated {indexAgo(builtAt)}
          </time>
          {/* What the view does to the list, in the same run of captions. Outside the
              status region above for the reason the stamp is: it changes with a switch,
              which the count already announces. */}
          {(seeded || indexViewDefault !== null) && indexViewShowStrip && (indexViewIsDefault || indexViewFilter) && (
            <span class="view-state">
              {indexViewIsDefault && <span class="view-state-note">default view of this index</span>}
              {(indexViewFilter || indexViewOnDefault) && (
                <button type="button" class="view-state-all" onClick={() => indexViewChoose(INDEX_VIEW_NONE)}>
                  show all packages
                </button>
              )}
            </span>
          )}
          {/* Two buttons rather than one that toggles, for the reason the
              view toggle beside it gives: a single button has to be labelled
              with either the state or the action, and whichever it picks
              reads as the other half the time. Icon-only — the labels would
              be the two longest words in the toolbar, and the row already
              carries two labelled pairs. */}
          <div class="view-toggle density-toggle" role="group" aria-label="Density">
            <button
              type="button"
              class={density === "comfortable" ? "view-pick active" : "view-pick"}
              data-slot="filter-chip"
              aria-pressed={density === "comfortable"}
              aria-label="Comfortable spacing"
              title="Comfortable spacing"
              onClick={() => setDensity("comfortable")}
            >
              <Rows3 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              class={density === "compact" ? "view-pick active" : "view-pick"}
              data-slot="filter-chip"
              aria-pressed={density === "compact"}
              aria-label="Compact spacing"
              title="Compact spacing"
              onClick={() => setDensity("compact")}
            >
              <Rows4 size={15} aria-hidden="true" />
            </button>
          </div>
          {/* Last in the row, the bigger switch of the two arrangement
              controls — how the catalog is arranged, not which of it is
              shown. Two buttons
              rather than one that toggles: a single button has to be labelled
              with either the state or the action, and whichever it picks reads
              as the other half the time. `aria-pressed` on both says which is
              current without either label lying. */}
          <div class="view-toggle" role="group" aria-label="Catalog view">
            <button
              type="button"
              class={view === "cards" ? "view-pick active" : "view-pick"}
              data-slot="filter-chip"
              aria-pressed={view === "cards"}
              aria-label="Show packages as cards"
              onClick={() => setView("cards")}
            >
              <LayoutGrid size={15} aria-hidden="true" />
              <span>Cards</span>
            </button>
            <button
              type="button"
              class={view === "table" ? "view-pick active" : "view-pick"}
              data-slot="filter-chip"
              aria-pressed={view === "table"}
              aria-label="Show packages as a list"
              onClick={() => setView("table")}
            >
              <List size={15} aria-hidden="true" />
              <span>List</span>
            </button>
          </div>
        </div>
      </div>

      {/* The editor is a side panel beside the list only: the toolbar above keeps the full width. */}
      <div class="catalog-body" data-editing={indexViewDraft ? "" : undefined}>
      {indexViewDraft && IndexViewEditor && (
        <IndexViewEditor
          draft={indexViewDraft}
          repositories={indexViewRepositories}
          counted={indexViewCounted}
          indexIcons={indexViewList?.icons ?? null}
          vscode={indexViewVscode(indexViewDraft)}
          onChange={setIndexViewDraft}
          actions={indexViewActions(indexViewDraft)}
        />
      )}
      <div class="catalog-list">
      {(degraded || unsearchable) && (
        <p class="empty" data-slot="catalog-notice">
          Search covers only the {packages.length} packages on this page.{" "}
          <a href={withBase("/browse/1/")}>
            Browse all {total ?? packages.length} packages
          </a>
        </p>
      )}
      {shown.length === 0 ? (
        <p class="empty">
          No packages match.
          {indexViewAllHits > 0 && (
            <>
              {" "}
              <button type="button" class="view-link" onClick={() => indexViewChoose(INDEX_VIEW_NONE)}>
                {zeroHitHint(indexViewAllHits)}
              </button>
            </>
          )}
        </p>
      ) : view === "table" ? (
        <PackageTable
          packages={visible}
          hasRatings={hasRatings}
          hasDownloads={hasDownloads}
          href={href}
          busy={awaiting}
          onKeyDown={onCardKeyDown}
          rootRef={gridRef}
        />
      ) : (
        <ul
          class="grid"
          aria-busy={awaiting || undefined}
          ref={(el) => {
            gridRef.current = el;
          }}
        >
          {visible.map((p) => (
            <PackageCard
              key={`${p.namespace}/${p.name}`}
              pkg={p}
              vscodeExtension={vscodeExtension}
              href={href}
              activeKeywords={keywords}
              onToggleKeyword={toggleKeyword}
              keywordsExpanded={expandedKeywords.has(`${p.namespace}/${p.name}`)}
              onToggleKeywordsExpanded={() =>
                toggleKeywordsExpanded(`${p.namespace}/${p.name}`)
              }
              onKeyDown={onCardKeyDown}
            />
          ))}
        </ul>
      )}
      </div>
      </div>
      {/* The sentinel. Outside the list rather than inside it, so it is not a
          stray child of a `<ul>` whose children are all `<li>`, nor of the
          table's grid where it would take a row of tracks. `aria-hidden`
          because it is a scroll position, not content — the count above the
          list is what tells a screen reader how many packages there are. */}
      {more && <div ref={sentinelRef} aria-hidden="true" />}
    </section>
  );
}
