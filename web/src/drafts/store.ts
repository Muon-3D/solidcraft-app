import { StoreError, sha256, type Draft, type DraftHead, type StoredDraft } from './model.ts'

// Drafts in IndexedDB. Each write adds a copy and, in the same transaction, drops the copies no
// longer needed, so the one before it is always there. Nothing is "written" until `oncomplete`.

export const DATABASE = 'muon3d-cad:drafts'
export const CHECKPOINT_EVERY_MS = 10 * 60_000
export const CHECKPOINT_KEEP_MS = 30 * 24 * 3600_000
export const CHECKPOINT_LIMIT = 20
const COPIES_KEPT = 2
const TIMEOUT_MS = 30_000

export interface PutResult {
  /** False when there was no stored draft of this id before the write. */
  found: boolean
}

export interface DraftStore {
  list(owner: string | null): Promise<DraftHead[]>
  /** The newest copy that can be read. Null when there is no such draft. */
  read(id: string): Promise<StoredDraft | null>
  put(d: Draft): Promise<PutResult> // resolves only after the transaction completes
  checkpoints(id: string): Promise<DraftHead[]>
  remove(id: string): Promise<void>
  readCopy(id: string, seq: number): Promise<Draft | null>
  has(id: string): Promise<boolean>
  usage(): Promise<{ drafts: number; bytes: number }>
  /** Drops checkpoints older than 30 days, or all of them. The two newest copies always stay. */
  prune(all?: boolean): Promise<void>
  /** Called when the database is deleted or closed under us. */
  onGone(listener: () => void): () => void
}

interface CopyInfo { seq: number; savedAt: number; name: string; size: number; sha256: string; revision: number; checkpoint: boolean }
type Head = DraftHead & { copies: CopyInfo[] }
type Copy = Draft & { seq: number }

const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])

function storeError(error: unknown): StoreError {
  if (error instanceof StoreError) return error
  const { name = '', message = String(error) } = (error ?? {}) as { name?: string; message?: string }
  if (name === 'QuotaExceededError') return new StoreError('quota', 'This browser is out of space.')
  if (name === 'SecurityError' || name === 'InvalidStateError' || name === 'VersionError') {
    return new StoreError('unavailable', 'This browser will not keep designs.')
  }
  return new StoreError('failed', message || name || 'The browser could not use its storage.')
}

/** Which copies to keep: the newest two readable ones, and checkpoints that are young enough. */
function keep(copies: CopyInfo[], bad: Set<number>, now: number, all: boolean): Set<number> {
  const newest = copies.filter((copy) => !bad.has(copy.seq)).sort((a, b) => b.seq - a.seq)
  const kept = new Set(newest.slice(0, COPIES_KEPT).map((copy) => copy.seq))
  if (!all) {
    for (const copy of newest.filter((c) => c.checkpoint && now - c.savedAt < CHECKPOINT_KEEP_MS).slice(0, CHECKPOINT_LIMIT)) {
      kept.add(copy.seq)
    }
  }
  return kept
}

const headOf = ({ copies: _, ...head }: Head): DraftHead => head

export interface StoreOptions {
  factory?: IDBFactory
  name?: string
  now?: () => number
}

