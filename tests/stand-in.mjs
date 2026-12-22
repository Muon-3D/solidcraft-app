// A stand-in editor build and shell, shaped like the real ones, for tests with no Wasm build.
// The editor is the fake editor page with a hashed script and Wasm module, a compute worker, an icon
// set and the real editor's service worker: fixtures/editor-sw.js is an unchanged copy of
// apps/solidcraft-web/sw.js from Muon-3D/solidcraft at 1d86580c89.
//   node tests/stand-in.mjs <folder> [version]
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repository = fileURLToPath(new URL('..', import.meta.url))
const from = (path) => join(repository, path)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

const leb = (number) => {
  const bytes = []
  do {
    bytes.push((number & 0x7f) | (number > 0x7f ? 0x80 : 0))
    number >>>= 7
  } while (number)
  return bytes
}

/** A valid module exporting `answer() = 42`, padded with a custom section to about `padding` bytes. */
export function wasm(padding) {
  const block = randomBytes(512).toString('base64')
  const data = Buffer.from('\x03pad' + block.repeat(Math.ceil(padding / block.length)).slice(0, padding), 'latin1')
  return Buffer.concat([
    Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0,
      7, 10, 1, 6, ...Buffer.from('answer'), 0, 0, 10, 6, 1, 4, 0, 65, 42, 11, 0, ...leb(data.length)]),
    data,
  ])
}

export function makeEditor(folder, { version = '0.0.0-standin', padding = 4e6 } = {}) {
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(join(folder, 'icons'), { recursive: true })
  const module = wasm(padding)
  const hash = sha256(module).slice(0, 16)
  const names = { script: `solidcraft-web-${hash}.js`, module: `solidcraft-web-${hash}_bg.wasm` }
  writeFileSync(join(folder, names.module), module)
  writeFileSync(join(folder, names.script), `export async function start(url) {
  const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {})
  return instance.exports.answer()
}
`)
  writeFileSync(join(folder, 'compute-worker.js'), `addEventListener('message', async ({ data }) => {
  const { start } = await import(data.script)
  postMessage(await start(data.module))
})
`)
  const boot = `  <script>if ('serviceWorker' in navigator) addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}) })</script>
  <script type="module">
    import { start } from './${names.script}'
    window.standIn = { version: ${JSON.stringify(version)} }
    standIn.page = await start('./${names.module}')
    const worker = new Worker('compute-worker.js', { type: 'module' })
    worker.onmessage = ({ data }) => { standIn.worker = data }
    worker.postMessage({ script: './${names.script}', module: './${names.module}' })
  </script>
</body>`
  const page = readFileSync(from('web/public/fake-editor/index.html'), 'utf8')
    .replace('<title>Fake editor</title>', '<title>Muon CAD</title>')
    .replace('</body>', () => boot)
  writeFileSync(join(folder, 'index.html'), page)
  copyFileSync(from('web/public/fake-editor/model.js'), join(folder, 'model.js'))
  writeFileSync(join(folder, 'muon-cad-mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  writeFileSync(join(folder, 'manifest.webmanifest'), '{"name":"Muon CAD","start_url":"./","scope":"./"}\n')
  for (const size of [32, 256, 512]) writeFileSync(join(folder, `icons/muon-cad-${size}.png`), PNG)

  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((found) => found.isFile())
    .map((found) => join(found.parentPath, found.name).slice(folder.length + 1).replaceAll('\\', '/')).sort()
    .map((file) => {
      const bytes = readFileSync(join(folder, file))
      return { file, sha256: sha256(bytes), size: bytes.length }
    })
  writeFileSync(join(folder, 'build.json'), JSON.stringify({ version, files }))
  const worker = readFileSync(from('tests/fixtures/editor-sw.js'), 'utf8').replace(/^\/\* @build \*\/.*$/m, () =>
    `/* @build */ const VERSION = ${JSON.stringify(version)}, FILES = ${JSON.stringify(files)};`)
  writeFileSync(join(folder, 'sw.js'), worker)
  return names
}

/** The least a shell build is, for tests that do not build the real one. */
export function makeShell(folder) {
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(join(folder, 'assets'), { recursive: true })
  writeFileSync(join(folder, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Muon CAD</title></head><body><script src="/assets/index-AAAAAAAA.js"></script></body></html>\n')
  writeFileSync(join(folder, 'assets/index-AAAAAAAA.js'), 'console.log(1)\n')
  writeFileSync(join(folder, 'theme-init.js'), '// theme\n')
  writeFileSync(join(folder, 'manifest.webmanifest'), '{"name":"Muon CAD"}\n')
  copyFileSync(from('web/public/sw.js'), join(folder, 'sw.js'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [folder, version] = process.argv.slice(2)
  if (!folder) throw new Error('Usage: node tests/stand-in.mjs <folder> [version]')
  makeEditor(resolve(folder), { version })
  console.log('Stand-in editor build in ' + folder)
}
