# Hosting Muon CAD

One folder, one origin:

```
/              the shell (web/, built)
/cad/          the editor, only as /cad/?embed=editor
/classic/      room for the old app; the assembly leaves what is there
```

## Open it on this computer

Needs Node 24, a release build of the editor in `../solidcraft/dist/web` and about 0.5 GB of disk.

```sh
npm ci --ignore-scripts && npm --prefix web ci
npm run build:web
rm -rf site && npm run assemble     # compresses the editor; about two and a half minutes
npm run serve                       # http://127.0.0.1:8080/
```

Once assembled, `node serve.mjs site <port>` is all it takes. It listens on 127.0.0.1 only.
Another build or shell: `bash assemble.sh site --local <build> [shell]`.

## What the assembly does

- Refuses a build with upstream marks, a build whose files differ from its `build.json`, and a folder
  that is not empty (apart from `classic/`).
- Adds a first script to the editor's page. Without `?embed=editor` the page leaves for `/`, also when
  the editor's service worker answers from its cache. A shell built for another editor reloads once,
  and if they still differ the editor does not start.
- Restamps the editor's `build.json` and `sw.js`, so a change of the editor or of its page rules
  downloads again. A change of the shell alone does not.
- Lists the shell's files with their hashes in the shell's worker, and writes `.br` and `.gz` copies
  (`BROTLI_QUALITY`, 9 for files over 10 MB).

## Rules

`site-headers.mjs` is the only table. `serve.mjs` applies it and it prints an nginx server block:

```sh
node site-headers.mjs site /srv/muon-cad > muon-cad.nginx.conf
```

The block needs the `ngx_brotli` module. **It has not been run under nginx.**

## Publishing a release: files and policy in one step

The editor's policy holds the hashes of its inline scripts, so a release is new files **and** a new
block. They must change together: a browser that gets new files under the old policy keeps them that
way. Never copy over the folder being served. Give each release its own root and switch both with one
reload:

```sh
release=/srv/muon-cad/releases/$(date +%Y%m%d-%H%M%S)
rsync -a site/ "$release/"                                   # nothing serves it yet
node site-headers.mjs site "$release" > muon-cad.nginx.conf  # names that root and these hashes
# Install the block under another name, then rename it into place.
nginx -t && nginx -s reload
```

nginx's reload is graceful: a request is answered wholly by the old root and policy or wholly by the
new ones. Keep the previous release's folder until the reload has finished.

## When a browser holds a bad or a slow release

- **A page kept under the wrong policy.** The editor's worker checks each file's hash, not the headers
  it came with, and keeps the copy for good. The shell notices that the editor's page did not run its
  first script, checks that the server now serves this editor under a policy that allows it, drops only
  the editor's caches and worker, and loads it once more. Designs are not touched. Offline, or while
  the server is still wrong, nothing is dropped.
- **A slow download.** After 20 s the editor's worker starts the editor it kept. The shell's worker
  then serves the earlier shell that matches it, so work goes on; the new pair is used once the new
  editor is whole. On a connection too slow ever to finish it, the old pair stays.
- **A pair that still does not match** reloads once; then the shell drops the kept editor as above and
  the new one loads from the server with its own progress bar.

The shell can only do this from outside. The worker itself comes from the engine (`cargo xtask
web-offline`), and R2 should make it: store a page or worker script only if the policy that came with
it allows its scripts (or both name the same release); fetch those two with `no-cache`, never
`force-cache`; report download progress to the page; and take a message that drops its copy.

| Address | May connect to | May be framed by |
|---|---|---|
| `/`, assets | itself, the console, the Library | nobody |
| `/embed.html` | the same | the embed hosts |
| `/cad/*` | itself only | itself and the embed hosts |
| `/auth/callback.html` / `logout.html` | as `/` | itself / the console |

Every answer has `nosniff`, `Referrer-Policy: no-referrer` and, on staging, `X-Robots-Tag: noindex`.
There is no COOP or COEP: nothing uses shared memory. Only files named after their contents are kept
for long. A missing file is 404, never the page.

The only deployment in the table is `staging`. The Library's upload (bucket) origin is not yet known
and has to be added to `uploads` before saving to the Library can work. TLS and HSTS are the host's.

## What replaces the Pages workflow

`.github/workflows/deploy.yml` publishes the editor alone to GitHub Pages, which cannot send these
headers. It still runs `assemble.sh site`, which is unchanged, and this work does not touch it.
Publishing Muon CAD means: assemble, copy `site/` to the web host, install the printed block.
Disabling the workflow and switching any address are separate operator steps. The live
`design.muon3d.com` is not changed by anything here.

## Checks

```sh
npm test                 # assembly and every header, against serve.mjs (no build needed)
npm run test:site        # in Chrome, after build:web: policy, offline, redirects, releases, frames
npm run test:build       # an assembled real site against the editor's source checkout
npm run test:editor      # the real editor inside the shell
```
