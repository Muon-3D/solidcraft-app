import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDraftStore, DATABASE } from '../src/drafts/store.ts'
import { draft, harness, settle, text, until, type Harness } from './helpers.ts'

let open: Harness[] = []
async function start(...args: Parameters<typeof harness>) {
  const made = await harness(...args)
  open.push(made)
  return made
}
afterEach(() => {
  for (const each of open) each.autosave.stop()
  open = []
  vi.restoreAllMocks()
})

const kind = (h: Harness) => h.autosave.state.value.kind
/** Counts snapshots, and can make each one take time on the clock. */
function watchSnapshots(h: Harness, takes = 0) {
  const real = h.port.snapshot
  const seen = { count: 0 }
  h.port.snapshot = async () => {
    seen.count += 1
    h.clock.jump(takes)
    return real()
  }
  return seen
}

describe('autosave', () => {
  it('writes nothing for a new design nobody has changed', async () => {
    const h = await start()
    await h.clock.advance(60_000)
    expect(kind(h)).toBe('empty')
    expect(await h.store.read('d1')).toBeNull()
  })

  it('writes 800 ms after the design is still', async () => {
    const h = await start()
    await h.box()
    expect(kind(h)).toBe('editing')
    await h.clock.advance(799)
    expect(await h.bodies()).toBe(-1)
    expect(kind(h)).toBe('editing')
    await h.clock.advance(2)
    await until(() => kind(h) === 'saved')
    expect(await h.bodies()).toBe(1)
    expect(h.autosave.state.value).toMatchObject({ at: h.autosave.savedAt.value })
  })

  it('writes within 4 s of the first change while the edits keep coming', async () => {
    const h = await start()
    const seen = watchSnapshots(h)
    for (let i = 0; i < 7; i += 1) {
      await h.box()
      await h.clock.advance(500)
    }
    expect(seen.count).toBe(0)
    await h.box()
    await h.clock.advance(501)
    expect(seen.count).toBe(1)
    expect(await h.bodies()).toBe(8)
  })

  it('waits while the editor is busy, and while a button is down', async () => {
    let held = false
    const h = await start({ busy: () => held })
    const seen = watchSnapshots(h)
    await h.box()
    h.port.fake.set({ inProgress: true })
    await h.clock.advance(10_000)
    expect(seen.count).toBe(0)
    expect(kind(h)).toBe('editing')
    h.port.fake.set({ inProgress: false, computing: true })
    await h.clock.advance(5000)
    expect(seen.count).toBe(0)
    held = true
    h.port.fake.set({ computing: false })
    await h.clock.advance(5000)
    expect(seen.count).toBe(0)
    held = false
    await h.clock.advance(300)
    expect(seen.count).toBe(1)
    expect(kind(h)).toBe('saved')
    // A button that never comes up does not stop saving for good.
    held = true
    await h.box()
    await h.clock.advance(35_000)
    expect(await h.bodies()).toBe(2)
  })

  it('writes what it can after 30 s of an endless operation, and says recent work is not saved', async () => {
    for (const busy of [{ computing: true }, { inProgress: true }]) {
      const h = await start()
      await h.box()
      h.port.fake.set(busy)
      await h.clock.advance(29_000)
      expect(await h.store.read('d1')).toBeNull()
      await h.clock.advance(3000)
      expect(await h.bodies()).toBe(1)
      expect(h.autosave.state.value).toEqual({ kind: 'unfinished', at: h.autosave.savedAt.value })
      await h.clock.advance(60_000)
      expect(kind(h)).toBe('unfinished')
      h.port.fake.set({ computing: false, inProgress: false })
      await h.clock.advance(2000)
      expect(kind(h)).toBe('saved')
    }
  })

  it('does not call a design saved while the editor works, though no revision has moved', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    h.port.fake.set({ computing: true })
    expect(kind(h)).toBe('editing')
    h.port.fake.set({ computing: false })
    await h.clock.advance(1000)
    expect(kind(h)).toBe('saved')
  })

  it('settle waits for a long command, so its result is written', async () => {
    const h = await start()
    h.port.fake.set({ computing: true })
    let done = false
    const settled = h.autosave.settle().then(() => { done = true })
    await h.clock.advance(3000)
    expect(done).toBe(false)
    await h.box()
    h.port.fake.set({ computing: false })
    await h.clock.advance(500)
    await settled
    expect(await h.bodies()).toBe(1)
  })

  it('settle gives up on an endless operation, having written what it can', async () => {
    const h = await start()
    await h.box()
    h.port.fake.set({ computing: true })
    const settled = h.autosave.settle()
    const refused = expect(settled).rejects.toThrow()
    await h.clock.advance(31_000)
    await refused
    expect(await h.bodies()).toBe(1)
  })

  it('an editor that cannot say whether it is computing is never called saved', async () => {
    const h = await start()
    h.port.fake.set({ computing: null })
    await h.box()
    await h.clock.advance(2000)
    expect(await h.bodies()).toBe(1)
    expect(h.autosave.state.value).toEqual({ kind: 'unsure', at: h.autosave.savedAt.value })
    await expect(h.autosave.settle()).rejects.toThrow()
  })

  it('does not take no answer for saved', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    h.port.state = async () => { throw new Error('The editor did not answer in time.') }
    await expect(h.autosave.settle()).rejects.toThrow('did not answer')
  })

  it('stops saying saved when something is done in the editor, until it has looked', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    h.port.fake.act()
    expect(kind(h)).toBe('editing')
    await h.clock.advance(300)
    expect(kind(h)).toBe('saved')
  })

  it('waits ten times as long after a slow snapshot, up to 30 s, but not when asked', async () => {
    const h = await start()
    const seen = watchSnapshots(h, 500)
    await h.box()
    await h.clock.advance(801)
    expect(seen.count).toBe(1)
    await h.box()
    await h.clock.advance(4800)
    expect(seen.count).toBe(1)
    await h.clock.advance(300)
    expect(seen.count).toBe(2)
    await h.box()
    await h.autosave.flush()
    expect(seen.count).toBe(3)

    const slow = await start()
    const slowSeen = watchSnapshots(slow, 60_000)
    await slow.box()
    await slow.clock.advance(801)
    await slow.box()
    await slow.clock.advance(29_000)
    expect(slowSeen.count).toBe(1)
    await slow.clock.advance(1100)
    expect(slowSeen.count).toBe(2)
  })

  it('a clock set back does not put off the next write', async () => {
    const h = await start()
    watchSnapshots(h, 500)
    await h.box()
    await h.clock.advance(801)
    h.clock.setBack(3_600_000)
    await h.box()
    await h.clock.advance(30_001)
    expect(await h.bodies()).toBe(2)
    expect(kind(h)).toBe('saved')
  })

  it('an edit made during a write leaves "editing", not "saved"', async () => {
    const h = await start()
    const real = h.store.put.bind(h.store)
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let writes = 0
    h.store.put = async (d) => {
      writes += 1
      if (writes === 1) await held
      return real(d)
    }
    await h.box()
    await h.clock.advance(801)
    expect(writes).toBe(1)
    expect(kind(h)).toBe('editing')
    await h.box()
    release()
    await until(() => h.autosave.savedAt.value !== null)
    await settle()
    expect(kind(h)).toBe('editing')
    await h.clock.advance(801)
    await until(() => kind(h) === 'saved')
    expect(await h.bodies()).toBe(2)
  })

  it('never says saved when the browser is out of space, then saves when it can', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    await h.box()
    await h.clock.advance(801)
    expect(h.autosave.state.value).toEqual({ kind: 'failed', reason: 'quota' })
    await h.box()
    // Still failed while editing: the warning does not flicker away.
    expect(kind(h)).toBe('failed')
    await expect(h.autosave.settle()).rejects.toMatchObject({ kind: 'quota' })
    expect(await h.bodies()).toBe(1)
    add.mockRestore()
    await h.clock.advance(30_001)
    expect(kind(h)).toBe('saved')
    expect(await h.bodies()).toBe(3)
  })

  it('keeps the last copy when the editor stops', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    await h.box()
    h.port.snapshot = h.port.state = async () => { throw new Error('The editor stopped.') }
    await h.clock.advance(801)
    expect(h.autosave.state.value).toEqual({ kind: 'failed', reason: 'editor' })
    await expect(h.autosave.settle()).rejects.toThrow('stopped')
    expect(await h.bodies()).toBe(1)
  })

  it('never writes another document over the draft', async () => {
    const replaced = vi.fn()
    const h = await start({ onReplaced: replaced })
    await h.box()
    await h.autosave.flush()
    await h.port.run('file.new', { name: 'Other' })
    await h.clock.advance(60_000)
    expect(replaced).toHaveBeenCalledOnce()
    expect(await h.bodies()).toBe(1)
    await expect(h.autosave.flush()).rejects.toThrow()
  })

  it('checks the document again in the snapshot itself', async () => {
    const replaced = vi.fn()
    const h = await start({ onReplaced: replaced })
    await h.box()
    const real = h.port.snapshot
    h.port.snapshot = async () => ({ ...(await real()), documentId: 'other' })
    await h.clock.advance(801)
    expect(replaced).toHaveBeenCalledOnce()
    expect(await h.store.read('d1')).toBeNull()
  })

  it('writes at once when the page is hidden', async () => {
    const h = await start()
    await h.box()
    h.hidden.value = true
    await until(() => kind(h) === 'saved')
    expect(await h.bodies()).toBe(1)
  })

  it('writes an opened file at once', async () => {
    const h = await start({ writeNow: true })
    expect(kind(h)).toBe('editing')
    await h.clock.advance(1)
    expect(kind(h)).toBe('saved')
  })

  it('notices that the stored copy vanished, says so and writes it again', async () => {
    const vanished = vi.fn()
    const h = await start({ onVanished: vanished })
    await h.box()
    await h.autosave.flush()
    await new Promise((resolve) => { h.factory.deleteDatabase(DATABASE).onsuccess = resolve })
    await h.clock.advance(5001)
    await until(() => kind(h) === 'saved' && vanished.mock.calls.length > 0)
    expect(await h.bodies()).toBe(1)
  })

  it('says so when a write finds the copy gone', async () => {
    const vanished = vi.fn()
    const h = await start({ onVanished: vanished })
    await h.box()
    await h.autosave.flush()
    await createDraftStore({ factory: h.factory }).remove('d1')
    await h.box()
    await h.clock.advance(801)
    expect(vanished).toHaveBeenCalledOnce()
    expect(await h.bodies()).toBe(2)
  })

  it('stops, rather than fights, when another tab has written the draft', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    const other = createDraftStore({ factory: h.factory })
    await other.read('d1', { claim: true })
    await other.put(await draft({}, 'theirs'))
    await h.box()
    await h.clock.advance(120_000)
    expect(h.autosave.state.value).toEqual({ kind: 'failed', reason: 'elsewhere' })
    expect(text(await other.read('d1'))).toBe('theirs')
  })

  it('writes nothing while paused, and catches up when resumed', async () => {
    const h = await start()
    await h.box()
    h.autosave.pause()
    await h.clock.advance(60_000)
    await expect(h.autosave.flush()).rejects.toThrow()
    expect(await h.store.read('d1')).toBeNull()
    await h.autosave.resume()
    await h.clock.advance(801)
    expect(await h.bodies()).toBe(1)
  })

  it('asks again after a frame before it trusts that the editor is idle', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    // The editor answers, and only then handles a click that was made before the question.
    const real = h.port.state
    let click = true
    h.port.state = async () => {
      const answer = await real()
      if (click) {
        click = false
        setTimeout(() => void h.box(), 5)
      }
      return answer
    }
    await h.autosave.settle()
    expect(await h.bodies()).toBe(2)
  })

  it('keeps what is beside the design when the storage is cleared', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    await h.store.patch('d1', { item: 'item-1', base: 7 })
    // Learnt from the check, with no write in between.
    await h.clock.advance(5001)
    await new Promise((resolve) => { h.factory.deleteDatabase(DATABASE).onsuccess = resolve })
    await h.clock.advance(5001)
    await until(() => kind(h) === 'saved')
    expect(await h.store.read('d1')).toMatchObject({ item: 'item-1', base: 7 })
    // Learnt from a write.
    await h.store.patch('d1', { base: 8 })
    await h.box()
    await h.autosave.flush()
    await new Promise((resolve) => { h.factory.deleteDatabase(DATABASE).onsuccess = resolve })
    await h.autosave.flush()
    expect(await h.store.read('d1')).toMatchObject({ item: 'item-1', base: 8 })
  })

  it('keeps the copy from before a feature was edited, and never says plain saved meanwhile', async () => {
    const h = await start()
    await h.box()
    await h.autosave.flush()
    h.port.fake.set({ featureEditing: true })
    for (let i = 0; i < 3; i += 1) {
      await h.box()
      await h.clock.advance(900)
    }
    expect(h.autosave.state.value).toEqual({ kind: 'midEdit', at: h.autosave.savedAt.value })
    expect((await h.store.read('d1'))!.midEdit).toBe(true)
    const before = async () => (await h.store.checkpoints('d1')).filter((c) => c.beforeEdit)
    expect(await before()).toHaveLength(1)
    const copy = await h.store.readCopy('d1', (await before())[0]!.seq)
    expect(JSON.parse(text(copy)!.replace(/^SCFAKE\n/, '')).bodies).toHaveLength(1)
    await expect(h.autosave.settle()).rejects.toThrow('feature')
    // Closed without a change: written again as a whole design, and the hold is let go.
    h.port.fake.set({ featureEditing: false })
    await h.clock.advance(900)
    expect(kind(h)).toBe('saved')
    expect((await h.store.read('d1'))!.midEdit).toBeFalsy()
    expect(await before()).toHaveLength(0)
  })

  it('keeps what the draft holds beside the design', async () => {
    const h = await start()
    await h.box()
    const written = await h.autosave.update({ item: 'item-1', base: 3 })
    expect(written).toMatchObject({ id: 'd1', item: 'item-1', base: 3 })
    await h.autosave.update({ base: 4 })
    expect(await h.store.read('d1')).toMatchObject({ item: 'item-1', base: 4 })
    await h.autosave.update({ base: 3 })
    await h.box()
    await h.autosave.flush()
    expect(await h.store.read('d1')).toMatchObject({ item: 'item-1', base: 3 })
  })
})
