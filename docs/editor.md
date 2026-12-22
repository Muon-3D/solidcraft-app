# Checking the Muon CAD editor

Use the [local build instructions](local-build.md). These reference views show
the first branded browser release, before applying the Muon theme. They use
the bundled sample and a box made in the editor. No account or printer is
needed.

These pictures are of the editor on its own, before it was framed by the web shell. The site now
serves the editor only inside the shell at `/`, so its own start screen and `?sample` are not reachable.

![Start screen with design templates](screenshots/before/home.png)

## Inspect a parametric part

On the bundled sample plate, expand
**Sketches** in the browser to find the base, holes, boss and bore. The
history strip runs along the bottom. The [narrow version](screenshots/before/compact.png)
shows which tools fit at 840 × 650.

![Plate with a bored boss and two mounting holes](screenshots/before/sample.png)

## Check a save and reopen

Open [the site](http://127.0.0.1:8080/) after `npm run serve`. Run `npm run test:editor` to drive it with the same browser API a host
uses. The test creates a 30 × 20 × 10 mm box, undoes and redoes that
operation, exports the document and opens it again. Its volume should be
6,000 mm³. The test measures the solid after reopening.

![Reopened rectangular solid in the embedded editor](screenshots/before/embedded.png)
