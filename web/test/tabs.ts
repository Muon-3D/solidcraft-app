// Two tabs of one browser: a lock manager and a broadcast channel they share.
import type { Channel } from '../src/drafts/lock.ts'

export function browser() {
  const held = new Set<string>()
  const queue: { name: string; grant(): void }[] = []
  const channels = new Set<Set<(event: { data: any }) => void>>()

  function request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, run: (lock: unknown) => unknown) {
    return new Promise((resolve, reject) => {
      const grant = () => {
        held.add(name)
        Promise.resolve(run({ name })).then(resolve, reject).finally(() => {
          held.delete(name)
          const at = queue.findIndex((q) => q.name === name)
          if (at >= 0) queue.splice(at, 1)[0]!.grant()
        })
      }
      if (!held.has(name)) return grant()
      if (options.ifAvailable) return Promise.resolve(run(null)).then(resolve, reject)
      const waiting = { name, grant }
      queue.push(waiting)
      options.signal?.addEventListener('abort', () => {
        const at = queue.indexOf(waiting)
        if (at < 0) return
        queue.splice(at, 1)
        reject(new DOMException('aborted', 'AbortError'))
      })
    })
  }

  async function query() {
    return { held: [...held].map((name) => ({ name })), pending: queue.map(({ name }) => ({ name })) }
  }

  return {
    tab(): { locks: LockManager; channel: Channel } {
      const listeners = new Set<(event: { data: any }) => void>()
      channels.add(listeners)
      return {
        locks: { request, query } as unknown as LockManager,
        channel: {
          postMessage(data) {
            for (const other of channels) {
              if (other !== listeners) for (const listener of other) queueMicrotask(() => listener({ data: structuredClone(data) }))
            }
          },
          addEventListener: (_, listener) => { listeners.add(listener) },
          removeEventListener: (_, listener) => { listeners.delete(listener) },
          close() { channels.delete(listeners) },
        },
      }
    },
  }
}
