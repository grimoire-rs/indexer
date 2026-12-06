# Views

`views.toml` declares named, nested filters over the packages an index lists.
The site shows them as tabs and a picker. A copy of a view is an ordinary
`grim` registry entry.

The design record is in the
[grim index views pull request](https://github.com/grimoire-rs/grimoire/pull/454).

## Where the file lives

`views.toml` sits at the repository root and is optional. Without it the build
writes no view list, `c/root.json` carries `"views": null`, and the site has
only the **All** tab and the picker. A reader can still make a local
view, which stays in that browser.

Index icons live under `views/icons/`. Both `views.toml` and every file under
`views/icons/` are view paths: `grim-indexer validate` never
[auto-merges](#gate) a change to them.

```toml
schema = 1
default = "fraud"                       # optional, an existing view id

[icons]                                 # optional, index-supplied icons
x-acme = "views/icons/acme.png"

[[views]]
id = "acme"
name = "Acme"
icon = "building"
include = ["acme/*"]
exclude = ["**/legacy-*"]

[[views]]
id = "payments"
parent = "acme"
name = "Payments"
icon = "x-acme"
include = ["acme/payments/*"]

[[views]]
id = "cards"
parent = "payments"
name = "Cards"
include = ["acme/payments/cards/*"]

[[views]]
id = "fraud"
parent = "cards"
name = "Fraud"
description = "Fraud detection team"
include = ["acme/payments/cards/fraud/**"]
```

## Top-level keys

| Key | Type | Default | Rule |
|---|---|---|---|
| `schema` | integer | none, required | Exactly `1` |
| `default` | string | none | The `id` of an existing view. The site opens on it |
| `icons` | table of string | `{}` | At most 64 entries. See [Icons](#icons) |
| `views` | array of tables | `[]` | At most 1,024 entries. File order is sibling display order |

A view is not access control: every package stays in the published search file and on the All tab; keep a private package out of the index.

A key not listed here, at the top level or in a view, is a
[warning](#warnings). The file is UTF-8 and at most 1 MiB.

## Keys of a view

| Key | Type | Default | Rule |
|---|---|---|---|
| `id` | string | none, required | `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`. Unique. Not `all`. Not `registry.alias` of `index.config.json` |
| `parent` | string | none, a root view | The `id` of an existing view, not itself. No cycle. Depth at most 5 |
| `name` | string | none, required | 1 to 64 code points. Unique among views with the same parent, exact match |
| `description` | string | none | At most 280 code points. An empty string is allowed and shows nothing |
| `icon` | string | none, the site shows `folder` | `^[a-z0-9-]{1,32}$`. A [built-in name](#icons) or a key of `[icons]` |
| `collapsed` | boolean | `false` | `true` starts this view's branch closed in the view picker. A search opens it. No effect on a view without children |
| `include` | array of string | `[]` | At most 16 [patterns](#patterns) |
| `exclude` | array of string | `[]` | At most 16 [patterns](#patterns) |

`name` and `description` hold no code point of general category Cc, Cf, Co, Cn,
Cs, Zl or Zp. Cs is the lone surrogate, which TOML cannot write and a saved
name could not export. Lengths count code points.

### Identity

Change `name`, never `id`; never reuse a retired id.

Shared links, saved tabs and copied entries hold the id. A root view has depth
1. A parent may follow its child in the file.

## Limits

| Limit | Value |
|---|---|
| Views in one file | 1,024 |
| Depth of a view | 5 |
| Patterns in one own `include` or `exclude` list | 16 |
| Patterns in one effective `include` (its own and every view's below it), a URL list or a saved list | 80, enforced by the build |
| `name` | 64 code points |
| `description` | 280 code points |
| `views.toml` | 1 MiB |
| Compiled view list, inflated | 8 MiB |
| Icons in `[icons]` | 64 |
| One icon file | 32 KiB, PNG or WebP |

## Patterns {#patterns}

A view pattern is a browse-filter glob, the same rule as `include` and
`exclude` in a `grim` `[[registries]]` entry. It matches the repository path
of a package, such as `acme/payments/ledger`, or the path with its registry
host in front.

- 1 to 200 characters, each one of `A-Z a-z 0-9 . _ - / : * ? [ ] { } ,`.
- The first character is not `-`.
- Braces nest at most 4 deep.
- A `[ ]` class is not empty and holds no `/`.
- `**` is never inside `{ }`.
- `**` is a whole segment: `**`, `**/x`, `x/**` or `x/**/y`.
- `**` never follows another `**` segment, as in `**/**`.
- A bare `**/`, with nothing after the slash, is refused.
- A `-` in a `[ ]` class is a literal only first or last. Otherwise it joins a
  range, and the range's ends are not `-` or `/` and run low to high, so
  `[a-c-e]` and `[c-a]` are refused.
- Brackets and braces balance.
- A pattern with no wildcard matches itself and everything below it.

The view grammar is narrower than grim's: `grim` accepts `**/**`, a bare
`**/` and `[a-c-e]`, and the site refuses them rather than match them
differently. A copied view never holds one.

A package is shown when `include` is empty or one `include` pattern matches,
and no `exclude` pattern matches.

### Depth idioms

| Pattern | Matches |
|---|---|
| `p/*` | The direct children of `p` |
| `p/**` | Everything below `p`, not `p` itself |
| `p` | `p` itself and everything below it |

## Effective rules {#effective}

A view's effective `include` is its own list followed by the own list of every
view below it, depth first with children in file order. A parent shows what
its descendants show; a child never inherits an include. The effective
`exclude` is the own lists of its ancestors, root first, then its own. An exact
duplicate is removed in both, and the first kept.

For the example file above:

| View | `effective.include` | `effective.exclude` |
|---|---|---|
| `acme` | `acme/*`, `acme/payments/*`, `acme/payments/cards/*`, `acme/payments/cards/fraud/**` | `**/legacy-*` |
| `payments` | `acme/payments/*`, `acme/payments/cards/*`, `acme/payments/cards/fraud/**` | `**/legacy-*` |
| `cards` | `acme/payments/cards/*`, `acme/payments/cards/fraud/**` | `**/legacy-*` |
| `fraud` | `acme/payments/cards/fraud/**` | `**/legacy-*` |

With registry `ghcr.io`:

- `acme/lint` shows in `acme` only.
- `acme/payments/ledger` shows in `acme` and `payments`.
- `acme/payments/cards/fraud/scorer` shows in all four views.
- `acme/payments/loans/x` and `acme/legacy-tool` show in none.

### Excludes across views

An exclude flows down the tree; an include flows up.

- An ancestor's `exclude` hides packages in that view and in everything below
  it. The build warns when this leaves a descendant's own `include` admitting
  nothing.
- A child's `exclude` hides packages in that child and below, not in its
  parent. A package a child excludes can still show in the parent, when the
  parent or another view below it includes it.

An empty effective `include` shows the whole index. A parent with no `include`
of its own, whose descendants have some, is a grouping view: it shows the
union of theirs. A subtree with no `include` at all adds nothing to its
parent, and that view itself shows the whole index. The build warns when such
a view sits under a parent that does not.

## Icons {#icons}

A view's `icon` is a built-in name or an index icon.

Built-in names: `building`, `briefcase`, `users`, `user`, `layers`, `folder`,
`box`, `package`, `shield`, `lock`, `flask`, `rocket`, `wrench`, `code`,
`terminal`, `book`, `chart`, `database`, `cloud`, `globe`, `star`, `bolt`,
`heart`, `tag`. The set only grows. An unknown name is a warning, and the site
shows `folder`.

An index icon is a key of `[icons]`:

| Part | Rule |
|---|---|
| Key | `^x-[a-z0-9-]{1,30}$` |
| Value | `views/icons/<file>.png` or `views/icons/<file>.webp`, `<file>` matching `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` |
| Path | No `..`, no backslash, no symbolic link anywhere on it, resolving inside `views/icons/` |
| File | Exists, at most 32 KiB, bytes match the extension (PNG or WebP) |

A view using an `x-` name that `[icons]` does not declare is an error.

## Build errors and warnings

A build with any error exits 65 and prints every error. Each line reads
`views.toml: <subject>: <problem>`. The subject is `view "<id>"`, `view #<n>`
when the id is missing or invalid (counting from 1), `file`, or
`icons."<key>"`.

Text the file supplies and the line echoes is cut at 40 code points and ends
in `…` when cut: an invalid id, a missing `parent` or `default`, a pattern, an
icon key, and the key of an unknown-key warning.

### Errors {#errors}

| Problem |
|---|
| `file is larger than 1 MiB` |
| `file is not a regular file`, `file is a symbolic link`, `file is unreadable` |
| `file is not valid UTF-8` |
| `invalid TOML: line <n>, column <n>` |
| `schema must be 1` |
| `default must be string` |
| `default "<id>" does not exist` (subject `file`) |
| `views must be array of tables` |
| `more than 1024 views` |
| `icons must be table`, `icons has more than 64 entries` |
| `id is required`, `id must be string` |
| `id "<id>" is not a valid view id` |
| `id "all" is reserved` |
| `id "<id>" is used twice` |
| `id "<id>" is this index's registry alias in index.config.json; the copied command could not add both` |
| `name is required`, `name must be string` |
| `name is empty`, `name is longer than 64 characters` |
| `name holds a control, format, private-use or unassigned character`; a lone surrogate gets the same text |
| `name "<name>" is used twice under the same parent` |
| `description must be string`, `description is longer than 280 characters` |
| `description holds a control, format, private-use or unassigned character` |
| `parent must be string` |
| `parent "<id>" does not exist` |
| `parent "<id>" is its own parent` |
| `parent chain loops: a → b → a`. One error per loop |
| `parent chain is deeper than 5 levels` |
| `include must be array of strings`, `exclude must be array of strings` |
| `include has more than 16 patterns`, `exclude has more than 16 patterns` |
| `include pattern "<p>": <cause>`, and the same for `exclude`. The cause is one of `empty pattern`, `longer than 200 characters`, `character not allowed`, `starts with -`, `braces nested deeper than 4`, `does not compile` |
| `collapsed must be boolean` |
| `icon must be string` |
| `icon must be 1 to 32 characters of a-z, 0-9 and -` |
| `icon "<x-name>" is not declared in [icons]` |
| `name must be x- followed by 1 to 30 characters of a-z, 0-9 and -` (subject `icons."<key>"`) |
| `must be string`, `path must not hold a backslash`, `path must not hold ..`, `path must be views/icons/<file>.png or views/icons/<file>.webp`, `file does not exist`, `path holds a symbolic link`, `path resolves outside views/icons/`, `file is larger than 32 KiB`, `file content is not a png` or `webp` (subject `icons."<key>"`) |
| `effective include has more than 80 patterns (its own and every view's below it)` |
| `the compiled view list is <n> bytes, over the 8 MiB readers accept; shorten the lists of views with many descendants` |

The last error also appears at publish time as
`views.toml: file: the published view list is <n> bytes, over its 8388608 byte cap`.

### Warnings {#warnings}

A warning prints as a `warn:` line. It never fails the build and is never a
gate reason.

| Text |
|---|
| `views.toml sets <key>, which nothing reads` (top level) |
| `views.toml sets views[<n>].<key>, which nothing reads` |
| `view "<id>": icon "<name>" is unknown here; showing folder` |
| `view "<id>" matches no package` |
| `view "<id>": its own include patterns admit no package once inherited excludes apply` |
| `view "<id>" has no include, nor does any view below it, so it shows the whole index, more than its parent "<parent>"` |

The `its own include patterns admit no package` warning fires only when an
inherited `exclude` erased rows the view's own `include` reaches: some package
matches the own patterns, and none of those is in the view. A view with no
package of its own yet draws no such warning. `matches no package` fires when
the whole effective filter admits nothing.

## The gate {#gate}

`grim-indexer validate` never auto-merges a change to `views.toml` or to a
file under `views/icons/`. Each changed view path adds the reason
`<path>: view changes need maintainer review`.

The gate reads `views.toml` as the change leaves it. Each [error](#errors)
adds one reason, `views.toml: <subject>: <problem>`. Warnings add none. The
index alias comes from the trusted base branch, never from the change.

An id in the base branch's `views.toml` that the change no longer holds adds
`view "<id>" removed or renamed: shared links, tabs and copies that name it
break`. A view moved to another `parent` keeps its id and adds no reason.

## The published list {#published-list}

With a `views.toml`, the build writes `c/v/sha256/<d>.json.gz` and names it in
`c/root.json` as `views`, `{"sha256", "size"}` over the inflated bytes.
`<d>` is that SHA-256. The file is one deterministic gzip member, as for the
[`c/q/` search file](output-layout.md#the-cq-search-file). Each icon is copied
to `c/v/sha256/<d>.png` or `.webp`. `index.html` names the same digest, size
and default for the site.

Its presence is not promised: an index may publish none, and no `grim`
release reads it yet.

The list the build publishes for the example file above:

```json
{
  "schema": 1,
  "default": "fraud",
  "icons": {
    "x-acme": {
      "path": "c/v/sha256/f4c04c2bed6dbefc23ec6a3955af3badd9d309dc13fbb9acb446513eec3b2add.png",
      "type": "image/png"
    }
  },
  "views": [
    {
      "id": "acme",
      "parent": null,
      "name": "Acme",
      "description": null,
      "icon": "building",
      "collapsed": false,
      "include": [
        "acme/*"
      ],
      "exclude": [
        "**/legacy-*"
      ],
      "depth": 1,
      "effective": {
        "include": [
          "acme/*",
          "acme/payments/*",
          "acme/payments/cards/*",
          "acme/payments/cards/fraud/**"
        ],
        "exclude": [
          "**/legacy-*"
        ]
      },
      "count": 4
    },
    {
      "id": "payments",
      "parent": "acme",
      "name": "Payments",
      "description": null,
      "icon": "x-acme",
      "collapsed": false,
      "include": [
        "acme/payments/*"
      ],
      "exclude": [],
      "depth": 2,
      "effective": {
        "include": [
          "acme/payments/*",
          "acme/payments/cards/*",
          "acme/payments/cards/fraud/**"
        ],
        "exclude": [
          "**/legacy-*"
        ]
      },
      "count": 3
    },
    {
      "id": "cards",
      "parent": "payments",
      "name": "Cards",
      "description": null,
      "icon": null,
      "collapsed": false,
      "include": [
        "acme/payments/cards/*"
      ],
      "exclude": [],
      "depth": 3,
      "effective": {
        "include": [
          "acme/payments/cards/*",
          "acme/payments/cards/fraud/**"
        ],
        "exclude": [
          "**/legacy-*"
        ]
      },
      "count": 2
    },
    {
      "id": "fraud",
      "parent": "cards",
      "name": "Fraud",
      "description": "Fraud detection team",
      "icon": null,
      "collapsed": false,
      "include": [
        "acme/payments/cards/fraud/**"
      ],
      "exclude": [],
      "depth": 4,
      "effective": {
        "include": [
          "acme/payments/cards/fraud/**"
        ],
        "exclude": [
          "**/legacy-*"
        ]
      },
      "count": 2
    }
  ]
}
```

The build writes the same content without whitespace. Every key is always present, and `null` stands for an absent value. Views
follow file order. `count` is the number of packages the effective filter
admits at build, deprecated ones included. It is informational and may be
`null`. Fields are only added, never renamed, removed or retyped.

### Reader rules

1. Read `schema` `1` only. Any other value means the index publishes no views.
2. Ignore unknown keys at every level.
3. Skip a view whose known fields have the wrong type, and every view below it.
4. An icon entry is used only when `path` matches
   `^c/v/sha256/[0-9a-f]{64}\.(png|webp)$`, `type` is `image/png` or
   `image/webp` and agrees with the extension, and the fetched bytes hash to
   the digest in the name. Otherwise show a generic icon.
5. Verify the SHA-256 and size of the inflated bytes. Refuse more than 8 MiB.
6. Use `effective` for display and export. Never recompute inheritance from
   `include` and `exclude`.

`views: null`, or no `views` member, means the index publishes no views. That
is not an error.

## On the site

A tab strip sits above the search row, with one underline that slides to the
selected tab. **All** comes first and shows
every package. Next comes the index's default view, when it sets one, then up
to 12 bookmarked views. The selected bookmarked view shows a
three-dot button, and clicking the tab again opens the same menu; with the keyboard, the button also shows on the bookmark that has focus. The
menu lists what you can do with that view: remove the bookmark, then edit it (a
saved view) or make a new view from it (a published one), then the same ways to
add or share it that the editor's footer offers: the global and project
commands, open in VS Code, a share link, and for a saved view the index entry
and the AI prompt. To reach the views below a view, use the picker; each can be
bookmarked on its own. Drag a
bookmarked tab sideways (the pointer turns into a hand over it), or press Alt+Left or Alt+Right on it, to reorder the
bookmarks, which sit after a thin separator; the order is kept in this browser, and **All**, the default
view and the combo tab stay where they are. At the right
end, one combo tab holds the last view picked that has no tab, the view being
edited (`editing <name>`) or a view from a shared link; with none it reads
**Pick a view**. Its arrow opens the picker, and so does its name once that
view is the selected one.

The picker is always there, also when the index publishes no view. It holds a
name search, the published views as a tree, open except under a view with `collapsed = true` (**All** first, the
default view marked), the reader's saved views, a view from a shared link when one is
open, and **New view**. Each row shows a bookmark star, edit (saved views
only), **New view from this one**, a link to copy, and how many packages the
view shows.

With `default` set, the site opens on that view. The first paint is already
final: the page is built with that view's cards, and its tab is drawn selected
before the view list is fetched. A link that names a different view, or carries
its own rules, hides the strip, the card list and the count until the site has the
packages to show, so the page never paints one list and then swaps it. Without
JavaScript nothing is hidden by this: the page shows the browse link, as it
always has. Under the filters, the count
reads `<n> of <N> packages` when a view narrows the list. After the update
time, **default view of this index** appears on the default view, and **show
all packages** appears on any narrowed view. A search with no hit inside a view
offers `<N> matches in All`. When the view list cannot be fetched or verified,
the site shows `views are unavailable` and keeps working on All. When the
browser refuses a write, the site shows `saved views are not stored in this
browser`.

Each package card shows its namespace. The header's "add registry" bar always
shows the index's own entry, whatever view is selected. A view's command and
VS Code link come from its tab menu or the editor's footer: they carry that
view's effective `include` and `exclude`, under the view's id as the alias (a
saved or shared view gets a slug of its name).

| URL parameter | Value | Notes |
|---|---|---|
| `view` | A published view id, or `all` | `all` is reserved and always means the whole index. The first occurrence is used. The site writes it for every published view, the default view included, and `view=all` for All when the index has a default. An unknown id is dropped with the notice `view "<id>" does not exist in this index`, or `unknown view` for a value that is not an id |
| `include` | A pattern, repeatable, at most 80 | One empty `include` and no other rule key is an ad-hoc view with empty lists |
| `exclude` | A pattern, repeatable, at most 80 | Any invalid pattern rejects `include`, `exclude`, `name` and `icon` of the link |
| `name` | 1 to 64 code points | Invalid input is dropped and the view is unnamed |
| `icon` | A built-in name, or an `x-` name the list declares | Invalid input is dropped |

A link whose rules are rejected shows the All view, or the default view when
one is set, with the notice `this link's view was not applied: include #<n>:
<problem>` (or `exclude #<n>`, or `<key>: more than 80 patterns`). It ignores a
`view=` the same link names. A link that names a view and no rules opens that
view.

The address bar always names the selected view. Once the site has resolved the
view on load, it rewrites the address in place, without a new history entry:
`/` on an index whose default is `acme` becomes `/?view=acme`. Other
parameters and the hash stay where they are. A link without `view` still opens
the default view, so old links keep working.

Saved views and tabs live in the browser's `localStorage`, under keys with the
prefix `grim.views.v1:<base>:`: `saved` (at most 50 entries), `tabs` (at most
12), `last` and `pins` (the view picked inside each bookmarked view). Each write
to `saved`, `tabs` or `pins` re-reads the key first, so a second tab's change
survives.

The editor opens as a panel left of the package list, above it on a narrow
screen. Its first row holds the view name (typed as lower case words joined by
`-`) and the buttons to save in this browser, delete a saved view and close
without saving; save stays off while the name is empty. Below it come a row of
quick icon choices ending in an ellipsis button that opens the full set (with a search field once there are more than 40 icons) and closes on a click outside it, a
folder filter and the folder tree. One press on a folder row cycles its mark:
not set, include, exclude. A box shows the mark, a dash means only some of the
packages below show, a struck name means an exclude rule removes it, and the
count reads `shown/total`. A mark is where a rule is removed. A pattern no mark can
write, such as one from a link or a published view (`**/old-*`), is a pill under
the tree with a cross that removes it. The footer holds two icon buttons, for the global and the project
scope, that copy the `grim config registry add` command for that scope,
with a note or a failure of the last action beside them and an ellipsis menu at the right end. A
successful copy shows in the page's toast, as every other copy does. Opening and closing the
editor is animated where the browser has view transitions: the panel slides and the cards
glide to their new places. The
menu lists all six forms of the view: those two commands, a VS Code link, a
share link, an index entry for `views.toml` and an AI prompt. A copied view is an ordinary `[[registries]]`
entry with the view's effective `include` and `exclude`. It needs `grim` 0.13.0
or later and never follows later edits to the view. A command longer than
`cmd.exe` takes is copied as the config snippet instead, and the footer says so.
A view is not access control: every package stays in the published search file
and on the All tab; keep a private package out of the index.
