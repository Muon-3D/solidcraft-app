import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256 } from '../src/drafts/model.ts'
import { CHECKPOINT_KEEP_MS, createDraftStore, DATABASE } from '../src/drafts/store.ts'
import { draft, freshFactory, text, until } from './helpers.ts'

const DAY = 24 * 3600_000
const bytes = async (value: string) => {
  const b = new TextEncoder().encode(value)
  return { bytes: b, sha256: await sha256(b) }
}

function setup(start = 1_000_000) {
  const factory = freshFactory()
  const clock = { at: start }
  const store = createDraftStore({ factory, now: () => clock.at })
  const put = async (value: string, over = {}) => {
    const result = await store.put(await draft({ savedAt: clock.at, ...(await bytes(value)), ...over }))
    return result
  }
  return { factory, clock, store, put }
}

/** Changes what is stored, as a damaged disk or a half-written record would. */
async function damage(factory: IDBFactory, id: string, pick: (seqs: number[]) => number) {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const request = factory.open(DATABASE)
    request.onsuccess = () => resolve(request.result)
  })
  await new Promise<void>((resolve) => {
    const tx = db.transaction('copies', 'readwrite')
    const store = tx.objectStore('copies')
    const all = store.getAll()
    all.onsuccess = () => {
      const copies = all.result.filter((c) => c.id === id)
      const seq = pick(copies.map((c) => c.seq))
      const copy = copies.find((c) => c.seq === seq)!
      store.put({ ...copy, bytes: copy.bytes.slice(0, 1) })
    }
    tx.oncomplete = () => resolve()
  })
  db.close()
}

afterEach(() => vi.restoreAllMocks())

