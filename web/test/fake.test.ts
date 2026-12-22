import { describe, it } from 'vitest'
import { conformance } from '../src/editor/conformance.ts'
import { createFakeEditor } from '../src/editor/fake.ts'

for (const hosted of [true, false]) {
  describe(`FakeEditorPort, ${hosted ? 'with' : 'without'} the host interface`, () => {
    for (const test of conformance) it(test.name, () => test.run(createFakeEditor({ hosted })), 10_000)
  })
}
