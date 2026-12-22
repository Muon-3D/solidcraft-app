// The shell's JavaScript, gzipped, must stay under 120 KB (KiB). Run after `npm run build`.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const dist = fileURLToPath(new URL('../dist', import.meta.url))
const limit = 120 * 1024
let total = 0
const files = readdirSync(dist, { recursive: true }).filter((file) => /\.m?js$/.test(file)).sort()
if (!files.length) throw new Error('No JavaScript in dist. Run `npm run build` first.')
for (const file of files) {
  const size = gzipSync(readFileSync(join(dist, file)), { level: 9 }).length
  total += size
  console.log('%s %d bytes gzipped', relative('.', join(dist, file)), size)
}
console.log('Shell JavaScript: %d of %d bytes gzipped (%s KiB)', total, limit, (total / 1024).toFixed(1))
if (total >= limit) {
  console.error('Over budget')
  process.exit(1)
}
