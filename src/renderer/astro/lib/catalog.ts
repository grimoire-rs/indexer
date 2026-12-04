// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The Grimoire Authors

// Presentational helpers only — pure functions, safe to pull into the
// client bundle. The build-time payload lives in `./data.ts`; the package
// data itself is compiled by `src/data/` into `<outDir>/all.json`, so
// nothing here walks the index tree.
import type { CatalogPackage } from "../../types.js";
import type { ViewRules } from "../../../views/types.js";
import { withBase } from "./base.js";

export type { CatalogPackage } from "../../types.js";

/**
 * The fields the CATALOG ISLAND may read — and, because the island's props
 * are serialized into the page, the only fields that are worth shipping.
 *
 * `index.astro` projects every package through `cardPackage()` before handing
 * the array to `<Catalog>`. Astro serializes island props into an HTML
 * attribute on `<astro-island>`, so anything left in a record is paid for
 * twice on the landing page: once in the server-rendered card markup, and
 * again as escaped JSON the browser parses at hydration. At a corporate-sized
 * catalog the untrimmed record set was 323 KB of that attribute, ~18% of the
 * page, most of it fields no card or row ever looks at — `license`,
 * `authors`, `vendor`, `documentation`, `compatibility`, `revision`,
 * `support`, `repository`, and every unknown enrichment key riding
 * `IndexRecord`'s index signature.
 *
 * This is a TYPE, not just a filter, and that is the point: a component that
 * reaches for a field not listed here fails to compile, rather than silently
 * rendering `undefined` in the browser while the server render — which reads
 * the full record — looks correct. The detail pages are unaffected; they read
 * `data` directly and hydrate nothing.
 */
export type CardPackage = Pick<
  CatalogPackage,
  | "name"
  | "kind"
  | "ref"
  | "namespace"
  | "description"
  | "summary"
  | "version"
  | "keywords"
  | "created"
  | "updated"
  | "deprecated"
  | "replacedBy"
  | "logo"
  | "rating"
  | "downloads"
  | "serves"
>;

/** The keys of `CardPackage`, as one list the projection actually iterates. */
const CARD_FIELDS = [
  "name",
  "kind",
  "ref",
  "namespace",
  "description",
  "summary",
  "version",
  "keywords",
  "created",
  "updated",
  "deprecated",
  "replacedBy",
  "logo",
  "rating",
  "downloads",
  "serves",
] as const satisfies readonly (keyof CardPackage)[];

/**
 * One package, trimmed to what the island renders.
 *
 * An absent key is omitted rather than set to `undefined`: `JSON.stringify`
 * drops an undefined value anyway, and omitting it keeps the projection's
 * output identical to what a hand-written object literal would produce.
 */
export function cardPackage(p: CatalogPackage): CardPackage {
  const out: Record<string, unknown> = {};
  for (const key of CARD_FIELDS) {
    if (p[key] !== undefined) out[key] = p[key];
  }
  // Re-checked where it is read: the record is publisher-adjacent wire data.
  const serves = validServes(p.serves);
  if (serves) out.serves = serves;
  else delete out.serves;
  return out as CardPackage;
}

/** A harness name as grim writes it: lowercase letters and digits only. */
export const HARNESS_NAME = /^[a-z0-9]+$/u;

/** The harnesses a record serves, or `undefined` when the field is absent, empty or not an array of valid names. */
export function validServes(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.every((v) => typeof v === "string" && HARNESS_NAME.test(v)) ? (value as string[]) : undefined;
}

/** Where a package card links by default; `{namespace}` and `{name}` are filled per record. */
export const PACKAGE_HREF = "/p/{namespace}/{name}/";

/**
 * A card's link from a template. A template and not a function: the catalog is
 * a hydrated island, and a function cannot cross into its serialized props.
 */
export function packageHref(template: string, p: Pick<CardPackage, "namespace" | "name">): string {
  return withBase(template.split("{namespace}").join(p.namespace).split("{name}").join(p.name));
}

/**
 * When a package last moved, for sorting and for the "updated" stamp.
 *
 * `updated` is what `enrich` derived — the artifact's own `created` when it
 * has one, and the first build that saw the current digest when it does not.
 * The fallback to `created` is for a sidecar written before that field
 * existed: those records still date correctly instead of dropping into the
 * unknown bucket on the first build after an upgrade.
 */
