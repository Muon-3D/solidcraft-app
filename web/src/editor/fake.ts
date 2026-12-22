import { signal } from '@preact/signals'
import { createModel } from '../../public/fake-editor/model.js'
import {
  EditorError, sameState,
  type DesignState, type EditorCan, type EditorProgress, type EditorThemeId, type ShellEditorPort,
} from './port.ts'

export interface FakeEditorOptions {
  /** False behaves as today's editor build, without the host file interface. */
  hosted?: boolean
}

export interface FakeEditorPort extends ShellEditorPort {
  readonly fake: { theme: EditorThemeId | null; preferences: string | null; loads: number }
}

/** The editor port with no frame and no wasm, over the same model as the fake editor page. */
export function createFakeEditor({ hosted = true }: FakeEditorOptions = {}): FakeEditorPort {
  const progress = signal<EditorProgress>({ phase: 'idle', received: 0, total: null })
  const listeners = new Set<(state: DesignState) => void>()
  const fake = { theme: null as EditorThemeId | null, preferences: null as string | null, loads: 0 }
  let model = createModel()
  let last: DesignState | null = null
  let ready = false

  const can: EditorCan = {
    get container() { return ready && hosted },
    get mesh() { return ready && hosted },
    get picture() { return ready && hosted },
    get push() { return ready && hosted },
    get prefs() { return ready },
  }
  const stateNow = (): DesignState => {
    const { document_id, revision } = model.revision()
    return { documentId: document_id, revision, inProgress: false }
  }
  function emit() {
    const state = stateNow()
    if (last && sameState(last, state)) return
    last = state
    for (const listener of [...listeners]) listener(state)
  }
  async function call<T>(run: () => T): Promise<T> {
    if (!ready) throw new EditorError('not-ready', 'The editor is not ready yet.')
    try {
      return run()
    } catch (error) {
      if (error instanceof EditorError) throw error
      throw new EditorError('refused', (error as Error).message)
    }
  }
  function load() {
    fake.loads += 1
    ready = false
    last = null
    model = createModel()
    model.subscribe(() => emit())
    progress.value = { phase: 'downloading', received: 0, total: null }
    queueMicrotask(() => {
      ready = true
      progress.value = { phase: 'ready', received: 0, total: null }
      emit()
    })
  }

  return {
    progress,
    can,
    fake,
    start() {
      if (!fake.loads) load()
    },
    restart: load,
    state: () => call(stateNow),
    snapshot: () => call(() => {
      if (hosted) {
        const { reply, bytes } = model.exportContainer()
        return { documentId: reply.document_id, revision: reply.revision, inProgress: false, name: reply.name, format: 'sc' as const, bytes }
      }
      const reply = model.exportJson()
      return {
        documentId: reply.document_id, revision: reply.revision, inProgress: false, name: reply.name,
        format: 'json' as const, bytes: new TextEncoder().encode(reply.text),
      }
    }),
    mesh: () => call(() => (hosted && model.bodies().length ? model.mesh() : null)),
    picture: () => call(() => (hosted ? model.picture() : null)),
    open: ({ bytes, format, name }) => call(() => {
      if (hosted) model.importContainer(bytes, name)
      else if (format === 'json') model.importJson(new TextDecoder().decode(bytes), name)
      else throw new EditorError('unsupported', 'This editor build opens only .json designs.')
      return stateNow()
    }),
    run: (command, params) => call(() => model.execute(command, params)),
    markSaved: (revision) => call(() => {
      if (revision !== model.revision().revision) return false
      model.saved(revision)
      return true
    }),
    preferences: (page) => call(() => { fake.preferences = page ?? 'General' }),
    async theme(id) { fake.theme = id },
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
