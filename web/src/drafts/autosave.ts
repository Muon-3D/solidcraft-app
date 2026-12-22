import { effect, signal, type ReadonlySignal } from '@preact/signals'
import type { DesignState, ShellEditorPort } from '../editor/port.ts'
import { StoreError, sha256, type Draft, type DraftMeta, type StoreErrorKind } from './model.ts'
import type { DraftStore } from './store.ts'

// Keeps one open design in one draft. An autosave is bound to the editor document it was made
// for: it never writes a different document over that draft.

export const STILL_MS = 800
export const AT_MOST_MS = 4000
/** A snapshot slower than this makes the next one wait ten times as long, up to the limit. */
export const SLOW_SNAPSHOT_MS = 100
export const PACE_LIMIT_MS = 30_000
const HELD_MS = 200
const HELD_LIMIT_MS = 30_000
export const CHECK_MS = 5000
const RETRY_MS = [5000, 15_000, 30_000]

export type SaveFailure = Exclude<StoreErrorKind, 'damaged'> | 'editor'

export type SaveState =
  | { kind: 'empty' } // a new design nobody has changed: there is nothing to keep
  | { kind: 'editing' }
  | { kind: 'saved'; at: number }
  | { kind: 'failed'; reason: SaveFailure }

/** Runs `run` after `ms`, and returns how to cancel it. */
export type SetTimer = (run: () => void, ms: number) => () => void

export const setTimer: SetTimer = (run, ms) => {
  const handle = setTimeout(run, ms)
  return () => clearTimeout(handle)
}

export interface AutosaveOptions {
  port: ShellEditorPort
  store: DraftStore
  now: () => number
  setTimer: SetTimer
  hidden: ReadonlySignal<boolean>
  draft: DraftMeta
  /** The editor's state for this design as it was opened. */
  opened: DesignState
  /** When the draft was last written, if what is open is what is stored. */
  savedAt?: number | null
  /** Write at once: what is open is not stored as it stands (a file, a copy, a recovery). */
  writeNow?: boolean
  onWritten?(draft: Draft): void
  /** True while the person is dragging in the editor. */
  busy?: () => boolean
  /** The editor is now showing a different document, which this autosave will not write. */
  onReplaced?(state: DesignState): void
  /** The stored draft vanished while open. It is being written again. */
  onVanished?(): void
}

export interface Autosave {
  readonly id: string
  readonly state: ReadonlySignal<SaveState>
  /** When a copy was last written, or null if there has never been one. */
  readonly savedAt: ReadonlySignal<number | null>
  /** Writes the design now, and resolves with what was written. */
  flush(): Promise<Draft>
  /** Writes only if there is something not yet written. Rejects if it cannot be. */
  settle(): Promise<void>
  /** Replaces what the draft keeps beside the design, and writes it. */
  update(meta: Partial<DraftMeta>): Promise<Draft>
  /** Holds off while the editor is being given another design; `resume` if that fails. */
  pause(): void
  resume(): Promise<void>
  stop(): void
}

