// Puts the shell and an editor build into one site: the shell at `/`, the editor at `/cad/`.
// Called by `assemble.sh SITE --local BUILD`, which has already checked the build's product marks.
//   node assemble-site.mjs <site> <editor build> [shell build]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  constants, cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { brandEditor } from './brand.mjs'
import { COMPRESSED, EDITOR_QUERY, SITES, headersFor } from './site-headers.mjs'

const ICONS = ['muon-cad-32.png', 'muon-cad-256.png', 'muon-cad-512.png']
const MARKER = '/* @build */'
/** Above this, a lower brotli quality: the kernel is hundreds of megabytes. */
const LARGE = 10e6

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const id = (value) => sha256(JSON.stringify(value)).slice(0, 16)
const entry = (root, file) => {
  const bytes = readFileSync(join(root, file))
  return { file, sha256: sha256(bytes), size: bytes.length }
}
const filesUnder = (root) => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((found) => found.isFile())
  .map((found) => join(found.parentPath, found.name).slice(root.length + 1).replaceAll('\\', '/'))
  .sort()
/** Puts `tag` first in the head, after the character set so that stays within the first bytes. */
function addToHead(html, tag) {
  const at = /<meta charset=[^>]*>/i.exec(html) ?? /<head[^>]*>/i.exec(html)
  assert.ok(at, 'No <head> to add to')
  const end = at.index + at[0].length
  return html.slice(0, end) + '\n  ' + tag + html.slice(end)
}

/**
 * The first script of the editor's page. It runs from the server and from the editor's own cache.
 * - It names itself in `muonEditor`; a shell that finds no name there knows the page's scripts were
 *   refused, and fetches the editor again (web/src/editor/repair.ts).
 * - Without `?embed=editor` the editor is the full upstream app, so the page leaves for the shell.
 * - A shell built for another editor reloads once; if that does not bring them together, the editor
 *   does not start, and tells the shell.
 */
export const guard = (editor) => `<script>
(function () {
  var editor = ${JSON.stringify(editor)}, key = 'muon-cad:reload', wanted = null;
  window.muonEditor = editor;
  if (!/\\?${EDITOR_QUERY.slice(1)}/.test(location.search)) { window.stop(); location.replace('/'); return; }
  try { if (parent !== window) wanted = parent.document.querySelector('meta[name="muon-editor"]').content; } catch (e) {}
  if (!wanted) return;
  if (wanted === editor) { try { sessionStorage.removeItem(key); } catch (e) {} return; }
  window.stop();
  try {
    var pair = wanted + ' ' + editor;
    if (sessionStorage.getItem(key) !== pair) { sessionStorage.setItem(key, pair); parent.location.reload(); return; }
  } catch (e) {}
  document.documentElement.innerHTML = '<head><title>Design</title></head><body><div id="solidcraft_loading">'
    + 'Design failed to start: the page and the editor are from different releases. Reload the page to try again.</div></body>';
  parent.dispatchEvent(new parent.Event('muon-editor-stuck'));
})();
</script>`

/** Stamps the editor build in `cad` and returns the id the shell must ask for. */
function stampEditor(cad) {
  const build = JSON.parse(readFileSync(join(cad, 'build.json'), 'utf8'))
  assert.ok(typeof build.version === 'string' && build.version !== 'dev' && Array.isArray(build.files), 'Not a release build of the editor')
  for (const { file, sha256: listed } of build.files) {
    assert.equal(entry(cad, file).sha256, listed, `${file} is not the file build.json lists`)
  }
  build.files = brandEditor(cad, build.files)
  // Changes with the editor, the page rules or the guard, so a kept copy never outlives any of them.
  const editor = id([build.version, build.files, headersFor('/cad/', { site: SITES.staging }), guard('')])
  const page = join(cad, 'index.html')
  writeFileSync(page, addToHead(readFileSync(page, 'utf8'), guard(editor)))
  // The worker's own page rules come with its own response, which a browser may also have kept.
  const worker = join(cad, 'compute-worker.js')
  if (existsSync(worker)) writeFileSync(worker, readFileSync(worker, 'utf8') + `\n// muon-editor ${editor}\n`)

  build.files = build.files.map((listed) =>
    listed.file === 'index.html' || listed.file === 'compute-worker.js' ? entry(cad, listed.file) : listed)
  build.version = `${build.version}-muon-${editor}`
  const script = join(cad, 'sw.js')
  const lines = readFileSync(script, 'utf8').split('\n')
  const line = lines.findIndex((text) => text.startsWith(MARKER))
  assert.ok(line >= 0, `The editor's sw.js has no ${MARKER} line`)
  lines[line] = `${MARKER} const VERSION = ${JSON.stringify(build.version)}, FILES = ${JSON.stringify(build.files)};`
  writeFileSync(script, lines.join('\n'))
  writeFileSync(join(cad, 'build.json'), JSON.stringify(build))
  return editor
}

