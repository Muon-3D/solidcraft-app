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

Print it again for every release: the editor's policy holds the hashes of its inline scripts. The
block needs the `ngx_brotli` module. **It has not been run under nginx.**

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
