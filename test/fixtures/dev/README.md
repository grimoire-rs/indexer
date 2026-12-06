# The dev index

`task dev` renders this. It is not a test fixture — `test/renderer/fixture/`
is, and `test/renderer/build.test.ts` counts its contents — so artifacts can
be added here freely without touching an assertion.

One artifact per rendering state. Adding a state means adding an artifact and
a row in the table below; it never means adding a second index.

**Size is not one of the states.** A corporate index runs to hundreds of
packages, and the toolbar, the keyword rail, the sort and the list view all
have to hold at that size — but a state is demonstrated once, so cloning
artifacts in here to reach it would only make the curated set harder to read.
`npm run dev -- --bulk 250` clones this index in the scratch copy instead:
every clone is a real package with its own ref, sidecar, logo, dates and vote
count, and nothing is written back here.

| Artifact | kind | The state it exists for |
|---|---|---|
| `code-review` | skill | Fully enriched: logo, all four support channels, `compatibility`, README + changelog + contents, deep tag cascade, 12 votes |
| `starter-pack` | bundle | `contents.json` `members[]` — two indexed (linked), one not (plain `<code>`). Top of the rating sort, and the only artifact with no `support` block |
| `rust-style` | rule | A rating thread with **zero** votes — a `0` pill, which is not the same as unrated. One support channel |
| `test-writer` | agent | Unrated (absent from `.stats.json`) **and** no `logo` key → initial-letter tile |
| `ghost-logo` | skill | Declares a logo it does not ship → 404 → the `ImageOff` broken-image placeholder |
| `old-helper` | rule | Deprecated with a **reason** and a `replacedBy`; hidden from the default browse |
| `sunset-agent` | agent | Deprecated with a reason and **no** replacement |
| `bare` | mcp | Pointer only — no `enrich/` sidecar at all, as an index that never ran `enrich` |
| `tool-guard` | hook | An experimental kind: its own mark and colour, and no contents tab — `enrich` writes none for a hook |
| `context7` | mcp | `contents.json` descriptor with no `members` → raw JSON render |
| `bean-counter` | skill | Stats entry carrying only a `downloads` blob → unrated, and an unknown key that must survive the build |
| `enterprise-compliance-policy-pack` | rule | Long name, twelve keywords → overflow. Also the **long-description** case: a summary long enough to wrap several lines, beside a **3:1 wide** logo. Together they are what pins the detail header's logo alignment — centring the tile against the text pushed it down the header as the description grew |
| `many-versions` | skill | Fourteen tags → version picker and cascade. Also the one **rated ref with no thread URL**: the count renders as plain text, not a link, and the badge keeps both ends round. Carries the **1:2.5 tall** logo, the other extreme against the square tile |
| `changelog-only` | agent | Changelog but no README → the tab reports its own absence |
| `hex-plan` | skill | An indexed package named in `hex`'s README Contents section |
| `gitlab.com/team/mirror` | rule | Second namespace, nested, GitLab `login` owner, non-`ghcr.io` host |
| `long-address` | rule | A namespace far wider than the card's head, as the case for the address line's leading ellipsis — the card must trim `registry.internal.…/` off the front rather than wrap to a second line |

The `settings` kind has no artifact here, only a dependency entry (below). The
`mod` kind has neither. `test/data/prechange.test.ts` compares the `all.json`
this index compiles to with a golden built before those kinds existed, so a
settings or mod package would fail it. Their marks, colours and Contents panels
are covered by `test/renderer/fixture-floor/` and the renderer tests.

Declared dependencies (`requires` in the sidecars) fill the detail page's
Dependencies tab, listed exactly like a bundle's members: a target indexed here
links to its page, one published elsewhere is plain text that says "not in this
index" on hover. The tab is always in the ribbon; with nothing behind it it is
greyed, its tooltip telling `[]` ("no dependencies") from `null`, a grim too old
to report them ("dependencies unknown").

