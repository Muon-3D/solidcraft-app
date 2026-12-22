import { signal } from '@preact/signals'
import {
  CALL_TIMEOUT_MS, EditorError, PICTURE_LIMIT, POLL_MS, SLOW_CALL_TIMEOUT_MS, sameState,
  type DesignInput, type DesignSnapshot, type DesignState, type EditorCan, type EditorProgress,
  type EditorThemeId, type ShellEditorPort,
} from './port.ts'
import { applyLook } from './look.ts'

/** `window.solidcraft` inside the frame. The `host` block and what follows it need Rust task R2. */
export interface SolidcraftApi {
  request(method: string, params?: object): Promise<any>
  execute(command: string, params?: object): Promise<any>
  inspect(params?: object): Promise<any>
  host?: { protocol: number }
  putFile?(path: string, bytes: Uint8Array): void
  takeFile?(path: string): Uint8Array
  subscribe?(listener: (state: { document_id: string; revision: number; in_progress: boolean }) => void): () => void
}

export interface Timers {
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface FrameEditorOptions {
  url: string
  compatibilityUrl?: string
  mount: HTMLElement
  timers?: Timers
  visible?: () => boolean
}

const WATCH_MS = 150
/**
 * How long a frame may show neither a loading screen nor an API before it counts as not loaded. Longer
 * than the editor's worker waits (4 s and 20 s) before it starts the editor it kept.
 */
const NO_PAGE_MS = 30_000
const HEARTBEAT_MS = 5000
/** That this page has set an editor theme (`look.ts`). */
const LOOK_KEY = 'muon3d-cad:editor-theme'
/** For the editor to paint in the new theme, and its own loading screen to fade, before it is shown. */
export const PAINT_MS = 400

/** What the editor's own loading screen says (apps/solidcraft-web/index.html in the CAD source). */
export function readLoading(doc: Document | null | undefined, api: unknown): EditorProgress | null {
  const loading = doc?.getElementById('solidcraft_loading')
  const all = loading?.textContent ?? ''
  const failure = /failed to start:?\s*(.*)/is.exec(all)
  if (failure) {
    const reason = failure[1]!.split(/\.\s*(?=Reload|A browser)/)[0]!.replace(/\.+\s*$/, '').trim()
    return { phase: 'failed', received: 0, total: null, error: reason || 'No reason given' }
  }
  // The API is installed before the loading screen goes, so wait for the screen to finish.
  if (api && (!loading || loading.classList.contains('done'))) return { phase: 'ready', received: 0, total: null }
  if (!loading) return null
  const text = doc!.getElementById('solidcraft_progress_text')?.textContent ?? ''
  if (/^\s*Starting/.test(text)) return { phase: 'starting', received: 0, total: null }
  const bytes = /([\d.]+)(?:\s*\/\s*([\d.]+))?\s*MB/.exec(text)
  const megabytes = (value: string) => Math.round(Number(value) * 1e6)
  return {
    phase: 'downloading',
    received: bytes ? megabytes(bytes[1]!) : 0,
    total: bytes?.[2] ? megabytes(bytes[2]) : null,
  }
}

export function createFrameEditor(options: FrameEditorOptions): ShellEditorPort {
  const timers: Timers = options.timers ?? {
    setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  }
  const visible = options.visible ?? (() => document.visibilityState === 'visible')
  const progress = signal<EditorProgress>({ phase: 'idle', received: 0, total: null })
  const listeners = new Set<(state: DesignState) => void>()
  let frame: HTMLIFrameElement | null = null
  let ready = false
  /** Raised whenever the frame is replaced, so late answers from the old one are ignored. */
  let generation = 0
  let watchTimer: unknown
  let pollTimer: unknown
  let unsubscribe: (() => void) | undefined
  let last: DesignState | null = null
  let busy = false
  let files = 0
  let wantedTheme: EditorThemeId | null = null
  let themed: Promise<void> = Promise.resolve()
  /** A press on the Theme switch the editor has not had yet. */
  let takeOver = false
  let unsent = false
  let recorded: string | undefined
  try { recorded = localStorage.getItem(LOOK_KEY) ?? undefined } catch { /* storage may be refused */ }
  let pointer = false
  const activity = new Set<() => void>()

  const win = () => frame?.contentWindow as (Window & { solidcraft?: SolidcraftApi }) | null | undefined
  const host = () => (ready ? win()?.solidcraft : undefined)
  const hosted = () => host()?.host?.protocol === 1

  const can: EditorCan = {
    get container() { return hosted() },
    get mesh() { return hosted() },
    get picture() { return hosted() },
    get push() { return hosted() && typeof host()!.subscribe === 'function' },
    get prefs() { return host() !== undefined },
  }

  function api(): SolidcraftApi {
    if (!ready) throw new EditorError('not-ready', 'The editor is not ready yet.')
    const found = win()?.solidcraft
    if (!found) throw new EditorError('stopped', 'The editor stopped.')
    return found
  }

  /** Every call has a time limit. A call that runs out never marks anything saved. */
  function call<T>(run: (app: SolidcraftApi) => Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let answer: Promise<T>
      try {
        answer = run(api())
      } catch (error) {
        reject(asEditorError(error))
        return
      }
      const limit = timers.setTimeout(() => reject(new EditorError('timeout', 'The editor did not answer in time.')), ms)
      answer.then(
        (value) => { timers.clearTimeout(limit); resolve(value) },
        (error) => { timers.clearTimeout(limit); reject(asEditorError(error)) },
      )
    })
  }

  // An error from the frame belongs to another realm, so read its message rather than its class.
  function asEditorError(error: unknown): EditorError {
    if (error instanceof EditorError) return error
    return new EditorError('refused', String((error as { message?: unknown })?.message ?? error))
  }

  function set(next: EditorProgress) {
    const now = progress.peek()
    if (now.phase !== next.phase || now.received !== next.received || now.total !== next.total || now.error !== next.error) {
      progress.value = next
    }
  }

  function watch(mine: number, emptyFor: number) {
    if (mine !== generation) return
    let read: EditorProgress | null = null
    try {
      read = readLoading(frame?.contentDocument, win()?.solidcraft)
    } catch {
      read = null // Not yet a page we may read.
    }
    if (read?.phase === 'ready') {
      becomeReady(mine)
      return
    }
    if (read?.phase === 'failed') {
      set(read)
      return
    }
    if (read) set(read)
    // Said, but still watched: a very slow page may yet arrive.
    else if (emptyFor >= NO_PAGE_MS) set({ phase: 'failed', received: 0, total: null, error: 'The editor page did not load' })
    watchTimer = timers.setTimeout(() => watch(mine, read ? 0 : emptyFor + WATCH_MS), WATCH_MS)
  }

  /** Rows of `ui.operations` (operations.rs in the CAD source) that cannot change the design. */
  const READS = /^(meshing$|thickness:|motion_study$|verify:|import-check:|import-heal:|feature-check:|save:)/
  const CHANGES = /^(history:|apply$|feature_edit$|sketch_refresh$|delete_check$|file:|insert_read:|agent)/

  /** Whether listed work may change the design. Null for a kind of work not known here. */
  async function computing(app: SolidcraftApi): Promise<boolean | null> {
    try {
      const reply = await app.request('ui.operations')
      if (!Array.isArray(reply?.operations)) return null
      const keys: string[] = reply.operations.map((row: { key?: string }) => String(row?.key))
      if (keys.some((key) => CHANGES.test(key))) return true
      return keys.every((key) => READS.test(key)) ? false : null
    } catch {
      return null
    }
  }

  /** Whether a saved feature is open for editing, which rolls the design back meanwhile. */
  async function editing(app: SolidcraftApi): Promise<boolean | null> {
    try {
      return (await app.request('ui.inspect'))?.dialog?.editing != null
    } catch {
      return null
    }
  }

  /** `document.revision` never says a drag is open; the answer to `control.subscribe` does. */
  async function dragging(app: SolidcraftApi): Promise<boolean | null> {
    try {
      return (await app.request('control.subscribe'))?.in_progress === true
    } catch {
      return null
    }
  }

  function watchPointer() {
    // Same origin, so the shell may listen. A release outside the window is caught by the next move.
    const listen = (type: string, run: (event: PointerEvent) => void) => win()?.addEventListener?.(type, run as EventListener, true)
    const acted = () => { for (const listener of [...activity]) listener() }
    for (const type of ['pointerdown', 'pointerup', 'keydown', 'drop', 'paste']) listen(type, acted)
    listen('pointerdown', () => { pointer = true })
    for (const type of ['pointerup', 'pointercancel', 'blur']) listen(type, () => { pointer = false })
    listen('pointermove', (event) => { pointer = event.buttons !== 0 })
  }

  function becomeReady(mine: number) {
    ready = true
    watchPointer()
    const { received, total } = progress.peek()
    const show = () => {
      if (mine !== generation) return
      set({ phase: 'ready', received: total ?? received, total })
      if (can.push) {
        unsubscribe = host()!.subscribe!(() => {
          // The notice may not say what is computing, so ask.
          port.state().then((state) => { if (mine === generation) emit(state) }, () => {})
        })
      }
      poll(mine)
    }
    if (!wantedTheme) return show()
    // Said to be ready only once it wears our colours. A theme that fails does not hold it back.
    set({ phase: 'starting', received: 0, total: null })
    const painted = () => { timers.setTimeout(show, PAINT_MS) }
    applyTheme().then(painted, painted)
  }

  function emit(state: DesignState) {
    if (last && sameState(last, state)) return
    last = state
    for (const listener of [...listeners]) listener(state)
  }

  // Without push this is how changes are seen. With it, this is only the heartbeat.
  function poll(mine: number) {
    if (mine !== generation) return
    const again = () => {
      if (mine === generation) pollTimer = timers.setTimeout(() => poll(mine), can.push ? HEARTBEAT_MS : POLL_MS)
    }
    if (!visible()) return again()
    if (unsent) applyTheme().catch(() => {})
    port.state().then(
      (state) => {
        if (mine !== generation) return
        if (progress.peek().phase === 'failed') set({ ...progress.peek(), phase: 'ready', error: undefined })
        emit(state)
        again()
      },
      (error: EditorError) => {
        if (mine !== generation) return
        // A hidden tab may hold an answer back, so only a silent visible editor counts as stopped.
        if (error.kind === 'stopped' || (error.kind === 'timeout' && visible())) {
          const reason = error.kind === 'timeout' ? 'The editor stopped responding' : 'The editor stopped'
          set({ ...progress.peek(), phase: 'failed', error: reason })
        }
        again()
      },
    )
  }

  /** One at a time, so a switch made during start lands after it. */
  function applyTheme() {
    unsent = false
    themed = themed.catch(() => {}).then(async () => {
      const ask = (params: object) => call((app) => app.request('ui.prefs', params))
      const chosen = takeOver
      try {
        recorded = await applyLook(ask, wantedTheme!, chosen, recorded)
        try { if (recorded) localStorage.setItem(LOOK_KEY, recorded) } catch { /* kept for this visit only */ }
        if (chosen) takeOver = false
      } catch (error) {
        // No answer, as from a hidden tab: tried again once the editor can be seen.
        unsent = (error as EditorError).kind !== 'refused'
        throw error
      }
    })
    return themed
  }

  function load(url: string) {
    const mine = ++generation
    ready = false
    last = null
    busy = false
    pointer = false
    unsubscribe?.()
    unsubscribe = undefined
    timers.clearTimeout(watchTimer)
    timers.clearTimeout(pollTimer)
    frame?.remove()
    // The editor's loading screen reads this, so it opens in the shell's tone (same origin).
    try {
      if (wantedTheme) localStorage.setItem('solidcraft.loading-tone', wantedTheme === 'muon-light' ? 'light' : 'dark')
    } catch { /* storage may be refused */ }
    frame = options.mount.ownerDocument.createElement('iframe')
    frame.className = 'editor-frame'
    frame.title = 'Modelling editor'
    frame.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen')
    frame.src = url
    options.mount.appendChild(frame)
    set({ phase: 'downloading', received: 0, total: null })
    watchTimer = timers.setTimeout(() => watch(mine, 0), WATCH_MS)
  }

  const hostPath = (extension: string) => `/host/shell-${++files}.${extension}`
  // Copy into this page's realm: the frame's arrays are another realm's.
  const taken = (app: SolidcraftApi, path: string) => new Uint8Array(app.takeFile!(path))

  const port: ShellEditorPort = {
    progress,
    can,

    start() {
      if (!frame) load(options.url)
    },

    restart(restartOptions) {
      load(restartOptions?.compatibility ? (options.compatibilityUrl ?? options.url) : options.url)
    },

    pointerDown: () => pointer,

    state() {
      return call(async (app): Promise<DesignState> => {
        // Asked in this order: work that has ended by then is in the revision read after it.
        const working = computing(app)
        const drag = dragging(app)
        const edit = editing(app)
        const reply = await app.request('document.revision')
        const inProgress = reply.in_progress ?? (await drag)
        const known = reply.computing ?? (await working)
        const featureEditing = await edit
        return {
          documentId: reply.document_id,
          revision: reply.revision,
          inProgress: busy || inProgress === true,
          computing: inProgress === null || featureEditing === null ? (known === true ? true : null) : known,
          featureEditing: featureEditing === true,
        }
      })
    },

    snapshot() {
      return call(async (app): Promise<DesignSnapshot> => {
        const container = can.container
        const path = hostPath('sc')
        const reply = await app.request('document.export', container ? { format: 'container', path } : {})
        return {
          documentId: reply.document_id,
          revision: reply.revision,
          inProgress: false,
          name: reply.name,
          format: container ? 'sc' : 'json',
          bytes: container ? taken(app, path) : new TextEncoder().encode(reply.text),
        }
      }, SLOW_CALL_TIMEOUT_MS)
    },

    mesh() {
      return call(async (app) => {
        if (!can.mesh) return null
        if (!(await app.inspect()).bodies?.length) return null
        const path = hostPath('3mf')
        await app.execute('file.export', { path })
        return taken(app, path)
      }, SLOW_CALL_TIMEOUT_MS)
    },

    picture() {
      return call(async (app) => {
        if (!can.picture) return null
        const path = hostPath('png')
        await app.request('ui.render', { path, width: 512, height: 512 })
        const png = taken(app, path)
        return png.length <= PICTURE_LIMIT ? png : null
      }, SLOW_CALL_TIMEOUT_MS)
    },

    async open({ bytes, format, name }: DesignInput) {
      busy = true
      try {
        await call(async (app) => {
          if (can.container) {
            const path = hostPath(format)
            const Bytes = (win() as unknown as { Uint8Array: Uint8ArrayConstructor }).Uint8Array
            app.putFile!(path, new Bytes(bytes))
            try {
              await app.request('document.import', { path, name })
            } finally {
              try { app.takeFile!(path) } catch { /* the import already took it */ }
            }
            return
          }
          if (format !== 'json') throw new EditorError('unsupported', 'This editor build opens only .json designs.')
          await app.request('document.import', { text: new TextDecoder().decode(bytes), name })
        }, SLOW_CALL_TIMEOUT_MS)
      } finally {
        busy = false
      }
      return port.state()
    },

    run(command, params) {
      return call((app) => app.execute(command, params ?? {}))
    },

    async markSaved(revision) {
      try {
        await call((app) => app.request('document.saved', { revision }))
        return true
      } catch (error) {
        if ((error as EditorError).kind === 'refused' && /changed since/.test((error as Error).message)) return false
        throw error
      }
    },

    async preferences(page) {
      await call((app) => app.request('ui.prefs', { open: page ?? 'General' }))
      // The keys go to the dialog that just opened: the click that asked for it left them with the shell.
      frame?.focus()
      win()?.document?.getElementById('solidcraft_canvas')?.focus()
    },

    async theme(id, chosen = false) {
      wantedTheme = id
      takeOver ||= chosen
      if (ready) await applyTheme()
    },

    onActivity(listener) {
      activity.add(listener)
      return () => { activity.delete(listener) }
    },

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return port
}
