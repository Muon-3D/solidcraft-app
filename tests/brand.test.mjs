import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relist } from '../brand.mjs'

test('the offline list is rewritten, and a changed line in the engine’s worker is an error', () => {
  const files = [{ file: 'a', sha256: 'b', size: 1 }]
  assert.equal(relist('x\n/* @build */ const VERSION = "1", FILES = [];\ny', files),
    `x\n/* @build */ const VERSION = "1", FILES = ${JSON.stringify(files)};\ny`)
  assert.throws(() => relist('const FILES = [];', files), /sw\.js/)
})
