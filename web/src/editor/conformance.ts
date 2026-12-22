// The shared port suite. It uses only the port and plain assertions, so it runs against
// FakeEditorPort in Node, and against the frame port in a browser (fake or real editor).
import type { DesignState, EditorPhase, ShellEditorPort } from './port.ts'

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
async function rejects(promise: Promise<unknown>, message: string) {
  try {
    await promise
  } catch {
    return
  }
  throw new Error(message)
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(test: () => unknown, what: string, ms = 180_000) {
  const end = Date.now() + ms
  while (!test()) {
    check(Date.now() < end, 'Timed out waiting for ' + what)
    await sleep(20)
  }
}
async function ready(port: ShellEditorPort) {
  port.start()
  await until(() => port.progress.value.phase === 'ready' || port.progress.value.phase === 'failed', 'the editor')
  check(port.progress.value.phase === 'ready', 'The editor failed: ' + port.progress.value.error)
}
const box = (port: ShellEditorPort) => port.run('solid.box', { length: 30, width: 20, height: 10 })

export const conformance: { name: string; run(port: ShellEditorPort): Promise<void> }[] = [
  {
    name: 'refuses calls before it is ready',
    async run(port) {
      await rejects(port.state(), 'state() answered before start')
      check(port.progress.value.phase === 'idle', 'not idle before start')
      check(!port.can.container && !port.can.prefs, 'capabilities claimed before start')
    },
  },
  {
    name: 'starts once and only moves forwards',
    async run(port) {
      const order: EditorPhase[] = ['idle', 'downloading', 'starting', 'ready']
      const seen: number[] = []
      const stop = port.progress.subscribe((p) => seen.push(order.indexOf(p.phase)))
      port.start()
      port.start()
      await ready(port)
      stop()
      check(seen.every((at, i) => at >= 0 && (i === 0 || at >= seen[i - 1]!)), 'phases went backwards: ' + seen)
    },
  },
  {
    name: 'reports a change and stops when unsubscribed',
    async run(port) {
      await ready(port)
      const before = await port.state()
      check(before.documentId && typeof before.revision === 'number' && before.inProgress === false, 'bad state')
      const seen: DesignState[] = []
      const stop = port.onChange((state) => seen.push(state))
      await box(port)
      await until(() => seen.some((s) => s.revision !== before.revision), 'onChange', 5000)
      check((await port.state()).revision !== before.revision, 'revision did not move')
      stop()
      const count = seen.length
      await box(port)
      await sleep(1200)
      check(seen.length === count, 'listener called after it unsubscribed')
    },
  },
  {
    name: 'takes a snapshot and opens it again',
    async run(port) {
      await ready(port)
      await port.run('component.rename', { component: 0, name: 'Bracket' })
      await box(port)
      const snapshot = await port.snapshot()
      check(snapshot.name === 'Bracket', 'snapshot name: ' + snapshot.name)
      check(snapshot.format === (port.can.container ? 'sc' : 'json'), 'snapshot format: ' + snapshot.format)
      check(snapshot.bytes instanceof Uint8Array && snapshot.bytes.length > 0, 'empty snapshot')
      await port.run('file.new', {})
      const opened = await port.open({ bytes: snapshot.bytes, format: snapshot.format, name: 'Copy' })
      check(opened.documentId !== snapshot.documentId, 'open kept the document id')
      check((await port.snapshot()).name === 'Copy', 'open ignored the name')
    },
  },
  {
    name: 'leaves the design alone when a file does not open',
    async run(port) {
      await ready(port)
      await box(port)
      const before = await port.state()
      await rejects(port.open({ bytes: new TextEncoder().encode('{"no":1'), format: 'json', name: 'Bad' }), 'bad file opened')
      const after = await port.state()
      check(after.documentId === before.documentId && after.revision === before.revision, 'a bad file changed the design')
    },
  },
  {
    name: 'undoes and redoes',
    async run(port) {
      await ready(port)
      await port.run('file.new', {})
      const empty = new TextDecoder().decode((await port.snapshot()).bytes)
      await box(port)
      const full = new TextDecoder().decode((await port.snapshot()).bytes)
      await port.run('edit.undo')
      const undone = await port.snapshot()
      await port.run('edit.redo')
      const redone = await port.snapshot()
      check(empty !== full, 'the box changed nothing')
      if (!port.can.container) {
        check(new TextDecoder().decode(undone.bytes) === empty, 'undo did not restore')
        check(new TextDecoder().decode(redone.bytes) === full, 'redo did not restore')
      }
      check(undone.revision !== redone.revision, 'revision did not move on redo')
    },
  },
  {
    name: 'exports a mesh and a picture only where it can',
    async run(port) {
      await ready(port)
      await port.run('file.new', {})
      check((await port.mesh()) === null, 'mesh of an empty design')
      await box(port)
      const mesh = await port.mesh()
      const picture = await port.picture()
      if (port.can.mesh) check(mesh && mesh[0] === 0x50 && mesh[1] === 0x4b, 'no 3MF')
      else check(mesh === null, 'mesh without the capability')
      if (port.can.picture) check(picture && picture[0] === 0x89 && picture[1] === 0x50, 'no PNG')
      else check(picture === null, 'picture without the capability')
    },
  },
  {
    name: 'marks the current revision saved and refuses a stale one',
    async run(port) {
      await ready(port)
      const stale = (await port.snapshot()).revision
      await box(port)
      check((await port.markSaved(stale)) === false, 'a stale revision was accepted')
      check((await port.markSaved((await port.snapshot()).revision)) === true, 'the current revision was refused')
    },
  },
  {
    name: 'takes a theme before and after it is ready, and opens preferences',
    async run(port) {
      await port.theme('muon-light')
      await ready(port)
      await port.theme('muon-dark')
      check(port.can.prefs, 'no preferences')
      await port.preferences()
    },
  },
  {
    name: 'starts afresh after a restart',
    async run(port) {
      await ready(port)
      await box(port)
      port.restart()
      check(port.progress.value.phase !== 'ready', 'still ready straight after restart')
      await ready(port)
      check((await port.mesh()) === null, 'the old design survived a restart')
    },
  },
]