export function createAutosave(options: AutosaveOptions): Autosave {
  const { port, store, now, hidden } = options
  const document = options.opened.documentId
  let meta = options.draft
  let latest = options.opened
  /** The state the newest written copy holds. Null until a copy exists. */
  let durable: DesignState | null = options.savedAt != null ? options.opened : null
  const savedAt = signal<number | null>(options.savedAt ?? null)
  const state = signal<SaveState>(
    options.writeNow ? { kind: 'editing' } : options.savedAt != null ? { kind: 'saved', at: options.savedAt } : { kind: 'empty' })
  let owed = options.writeNow ?? false
  let paused = false
  let changedAt = 0
  let firstAt: number | null = null
  let notBefore = 0
  let heldSince: number | null = null
  let retries = 0
  let stopped = false
  let cancel: (() => void) | undefined
  let cancelCheck: (() => void) | undefined
  let writing: Promise<unknown> = Promise.resolve()

  const behind = () => owed || latest.revision !== (durable ?? options.opened).revision
  const unsaved = () => behind() || state.peek().kind === 'failed'

  function wait(ms: number) {
    cancel?.()
    cancel = options.setTimer(() => { void tick() }, ms)
  }

  function schedule() {
    const at = now()
    // A clock set back must not push the write into the far future.
    changedAt = Math.min(changedAt, at)
    firstAt = Math.min(firstAt ?? at, at)
    notBefore = Math.min(notBefore, at + PACE_LIMIT_MS)
    const due = Math.max(Math.min(changedAt + STILL_MS, firstAt + AT_MOST_MS), notBefore)
    wait(Math.max(0, due - at))
  }

  function changed(next: DesignState) {
    if (stopped || paused) return
    if (next.documentId !== document) return replaced(next)
    const moved = next.revision !== latest.revision
    latest = next
    if (!moved) return
    changedAt = now()
    firstAt ??= changedAt
    // A failure stays on show until a write succeeds.
    if (state.peek().kind !== 'failed') state.value = { kind: 'editing' }
    schedule()
  }

  function replaced(next: DesignState) {
    if (stopped) return
    stop()
    options.onReplaced?.(next)
  }

  function failed(error: unknown) {
    if (stopped || paused) return
    const reason: SaveFailure = error instanceof StoreError && error.kind !== 'damaged' ? error.kind : 'editor'
    state.value = { kind: 'failed', reason }
    // Another writer's copy is not to be fought over.
    if (reason !== 'elsewhere') wait(RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)]!)
  }

  async function tick() {
    if (stopped || paused || !(behind() || state.peek().kind === 'failed')) return
    try {
      const current = await port.state()
      if (stopped || paused) return
      if (current.documentId !== document) return replaced(current)
      latest = current
      const held = options.busy?.() ?? false
      heldSince = held ? (heldSince ?? now()) : null
      // A mouse button that never comes up again must not stop saving for good.
      if (current.inProgress || (held && now() - heldSince! < HELD_LIMIT_MS)) return wait(HELD_MS)
      await write()
    } catch (error) {
      failed(error)
    }
  }

  /** One write at a time. */
  function write(): Promise<Draft> {
    const next = writing.then(async () => {
      // While paused the editor may already hold the next design.
      if (stopped || paused) throw new StoreError('failed', 'This design is no longer open.')
      cancel?.()
      const started = now()
      const snapshot = await port.snapshot()
      const took = now() - started
      if (took > SLOW_SNAPSHOT_MS) notBefore = now() + Math.min(PACE_LIMIT_MS, took * 10)
      if (snapshot.documentId !== document) {
        if (!paused) replaced(snapshot)
        throw new StoreError('failed', 'The editor changed to another design.')
      }
      const draft: Draft = {
        ...meta,
        name: snapshot.name, format: snapshot.format, bytes: snapshot.bytes, sha256: await sha256(snapshot.bytes),
        revision: snapshot.revision, savedAt: now(),
      }
      if (stopped) throw new StoreError('failed', 'This design is no longer open.')
      const { found } = await store.put(draft)
      if (!found && savedAt.peek() !== null) options.onVanished?.()
      durable = { documentId: document, revision: snapshot.revision, inProgress: false }
      owed = false
      savedAt.value = draft.savedAt
      retries = 0
      if (latest.revision < snapshot.revision) latest = durable
      options.onWritten?.(draft)
      await port.markSaved(snapshot.revision).catch(() => false)
      // Ask again: an edit made while writing may not have been reported yet.
      const current = await port.state().catch(() => null)
      if (stopped) return draft
      if (current && current.documentId === document) latest = current
      if (behind()) {
        state.value = { kind: 'editing' }
        changedAt = firstAt = now()
        schedule()
      } else {
        firstAt = null
        state.value = { kind: 'saved', at: draft.savedAt }
      }
      return draft
    })
    writing = next.catch(() => {})
    return next
  }

  async function flush(): Promise<Draft> {
    try {
      return await write()
    } catch (error) {
      failed(error)
      throw error
    }
  }

  // While all looks well, make sure the copy is still there.
  function check() {
    cancelCheck = options.setTimer(async () => {
      if (stopped) return
      if (!paused && state.peek().kind === 'saved' && !(await store.has(meta.id).catch(() => true))) {
        if (stopped) return
        options.onVanished?.()
        savedAt.value = null
        durable = null
        state.value = { kind: 'editing' }
        await flush().catch(() => {})
      }
      if (!stopped) check()
    }, CHECK_MS)
  }

  const unsubscribe = port.onChange(changed)
  const unwatch = effect(() => {
    if (hidden.value && !stopped && unsaved()) queueMicrotask(() => { if (!stopped) flush().catch(() => {}) })
  })
  check()
  if (options.writeNow) wait(0)

  function stop() {
    stopped = true
    cancel?.()
    cancelCheck?.()
    unsubscribe()
    unwatch()
  }

  return {
    id: meta.id,
    state,
    savedAt,
    flush,
    async settle() {
      let current: DesignState | null = null
      try {
        current = await port.state()
      } catch (error) {
        if (unsaved()) throw error
        return
      }
      if (current.documentId === document) latest = current
      if (unsaved()) await flush()
      if (behind()) throw new StoreError('failed', 'The design is still changing.')
    },
    async update(next) {
      meta = { ...meta, ...next, id: meta.id }
      return flush()
    },
    pause() {
      paused = true
      cancel?.()
    },
    async resume() {
      paused = false
      const current = await port.state().catch(() => null)
      if (current) changed(current)
      if (behind() || state.peek().kind === 'failed') schedule()
    },
    stop,
  }
}