/** Names the editor in the shell's page and lists the shell's files in its service worker. */
function stampShell(site, shellFiles, editor) {
  const page = join(site, 'index.html')
  writeFileSync(page, addToHead(readFileSync(page, 'utf8'), `<meta name="muon-editor" content="${editor}">`))
  // What the editor's download really is, for the loading screen.
  const packed = filesUnder(join(site, 'cad')).find((file) => file.endsWith('_bg.wasm.br'))
  if (packed) {
    const megabytes = Math.ceil(statSync(join(site, 'cad', packed)).size / 1e6)
    writeFileSync(page, addToHead(readFileSync(page, 'utf8'), `<meta name="muon-editor-mb" content="${megabytes}">`))
  }
  const files = shellFiles.filter((file) => file !== 'sw.js' && !file.endsWith('.txt')).map((file) => entry(site, file))
  const release = id([files, headersFor('/', { site: SITES.staging })])
  const script = join(site, 'sw.js')
  const source = readFileSync(script, 'utf8')
  const stamped = source.replace(/^\/\* @build \*\/.*$/m, () =>
    `${MARKER} const RELEASE = ${JSON.stringify(release)}, FILES = ${JSON.stringify(files)};`)
  assert.notEqual(stamped, source, `The shell's sw.js has no ${MARKER} line`)
  writeFileSync(script, stamped)
  return release
}

async function compress(root, wanted = () => true) {
  for (const file of filesUnder(root).filter(wanted)) {
    const path = join(root, file)
    const { size } = statSync(path)
    if (!COMPRESSED.includes(extname(file)) || size < 1024) continue
    const quality = size > LARGE ? Number(process.env.BROTLI_QUALITY ?? 9) : 11
    for (const [suffix, stream] of [
      ['.br', zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size, [zlib.constants.BROTLI_PARAM_LGWIN]: 22 + (size > LARGE ? 2 : 0) } })],
      ['.gz', zlib.createGzip({ level: 9 })],
    ]) {
      await pipeline(createReadStream(path), stream, createWriteStream(path + suffix))
      if (statSync(path + suffix).size >= size) rmSync(path + suffix)
    }
  }
}

export async function assemble(site, build, shell) {
  assert.ok(existsSync(join(shell, 'index.html')), `No shell build in ${shell}: run "npm run build:web" first`)
  // Only the old app may already be there: files of an earlier release must not stay public.
  const found = existsSync(site) ? readdirSync(site).filter((name) => name !== 'classic') : []
  assert.equal(found.length, 0, `${site} is not empty. Assemble into a clean directory.`)
  for (const file of ['build.json', 'index.html', 'sw.js', ...ICONS.map((icon) => 'icons/' + icon)]) {
    assert.ok(existsSync(join(build, file)), `The editor build has no ${file}`)
  }
  for (const name of ['cad', 'icons', 'classic']) assert.ok(!existsSync(join(shell, name)), `The shell build has its own ${name}/`)

  // Put together beside the site, so a failure leaves nothing half made.
  mkdirSync(dirname(resolve(site)), { recursive: true })
  const staging = mkdtempSync(join(dirname(resolve(site)), '.assembling-'))
  try {
    cpSync(shell, staging, { recursive: true })
    mkdirSync(join(staging, 'icons'))
    for (const icon of ICONS) cpSync(join(build, 'icons', icon), join(staging, 'icons', icon))
    const shellFiles = filesUnder(staging)
    // A clone where the file system can: the editor is hundreds of megabytes.
    cpSync(build, join(staging, 'cad'), { recursive: true, mode: constants.COPYFILE_FICLONE })
    const editor = stampEditor(join(staging, 'cad'))
    await compress(join(staging, 'cad'))
    const release = stampShell(staging, shellFiles, editor)
    writeFileSync(join(staging, 'robots.txt'), 'User-agent: *\nDisallow: /\n')
    await compress(staging, (file) => !file.startsWith('cad/'))
    mkdirSync(site, { recursive: true })
    for (const name of readdirSync(staging)) renameSync(join(staging, name), join(site, name))
    return { editor, release }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [site, build, shell = fileURLToPath(new URL('web/dist', import.meta.url))] = process.argv.slice(2)
  assert.ok(site && build, 'Usage: node assemble-site.mjs <site> <editor build> [shell build]')
  try {
    const { editor, release } = await assemble(site, build, shell)
    console.log('Assembled %s · shell %s · editor %s', site, release, editor)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
