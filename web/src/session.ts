import { computed, effect, signal } from '@preact/signals'
import type { DesignState, ShellEditorPort } from './editor/port.ts'

// What the person is doing, apart from how it is drawn. Local drafts and recovery are not here
// yet: until they are, a design is kept only by downloading it, and the shell says so.

export interface Question { title: string; body: string; yes: string; run(): void }
export interface Notice { text: string; tone: 'info' | 'danger'; id: number }
interface Intent { label: string; run(): Promise<void>; failed: string }

export const NEW_NAME = 'Untitled'
export const OPEN_LIMIT = 256 * 1024 * 1024

export interface SessionDeps {
  download(fileName: string, bytes: Uint8Array<ArrayBuffer>): void
  /** A screen too small to model on. */
  small(): boolean
}

export const fileName = (name: string, extension: string) =>
  (name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '') || NEW_NAME) + '.' + extension

export function createSession(port: ShellEditorPort, deps: SessionDeps) {
  const view = signal<'home' | 'editor'>('home')
  const design = signal<{ name: string } | null>(null)
  const latest = signal<number | null>(null)
  const clean = signal<number | null>(null)
  const pending = signal<Intent | null>(null)
  const working = signal(false)
  const question = signal<Question | null>(null)
  const notice = signal<Notice | null>(null)
  /** True once this frame has been ready, to tell "stopped" from "couldn't start". */
  const wasReady = signal(false)
  const dirty = computed(() => design.value !== null && latest.value !== clean.value)
  let notices = 0
  /** Raised when the editor is replaced, so an answer still owed by the old one says nothing. */
  let era = 0

  const say = (text: string, tone: Notice['tone'] = 'info') => { notice.value = { text, tone, id: ++notices } }
  const reason = (error: unknown) => String((error as Error)?.message ?? error).replace(/\.+\s*$/, '')

  port.onChange((state: DesignState) => { latest.value = state.revision })

  /** One editor action at a time; a failure is said, never swallowed. */
  async function act(failed: string, run: () => Promise<void>) {
    if (working.peek()) return
    working.value = true
    const mine = era
    try {
      await run()
    } catch (error) {
      if (mine !== era) return
      say(`${failed}: ${reason(error)}.`, 'danger')
      if (!design.peek()) view.value = 'home'
    } finally {
      if (mine === era) working.value = false
    }
  }

  effect(() => {
    if (port.progress.value.phase !== 'ready') return
    queueMicrotask(() => {
      wasReady.value = true
      const next = pending.peek()
      if (!next) return
      pending.value = null
      void act(next.failed, next.run)
    })
  })

  /** Runs now, or waits for the editor. A later choice replaces a waiting one. */
  function want(intent: Intent) {
    view.value = 'editor'
    if (deps.small()) return
    port.start()
    if (port.progress.peek().phase === 'ready') void act(intent.failed, intent.run)
    else pending.value = intent
  }

  /** Asks before a change that would throw away work not yet downloaded. */
  function guard(run: () => void) {
    if (!dirty.peek()) return run()
    question.value = {
      title: `Discard changes to ${design.peek()!.name}?`,
      body: 'They have not been downloaded, and cannot be brought back.',
      yes: 'Discard changes',
      run,
    }
  }

  function adopt(state: DesignState, name: string) {
    design.value = { name }
    latest.value = state.revision
    clean.value = state.revision
    view.value = 'editor'
  }

  function forget() {
    design.value = null
    latest.value = null
    clean.value = null
  }

  return {
    port, view, design, dirty, pending, working, question, notice, wasReady, say,
    home() { view.value = 'home' },
    resume() { if (design.peek()) view.value = 'editor' },

    newDesign() {
      guard(() => want({
        label: `Starting a new design`,
        failed: 'Could not start a new design',
        async run() {
          await port.run('file.new', { name: NEW_NAME })
          adopt(await port.state(), NEW_NAME)
        },
      }))
    },

    openFile(file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }) {
      const name = file.name.replace(/\.(sc|json)$/i, '') || NEW_NAME
      if (file.size > OPEN_LIMIT) return say(`${file.name} is larger than 256 MB, the most the editor can open.`, 'danger')
      guard(() => want({
        label: `Opening ${name}`,
        failed: `Could not open ${file.name}${design.peek() ? ' (your current design is unchanged)' : ''}`,
        async run() {
          const bytes = new Uint8Array(await file.arrayBuffer())
          // A .sc file may hold plain JSON; go by what is in it.
          const first = bytes.subarray(0, 64).find((byte) => byte > 32 && byte < 0x80)
          adopt(await port.open({ bytes, format: first === 0x7b ? 'json' : 'sc', name }), name)
        },
      }))
    },

    rename(next: string) {
      const name = next.trim()
      if (!name || name === design.peek()?.name) return
      void act('Could not rename the design', async () => {
        await port.run('component.rename', { component: 0, name })
        design.value = { name }
        latest.value = (await port.state()).revision
      })
    },

    undo() { void act('Could not undo', async () => { await port.run('edit.undo') }) },
    redo() { void act('Could not redo', async () => { await port.run('edit.redo') }) },

    download() {
      void act('Could not download the design', async () => {
        const snapshot = await port.snapshot()
        const file = fileName(snapshot.name, snapshot.format)
        deps.download(file, snapshot.bytes)
        design.value = { name: snapshot.name }
        if (await port.markSaved(snapshot.revision)) {
          latest.value = clean.value = snapshot.revision
          say(`Downloaded ${file}.`)
        } else {
          latest.value = (await port.state()).revision
          say(`Downloaded ${file}. The design changed while it was saving; download again to include the change.`)
        }
      })
    },

    preferences() {
      view.value = 'editor'
      void act('Could not open preferences', () => port.preferences())
    },

    /** After a failure or a stop. A stopped editor's design is gone; a waiting choice stays. */
    reopen(compatibility = false) {
      const stopped = wasReady.peek()
      wasReady.value = false
      era += 1
      working.value = false
      forget()
      if (stopped) {
        pending.value = null
        view.value = 'home'
      }
      port.restart({ compatibility })
    },
  }
}
export type Session = ReturnType<typeof createSession>