describe('draft store', () => {
  it('keeps what was put, and lists it without the bytes', async () => {
    const { store, put } = setup()
    expect(await put('one')).toMatchObject({ found: false })
    expect(await put('two')).toMatchObject({ found: true })
    expect(text(await store.read('d1'))).toBe('two')
    const [head] = await store.list(null)
    expect(head).toMatchObject({ id: 'd1', name: 'Bracket', size: 3 })
    expect(head).not.toHaveProperty('bytes')
    expect(head).not.toHaveProperty('copies')
    expect(await store.read('nothing')).toBeNull()
  })

  it('resolves only after the transaction has completed', async () => {
    const { factory, put } = setup()
    await put('one')
    const order: string[] = []
    const original = IDBDatabase.prototype.transaction
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = original.apply(this, args)
      expect(args[2]).toEqual({ durability: 'strict' })
      tx.addEventListener('complete', () => order.push('complete'))
      return tx
    })
    const store = createDraftStore({ factory })
    await store.read('d1', { claim: true })
    order.length = 0
    await store.put(await draft()).then(() => order.push('resolved'))
    expect(order).toEqual(['complete', 'resolved'])
  })

  it('a crash between the two copies leaves the older, and says so when the newer is unreadable', async () => {
    const { factory, store, put } = setup()
    await put('first')
    await put('second')
    // The write is cut off before it commits: the page dies, or the transaction aborts.
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore) {
      this.transaction.abort()
      return {} as IDBRequest
    })
    await expect(put('third')).rejects.toMatchObject({ kind: 'failed' })
    expect(text(await store.read('d1'))).toBe('second')
    expect((await store.read('d1'))!.damaged).toBeUndefined()
    // The newest copy is torn: the one before it is returned, and marked.
    await damage(factory, 'd1', (seqs) => Math.max(...seqs))
    const back = await store.read('d1')
    expect(text(back)).toBe('first')
    expect(back!.damaged).toBe(1)
    // The next write keeps the good copy, not the torn one, beside itself.
    await put('fourth')
    await damage(factory, 'd1', (seqs) => Math.max(...seqs))
    expect(text(await store.read('d1'))).toBe('first')
  })

  it('says a design is damaged, not missing, when no copy can be read', async () => {
    const { factory, store, put } = setup()
    await put('first')
    await damage(factory, 'd1', (seqs) => seqs[0]!)
    await expect(store.read('d1')).rejects.toMatchObject({ kind: 'damaged' })
    expect(await store.list(null)).toHaveLength(1)
  })

  it('refuses when the browser is out of space, and keeps the last copy', async () => {
    const { store, put } = setup()
    await put('one')
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    await expect(put('two')).rejects.toMatchObject({ kind: 'quota' })
    expect(text(await store.read('d1'))).toBe('one')
    await put('three')
    expect(text(await store.read('d1'))).toBe('three')
  })

  it('says when this browser keeps nothing', async () => {
    const store = createDraftStore({ factory: null as unknown as IDBFactory })
    await expect(store.put(await draft())).rejects.toMatchObject({ kind: 'unavailable' })
    await expect(store.list(null)).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it('never writes over a copy another writer made', async () => {
    const { factory, store, put } = setup()
    await put('one')
    const other = createDraftStore({ factory })
    // Not read there first: refused.
    await expect(other.put(await draft({}, 'blind'))).rejects.toMatchObject({ kind: 'elsewhere' })
    await other.read('d1', { claim: true })
    await other.put(await draft({}, 'theirs'))
    await expect(put('mine')).rejects.toMatchObject({ kind: 'elsewhere' })
    expect(text(await store.read('d1'))).toBe('theirs')
  })

  it('reading to download does not take over another writer’s draft', async () => {
    const { factory, store, put } = setup()
    await put('one')
    const other = createDraftStore({ factory })
    await other.read('d1', { claim: true })
    await other.put(await draft({}, 'theirs'))
    expect(text(await store.read('d1'))).toBe('theirs')
    await expect(put('mine')).rejects.toMatchObject({ kind: 'elsewhere' })
  })

  it('writes what is known beside a design without its bytes, and no write of bytes undoes it', async () => {
    const { store, put } = setup()
    await put('one')
    expect(await store.patch('d1', { item: 'i1', cloud: { version: 2, sha256: 'x' }, pending: { version: 3, sha256: 'y', startedAt: 1 } })).toBe(true)
    expect(await store.read('d1')).toMatchObject({ item: 'i1', cloud: { version: 2 }, pending: { version: 3 } })
    expect(text(await store.read('d1'))).toBe('one')
    // A write from a page that did not know keeps them.
    await put('two')
    expect(await store.read('d1')).toMatchObject({ item: 'i1', pending: { version: 3 } })
    expect((await store.list(null))[0]).toMatchObject({ item: 'i1' })
    await store.patch('d1', { pending: null, owner: 'account-1' })
    expect((await store.list('account-1'))[0]).toMatchObject({ pending: null, item: 'i1' })
    expect(await store.patch('none', { base: 1 })).toBe(false)
  })

  it('keeps a pinned copy until its time, even when old checkpoints are deleted', async () => {
    const { clock, store, put } = setup()
    await put('one')
    await put('two')
    const [first] = await store.checkpoints('d1')
    await put('mine')
    // Pinned while it is still there, as W6 does before another version replaces it.
    const head = (await store.list(null))[0]!
    expect(await store.pin('d1', head.seq, clock.at + 40 * DAY)).toBe(true)
    await put('newer')
    await put('newest')
    expect(await store.pin('d1', 999, null)).toBe(false)
    await put('after')
    await store.prune(true)
    const read = async () => Promise.all((await store.checkpoints('d1')).map(async (c) => text(await store.readCopy('d1', c.seq))))
    expect(await read()).toEqual(['mine'])
    expect(first).toBeDefined()
    clock.at += 41 * DAY
    await store.prune()
    expect(await read()).toEqual([])
  })

  it('a database upgrade is not reported as cleared storage', async () => {
    const { factory, store, put } = setup()
    await put('one')
    const reasons: string[] = []
    store.onGone((reason) => reasons.push(reason))
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = factory.open(DATABASE, 2)
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    expect(reasons).toEqual(['upgraded'])
    await expect(put('two')).rejects.toMatchObject({ kind: 'outdated' })
  })

  it('keeps accounts apart', async () => {
    const { store } = setup()
    await store.put(await draft({ id: 'a', owner: null }))
    await store.put(await draft({ id: 'b', owner: 'account-1' }))
    await store.put(await draft({ id: 'c', owner: 'account-2' }))
    expect((await store.list(null)).map((h) => h.id)).toEqual(['a'])
    expect((await store.list('account-1')).map((h) => h.id)).toEqual(['b'])
    expect((await store.list('account-2')).map((h) => h.id)).toEqual(['c'])
  })

  it('keeps a checkpoint about every ten minutes, and drops them after 30 days but never the only copy', async () => {
    const { clock, store, put } = setup()
    for (let minute = 0; minute <= 35; minute += 1) {
      clock.at = 1_000_000 + minute * 60_000
      await put('minute ' + minute)
    }
    const checkpoints = await store.checkpoints('d1')
    const read = async () => Promise.all(checkpoints.map(async (c) => text(await store.readCopy('d1', c.seq))))
    expect(await read()).toEqual(['minute 30', 'minute 20', 'minute 10', 'minute 0'])

    clock.at += CHECKPOINT_KEEP_MS + DAY
    await store.prune()
    expect(await store.checkpoints('d1')).toEqual([])
    expect(text(await store.read('d1'))).toBe('minute 35')
    expect((await store.usage()).bytes).toBe('minute 34'.length + 'minute 35'.length)

    // A design written once, long ago, is the only copy: age does not matter.
    await store.put(await draft({ id: 'old', savedAt: 1 }, 'only'))
    clock.at += 400 * DAY
    await store.prune(true)
    expect(text(await store.read('old'))).toBe('only')
  })

  it('keeps a copy from every day of the last 30, however long the last session was', async () => {
    const { clock, store, put } = setup(1000 * DAY)
    const start = clock.at
    for (let day = 0; day < 29; day += 1) {
      clock.at = start + day * DAY
      await put('day ' + day)
    }
    // Then ten hours of continuous work.
    for (let minute = 0; minute <= 600; minute += 5) {
      clock.at = start + 29 * DAY + minute * 60_000
      await put('minute ' + minute)
    }
    const copies = await store.checkpoints('d1')
    const ages = copies.map((c) => (clock.at - c.savedAt) / 60_000)
    const texts = await Promise.all(copies.map(async (c) => text(await store.readCopy('d1', c.seq))))
    expect(texts).toContain('day 0')
    expect(texts).toContain('day 15')
    expect(texts).toContain('minute 0')
    // Dense for the last three hours, at least hourly before that today.
    for (let at = 10; at < 170; at += 20) expect(ages.some((age) => Math.abs(age - at) <= 15)).toBe(true)
    for (let at = 240; at <= 600; at += 60) expect(ages.some((age) => Math.abs(age - at) <= 60)).toBe(true)
    expect(copies.length).toBeLessThan(80)
  })

  it('a clock going backwards neither reorders copies nor drops them', async () => {
    const { clock, store, put } = setup(100 * DAY)
    await put('one')
    clock.at -= 60 * DAY
    await put('two')
    await put('three')
    await store.prune()
    expect(text(await store.read('d1'))).toBe('three')
    expect((await store.checkpoints('d1')).length).toBeGreaterThan(0)
  })

  it('removes a design and all its copies', async () => {
    const { store, put } = setup()
    await put('one')
    await put('two')
    await store.remove('d1')
    expect(await store.read('d1')).toBeNull()
    expect(await store.usage()).toEqual({ drafts: 0, bytes: 0 })
    expect(await put('again')).toMatchObject({ found: false })
  })

  it('says when the storage is cleared while open, and can write again', async () => {
    const { factory, store, put } = setup()
    await put('one')
    let gone = 0
    store.onGone(() => { gone += 1 })
    factory.deleteDatabase(DATABASE)
    await until(() => gone === 1, 'the deletion')
    expect(await store.has('d1')).toBe(false)
    expect(await put('two')).toMatchObject({ found: false })
    expect(text(await store.read('d1'))).toBe('two')
  })
})
