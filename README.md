# Muon CAD web assembly

This repository assembles the browser build from the [Muon fork of SolidCraft](https://github.com/Muon-3D/solidcraft).
The CAD code, build instructions and asset audit live in that checkout.

To assemble a local Trunk release without contacting a remote service:

```sh
bash assemble.sh site --local ../solidcraft/dist/web
node tests/verify-build.mjs site ../solidcraft
```

Run the check with Node.js 22 or later and the exact checkout that produced the release.
It compares the install icons and mark with the source, verifies the offline file digests
and checks that the Wasm includes the MIT and Apache licences, NOTICE, third-party texts and attribution table.
For a quick check without a build, run `bash tests/assemble-local.sh`.
See [local build notes](docs/local-build.md) for the browser tests and memory settings.
The [editor guide](docs/editor.md) shows the sample and the expected result of a
round trip through the browser API.

Serve the assembled directory on localhost to exercise browser storage and installation.
The assembly checks the Muon CAD product title, manifest and mark before copying the build.
The release path selects a stable release or release candidate from the Muon fork
and verifies its release checksum before assembly. The source fork must first publish
a branded release artifact before the existing workflow can publish Muon CAD.

The historical design migration files in `extra/` document the upstream SolidCraft
origin transition. They are kept in source for reference. Open an exported `.sc`
file in Muon CAD to move a design between origins.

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
