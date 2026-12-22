// One tab edits a design at a time, held by a Web Lock. Another tab asks for it over a
// BroadcastChannel, and gets it only after the holder has written what it has.

export const lockName = (id: string) => 'muon3d-cad:' + id
export const TAKEOVER_TIMEOUT_MS = 15_000

export type Takeover = 'taken' | 'refused' | 'no-answer'

export interface TabLocks {
  /** False when another tab holds this design. */
  acquire(id: string): Promise<boolean>
  release(id: string): void
  held(id: string): boolean
  /** Asks the holding tab to write and let go. */
  takeOver(id: string): Promise<Takeover>
  /** `handler` writes the design and resolves true if it may be given away. */
  onTakeover(handler: (id: string) => Promise<boolean>): void
  close(): void
}

interface Message { type: 'takeover' | 'refused'; id: string }

export interface Channel {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: { data: any }) => void): void
  removeEventListener(type: 'message', listener: (event: { data: any }) => void): void
  close(): void
}

export interface LockOptions {
  /** Absent in an old browser: the store still refuses to write over another tab's copy. */
  locks?: LockManager
  channel?: Channel
  timeoutMs?: number
}

export function createTabLocks({
  locks = globalThis.navigator?.locks,
  channel = new BroadcastChannel('muon3d-cad:tabs'),
  timeoutMs = TAKEOVER_TIMEOUT_MS,
}: LockOptions = {}): TabLocks {
  const releases = new Map<string, () => void>()
  /** Settles when the browser has really let go, which is a moment after `release`. */
  const done = new Map<string, Promise<void>>()
  let handler: ((id: string) => Promise<boolean>) | null = null

  /** Keeps the lock until `release`. Resolves once it is known whether it was granted. */
  function request(id: string, options: RequestOptions): Promise<boolean> {
    if (!locks) {
      releases.set(id, () => {})
      return Promise.resolve(true)
    }
    return new Promise((resolve, reject) => {
      let ended = () => {}
      locks.request(lockName(id), options, (lock) => {
        if (!lock) return resolve(false)
        done.set(id, new Promise<void>((settled) => { ended = settled }))
        return new Promise<void>((release) => {
          releases.set(id, release)
          resolve(true)
        })
      }).then(() => ended(), (error) => { ended(); reject(error) })
    })
  }

  function release(id: string) {
    releases.get(id)?.()
    releases.delete(id)
  }

  const asked = async ({ data }: { data: Message }) => {
    if (data?.type !== 'takeover' || !releases.has(data.id)) return
    const give = handler ? await handler(data.id).catch(() => false) : false
    if (give) release(data.id)
    else channel.postMessage({ type: 'refused', id: data.id } satisfies Message)
  }
  channel.addEventListener('message', asked)

  return {
    release,
    held: (id) => releases.has(id),
    async acquire(id) {
      if (releases.has(id)) return true
      await done.get(id)
      return request(id, { ifAvailable: true })
    },
    async takeOver(id) {
      const stop = new AbortController()
      let refused = false
      const answer = ({ data }: { data: Message }) => {
        if (data?.type !== 'refused' || data.id !== id) return
        refused = true
        stop.abort()
      }
      channel.addEventListener('message', answer)
      const limit = setTimeout(() => stop.abort(), timeoutMs)
      try {
        const granted = request(id, { signal: stop.signal })
        channel.postMessage({ type: 'takeover', id } satisfies Message)
        await granted
        return 'taken'
      } catch (error) {
        if ((error as Error).name !== 'AbortError') throw error
        return refused ? 'refused' : 'no-answer'
      } finally {
        clearTimeout(limit)
        channel.removeEventListener('message', answer)
      }
    },
    onTakeover(next) { handler = next },
    close() {
      for (const id of [...releases.keys()]) release(id)
      channel.removeEventListener('message', asked)
      channel.close()
    },
  }
}
type RequestOptions = { ifAvailable?: boolean; signal?: AbortSignal }