| Artifact | `requires` state |
|---|---|
| `test-writer` | Two indexed, relative ids → both linked |
| `code-review` | One external (`ghcr.io/other-org/…`, "not in this index") and one indexed `mcp` |
| `sunset-agent` | Indexed through an **absolute** id rather than a relative one |
| `enterprise-compliance-policy-pack` | The long list: every remaining kind (bundle, hook, settings, agent), a registry-wide external ref that has to wrap, and a `@sha256:` pin |
| `rust-style`, `changelog-only` | One indexed dependency each |
| `bean-counter` & most others | `[]` → greyed tab, "no dependencies" |
| `starter-pack`, `tool-guard` | `null` → greyed tab, "dependencies unknown" |

`marketplace.toml` and `marketplace.lock` make this a `both`-mode site: two plugins whose members are packages of this index. `review-kit` is the full state (logo, README, CHANGELOG, author, licence, keywords, both members linked to their package pages); `hex` is the bare one (README only, so no logo, no CHANGELOG tab). `enrich/marketplace/` is what `grim-indexer enrich` leaves behind: `export/` is the tree `grim export marketplace` writes (one marketplace file and plugin tree per client, and the root README), `meta.json` carries `repository`, `clients` and the lock's members. The registry refs are the dev index's own (`ghcr.io/acme/*`), so a real `grim` cannot resolve them and the export is written by hand to the shape a real run produced for `grimoire-rs/e2e-marketplace`.

`npm run dev -- --marketplace-only` drops every package from the scratch copy: `/` becomes the marketplace and the header has no tabs. `npm run dev:smoke:marketplace` asserts it.

`.stats.json` also rates `ghcr.io/acme/gone`, which no `metadata.json`
mentions — the catalog must invent no card for it.

Keywords **overlap on purpose** — `quality`, `docs`, `cli` and `rust` each
span several artifacts. The catalog's keyword rail picks its chips by
splitting power, so a vocabulary of singletons renders a rail that is
technically correct and demonstrates nothing: every candidate ties, and no
click ever visibly rescores the rest. The overlaps are what make the rail
reorder, and `enterprise-compliance-policy-pack`'s twelve keywords are what
keep the `+N more` menu worth opening.

Every rating URL points at a real page in the production shape — GitHub
discussions for the `ghcr.io/acme/*` refs, a GitLab work item for
`gitlab.com/team/mirror` — so clicking a count in the demo demonstrably
leaves the site instead of landing on a fabricated 404. `many-versions`
carries no URL at all, which is the other half of that state.

The logos are deliberately **three different aspect ratios** — `code-review`
and `starter-pack` square, `enterprise-compliance-policy-pack` 3:1 wide,
`many-versions` 1:2.5 tall. The tile that frames them is a fixed square
whatever they are (see `.tile` on the detail page), so a mark that is not
square has to letterbox inside it rather than stretch, crop or resize the
tile. With square logos only, the frame and the mark agree by accident and
nothing shows when they stop agreeing. They are PNGs: `compileIndex` publishes
only PNG, JPEG, WebP or GIF logos, so an SVG here would render as no logo.

`deprecated` is the publisher's **message**, not a date — grim's own detail
pane renders it as `Deprecated: <message>`. Both deprecated artifacts here
carry a real sentence, because a fixture holding a date hides the fact that
the banner has a reason to show.

`views.toml` gives the dev site its view strip: `acme` (every `acme/*` but
`old-helper`, plus `team/*` from its child), two children of it
(`acme-current` is `acme/*` minus the sunset and changelog-only packages,
`acme-partners` is only `team/*`) and `outside`, a parent with no include of
its own that shows what its children `guild` (only `long-address`) and `team`
(only `team/*`) show. `outside` is not the default, so it can be bookmarked, and
it sets `collapsed = true`, so the picker starts its branch closed. The file sets
`default = "acme"`, so the landing page opens on the Acme view: its tab is
selected, the address bar reads `?view=acme`, and the cards are the Acme ones.
The package states outside the Acme view (`long-address`, the deprecated
`old-helper`) show under **All** or their own view —
open `/?view=all`. Delete the `default` line to land on every package, or the
whole file to see the strip an index without views gets: All and the new-view
button.
