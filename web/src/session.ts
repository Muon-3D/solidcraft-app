import { computed, effect, signal, type ReadonlySignal } from '@preact/signals'
import { createAutosave, setTimer as realTimer, type Autosave, type SaveState, type SetTimer } from './drafts/autosave.ts'
import type { TabLocks } from './drafts/lock.ts'
import { metaOf, newMeta, type DraftHead, type DraftMeta } from './drafts/model.ts'
import type { DraftStore } from './drafts/store.ts'
import type { DesignState, ShellEditorPort } from './editor/port.ts'

// What the person is doing, apart from how it is drawn.

export interface Question {
  title: string
  body: string
  yes: string
  run(): void
  extra?: { label: string; run(): void }
}
export interface Notice { text: string; tone: 'info' | 'danger'; id: number }
export interface Earlier { head: DraftHead; copies: DraftHead[] }
interface Intent {
  /** The stored draft this will open, whose lock is held meanwhile. */
  id?: string
  label: string
  failed: string
  run(): Promise<void>
  /** Gives back what the intent was holding, when it will not run. */
  drop?(): void
}
/** What the editor has just been given. */
interface Loaded { meta: DraftMeta; name: string; opened: DesignState; savedAt?: number; writeNow?: boolean }

export const NEW_NAME = 'Untitled'
export const OPEN_LIMIT = 256 * 1024 * 1024

export interface SessionDeps {
  download(fileName: string, bytes: Uint8Array<ArrayBuffer>): void
  /** A screen too small to model on. */
  small(): boolean
  store: DraftStore
  locks: TabLocks
  hidden?: ReadonlySignal<boolean>
  /** True while the person is dragging in the editor. */
  busy?(): boolean
  now?: () => number
  setTimer?: SetTimer
  /** Asks the browser not to clear the drafts when it is short of space. */
  persist?(): void
}

