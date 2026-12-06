# Changelog

All notable changes to `@grimoire-rs/indexer` are recorded here, in
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. This project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Component overrides sit in the **Unstable** tier of the
[stability table](docs/reference/theme-overlay.md#stability): their file paths
and props may move in a minor release, and this file is where that is
announced. Everything in the Contract tier moves only in a major — so a commit
that moves one says which component and where, old → new, in its subject or
body, because that is all a reader gets here.

## [0.8.2] - 2026-12-06

### Added

- Let a view start collapsed in the picker *(views)*
- A parent view shows its own packages and its descendants' *(views)* **BREAKING**
- **Migration:** views.toml files written for 0.8.1 resolve to different package sets. See docs/ops/upgrade-notes.md.

### Changed

- Drop the sub-view list from a bookmarked tab's menu *(site)*

### Fixed

- Leave a gap between the picker's last row and the next section's rule *(site)*

## [0.8.1] - 2026-12-06

### Added

- Read views.toml and compile the view list *(views)*
- Send view changes to maintainer review *(validate)*
- Publish and retain the view list *(emit)*
- Browse, bookmark, edit and copy index views *(site)*

### Documentation

- Document views.toml and index views *(reference)*

## [0.8.0] - 2026-11-24

### Added

- Admit the experimental mod kind
- Carry mod members like settings *(marketplace)*
- Keep mod dependencies in a record's requires *(emit)*
- Record the harnesses a mod serves *(enrich)*
- Show and filter by the harnesses a mod serves *(renderer)*
- Keep a mod's document and file list as its contents *(enrich)*
- Show a mod's harnesses, files and mod.toml on its package page *(renderer)*

### Documentation

- Describe the mod kind, its harnesses and contents

## [0.7.1] - 2026-11-17

### Fixed

- Rebuild sidecars written before dependencies were recorded *(enrich)*
- Wrap the keyword overflow note inside the rail *(renderer)*
- Highlight plantuml, gitignore and starlark fences *(renderer)*
- Keep header badges and text inside the detail header *(renderer)*

## [0.7.0] - 2026-11-17

### Added

- Carry declared dependencies into the record *(enrich)*
- List dependencies in their own ribbon tab *(renderer)*
- Colour and mark the settings kind *(renderer)*
- Admit the experimental settings kind
- Keep a settings package's document as its contents *(enrich)*
- Carry settings members like hooks *(marketplace)*
- Filter by the settings kind in search and chips *(renderer)*
- Show a settings document on its package page *(renderer)*
- Keep settings dependencies in a record's requires *(emit)*
- Show the version a dependency claims *(renderer)*

### Documentation

- Name the settings kind beside hooks
- Say which grim a package's Dependencies tab needs

### Fixed

- Keep only a contents.json the site build can load *(enrich)*
- Lift the logo tile's letter to WCAG AA in the dark scheme *(renderer)*
- Link no dependency or member through an id grim refuses *(renderer)*
- Read a description companion of the size grim 0.16.0 accepts *(enrich)*
- Sort a prerelease tag below its release *(renderer)*

## [0.6.3] - 2026-10-27

### Added

- Make the package page cap configurable *(config)*

### Documentation

- Theme CSS is linked; document pageCap

### Fixed

- Relink an <img> README logo to the served path *(renderer)*
- Link the theme stylesheet instead of inlining it *(renderer)*

## [0.6.2] - 2026-10-23

### Fixed

- Raise engines.node to the locked Astro floor
- Stop judging build memory and trim small page-budget costs *(renderer)*
- Refuse only active SVG content instead of allowlisting primitives *(logo)*

## [0.6.1] - 2026-10-23

### Added

- Accept SVG logos and theme SVGs that pass a strict allowlist *(logo)*
- Derive site and repoUrl from CI or the git remote *(config)*

## [0.6.0] - 2026-10-23

### Added

- Give every built page a hash-based Content-Security-Policy *(renderer)*
- Bound and strip record fields at emit *(data)*
- Publish c/root.json and add the sync config block *(emit)*
- Restore build state and hand off to an offline build *(enrich)*
- Add sync.legacy: false and seed stats through the root *(config)*
- Retain the previous closure and print a log line *(build)*
- Cache the build-state blob store under an exact state-key *(ci)*
- Inline every home-page card while a theme replaces the catalog *(renderer)*
- Fetch digest files with force-cache, a reload retry and a stall timeout *(site)*
- Probe a deployed site's content types after deploy *(cli)*
- Page every package under browse/ for readers without JavaScript *(site)*
- Write the site search file and name it in the catalog root *(emit)*
- Ship 48 cards and the catalog's counts on the home page *(site)*

### Changed

- Chunk the content store and pin astro *(renderer)*
- Fit every package page under the 24 KiB cap *(site)*

### Documentation

- Add upgrade notes for the hardening release *(ops)*
- Document the sync block, the root and the build-state cache

### Fixed

- Keep the Actions cache to the Pages build job *(ci)*
- Publish a logo only when its bytes are an allowed image *(logos)*
- Render code colours and kind tiles without inline styles *(renderer)*
- Sanitize README, changelog and SKILL.md HTML before it reaches a page *(renderer)*
- Refuse a theme package name that escapes the index root *(renderer)*

## [0.5.12] - 2026-10-22

### Fixed

- Retry staged-tree removal in dev stop(), bump npm deps *(renderer)*

## [0.5.11] - 2026-10-22

### Added

- Carry unchanged packages forward on a digest probe *(enrich)*
- Add an optional /marketplace/ landing page *(renderer)*
- Export the repository's marketplace.toml with grim *(enrich)*
- Render the index's marketplace beside or instead of its packages *(renderer)*
- Require marketplace members to be indexed packages *(validate)*
- Refuse a grim older than the index needs *(enrich)*
- Remember the visitor's harness and platform picks across pages *(renderer)*
- Derive registry.index from the address the index is served at *(renderer)*
- Load a theme from an npm package via the theme config key *(renderer)*

### Changed

- Build the search index from records and share the relevance cutoff *(search)*

### Fixed

- Keep a .git GitHub remote whole instead of shortening it to owner/repo.git *(renderer)*
- Probe the companion digest every run, even for a sidecar without descDigest *(enrich)*
- Order the describe slice by bytes so the rotation is locale-independent *(enrich)*
- Accept only digits for --concurrency *(enrich)*
- Carry a companion-less package forward when its probe still finds none *(enrich)*

## [0.5.10] - 2026-10-07

### Added

- Admit the experimental hook kind

## [0.5.9] - 2026-09-28

### Added

- Give a card's hidden keywords a way back *(renderer)*
- A compact density for the results *(renderer)*

### Fixed

- State the picker trigger's height rather than infer it *(renderer)*
- Make the keyword disclosure earn its place on the card *(renderer)*
- Read the repository key in the sub domain access method *(downloads)*
- Give the arrangement row back its room *(renderer)*

## [0.5.8] - 2026-09-28

### Added

- Give the card's name the full width of its head *(renderer)*

### Fixed

- Never show a keyword chip cut off at the rail's edge *(renderer)*

## [0.5.7] - 2026-09-27

### Added

- Grim's relevance model and a relative cutoff *(search)*
- Rank a search by relevance automatically *(search)*
- Calmer cards and a styled sort menu *(renderer)*
- Drop the watermarks and the card's address line *(renderer)*

### Fixed

- Stop auto-loading rule support directories *(claude)*
- Stop clipping the detail page's keyword chips *(renderer)*
- Stop the card edge flickering between its action buttons *(renderer)*

## [0.5.6] - 2026-09-10

### Added

- Download counts from Artifactory

## [0.5.5] - 2026-09-09

### Added

- Show when the index was last built *(renderer)*

## [0.5.4] - 2026-09-01

### Added

- Publish the forge host in providers.rating_host *(ratings)*
- Carry the picked scope into the add-registry link *(renderer)*

## [0.5.3] - 2026-08-31

### Added

- --bulk, to look at the catalog at corporate size *(dev)*
- Fuzzy search across every field, with a relevance order *(renderer)*
- Give the search field its own clear button *(renderer)*

### Changed

- Ship the island only the fields a card renders *(renderer)*
- Build a viewport of the catalog, not all of it *(renderer)*

### Fixed

- Hold the paint for a stored view and a kw deep link *(renderer)*
- Lift the agent badge to WCAG AA, and ratchet the floors *(renderer)*
- Verify the pack shape under both npm majors the matrix ships *(ci)*
- Restore the list view's subgrid columns *(renderer)*
- Keep the sort ring off a pointer interaction *(renderer)*

## [0.5.2] - 2026-08-31

### Fixed

- Merge the focus ring onto the control's own border *(renderer)*
- Trim a long card address from the front *(renderer)*
- Run the keyword rail's slide as a Web Animation *(renderer)*

## [0.5.1] - 2026-08-30

### Added

- Add a --host flag to dev *(cli)*
- Add CodeBlock, a code block an index's page can use *(renderer)*
- Let the registry command builders take another index *(renderer)*
- Add a clear button to the keyword filters *(renderer)*

### Changed

- Keep off-screen cards out of layout and paint *(renderer)*

### Documentation

- Record the unreleased changes *(changelog)*

### Fixed

- Bracket an IPv6 address in the dev server's URL *(renderer)*
- Make the detail page's logo tile a fixed square *(renderer)*
- Centre the list row's glyphs on the row, not the x-height *(renderer)*
- Open the keyword overflow menu in the top layer *(renderer)*
- Stop keyword chips freezing part-way through the rail's slide *(renderer)*
- Hold the detail logo against the title, and stop framing it *(renderer)*

## [0.5.0] - 2026-08-30

### Added

- Carry the rating thread URL into the catalog *(renderer)*
- Redraw the package card, and keep the view across a visit *(renderer)*
- Give the detail page its right column back *(renderer)*
- Pick keyword chips by splitting power *(renderer)*
- Give the catalog a keyword facet and a list view *(renderer)*
- Ship square, behind one radius knob *(renderer)* **BREAKING**
- **Migration:** every corner is square by default. `--grim-radius-base` is the whole decision — `0px` now, `4px` restores the rounding of `0.4.x` and earlier in one line. The four measurement steps derive from it and hold their ratios; overriding one step directly still beats the derivation, so a consumer wanting square surfaces and rounded controls sets that step and ignores the knob.  Four steps at 4/6/8/10px was a distinction nobody perceived — they were only pickable after their roles were written down, and the package list had already ended up on the wrong one silently. Square reads as the developer tool this is, and `pill` stays off the knob because a chip is a
- Show the package logo in the list view *(renderer)*
- Add nav and notice, behind one URL guard for every link value *(config)* **BREAKING**
- **Migration:** `footerLinks[].href` now accepts a site-root path as well as an absolute URL, and both link keys are validated when the config loads, so a
- Lay an index repo's theme/ over the shipped sources *(renderer)*
- Scaffold theme/README.md and an editor tsconfig that loads *(init)* **BREAKING**
- **Migration:** `init` no longer creates `theme/pages/.gitkeep`. An index scaffolded before this keeps its own copy; nothing removes it.

### Changed

- Name the radius tokens for their role *(renderer)* **BREAKING**
- **Migration:** `--grim-radius-sm`, `-md`, `-lg` and `-xl` are now `--grim-radius-code`, `-inset`, `-control` and `-surface`. `-pill` is unchanged and no value moved. A `customCss` override under an old name is silently ignored, like any unknown custom property; `README.md` carries the migration note.  Every other family in `tokens.css` names the role a value plays rather than its size — that is the rule this sheet states about itself, and the radius scale was the one family breaking it. The cost was not cosmetic: with nothing saying which step a surface should take, the package list ended up on the control step next to cards on the surface step, and the two corners disagreed. That is fixed here too.  The contract comment now publishes what each step is for, and warns against picking by eye — the same radius on a shorter box reads as more curve, so two corners that look different are often the same step.
- Lead the list row with logo, name, then kind *(renderer)*
- Put the kind mark before the name in the list *(renderer)*
- Make the header, footer, command bar and cards replaceable *(renderer)* **BREAKING**
- **Migration:** an `https://` footer link now opens in a new tab. Set

### Documentation

- Write down the local loop -- direnv, task, and the dev index
- Publish a documentation site, and start a changelog

### Fixed

- Hang the kind watermark off the corner by a share of its size *(renderer)*
- Point the dev fixture at the real extension id *(dev)*

## [0.4.4] - 2026-08-29

### Fixed

- Upload the tally -- a dotfile artifact was silently dropped *(ratings)*

## [0.4.3] - 2026-08-28

### Fixed

- Stop locking threads by default -- a locked one cannot be voted on *(ratings)* **BREAKING**

## [0.4.2] - 2026-08-28

### Added

- Publish zero-vote threads so a first vote can be cast *(ratings)* **BREAKING**

## [0.4.1] - 2026-08-28

### Added

- Make the whole theming surface a token contract *(renderer)* **BREAKING**
- **Migration:** every CSS custom property is renamed. The unnamespaced tokens (`--accent`, `--bg`, `--fg`, and the rest) are now `--grim-color-*`, and space, type, radius, border width, motion and elevation become overridable for the first time under `--grim-space-*`, `--grim-text-*`, `--grim-radius-*`, `--grim-border-width`, `--grim-duration-*` and `--grim-shadow-*`. A `theme.css` written against 0.4.0 or earlier stops applying silently rather than erroring.
- Publish a checkpoint, and seed the sidecars from it *(enrich)*

### Fixed

- Stop reading a large page as a transport failure *(ratings)*
- Stop every run dying on PAGE_SIZE at import *(ratings)*

## [0.4.0] - 2026-08-26

### Added

- Publish a stats.json sidecar from the index's own forge (#5) *(ratings)*
- Carry grim's annotation fields, and date every package *(enrich)*
- Show provenance and support, and publish the updated signal *(renderer)*

### Documentation

- Document the second stat, and release 0.4.0

## [0.3.1] - 2026-07-30

### Documentation

- Point at the index template repository

## [0.3.0] - 2026-07-30

### Added

- Own the pipeline in the index repo, and harden the gate *(ci)* **BREAKING**
- **Migration:** the reusable workflows `grimoire-rs/indexer/.github/workflows/index-{pages,validate}.yml` and the GitLab remote include are gone. An index scaffolded on 0.2.x keeps working on its pinned tag; to move, bump the dependency, add a `ci` block to index.config.json, run `npm run ci`, and delete the old thin callers - `ci --check` reports them as stale.

## [0.2.2] - 2026-07-28

### Fixed

- Stop defaulting the keys that name one specific index *(config)*

## [0.2.1] - 2026-07-28

### Fixed

- Stop gitignoring the index's own public/ directory *(init)*

## [0.2.0] - 2026-07-28

### Added

- Write a contents sidecar from the artifact payload *(enrich)*
- Add a header logo, and let an index drop the attribution *(config)*
- Rebuild the hero and the package page *(renderer)*

## [0.1.9] - 2026-07-28

### Added

- Offer the index as a one-click VS Code add-registry link *(renderer)*

## [0.1.8] - 2026-07-28

### Fixed

- Hand the gate every changed path, unfiltered *(validate)*

## [0.1.7] - 2026-07-28

### Added

- Read package READMEs, logos and versions from the registry (#1) *(enrich)*

## [0.1.6] - 2026-07-28

### Fixed

- Give the GitLab gate the git it shells out to *(ci)*

## [0.1.5] - 2026-07-28

### Fixed

- Resolve every internal URL against the site's base path *(renderer)*

## [0.1.4] - 2026-07-28

### Documentation

- Say the gate does not cover a first-party announce *(init)*
- Record what the live end-to-end trial settled

### Fixed

- Point --with-skills announce at the scaffolded repo *(init)*
- Name the status check branch protection can require *(init)*

## [0.1.3] - 2026-07-28

### Fixed

- Ship the reusable workflows the scaffold points at *(ci)*

## [0.1.2] - 2026-07-28

### Fixed

- Declare the repository provenance attests to

## [0.1.1] - 2026-07-28

### Added

- Add the grimoire-index renderer, gate and CLI

### Changed

- Publish as @grimoire-rs/indexer
- Name the binary grim-indexer

### Documentation

- State the real status and warn off the broken 0.1.0

### Fixed

- Declare a bin npm will not silently strip

[0.8.2]: https://github.com/grimoire-rs/indexer/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/grimoire-rs/indexer/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/grimoire-rs/indexer/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/grimoire-rs/indexer/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/grimoire-rs/indexer/compare/v0.6.3...v0.7.0
[0.6.3]: https://github.com/grimoire-rs/indexer/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/grimoire-rs/indexer/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/grimoire-rs/indexer/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/grimoire-rs/indexer/compare/v0.5.12...v0.6.0
[0.5.12]: https://github.com/grimoire-rs/indexer/compare/v0.5.11...v0.5.12
[0.5.11]: https://github.com/grimoire-rs/indexer/compare/v0.5.10...v0.5.11
[0.5.10]: https://github.com/grimoire-rs/indexer/compare/v0.5.9...v0.5.10
[0.5.9]: https://github.com/grimoire-rs/indexer/compare/v0.5.8...v0.5.9
[0.5.8]: https://github.com/grimoire-rs/indexer/compare/v0.5.7...v0.5.8
[0.5.7]: https://github.com/grimoire-rs/indexer/compare/v0.5.6...v0.5.7
[0.5.6]: https://github.com/grimoire-rs/indexer/compare/v0.5.5...v0.5.6
[0.5.5]: https://github.com/grimoire-rs/indexer/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/grimoire-rs/indexer/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/grimoire-rs/indexer/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/grimoire-rs/indexer/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/grimoire-rs/indexer/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/grimoire-rs/indexer/compare/v0.4.4...v0.5.0
[0.4.4]: https://github.com/grimoire-rs/indexer/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/grimoire-rs/indexer/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/grimoire-rs/indexer/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/grimoire-rs/indexer/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/grimoire-rs/indexer/compare/v0.3.3...v0.4.0
[0.3.1]: https://github.com/grimoire-rs/indexer/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/grimoire-rs/indexer/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/grimoire-rs/indexer/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/grimoire-rs/indexer/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/grimoire-rs/indexer/compare/v0.1.9...v0.2.0
[0.1.9]: https://github.com/grimoire-rs/indexer/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/grimoire-rs/indexer/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/grimoire-rs/indexer/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/grimoire-rs/indexer/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/grimoire-rs/indexer/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/grimoire-rs/indexer/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/grimoire-rs/indexer/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/grimoire-rs/indexer/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/grimoire-rs/indexer/tree/v0.1.1