export function lastUpdated(p: Pick<CatalogPackage, "updated" | "created">): string | undefined {
  return p.updated ?? p.created;
}

/**
 * The deprecation sentence, or `null` for a package that is not deprecated.
 *
 * `deprecated` is the publisher's own **message**, not a date — grim's own
 * detail pane renders it as `Deprecated: use acme/code-review-2`. Dropping it
 * and printing the bare word left the reader with the one thing they already
 * knew from the badge and none of the reason, so it is the message that leads
 * here; `replacedBy` is a separate field and rides after it.
 *
 * The detail page states it; a card shows the `deprecated` badge and stops
 * there. A retirement notice is usually a sentence, and a sentence on a card
 * pushed the description out of a grid whose rows have to stay even.
 */
export function deprecationNote(p: CatalogPackage): string | null {
  if (!p.deprecated) return null;
  const reason = typeof p.deprecated === "string" ? p.deprecated.trim() : "";
  return [
    reason ? `deprecated: ${reason}` : "deprecated",
    p.replacedBy ? `replaced by ${p.replacedBy}` : "",
  ]
    .filter(Boolean)
    .join(" — ");
}

// Publishing 0.10.0 also moves the rolling tags 0.10, 0 and latest, so the
// full tag list is mostly history. Return just the current release's chain
// (latest | 0 | 0.10 | 0.10.0). `tags` must already be sorted newest-first.
export function versionCascade(version: string | undefined, tags: string[]): string[] {
  const pinned = version ?? tags.find((t) => /^v?\d/.test(t));
  // Split the raw string so a "v" prefix rides along into the rolling tags
  // it was published under ("v1.2.3" -> "v1", "v1.2"), same as unprefixed.
  const [major, minor] = (pinned ?? "").split(".");
  const chain = [...new Set(["latest", major, `${major}.${minor}`, pinned])].filter(
    (t): t is string => !!t && tags.includes(t),
  );
  // Tags nothing recognises as a version (["stable", "beta"]) yield no chain
  // — front the newest few rather than an empty strip.
  return chain.length > 0 ? chain : tags.slice(0, 4);
}

// Tags are published version strings (e.g. "v1.2.0"); sort latest first,
// numeric-aware so "1.10.0" outranks "1.9.0".
export function compareVersions(a: string, b: string): number {
  // Semver precedence: a prerelease ranks below its release, and its
  // identifiers compare field by field. Only for tags that are versions; the
  // rest keep the loose comparison below.
  const sv = /^v?(\d+(?:\.\d+)*)-([0-9A-Za-z.-]+)$/i;
  const [ma, mb] = [sv.exec(a), sv.exec(b)];
  if (ma || mb) {
    const [ca, cb] = [ma?.[1] ?? a, mb?.[1] ?? b];
    const core = compareVersions(ca, cb);
    if (core !== 0) return core;
    if (!ma || !mb) return ma ? 1 : -1; // same core, only one side is a prerelease
    const [ia, ib] = [ma[2]!.split("."), mb[2]!.split(".")];
    for (let i = 0; i < Math.min(ia.length, ib.length); i++) {
      if (ia[i] === ib[i]) continue;
      const [na, nb] = [/^\d+$/.test(ia[i]!), /^\d+$/.test(ib[i]!)];
      if (na && nb) return Number(ib[i]) - Number(ia[i]);
      if (na !== nb) return na ? 1 : -1;
      return ib[i]! < ia[i]! ? -1 : 1;
    }
    return ib.length - ia.length;
  }
  const parts = (s: string) => s.replace(/^v/i, "").split(/[.-]/);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const [na, nb] = [Number(pa[i]), Number(pb[i])];
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return nb - na;
    } else if (pa[i] !== pb[i]) {
      return (pb[i] ?? "").localeCompare(pa[i] ?? "");
    }
  }
  return 0;
}

/**
 * A download count at the width a table column can hold — `412`, `8.2K`,
 * `171M`.
 *
 * Not cosmetic: these counters run into the millions on a popular artifact,
 * and the column is sized for the digits it shows on every row. The exact
 * figure stays reachable through the element's `title`, which is where
 * {@link exactCount} puts it.
 *
 * The locale is explicit. With none, the runtime derives one from OS region
 * settings and how ICU was built, so the same build formats differently on a
 * laptop and on a CI runner — a rendered-output diff with no source change.
 */
