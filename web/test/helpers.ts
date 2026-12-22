import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { signal } from '@preact/signals'
import { createAutosave, type Autosave, type AutosaveOptions, type SetTimer } from '../src/drafts/autosave.ts'
import { newMeta, sha256, type Draft } from '../src/drafts/model.ts'
import { createDraftStore, type DraftStore } from '../src/drafts/store.ts'
import { createFakeEditor, type FakeEditorPort } from '../src/editor/fake.ts'

/** Lets promises, IndexedDB and hashing finish. */
export const settle = async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 2))
}

export async function until(test: () => unknown, what = 'the condition') {
  for (let i = 0; i < 500; i += 1) {
    if (test()) return
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error('Timed out waiting for ' + what)
}

/** A wall clock and timers moved by hand. The clock can be set back; timers cannot. */
export function manualClock(start = 1_000_000) {
  let elapsed = 0
  let offset = start
  const timers = new Set<{ due: number; run: () => void }>()
  const setTimer: SetTimer = (run, ms) => {
    const timer = { due: elapsed + ms, run }
    timers.add(timer)
    return () => { timers.delete(timer) }
  }
  return {
    now: () => offset + elapsed,
    setTimer,
    setBack(ms: number) { offset -= ms },
    jump(ms: number) { offset += ms },
    async advance(ms: number) {
      const end = elapsed + ms
      for (;;) {
        const next = [...timers].filter((t) => t.due <= end).sort((a, b) => a.due - b.due)[0]
        if (!next) break
        elapsed = next.due
        timers.delete(next)
        next.run()
        await settle()
      }
      elapsed = end
      await settle()
    },
  }
}

export const freshFactory = () => new IDBFactory()

export async function draft(over: Partial<Draft> = {}, text = 'one'): Promise<Draft> {
  const bytes = new TextEncoder().encode(text)
  return {
    ...newMeta(null, 'd1'), name: 'Bracket', format: 'sc', bytes, sha256: await sha256(bytes), revision: 1, savedAt: 1_000_000, ...over,
  }
}

export const text = (d: { bytes: Uint8Array } | null) => d && new TextDecoder().decode(d.bytes)

export async function readyEditor(): Promise<FakeEditorPort> {
  const port = createFakeEditor()
  port.start()
  await until(() => port.progress.value.phase === 'ready', 'the fake editor')
  await port.run('file.new', { name: 'Bracket' })
  return port
}

export interface Harness {
  port: FakeEditorPort
  store: DraftStore
  autosave: Autosave
  clock: ReturnType<typeof manualClock>
  hidden: ReturnType<typeof signal<boolean>>
  factory: IDBFactory
  box(): Promise<unknown>
  bodies(): Promise<number>
}

export async function harness(
  over: Partial<AutosaveOptions> = {}, factory = freshFactory(), port?: FakeEditorPort,
): Promise<Harness> {
  const editor = port ?? (await readyEditor())
  const clock = manualClock()
  const hidden = signal(false)
  const store = createDraftStore({ factory, now: clock.now })
  const autosave = createAutosave({
    port: editor, store, hidden, now: clock.now, setTimer: clock.setTimer, draft: newMeta(null, 'd1'), opened: await editor.state(), ...over,
  })
  return {
    port: editor, store, autosave, clock, hidden, factory,
    box: () => editor.run('solid.box'),
    async bodies() {
      const stored = await createDraftStore({ factory }).read('d1')
      return stored ? JSON.parse(text(stored)!.replace(/^SCFAKE\n/, '')).bodies.length : -1
    },
  }
}
