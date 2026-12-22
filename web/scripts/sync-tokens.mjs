// Vendors the design system's tokens and fonts, and records the commit they came from.
//   node scripts/sync-tokens.mjs [path to muon3d-design-system]
import { execFileSync } from 'node:child_process'
import { copyFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const web = fileURLToPath(new URL('..', import.meta.url))
const source = resolve(process.argv[2] ?? join(web, '../../muon3d-design-system'))
const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim()

if (git('status', '--porcelain', '--', 'web/tokens', 'web/fonts')) {
  throw new Error('The design system has uncommitted token or font changes; the commit would be wrong.')
}
const files = {
  'web/tokens/tokens.css': 'vendor/muon-tokens/tokens.css',
  'web/tokens/glass.css': 'vendor/muon-tokens/glass.css',
  'web/fonts/inter-variable-latin-opsz.woff2': 'public/fonts/inter-variable-latin-opsz.woff2',
  'web/fonts/krona-one-latin-400-normal.woff2': 'public/fonts/krona-one-latin-400-normal.woff2',
  'web/fonts/OFL-Inter.txt': 'public/fonts/OFL-Inter.txt',
  'web/fonts/OFL-KronaOne.txt': 'public/fonts/OFL-KronaOne.txt',
}
for (const [from, to] of Object.entries(files)) copyFileSync(join(source, from), join(web, to))
writeFileSync(join(web, 'vendor/muon-tokens/SOURCE'), [
  'Vendored by scripts/sync-tokens.mjs. Do not edit these files here.',
  'repository: Muon-3D/muon3d-design-system',
  'commit: ' + git('rev-parse', 'HEAD'),
  'files:',
  ...Object.keys(files).map((file) => '  ' + file),
  '',
].join('\n'))
console.log('Vendored %d files at %s', Object.keys(files).length, git('rev-parse', '--short', 'HEAD'))