const COMPACT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function compactCount(n: number): string {
  return n < 1000 ? String(n) : COMPACT.format(n);
}

/** The same count in full, for a `title` — `171,343,334`. */
const EXACT = new Intl.NumberFormat("en");

export function exactCount(n: number): string {
  return EXACT.format(n);
}

// MDN-standard Intl.RelativeTimeFormat rollup (no date library).
const RTF = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const TIME_DIVISIONS: [number, Intl.RelativeTimeFormatUnit][] = [
  [60, "seconds"],
  [60, "minutes"],
  [24, "hours"],
  [7, "days"],
  [4.34524, "weeks"],
  [12, "months"],
  [Infinity, "years"],
];

export function timeAgo(iso: string): string {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return ""; // unparseable: caller hides the element
  let duration = (ms - Date.now()) / 1000;
  for (const [amount, unit] of TIME_DIVISIONS) {
    if (Math.abs(duration) < amount) return RTF.format(Math.round(duration), unit);
    duration /= amount;
  }
  return RTF.format(Math.round(duration), "years");
}

/**
 * `timeAgo` for the index's own render stamp, where a minute is the floor.
 *
 * A package's `updated` is days or months old, so `timeAgo` never reaches its
 * seconds division for one. The build stamp starts at zero and passes through
 * it on every fresh deploy, and second-by-second precision is both useless
 * here — nobody needs to know the index is 25 seconds old rather than 40 —
 * and actively misleading, because the label only repaints on a timer: a
 * number that names a second and then holds it reads as a broken clock.
 *
 * The same branch absorbs a stamp in the future, which is a reader whose
 * clock is behind, not an index published ahead of time.
 */
export function indexAgo(iso: string): string {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  return Date.now() - ms < 60_000 ? "less than a minute ago" : timeAgo(iso);
}

/** A bare address, which `support.contact` is far more likely to hold than a URL. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The only schemes a link on this site may carry. */
const LINK_SCHEMES = ["https:", "http:", "mailto:"];

/**
 * One registry-supplied string as an outbound href, or null.
 *
 * Every URL on a package page — its repository, its home page, its docs, its
 * four support channels — is a string the index was handed by a registry it
 * does not control, and an `href` is not made safe by escaping: `javascript:`
 * is a perfectly well-formed attribute value that runs on click. Only the
 * three schemes a link here can legitimately use survive; everything else
 * renders as no link at all rather than as a live one.
 *
 * The raw string is returned rather than `URL.href`, so a link that was
 * already fine is published exactly as the registry spelled it.
 */
export function externalUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "") return null;
  try {
    return LINK_SCHEMES.includes(new URL(value).protocol) ? value : null;
  } catch {
    // Not a URL at all. `mailto:` is only added to something that carries no
    // scheme of its own — testing for an address first would read the
    // `mailto:alice@acme.example` a publisher already wrote as a bare
    // address and prefix it a second time.
    return EMAIL.test(value) ? `mailto:${value}` : null;
  }
}

/** `vscode://<publisher.extension>/open?repo=<ref>`, or null when disabled. */
export function vscodeUrl(extension: string | null, ref: string): string | null {
  return extension ? `vscode://${extension}/open?repo=${encodeURIComponent(ref)}` : null;
}

/**
 * One-click upvote through the VS Code extension.
 *
 * `/vote?repo=` is a route the extension ships for exactly this — its own
 * handler comment says it "lets an index page offer a one-click upvote". The
 * link authorizes nothing on its own: the extension gates the public post
 * behind a disclosure modal naming the forge and the thread, and it refuses
 * to *retract* from a link at all, since a retraction waives that modal.
 */
export function vscodeVoteUrl(extension: string | null, ref: string): string | null {
  return extension ? `vscode://${extension}/vote?repo=${encodeURIComponent(ref)}` : null;
}

/**
 * Alias charset the extension's `/add-registry` handler accepts. It has to be
 * a TOML bare key and safe as a CLI argument, so it refuses a link rather
 * than escaping one. Mirrored here so a config that cannot produce a working
 * link renders no button at all, instead of one that silently does nothing.
 */
const REGISTRY_ALIAS = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

