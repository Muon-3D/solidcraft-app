// Check an assembled release against both the offline manifest and the matching source checkout.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'

const [site = 'site', source = '../solidcraft'] = process.argv.slice(2)
const root = realpathSync(site)
const read = name => {
  assert.ok(!name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..'), name)
  const file = realpathSync(join(root, name))
  assert.ok(file.startsWith(root + sep), name)
  return readFileSync(file)
}
const build = JSON.parse(read('build.json'))
const manifest = JSON.parse(read('manifest.webmanifest'))
assert.equal(manifest.name, 'Muon CAD')
assert.equal(manifest.short_name, 'Muon CAD')
assert.match(read('index.html').toString(), /<title>Muon CAD<\/title>/)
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
assert.deepEqual(read('muon-cad-mark.svg'), readFileSync(join(source, 'assets/branding/logo/muon-cad-mark.svg')))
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
console.log('Release verified · %d offline assets · %d install icons · 4 embedded licence texts and attribution',
  build.files.length, manifest.icons.length)
