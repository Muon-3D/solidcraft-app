# Design web assembly

This repository assembles the browser build from the [Muon fork of SolidCraft](https://github.com/Muon-3D/solidcraft).
The CAD code, build instructions and asset audit live in that checkout.

The site is the web shell at `/` and the editor at `/cad/`. To assemble a local Trunk release
and open it on this computer, without contacting a remote service:

```sh
npm ci --ignore-scripts && npm --prefix web ci && npm run build:web
npm run assemble       # ../solidcraft/dist/web into site/
npm run serve          # http://127.0.0.1:8080/
node tests/verify-build.mjs site ../solidcraft
```

[Hosting](docs/hosting.md) has the header rules, the nginx example and what replaces the Pages
workflow. Run the check with Node.js 22 or later and the exact checkout that produced the release.
It compares the install icons and mark with the source, verifies the offline file digests
and checks that the Wasm includes the MIT and Apache licences, NOTICE, third-party texts and attribution table.
For a quick check without a build, run `npm test`.
See [local build notes](docs/local-build.md) for the browser tests and memory settings.
The [editor guide](docs/editor.md) shows the sample and the expected result of a
round trip through the browser API.

The product is called Design. The editor build still calls itself Muon CAD: the assembly checks
that title, manifest and mark (so an unbranded build is refused), then renames the words a person
reads in them (`brand.mjs`). Text inside the Wasm module keeps the old name until the engine is rebuilt.
The release path selects a stable release or release candidate from the Muon fork
and verifies its release checksum before assembly. The source fork must first publish
a branded release artifact before the existing workflow can publish Design.

The historical design migration files in `extra/` document the upstream SolidCraft
origin transition. They are kept in source for reference. Open an exported `.sc`
file in Design to move a design between origins.

## Credit and licences

Design is built on [SolidCraft](https://github.com/tangency-labs/solidcraft), an open-source CAD
by the SolidCraft contributors. Muon3D's version is modified, and is not made or endorsed by them.
`web/public/licences/` holds copies of the editor's licence texts, shipped with the site and linked
from About Design; `tests/verify-build.mjs` fails if they differ from the editor's source. SolidCraft's
name is used only to credit it, and its logo, icon and wordmark are not used (its `LICENSE-BRAND`).

The editor's two colour themes are `web/src/editor/themes/`; the page sends them to the editor.
A theme chosen in the editor’s own preferences is kept until the page’s Theme switch is pressed, and
for as long as the page is open: the embedded editor keeps no preferences of its own.

## The web shell

`web/` holds the page around the editor: the top bar, the home screen and the
port that drives the editor in its frame. In development it frames a stand-in
editor, so it needs no Wasm build.

```sh
npm ci --ignore-scripts            # playwright-core, for the browser checks
npm --prefix web ci
npm run dev                        # loopback only
npm run test:web                   # types and unit tests
npm run test:web:browser           # flows in Chrome; add `-- <folder>` for screenshots
npm run build:web && npm run budget
```

`CAD_BUILD=../solidcraft/dist/web npm run dev` serves a local editor build at
`/cad/` in place of the stand-in. Designs are kept in this browser (IndexedDB), on this device only.
`npm --prefix web run sync-tokens` refreshes the design system's tokens and fonts
and records the commit they came from.