/**
 * `vscode://<publisher.extension>/add-registry?index=<url>&alias=<name>` — the
 * one-click counterpart of the `grim config registry add` line beside it.
 *
 * `scope` carries the Scope picker sitting in the same bar, so the button
 * writes where the copyable command says it would. The extension clamps it
 * rather than trusting it — with no folder open the write is global whatever
 * the link asked for — and words its confirmation modal off the RESULT, so a
 * page steering a machine-wide write is what the user reads before agreeing.
 * Omitting it leaves the extension on its own host-derived default.
 *
 * Null unless the link would actually work: the handler takes https only (an
 * index locator is fetched with whatever credentials the user configures for
 * it), refuses embedded credentials, and caps the URL at 2048 characters.
 * Checking here keeps a broken button off the page rather than putting the
 * failure in the user's hands.
 */
export function addRegistryUrl(
  extension: string | null,
  registry: { alias: string; index: string } | null,
  scope?: "global" | "project",
  rules?: ViewRules,
): string | null {
  if (!extension || !registry || !REGISTRY_ALIAS.test(registry.alias)) return null;
  let url: URL;
  try {
    url = new URL(registry.index);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.href.length > 2048) return null;
  const query = new URLSearchParams({ index: url.href, alias: registry.alias });
  if (scope) query.set("scope", scope);
  if (rules) {
    if (rules.include.length > 10 || rules.exclude.length > 10) return null;
    for (const p of rules.include) query.append("include", p);
    for (const p of rules.exclude) query.append("exclude", p);
  }
  return `vscode://${extension}/add-registry?${query.toString()}`;
}

/** A bundle member as its `contents.json` names it; a field that is not a string is left out. */
export interface BundleMember {
  kind?: string;
  name?: string;
  id?: string;
}

/**
 * The members a package's `contents.json` lists, or none.
 *
 * Only a bundle's document is a member list. A descriptor or a settings
 * document that holds a `members` key is shown as the JSON it is, not as a
 * list of packages it does not install. The file comes from the registry, so a
 * `members` that is not an array, or an entry that is not an object, reads as
 * nothing rather than failing the build.
 */
export function bundleMembers(kind: string, data: unknown): BundleMember[] {
  if (kind !== "bundle" || data === null || typeof data !== "object") return [];
  const list: unknown = (data as { members?: unknown }).members;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
    const fields = entry as Record<string, unknown>;
    const member: BundleMember = {};
    if (typeof fields.kind === "string") member.kind = fields.kind;
    if (typeof fields.name === "string") member.name = fields.name;
    if (typeof fields.id === "string") member.id = fields.id;
    return [member];
  });
}

/**
 * A bundle member's `id` resolved to the reference the index stores.
 *
 * grim writes members relative to the bundle itself — `../skills/grim-usage:0`
 * — so a member published alongside its bundle stays correct wherever the
 * whole namespace is mirrored. The catalog keys on absolute, untagged refs,
 * which is what this returns; an id that is already absolute passes through
 * with only its tag or digest removed.
 *
 * Relative means grim's grammar: a leading `./` or a run of `../`, then no `.`
 * or `..` segment, and never above the registry. `null` for an id grim
 * refuses, which the page names without a link.
 */
export function resolveMemberRef(bundleRef: string, id: string): string | null {
  const pinned = id.split("@")[0] ?? id;
  // A tag is a colon *after* the last slash — `localhost:5000/x` is a host,
  // not a tag.
  const slash = pinned.lastIndexOf("/");
  const colon = pinned.lastIndexOf(":");
  const ref = colon > slash ? pinned.slice(0, colon) : pinned;
  if (!ref.startsWith("./") && !ref.startsWith("../")) return ref;

  // Relative: resolve against the directory the bundle itself lives in.
  const segments = bundleRef.split("/").slice(0, -1);
  let rest = ref;
  if (rest.startsWith("./")) {
    rest = rest.slice(2);
  } else {
    while (rest.startsWith("../")) {
      // segments[0] is the registry host, which grim never climbs past.
      if (segments.length <= 1) return null;
      segments.pop();
      rest = rest.slice(3);
    }
  }
  const tail = rest.split("/");
  if (tail.some((segment) => segment === "" || segment === "." || segment === "..")) return null;
  return [...segments, ...tail].join("/");
}
