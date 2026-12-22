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
  the editor's service worker answers from its cache. In a shell built for another editor it does not start.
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

The shell is always asked from the network first, with or without the editor, and only the editor is
large. Nothing reloads the page while a request is waiting in it.

- **A new editor that arrives within 20 s** is what the editor's worker starts, under the new shell.
- **A slow download.** After 20 s the worker starts the editor it kept, which the new shell refuses.
  The shell then puts the new release into the worker's cache itself, showing its progress, and loads
  the frame again. What the person asked for (New design, a picked file) waits for it.
- **A page kept under the wrong policy.** The worker checks each file's hash, not the headers it came
  with, and keeps the copy for good. The shell notices that the editor's page did not run its first
  script and fetches that page again into the same cache.
- **No worker and no cache is removed**, so another tab goes on working. Offline, or while the server
  is still wrong, what is kept stays.
- **A shell older than the server's editor** (only when the server was slow or gone) reloads once, if
  nothing is waiting or unsaved, and otherwise says so.

So between a release and the moment its editor has arrived, a browser that goes offline has the new
shell and the old editor, and the editor does not start until it is online again.

The shell can only do this from outside. The worker itself comes from the engine (`cargo xtask
web-offline`), and R2 should make it: store a page or worker script only if the policy that came with
it allows its scripts (or both name the same release); fetch those two with `no-cache`, never
`force-cache`; report download progress to the page; and take a message that fetches its copy again.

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