export function createDraftStore({ factory = globalThis.indexedDB, name = DATABASE, now = Date.now }: StoreOptions = {}): DraftStore {
  let opening: Promise<IDBDatabase> | null = null
  /** The write each draft was at when this page last read or wrote it. */
  const seen = new Map<string, number>()
  /** Copies found unreadable, so a later write never counts them as the good one to keep. */
  const unreadable = new Map<string, Set<number>>()
  const listeners = new Set<() => void>()
  let writes: Promise<unknown> = Promise.resolve()

  function lost() {
    opening = null
    for (const listener of [...listeners]) listener()
  }

  function database(): Promise<IDBDatabase> {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!factory) return reject(new StoreError('unavailable', 'This browser will not keep designs.'))
      const request = factory.open(name, 1)
      const limit = setTimeout(() => reject(new StoreError('failed', 'The browser storage did not answer.')), TIMEOUT_MS)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('heads', { keyPath: 'id' })
        request.result.createObjectStore('copies', { keyPath: ['id', 'seq'] })
      }
      request.onsuccess = () => {
        clearTimeout(limit)
        const db = request.result
        db.onversionchange = () => { db.close(); lost() }
        db.onclose = lost
        resolve(db)
      }
      request.onerror = () => { clearTimeout(limit); reject(storeError(request.error)) }
    }).catch((error) => {
      opening = null
      throw storeError(error)
    })
    return opening
  }

  /** Runs `work` in one transaction and resolves only when the transaction has completed. */
  async function transaction<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction, done: (value: T) => void, abort: (error: StoreError) => void) => void): Promise<T> {
    const db = await database()
    return new Promise<T>((resolve, reject) => {
      let result: T
      let failure: StoreError | undefined
      let tx: IDBTransaction
      try {
        // Strict: "complete" means flushed, not merely queued.
        tx = db.transaction(['heads', 'copies'], mode, { durability: 'strict' })
      } catch (error) {
        opening = null
        return reject(storeError(error))
      }
      const abort = (error: StoreError) => {
        failure = error
        try { tx.abort() } catch { /* already finished */ }
      }
      const limit = setTimeout(() => abort(new StoreError('failed', 'The browser storage did not answer.')), TIMEOUT_MS)
      tx.oncomplete = () => { clearTimeout(limit); resolve(result) }
      tx.onabort = () => { clearTimeout(limit); reject(failure ?? storeError(tx.error)) }
      try {
        work(tx, (value) => { result = value }, abort)
      } catch (error) {
        abort(storeError(error))
      }
    })
  }

  /** A request's callback, with anything it throws aborting the transaction. */
  function then<R>(request: IDBRequest<R>, abort: (error: StoreError) => void, run: (value: R) => void) {
    request.onsuccess = () => {
      try {
        run(request.result)
      } catch (error) {
        abort(storeError(error))
      }
    }
  }

  function write(draft: Draft): Promise<PutResult> {
    let seq = 0
    return transaction<PutResult>('readwrite', (tx, done, abort) => {
      const heads = tx.objectStore('heads')
      const copies = tx.objectStore('copies')
      then(heads.get(draft.id) as IDBRequest<Head | undefined>, abort, (head) => {
        const mine = seen.get(draft.id)
        if (head && head.seq !== mine) return abort(new StoreError('elsewhere', 'This design was saved somewhere else.'))
        seq = Math.max(head?.seq ?? 0, mine ?? 0) + 1
        const before = head?.copies ?? []
        const at = now()
        const info: CopyInfo = {
          seq, savedAt: draft.savedAt, name: draft.name, size: draft.bytes.byteLength, sha256: draft.sha256, revision: draft.revision,
          checkpoint: !before.some((copy) => copy.checkpoint && Math.abs(draft.savedAt - copy.savedAt) < CHECKPOINT_EVERY_MS),
        }
        const all = [...before, info]
        const kept = keep(all, unreadable.get(draft.id) ?? new Set(), at, false)
        for (const copy of before) if (!kept.has(copy.seq)) copies.delete([draft.id, copy.seq])
        const { bytes, ...rest } = draft
        delete (rest as StoredDraft).damaged
        copies.add({ ...rest, bytes, seq } satisfies Copy)
        heads.put({ ...rest, seq, size: bytes.byteLength, copies: all.filter((copy) => kept.has(copy.seq)) } satisfies Head)
        done({ found: head !== undefined })
      })
    }).then((result) => {
      seen.set(draft.id, seq)
      return result
    })
  }

  const readHead = (id: string) => transaction<Head | undefined>('readonly', (tx, done, abort) => {
    then(tx.objectStore('heads').get(id) as IDBRequest<Head | undefined>, abort, done)
  })

  const readHeads = () => transaction<Head[]>('readonly', (tx, done, abort) => {
    then(tx.objectStore('heads').getAll() as IDBRequest<Head[]>, abort, done)
  })

  async function intact(copy: Copy) {
    return copy.bytes instanceof Uint8Array && (await sha256(copy.bytes)) === copy.sha256
  }

  const draftOf = ({ seq: _, ...draft }: Copy): Draft => draft

  return {
    async list(owner) {
      return (await readHeads()).filter((head) => head.owner === owner).map(headOf).sort((a, b) => b.savedAt - a.savedAt || b.seq - a.seq)
    },

    async read(id) {
      const found = await transaction<{ head?: Head; copies: Copy[] }>('readonly', (tx, done, abort) => {
        const result: { head?: Head; copies: Copy[] } = { copies: [] }
        done(result)
        then(tx.objectStore('heads').get(id) as IDBRequest<Head | undefined>, abort, (head) => { result.head = head })
        then(tx.objectStore('copies').getAll(range(id)) as IDBRequest<Copy[]>, abort, (copies) => { result.copies = copies })
      })
      if (!found.head) return null
      seen.set(id, found.head.seq)
      // Everything newer than the copy returned is missing or unreadable, and is counted.
      const expected = [...found.head.copies].sort((a, b) => b.seq - a.seq)
      const bad = new Set<number>()
      for (const info of expected) {
        const copy = found.copies.find((c) => c.seq === info.seq)
        if (copy && (await intact(copy))) {
          unreadable.set(id, bad)
          return bad.size ? { ...draftOf(copy), damaged: bad.size } : draftOf(copy)
        }
        bad.add(info.seq)
      }
      throw new StoreError('damaged', 'No copy of this design can be read.')
    },

    put(draft) {
      const next = writes.then(() => write(draft))
      writes = next.catch(() => {})
      return next
    },

    async checkpoints(id) {
      const head = await readHead(id)
      if (!head) return []
      const { copies, ...rest } = head
      return copies
        .filter((copy) => copy.checkpoint && copy.seq !== head.seq)
        .sort((a, b) => b.seq - a.seq)
        .map(({ checkpoint: _, ...copy }) => ({ ...rest, ...copy }))
    },

    async readCopy(id, seq) {
      const copy = await transaction<Copy | undefined>('readonly', (tx, done, abort) => {
        then(tx.objectStore('copies').get([id, seq]) as IDBRequest<Copy | undefined>, abort, done)
      })
      if (!copy) return null
      if (!(await intact(copy))) throw new StoreError('damaged', 'That copy cannot be read.')
      return draftOf(copy)
    },

    async has(id) {
      return (await readHead(id)) !== undefined
    },

    remove(id) {
      return transaction<void>('readwrite', (tx) => {
        tx.objectStore('heads').delete(id)
        tx.objectStore('copies').delete(range(id))
      }).then(() => {
        seen.delete(id)
        unreadable.delete(id)
      })
    },

    async usage() {
      const heads = await readHeads()
      return { drafts: heads.length, bytes: heads.reduce((sum, head) => sum + head.copies.reduce((n, c) => n + c.size, 0), 0) }
    },

    prune(all = false) {
      return transaction<void>('readwrite', (tx, _, abort) => {
        const heads = tx.objectStore('heads')
        const copies = tx.objectStore('copies')
        then(heads.getAll() as IDBRequest<Head[]>, abort, (found) => {
          for (const head of found) {
            const kept = keep(head.copies, unreadable.get(head.id) ?? new Set(), now(), all)
            const dropped = head.copies.filter((copy) => !kept.has(copy.seq))
            if (!dropped.length) continue
            for (const copy of dropped) copies.delete([head.id, copy.seq])
            heads.put({ ...head, copies: head.copies.filter((copy) => kept.has(copy.seq)) })
          }
        })
      })
    },

    onGone(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
