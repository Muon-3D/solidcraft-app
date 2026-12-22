import { effect, signal, type ReadonlySignal } from '@preact/signals'
import { sameState, type DesignState, type ShellEditorPort } from '../editor/port.ts'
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
/** How long a command or a drag may hold off a write, and how long `settle` waits for one. */
export const BUSY_LIMIT_MS = 30_000
/** After something is typed or clicked, when to look whether it changed anything. */
const LOOK_MS = 200
/** Long enough for the editor to draw a frame, and so to handle a click it had not yet. */
const FRAME_MS = 50
const HOLD_MS = 30 * 24 * 3600_000
const RETRY_MS = [5000, 15_000, 30_000]

export type SaveFailure = Exclude<StoreErrorKind, 'damaged'> | 'editor'

export type SaveState =
  | { kind: 'empty' } // a new design nobody has changed: there is nothing to keep
  | { kind: 'editing' }
  | { kind: 'saved'; at: number }
  | { kind: 'midEdit'; at: number } // written while a feature was open, so rolled back to it
  | { kind: 'unfinished'; at: number } // the editor has been working too long to have it all written
  | { kind: 'unsure'; at: number } // written, but the editor cannot say whether that is all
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
  /** Resolves once the editor has had time to draw a frame. */
  frame?: () => Promise<void>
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
  /** Changes what the draft keeps beside the design, without writing the design. */
  keep(meta: Partial<DraftMeta>): Promise<void>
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

  /** Since when the editor has had work or a drag under way. */
  let busySince: number | null = null
  /** Something was done in the editor and it has not been asked since. */
  let looking = false
  const frame = options.frame ?? (() => new Promise<void>((resolve) => setTimeout(resolve, FRAME_MS)))
  /** The newest copy written with no feature open. */
  let cleanSeq: number | null = null
  /** The copy held while a feature is edited. */
  let heldSeq: number | null = null
  let storedMidEdit = false

  const behind = () => owed || latest.revision !== (durable ?? options.opened).revision
  const busy = (of: DesignState) => of.inProgress || of.computing === true
  const unsaved = () => behind() || state.peek().kind === 'failed'

  /** What may be said once `latest` is all written: "saved" only when the editor says it is idle. */
  function rest() {
    const at = savedAt.peek()
    if (at === null) state.value = { kind: 'empty' }
    else if (latest.computing === null) state.value = { kind: 'unsure', at }
    else if (latest.featureEditing) state.value = { kind: 'midEdit', at }
    else state.value = { kind: 'saved', at }
  }

  /** Takes in what the editor says now. */
  function note(next: DesignState) {
    // A feature has just been opened: what was written before it is not to be written away.
    if (next.featureEditing && !latest.featureEditing) hold()
    latest = next
    if (!busy(next)) busySince = null
    else busySince = Math.min(busySince ?? now(), now())
  }

  const sleep = (ms: number) => new Promise<void>((resolve) => { options.setTimer(resolve, ms) })

  /** In line with the writes, so that it is done before the next one can drop the copy. */
  function hold() {
    writing = writing.then(async () => {
      if (stopped) return
      heldSeq = await store.holdBeforeEdit(meta.id, cleanSeq, now() + HOLD_MS)
    }).catch(() => {})
  }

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
    const was = busySince !== null
    note(next)
    const failing = state.peek().kind === 'failed'
    // The feature was closed: write the whole design again, changed or not.
    if (storedMidEdit && !next.featureEditing) {
      owed = true
      changedAt = now()
      firstAt ??= changedAt
      if (!failing) state.value = { kind: 'editing' }
      schedule()
    } else if (moved) {
      changedAt = now()
      firstAt ??= changedAt
      // A failure stays on show until a write succeeds.
      if (!failing && state.peek().kind !== 'unfinished') state.value = { kind: 'editing' }
      schedule()
    } else if (busy(next)) {
      if (!was && !failing) {
        state.value = { kind: 'editing' }
        wait(HELD_MS)
      }
    } else if (!behind() && !failing) rest()
    else if (was && !failing) schedule()
  }

  function activity() {
    if (stopped || paused) return
    looking = true
    const kind = state.peek().kind
    if (kind !== 'saved' && kind !== 'empty' && kind !== 'unsure') return
    state.value = { kind: 'editing' }
    wait(LOOK_MS)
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
    const kind = state.peek().kind
    if (stopped || paused || !(behind() || looking || busySince !== null || kind === 'failed')) return
    try {
      const current = await port.state()
      if (stopped || paused) return
      if (current.documentId !== document) return replaced(current)
      note(current)
      looking = false
      const held = options.busy?.() ?? false
      heldSince = held ? (heldSince ?? now()) : null
      // Neither a button that never comes up nor work that never ends may stop saving for good.
      if (busy(current)) {
        if (now() - busySince! < BUSY_LIMIT_MS) return wait(HELD_MS)
        // Nothing new since that was said: only look again.
        if (!behind() && state.peek().kind === 'unfinished') return wait(1000)
      } else if (held && now() - heldSince! < HELD_LIMIT_MS) return wait(HELD_MS)
      if (!behind() && !busy(current) && state.peek().kind !== 'failed') return rest()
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
      const before = await port.state().catch(() => null)
      if (before && before.documentId === document && !paused) note(before)
      const midEdit = latest.featureEditing === true
      if (midEdit && heldSeq === null) heldSeq = await store.holdBeforeEdit(meta.id, cleanSeq, now() + HOLD_MS)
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
        revision: snapshot.revision, savedAt: now(), midEdit,
      }
      if (stopped) throw new StoreError('failed', 'This design is no longer open.')
      const { found, seq, kept } = await store.put(draft)
      // What the store has beside the design may be newer than what is held here.
      Object.assign(draft, kept)
      meta = { ...meta, ...kept }
      storedMidEdit = midEdit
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
      if (current && current.documentId === document) note(current)
      if (current && !midEdit && !current.featureEditing) {
        cleanSeq = seq
        // Held by this page, and no longer the only whole copy.
        if (heldSeq !== null) {
          await store.holdBeforeEdit(meta.id, heldSeq, null).catch(() => {})
          heldSeq = null
        }
      }
      if (!current) {
        state.value = { kind: 'unsure', at: draft.savedAt }
      } else if (busy(latest)) {
        const long = now() - busySince! >= BUSY_LIMIT_MS
        state.value = long ? { kind: 'unfinished', at: draft.savedAt } : { kind: 'editing' }
        wait(long ? 1000 : HELD_MS)
      } else if (behind()) {
        state.value = { kind: 'editing' }
        changedAt = firstAt = now()
        schedule()
      } else {
        firstAt = null
        rest()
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
      // Also learns what was changed beside the design, to write it again should the draft go.
      const kept = await store.beside(meta.id).catch(() => undefined)
      if (kept) meta = { ...meta, ...kept }
      if (!stopped && !paused && kept === null && ['saved', 'unsure', 'midEdit'].includes(state.peek().kind)) {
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
  const unheard = port.onActivity?.(activity)
  // A design opened in an editor that cannot say, or is already at work, is not called saved.
  if (!options.writeNow && savedAt.peek() !== null) {
    note(options.opened)
    if (busy(latest)) {
      state.value = { kind: 'editing' }
      wait(HELD_MS)
    } else rest()
  }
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
    unheard?.()
    unwatch()
  }

  return {
    id: meta.id,
    state,
    savedAt,
    flush,
    async settle() {
      const started = now()
      let waited = 0
      for (;;) {
        // No answer is not "nothing changed": this rejects.
        const current = await port.state()
        if (current.documentId !== document) break
        note(current)
        looking = false
        if (!busy(current)) {
          // It answers before it handles the clicks of the same frame: ask again after one.
          await frame()
          const again = await port.state()
          if (again.documentId !== document) break
          note(again)
          // Something was still to be handled: the frame has been waited, so just look again.
          if (!sameState(current, again) && now() - started < BUSY_LIMIT_MS) continue
          if (!busy(again)) break
        }
        // A long command is waited for, so that what it makes is written.
        if (Math.max(waited, now() - started) >= BUSY_LIMIT_MS) break
        await sleep(HELD_MS)
        waited += HELD_MS
      }
      if (unsaved() || busy(latest)) await flush()
      if (latest.computing === null) throw new StoreError('failed', 'The editor cannot say whether it has finished.')
      if (busy(latest)) {
        if (savedAt.peek() !== null) state.value = { kind: 'unfinished', at: savedAt.peek()! }
        throw new StoreError('failed', 'The editor is still working.')
      }
      if (behind()) throw new StoreError('failed', 'The design is still changing.')
      if (latest.featureEditing) {
        rest()
        throw new StoreError('failed', 'A feature is being edited.')
      }
    },
    keep(next) {
      const done = writing.then(async () => {
        const { id: _, ...patch } = next
        await store.patch(meta.id, patch)
        meta = { ...meta, ...next, id: meta.id }
      })
      writing = done.catch(() => {})
      return done
    },
    async update(next) {
      meta = { ...meta, ...next, id: meta.id }
      // A draft already stored takes this on its own: a write of the design never changes it.
      const { id: _, ...patch } = next
      await store.patch(meta.id, patch)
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
