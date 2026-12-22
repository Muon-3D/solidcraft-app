// The editor build names itself after the engine's fork. The product is called Design, so the words a
// person reads in the editor's page, manifest and mark are replaced as the site is put together.
// Text inside the Wasm module cannot be changed here.
//   node brand.mjs <editor build>   for an editor published alone
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ENGINE_NAME = 'Muon CAD'
export const PRODUCT_NAME = 'Design'
export const BRANDED = ['index.html', 'manifest.webmanifest', 'muon-cad-mark.svg']
export const rename = (text) => text.replaceAll(ENGINE_NAME, PRODUCT_NAME)

/** The editor's service worker with `files` as its offline list. */
export function relist(script, files) {
  const line = /^(\/\* @build \*\/ const VERSION = .*, FILES = ).*;$/m
  assert.match(script, line, 'The engine’s sw.js no longer has the line that lists its files')
  return script.replace(line, (_, start) => `${start}${JSON.stringify(files)};`)
}

/** Renames the files in `folder` and returns the offline list `files` with their new digests. */
export function brandEditor(folder, files) {
  const changed = new Map()
  for (const file of BRANDED) {
    const path = join(folder, file)
    const text = readFileSync(path, 'utf8')
    writeFileSync(path, rename(text))
    const bytes = readFileSync(path)
    changed.set(file, { file, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length })
  }
  // An unbranded or upstream build fails here rather than going out under its own name.
  assert.match(readFileSync(join(folder, 'index.html'), 'utf8'), /<title>Design<\/title>/, 'The editor page is not titled Design')
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.webmanifest'), 'utf8'))
  assert.equal(manifest.name, PRODUCT_NAME, 'The editor manifest is not named Design')
  return files.map((listed) => changed.get(listed.file) ?? listed)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2]
  assert.ok(folder, 'Usage: node brand.mjs <editor build>')
  const list = join(folder, 'build.json')
  const build = existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : { files: [] }
  build.files = brandEditor(folder, build.files)
  if (existsSync(list)) {
    writeFileSync(list, JSON.stringify(build))
    const script = join(folder, 'sw.js')
    writeFileSync(script, relist(readFileSync(script, 'utf8'), build.files))
  }
}