export const fileName = (name: string, extension: string) =>
  (name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '') || NEW_NAME) + '.' + extension

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function createSession(port: ShellEditorPort, deps: SessionDeps) {
  const { store, locks } = deps
  const hidden = deps.hidden ?? signal(false)
  /** Accounts arrive with W4. Until then every draft is made signed out. */
  const owner = signal<string | null>(null)
  const view = signal<'home' | 'editor'>('home')
  const current = signal<{ meta: DraftMeta; name: string; autosave: Autosave } | null>(null)
  const design = computed(() => current.value && { id: current.value.meta.id, name: current.value.name })
  const saveState = computed<SaveState | null>(() => current.value?.autosave.state.value ?? null)
  /** True while there is something in the editor that no draft holds. */
  const dirty = computed(() => saveState.value !== null && saveState.value.kind !== 'saved' && saveState.value.kind !== 'empty')
  const drafts = signal<DraftHead[] | null>(null)
  const storeTrouble = signal<string | null>(null)
  const earlier = signal<Earlier | null>(null)
  const pending = signal<Intent | null>(null)
  const working = signal(false)
  /** The design is being swapped or handed to another tab: nothing may be typed into it. */
  const frozen = signal(false)
  /** After a stop, what is known to be kept of the design that was open. */
  const recovering = signal<{ id: string; name: string } | null>(null)
  const question = signal<Question | null>(null)
  const notice = signal<Notice | null>(null)
  /** True once this frame has been ready, to tell "stopped" from "couldn't start". */
  const wasReady = signal(false)
  let notices = 0
  /** The stored draft being loaded into the editor right now. */
  let loading: string | null = null
  let persisted = false
  /** Raised when the editor is replaced, so an answer still owed by the old one says nothing. */
  let era = 0

  const say = (text: string, tone: Notice['tone'] = 'info') => { notice.value = { text, tone, id: ++notices } }
  const reason = (error: unknown) => String((error as Error)?.message ?? error).replace(/\.+\s*$/, '')

  async function refresh() {
    try {
      drafts.value = await store.list(owner.peek())
      storeTrouble.value = null
    } catch (error) {
      storeTrouble.value = reason(error)
    }
  }

  store.onGone((why) => {
    say(why === 'upgraded'
      ? 'A newer version of this page is open. Reload this one to go on saving.'
      : 'This browser’s storage was cleared or closed. Designs kept here may be gone.', 'danger')
    void refresh()
  })
  void store.prune().catch(() => {}).then(refresh)

  /** Keeps the design now in the editor. */
  function begin({ meta, name, opened, savedAt, writeNow }: Loaded) {
    const autosave: Autosave = createAutosave({
      port, store, hidden, opened, savedAt, writeNow,
      draft: meta,
      busy: deps.busy,
      now: deps.now ?? Date.now,
      setTimer: deps.setTimer ?? realTimer,
      onWritten(draft) {
        const open = current.peek()
        if (open?.autosave === autosave && open.name !== draft.name) current.value = { ...open, name: draft.name }
        if (!persisted) {
          persisted = true
          deps.persist?.()
        }
        if (view.peek() === 'home') void refresh()
      },
      onReplaced(state) {
        const open = current.peek()
        if (open?.autosave !== autosave) return
        const unsaved = dirty.peek()
        say(`The editor opened another design. ${open.name} is kept on this device${unsaved ? ', without its last changes' : ''}.`,
          unsaved ? 'danger' : 'info')
        locks.release(open.meta.id)
        const next = newMeta(owner.peek())
        void locks.acquire(next.id)
        begin({ meta: next, name: NEW_NAME, opened: state, writeNow: true })
      },
      onVanished() {
        say(`This browser’s storage was cleared. ${current.peek()?.name ?? 'This design'} is being saved again; other designs kept here may be gone.`, 'danger')
        void refresh()
      },
    })
    current.value = { meta, name, autosave }
  }

  /** Lets go of the design in the editor, keeping whatever has been written of it. */
  function end() {
    const open = current.peek()
    if (!open) return
    open.autosave.stop()
    locks.release(open.meta.id)
    current.value = null
  }

  /** One editor action at a time; a failure is said, never swallowed. False if it could not start. */
  function act(failed: string, run: () => Promise<void>): boolean {
    if (working.peek()) return false
    working.value = true
    const mine = era
    void (async () => {
      try {
        await run()
      } catch (error) {
        if (mine !== era) return
        say(`${failed}: ${reason(error)}.`, 'danger')
        if (!current.peek()) view.value = 'home'
      } finally {
        if (mine === era) working.value = false
      }
    })()
    return true
  }

  /** Raised when who is signed in changes: nothing chosen before then may still arrive. */
  let owners = 0
  /** The load now under way in the editor, and how to give back what it holds. */
  let inFlight: { drop?: () => void } | null = null
  /** The label of the last design given to the editor. */
  let opening = ''

  function perform(intent: Intent) {
    opening = intent.label
    if (!act(intent.failed, intent.run)) intent.drop?.()
  }

  effect(() => {
    if (port.progress.value.phase !== 'ready') return
    queueMicrotask(() => {
      wasReady.value = true
      const next = pending.peek()
      if (!next) return
      pending.value = null
      perform(next)
    })
  })

  /** Runs now, or waits for the editor. A later choice replaces a waiting one. */
  function want(intent: Intent) {
    view.value = 'editor'
    if (deps.small()) return intent.drop?.()
    port.start()
    pending.peek()?.drop?.()
    pending.value = null
    if (port.progress.peek().phase === 'ready') perform(intent)
    else pending.value = intent
  }

  /**
   * Gives the editor another design. The one in it is written first; if it cannot be, the person
   * decides. If the new one does not load, the old one stays.
   */
  async function replace(load: () => Promise<Loaded>, discard: boolean, retry: () => void, drop?: () => void) {
    const chosen = owners
    const old = current.peek()
    if (old && !discard) {
      try {
        await old.autosave.settle()
      } catch {
        drop?.()
        question.value = {
          title: `${old.name} is not saved`,
          body: 'Its latest changes may not be saved in this browser. Download it first, or they may be lost.',
          yes: 'Discard changes',
          run: retry,
          extra: { label: 'Download it', run: download },
        }
        return
      }
    }
    if (chosen !== owners) return drop?.()
    old?.autosave.pause()
    frozen.value = true
    const mine = era
    inFlight = { drop }
    let next: Loaded
    try {
      next = await load()
    } catch (error) {
      if (mine === era) await old?.autosave.resume()
      drop?.()
      throw error
    } finally {
      if (mine === era) {
        frozen.value = false
        inFlight = null
      }
    }
    // The editor was restarted while this loaded: what it loaded is gone.
    if (mine !== era) return drop?.()
    old?.autosave.stop()
    if (old && old.meta.id !== next.meta.id) locks.release(old.meta.id)
    recovering.value = null
    begin(next)
    view.value = 'editor'
  }

  function newIntent(discard = false): Intent {
    const meta = newMeta(owner.peek())
    return {
      label: 'Starting a new design',
      failed: 'Could not start a new design',
      drop: () => locks.release(meta.id),
      run: () => replace(async () => {
        await locks.acquire(meta.id)
        await port.run('file.new', { name: NEW_NAME })
        return { meta, name: NEW_NAME, opened: await port.state() }
      }, discard, () => want(newIntent(true)), () => locks.release(meta.id)),
    }
  }

  type FileLike = { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }

  function fileIntent(file: FileLike, discard = false): Intent {
    const name = file.name.replace(/\.(sc|json)$/i, '') || NEW_NAME
    const meta = newMeta(owner.peek())
    return {
      label: `Opening ${name}`,
      failed: `Could not open ${file.name}${current.peek() ? ' (your current design is unchanged)' : ''}`,
      drop: () => locks.release(meta.id),
      run: () => replace(async () => {
        await locks.acquire(meta.id)
        const bytes = new Uint8Array(await file.arrayBuffer())
        // A .sc file may hold plain JSON; go by what is in it.
        const first = bytes.subarray(0, 64).find((byte) => byte > 32 && byte < 0x80)
        const opened = await port.open({ bytes, format: first === 0x7b ? 'json' : 'sc', name })
        return { meta, name, opened, writeNow: true }
      }, discard, () => want(fileIntent(file, true)), () => locks.release(meta.id)),
    }
  }

  const damagedText = (name: string, at: number) =>
    `The newest copy of ${name} could not be read. This is the copy from ${clock(at)}; later changes are lost.`

  /** Opens a stored draft whose lock this tab already holds. */
  function draftIntent(id: string, name: string, discard = false): Intent {
    const drop = () => { if (current.peek()?.meta.id !== id) locks.release(id) }
    return {
      id,
      label: `Opening ${name}`,
      failed: `Could not open ${name}`,
      drop,
      run: () => replace(async () => {
        if (!(await locks.acquire(id))) throw new Error('It is open in another tab')
        // Read only now that the lock is held: the last holder may have just written.
        const draft = await store.read(id, { claim: true })
        if (!draft) {
          void refresh()
          throw new Error('It is no longer in this browser')
        }
        loading = id
        const opened = await port.open({ bytes: draft.bytes, format: draft.format, name: draft.name }).finally(() => { loading = null })
        if (draft.damaged) say(damagedText(draft.name, draft.savedAt), 'danger')
        else if (draft.midEdit) {
          say(`${draft.name} was last saved while a feature was being edited. The copy from before is under Earlier copies.`, 'danger')
        }
        return { meta: metaOf(draft), name: draft.name, opened, savedAt: draft.savedAt, writeNow: !!draft.damaged }
      }, discard, () => { void openDraft(id, name, true) }, drop),
    }
  }

  /** A new draft made from a stored one, or from one of its earlier copies. */
  function copyIntent(id: string, seq: number | undefined, name: string, discard = false): Intent {
    const meta = newMeta(owner.peek())
    return {
      label: `Opening a copy of ${name}`,
      failed: `Could not open a copy of ${name}`,
      drop: () => locks.release(meta.id),
      run: () => replace(async () => {
        const source = seq === undefined ? await store.read(id) : await store.readCopy(id, seq)
        if (!source) throw new Error('It is no longer in this browser')
        await locks.acquire(meta.id)
        const copy = `${source.name} (copy)`
        const opened = await port.open({ bytes: source.bytes, format: source.format, name: copy })
        if ('damaged' in source) say(damagedText(source.name, source.savedAt), 'danger')
        return { meta, name: copy, opened, writeNow: true }
      }, discard, () => want(copyIntent(id, seq, name, true)), () => locks.release(meta.id)),
    }
  }

  async function openDraft(id: string, name: string, discard = false) {
    if (current.peek()?.meta.id === id) {
      view.value = 'editor'
      return
    }
    if (deps.small()) {
      view.value = 'editor'
      return
    }
    if (await locks.acquire(id)) return want(draftIntent(id, name, discard))
    const copy = () => want(copyIntent(id, undefined, name))
    question.value = {
      title: `${name} is open in another tab`,
      body: 'Take it over once that tab has saved it, or work on a separate copy.',
      yes: 'Take over',
      extra: { label: 'Open a copy', run: copy },
      run: () => {
        void locks.takeOver(id).then((answer) => {
          if (answer === 'taken') return want(draftIntent(id, name))
          question.value = {
            title: `${name} stayed in the other tab`,
            body: answer === 'refused'
              ? 'That tab could not save it, so it kept it. A copy here has the last saved changes only.'
              : 'That tab did not answer. A copy here has the last saved changes only.',
            yes: 'Open a copy',
            run: copy,
          }
        })
      },
    }
  }

  locks.onTakeover(async (id, stillWanted) => {
    const open = current.peek()
    if (open?.meta.id !== id) {
      // Half way into the editor: not to be given away now.
      if (loading === id) return false
      // Otherwise nothing is unsaved: at most a choice still waiting for the editor is dropped.
      if (pending.peek()?.id === id) {
        pending.value = null
        recovering.value = null
      }
      return true
    }
    frozen.value = true
    try {
      // Always asked, even of an editor that looks stopped: it may come back with the work.
      await open.autosave.settle()
      // The other tab may have stopped waiting while that was written.
      if (!(await stillWanted())) return false
      end()
      view.value = 'home'
      say(`${open.name} is now open in another tab.`)
      void refresh()
      return true
    } catch {
      say(`Another tab asked for ${open.name}, but it could not be saved, so it stays here.`, 'danger')
      return false
    } finally {
      frozen.value = false
    }
  })

  async function downloadDraft(id: string, seq?: number) {
    try {
      const draft = seq === undefined ? await store.read(id) : await store.readCopy(id, seq)
      if (!draft) throw new Error('It is no longer in this browser')
      const file = fileName(draft.name, draft.format)
      deps.download(file, draft.bytes)
      if ('damaged' in draft) say(damagedText(draft.name, draft.savedAt), 'danger')
      else say(`Downloaded ${file}.`)
    } catch (error) {
      say(`Could not download it: ${reason(error)}.`, 'danger')
    }
  }

  function download() {
    act('Could not download the design', async () => {
      const snapshot = await port.snapshot()
      const file = fileName(snapshot.name, snapshot.format)
      deps.download(file, snapshot.bytes)
      say(`Downloaded ${file}.`)
    })
  }

  async function remove(head: DraftHead) {
    const isOpen = current.peek()?.meta.id === head.id
    if (!isOpen && !(await locks.acquire(head.id))) {
      say(`${head.name} is open in another tab. Close it there before deleting it.`, 'danger')
      return
    }
    let chosen = false
    question.value = {
      title: `Delete ${head.name}?`,
      body: 'It is removed from this device, with its earlier copies. This cannot be undone.',
      yes: 'Delete',
      extra: { label: 'Download it first', run: () => { void downloadDraft(head.id).then(release) } },
      run: () => {
        chosen = true
        void (async () => {
          // Asked again: another tab may have taken it while the question was up.
          if (!(await locks.acquire(head.id))) return say(`${head.name} is open in another tab. It was not deleted.`, 'danger')
          if (current.peek()?.meta.id === head.id) {
            current.peek()!.autosave.stop()
            current.value = null
          }
          try {
            await store.remove(head.id)
            say(`Deleted ${head.name}.`)
          } catch (error) {
            say(`Could not delete ${head.name}: ${reason(error)}.`, 'danger')
          }
          locks.release(head.id)
          await refresh()
        })()
      },
    }
    const release = () => { if (!chosen && !isOpen) locks.release(head.id) }
    cancels.set(question.value, release)
  }

  const cancels = new WeakMap<Question, () => void>()

  return {
    port, view, design, dirty, saveState, drafts, storeTrouble, earlier, pending, working, frozen, recovering,
    question, notice, wasReady, say, refresh, openDraft, download, downloadDraft, remove,
    savedAt: () => current.peek()?.autosave.savedAt.peek() ?? null,
    usage: () => store.usage(),
    async deleteCheckpoints() {
      try {
        await store.prune(true)
        say('Old checkpoints deleted.')
      } catch (error) {
        say(`Could not delete them: ${reason(error)}.`, 'danger')
      }
    },
    home() {
      view.value = 'home'
      current.peek()?.autosave.settle().catch(() => {})
      void refresh()
    },
    resume() { if (current.peek()) view.value = 'editor' },
    flush() { return current.peek()?.autosave.settle().catch(() => {}) },
    cancel() {
      const asked = question.peek()
      question.value = null
      if (asked) cancels.get(asked)?.()
    },

    newDesign() { want(newIntent()) },

    owner: computed(() => owner.value),
    /**
     * Says who is signed in (W4). A signed-out design in the editor becomes theirs with `keep`;
     * otherwise, and always for another account's, it is written and closed. False, with nothing
     * changed, when it cannot be written.
     */
    async setOwner(next: string | null, openDesign: 'keep' | 'close'): Promise<boolean> {
      if (next === owner.peek()) return true
      owners += 1
      const open = current.peek()
      const reown = openDesign === 'keep' && next !== null && open?.meta.owner === null
      // Half way through a load the old design is already written (or given up), and the
      // editor is about to show another: restarting it is the only way to cancel that.
      const cancelled = inFlight
      if (cancelled) {
        era += 1
        inFlight = null
        working.value = false
        frozen.value = false
        wasReady.value = false
        cancelled.drop?.()
        if (reown) await open!.autosave.keep({ owner: next }).catch(() => {})
        end()
        view.value = 'home'
        port.restart()
        say(`${opening} was cancelled, because the account changed.`)
      } else if (open) {
        frozen.value = true
        try {
          // Written first: a failure must leave the owner as it was.
          await open.autosave.settle()
          if (reown) await open.autosave.keep({ owner: next })
        } catch (error) {
          say(`${open.name} could not be saved: ${reason(error)}. Nothing was changed.`, 'danger')
          return false
        } finally {
          frozen.value = false
        }
        if (reown) current.value = { ...current.peek()!, meta: { ...open.meta, owner: next } }
        else {
          end()
          view.value = 'home'
        }
      }
      // Anything still waiting was chosen by the last owner.
      pending.peek()?.drop?.()
      pending.value = null
      recovering.value = null
      earlier.value = null
      question.value = null
      drafts.value = null
      owner.value = next
      await refresh()
      return true
    },

    openFile(file: FileLike) {
      if (file.size > OPEN_LIMIT) return say(`${file.name} is larger than 256 MB, the most the editor can open.`, 'danger')
      want(fileIntent(file))
    },

    openCopy(id: string, name: string, seq?: number) {
      earlier.value = null
      want(copyIntent(id, seq, name))
    },

    async showEarlier(head: DraftHead) {
      try {
        earlier.value = { head, copies: await store.checkpoints(head.id) }
      } catch (error) {
        say(`Could not read earlier copies: ${reason(error)}.`, 'danger')
      }
    },

    rename(next: string) {
      const name = next.trim()
      const open = current.peek()
      if (!name || !open || name === open.name) return
      act('Could not rename the design', async () => {
        await port.run('component.rename', { component: 0, name })
        const now = current.peek()
        if (now?.meta.id === open.meta.id) current.value = { ...now, name }
      })
    },

    undo() { act('Could not undo', async () => { await port.run('edit.undo') }) },
    redo() { act('Could not redo', async () => { await port.run('edit.redo') }) },

    preferences() {
      view.value = 'editor'
      act('Could not open preferences', () => port.preferences())
    },

    /** After a failure or a stop. After a stop the last saved draft is opened again. */
    reopen(compatibility = false) {
      const stopped = wasReady.peek()
      wasReady.value = false
      era += 1
      // A first design still loading when the editor stopped: nothing is left to show for it.
      const lost = !current.peek() && !pending.peek() && working.peek() ? opening : null
      working.value = false
      frozen.value = false
      const open = current.peek()
      if (lost) {
        view.value = 'home'
        say(`${lost} did not finish, and the editor was restarted.`, 'danger')
      }
      if (open) {
        open.autosave.stop()
        current.value = null
        const kept = open.autosave.savedAt.peek() !== null
        if (kept && !pending.peek()) {
          recovering.value = { id: open.meta.id, name: open.name }
          pending.value = draftIntent(open.meta.id, open.name)
        } else {
          locks.release(open.meta.id)
          if (!pending.peek()) view.value = 'home'
        }
      }
      port.restart({ compatibility })
      if (stopped) void refresh()
    },
  }
}
export type Session = ReturnType<typeof createSession>
