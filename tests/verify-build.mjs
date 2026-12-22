// Check an assembled site against its offline manifests and the matching source checkout of the editor.
//   node tests/verify-build.mjs [site] [editor source]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import zlib from 'node:zlib'
import { BRANDED, ENGINE_NAME, rename } from '../brand.mjs'

const [site = 'site', source = '../solidcraft'] = process.argv.slice(2)
const root = realpathSync(join(site, 'cad'))
const shell = realpathSync(site)
const read = (name, from = root) => {
  assert.ok(!name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..'), name)
  const file = realpathSync(join(from, name))
  assert.ok(file.startsWith(from + sep), name)
  return readFileSync(file)
}
const build = JSON.parse(read('build.json'))
const manifest = JSON.parse(read('manifest.webmanifest'))
assert.equal(manifest.name, 'Design')
assert.equal(manifest.short_name, 'Design')
assert.match(read('index.html').toString(), /<title>Design<\/title>/)
for (const file of BRANDED) assert.ok(!read(file).toString().includes(ENGINE_NAME), file + ' still has the engine’s name')
const embedded = `const VERSION = ${JSON.stringify(build.version)}, FILES = ${JSON.stringify(build.files)};`
assert.ok(read('sw.js').includes(embedded), 'Service worker and release manifest disagree')
const files = new Set(build.files.map(({ file }) => file))
assert.equal(files.size, build.files.length, 'Duplicate offline file')
for (const file of ['index.html', 'manifest.webmanifest', 'muon-cad-mark.svg', 'compute-worker.js']) {
  assert.ok(files.has(file), 'Missing offline file ' + file)
}
for (const { file, size, sha256 } of build.files) {
  const bytes = read(file)
  assert.equal(bytes.length, size, file)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, file)
}
assert.equal(read('muon-cad-mark.svg').toString(), rename(readFileSync(join(source, 'assets/branding/logo/muon-cad-mark.svg'), 'utf8')))
assert.deepEqual(new Set(manifest.icons.map(icon => icon.sizes)), new Set(['32x32', '256x256', '512x512']))
for (const { src, sizes } of manifest.icons) {
  assert.ok(files.has(src), src)
  const original = join(source, 'assets/icons/app/linux/exports/hicolor', sizes, 'apps/io.tangencylabs.solidcraft.png')
  assert.deepEqual(read(src), readFileSync(original), src)
}
const wasm = build.files.filter(({ file }) => file.endsWith('.wasm'))
assert.equal(wasm.length, 1)
const code = read(wasm[0].file)
assert.ok(WebAssembly.validate(code), 'Invalid editor WebAssembly')
for (const name of ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE', 'THIRD-PARTY-LICENSES.txt', 'ATTRIBUTION.md']) {
  const licence = readFileSync(join(source, name))
  assert.ok(licence.length && code.includes(licence), 'Missing embedded ' + name)
}

// The shell: built for this editor, its offline list true, and nothing of the editor's in it.
const page = read('index.html', shell).toString()
const editor = /<meta name="muon-editor" content="([0-9a-f]{16})">/.exec(page)?.[1]
assert.ok(editor && build.version.endsWith('-muon-' + editor), 'The shell was not built for this editor')
const packed = build.files.find(({ file }) => file.endsWith('.wasm')).file + '.br'
assert.equal(/<meta name="muon-editor-mb" content="(\d+)">/.exec(page)?.[1], String(Math.ceil(read(packed).length / 1e6)), 'The download size on the loading screen is wrong')
assert.match(page, /<title>Design<\/title>/)
const kept = JSON.parse(/^\/\* @build \*\/ const RELEASE = "[0-9a-f]{16}", FILES = (.*);$/m.exec(read('sw.js', shell).toString())[1])
for (const { file, sha256 } of kept) {
  assert.ok(!file.startsWith('cad/'), file)
  assert.equal(createHash('sha256').update(read(file, shell)).digest('hex'), sha256, file)
}
assert.equal(JSON.parse(read('manifest.webmanifest', shell)).name, 'Design')
// The licence texts the About box links to are the editor's own.
for (const [served, original] of [['LICENSE-MIT.txt', 'LICENSE-MIT'], ['LICENSE-APACHE.txt', 'LICENSE-APACHE'], ['NOTICE.txt', 'NOTICE'], ['THIRD-PARTY-LICENSES.txt', 'THIRD-PARTY-LICENSES.txt']]) {
  assert.ok(read('licences/' + served, shell).equals(readFileSync(join(source, original))), served + ' is not the editor’s ' + original)
}
const egui = 'vendor/egui/crates/epaint_default_fonts/fonts/'
const fonts = read('licences/FONTS.txt', shell)
for (const file of ['crates/look/fonts/ibm-plex-sans/OFL.txt', 'crates/look/fonts/ibm-plex-mono/OFL.txt', 'crates/sketch/assets/fonts/drawing-symbols/OFL.txt',
  ...['OFL.txt', 'UFL.txt', 'Hack-Regular.txt', 'emoji-icon-font-mit-license.txt', 'egui-icons.txt'].map((name) => egui + name)]) {
  // Line endings are git's to choose.
  assert.ok(fonts.toString().replaceAll('\r\n', '\n').includes(readFileSync(join(source, file), 'utf8').replaceAll('\r\n', '\n')), 'FONTS.txt is missing ' + file)
}
for (const [suffix, expand] of [['.br', zlib.brotliDecompressSync], ['.gz', zlib.gunzipSync]]) {
  assert.ok(existsSync(join(root, wasm[0].file + suffix)), 'No compressed editor ' + suffix)
  assert.ok(expand(read(wasm[0].file + suffix)).equals(code), suffix + ' is not the editor')
}
console.log('Release verified · %d offline assets · %d install icons · 4 embedded licence texts and attribution',
  build.files.length, manifest.icons.length)
