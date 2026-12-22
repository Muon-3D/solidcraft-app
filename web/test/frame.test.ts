import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { createFrameEditor, readLoading, type SolidcraftApi } from '../src/editor/frame.ts'

/** A loading screen as the editor's index.html draws it. */
function page(progressText: string | null, { done = false } = {}) {
  if (progressText === null) return { getElementById: () => null } as unknown as Document
  const elements: Record<string, unknown> = {
    solidcraft_loading: { textContent: progressText, classList: { contains: () => done } },
    solidcraft_progress_text: { textContent: progressText },
  }
  return { getElementById: (id: string) => elements[id] ?? null } as unknown as Document
}

describe('reading the loading element', () => {
  it('reads real byte counts', () => {
    expect(readLoading(page('Loading 23.1 / 93.4 MB (24%)'), undefined))
      .toEqual({ phase: 'downloading', received: 23_100_000, total: 93_400_000 })
  })
  it('gives no total when the editor knows none', () => {
    expect(readLoading(page('Loading 12.0 MB'), undefined)).toEqual({ phase: 'downloading', received: 12_000_000, total: null })
    expect(readLoading(page('Loading…'), undefined)).toEqual({ phase: 'downloading', received: 0, total: null })
  })
  it('reads starting, failed and ready', () => {
    expect(readLoading(page('Starting…'), undefined)?.phase).toBe('starting')
    expect(readLoading(page('Design failed to start: network error. Reload the page to try again.'), undefined))
      .toMatchObject({ phase: 'failed', error: 'network error' })
    expect(readLoading(page('Design failed to start: NoAdapter. A browser with WebGPU or WebGL2 is required.'), {})?.error)
      .toBe('NoAdapter')
    expect(readLoading(page(null), {})?.phase).toBe('ready')
    expect(readLoading(page('Starting…', { done: true }), {})?.phase).toBe('ready')
    expect(readLoading(page('Starting…'), {})?.phase).toBe('starting')
    expect(readLoading(page(null), undefined)).toBeNull()
  })
})

function harness(app: Partial<SolidcraftApi>, doc: Document = page(null), visible = () => true) {
  const created: any[] = []
  const window = { solidcraft: app as SolidcraftApi | undefined, Uint8Array }
  const mount = {
    ownerDocument: {
      createElement: () => {
        const frame = { contentDocument: doc, contentWindow: window, setAttribute() {}, remove: vi.fn(), src: '' }
        created.push(frame)
        return frame
      },
    },
    appendChild() {},
  } as unknown as HTMLElement
  const port = createFrameEditor({ url: '/cad/?embed=editor', compatibilityUrl: '/cad/?embed=editor&webgl', mount, visible })
  return { port, created, window }
}
const revision = () => Promise.resolve({ document_id: 'd', revision: 1 })

describe('the frame port', () => {
  const themed = (answers: () => boolean, start = 'dark') => {
    const sent: any[] = []
    return {
      sent,
      request: (method: string, params: any) => {
        if (method !== 'ui.prefs') return revision()
        if (!answers()) return new Promise<never>(() => {})
        if (Object.keys(params).length) sent.push(params)
        return Promise.resolve({ theme: start })
      },
    }
  }

  it('takes over a theme of their own only for a press on the switch', async () => {
    const app = themed(() => true, 'mine')
    const { port } = harness({ request: app.request })
    void port.theme('muon-dark')
    port.start()
    await vi.advanceTimersByTimeAsync(1000)
    await port.theme('muon-light')
    expect(app.sent.every((params) => params.theme === 'mine')).toBe(true)
    app.sent.length = 0
    await port.theme('muon-light', true)
    expect(app.sent.map((params) => params.theme)).toContain('muon-light')
  })

  it('records that it set a theme, so a later dark or light is theirs', async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) })
    for (const expected of ['muon-dark', 'light']) {
      const app = themed(() => true, 'light')
      const { port } = harness({ request: app.request })
      void port.theme('muon-dark')
      port.start()
      await vi.advanceTimersByTimeAsync(1000)
      expect(app.sent.at(-1)).toMatchObject({ theme: expected === 'light' ? 'light' : expected })
    }
    vi.unstubAllGlobals()
  })

  it('sends the theme once a hidden tab is seen again', async () => {
    let seen = false
    const app = themed(() => seen)
    const { port } = harness({ request: app.request }, page(null), () => seen)
    void port.theme('muon-light')
    port.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(app.sent).toEqual([])
    seen = true
    await vi.advanceTimersByTimeAsync(6000)
    expect(app.sent.at(-1)).toMatchObject({ theme: 'muon-light' })
  })

  it('is not ready until the editor wears our theme', async () => {
    let answer = () => {}
    const sent: any[] = []
    const { port } = harness({
      request: (method: string, params: any) => {
        if (method !== 'ui.prefs') return revision()
        if (!Object.keys(params).length) return new Promise((done) => { answer = () => done({ theme: 'dark' }) })
        sent.push(params)
        return Promise.resolve({})
      },
    })
    void port.theme('muon-dark')
    port.start()
    await vi.advanceTimersByTimeAsync(2000)
    expect(port.progress.value.phase).toBe('starting')
    answer()
    await vi.advanceTimersByTimeAsync(1000)
    expect(port.progress.value.phase).toBe('ready')
    expect(sent.at(-1)).toMatchObject({ theme: 'muon-dark' })
  })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('loads one frame at its constant address, and the other one in compatibility mode', () => {
    const { port, created } = harness({})
    port.start()
    port.start()
    expect(created.map((f) => f.src)).toEqual(['/cad/?embed=editor'])
    port.restart({ compatibility: true })
    expect(created[0].remove).toHaveBeenCalled()
    expect(created[1].src).toBe('/cad/?embed=editor&webgl')
  })

  it('falls back to JSON and a one second poll without the host interface', async () => {
    let at = 1
    const request = vi.fn(async (method: string) =>
      method === 'document.revision' ? { document_id: 'd', revision: at }
        : { document_id: 'd', revision: at, name: 'Plate', text: '{}' })
    const { port } = harness({ request })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    expect(port.can).toMatchObject({ container: false, mesh: false, picture: false, push: false, prefs: true })
    const seen: number[] = []
    port.onChange((s) => seen.push(s.revision))
    at = 2
    await vi.advanceTimersByTimeAsync(1000)
    expect(seen).toEqual([2])
    expect((await port.snapshot()).format).toBe('json')
    expect(await port.mesh()).toBeNull()
    await expect(port.open({ bytes: new Uint8Array([1]), format: 'sc', name: 'x' })).rejects.toMatchObject({ kind: 'unsupported' })
  })

  it('gives up on a call after 10 seconds, and on a snapshot after 120', async () => {
    const never = () => new Promise<never>(() => {})
    const { port } = harness({ request: (method: string) => (method === 'document.revision' ? revision() : never()), execute: never })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    const run = port.run('edit.undo').catch((e) => e.kind)
    const snapshot = port.snapshot().catch((e) => e.kind)
    const saved = port.markSaved(1).catch((e) => e.kind)
    let settled = false
    void snapshot.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await run).toBe('timeout')
    expect(await saved).toBe('timeout')
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(110_000)
    expect(await snapshot).toBe('timeout')
  })

  it('reports a silent editor as stopped, and takes it back if it answers', async () => {
    let silent = false
    const { port, window } = harness({ request: () => (silent ? new Promise<never>(() => {}) : revision()) })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    silent = true
    await vi.advanceTimersByTimeAsync(12_000)
    expect(port.progress.value).toMatchObject({ phase: 'failed', error: 'The editor stopped responding' })
    silent = false
    await vi.advanceTimersByTimeAsync(12_000)
    expect(port.progress.value.phase).toBe('ready')
    window.solidcraft = undefined
    await vi.advanceTimersByTimeAsync(2000)
    expect(port.progress.value).toMatchObject({ phase: 'failed', error: 'The editor stopped' })
  })

  it('fails a page that never shows a loading screen', async () => {
    const { port, window } = harness({})
    window.solidcraft = undefined
    port.start()
    // Not while the editor's worker may still be waiting before it starts the editor it kept (24 s).
    await vi.advanceTimersByTimeAsync(25_000)
    expect(port.progress.value.phase).not.toBe('failed')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(port.progress.value).toMatchObject({ phase: 'failed', error: 'The editor page did not load' })
  })

  it('treats a stale save as changed again, and any other refusal as an error', async () => {
    let message = 'the design changed since revision 1 (now 2)'
    const { port } = harness({
      request: (method: string) => (method === 'document.saved' ? Promise.reject({ message }) : revision()),
    })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    expect(await port.markSaved(1)).toBe(false)
    message = 'missing `revision`'
    await expect(port.markSaved(1)).rejects.toMatchObject({ kind: 'refused' })
  })

  it('asks what the editor is busy with, and says when it cannot tell', async () => {
    let drag = false
    let rows: { key: string }[] = []
    let knows = true
    const { port } = harness({
      request: async (method: string) => {
        if (method === 'document.revision') return { document_id: 'd', revision: 1 }
        if (method === 'control.subscribe') return { document_id: 'd', revision: 1, ...(drag ? { in_progress: true } : {}) }
        if (method === 'ui.operations' && knows) return { operations: rows }
        if (method === 'ui.inspect') return { dialog: null }
        throw new Error('unknown method ' + method)
      },
    })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    expect(await port.state()).toMatchObject({ inProgress: false, computing: false })
    const seen: unknown[] = []
    port.onChange((s) => seen.push([s.inProgress, s.computing]))
    drag = true
    rows = [{ key: 'history:4' }]
    await vi.advanceTimersByTimeAsync(1000)
    drag = false
    rows = [{ key: 'feature-check:1' }]
    await vi.advanceTimersByTimeAsync(1000)
    knows = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(seen).toEqual([[true, true], [false, false], [false, null]])
  })

  it('tells read-only work from work that changes the design, and sees a feature being edited', async () => {
    let rows: { key: string }[] = []
    let dialog: object | null = null
    const { port } = harness({
      request: async (method: string) => (method === 'ui.operations' ? { operations: rows }
        : method === 'ui.inspect' ? { dialog }
          : { document_id: 'd', revision: 1 }),
    })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    const computing = async (...keys: string[]) => {
      rows = keys.map((key) => ({ key }))
      return (await port.state()).computing
    }
    expect(await computing('meshing', 'thickness:2', 'motion_study', 'verify:1', 'import-check:1:1', 'feature-check:3', 'save:file.export')).toBe(false)
    for (const key of ['history:4', 'apply', 'feature_edit', 'sketch_refresh', 'delete_check', 'file:2', 'insert_read:1', 'agent', 'agent:held:1']) {
      expect(await computing('meshing', key)).toBe(true)
    }
    expect(await computing('something_new')).toBeNull()
    dialog = { editing: null }
    expect((await port.state()).featureEditing).toBe(false)
    dialog = { editing: 12 }
    expect((await port.state()).featureEditing).toBe(true)
  })

  it('tells of anything typed or clicked in the editor', async () => {
    const heard: Record<string, (() => void)[]> = {}
    const { port, window } = harness({ request: revision })
    Object.assign(window, { addEventListener: (type: string, run: () => void) => { (heard[type] ??= []).push(run) } })
    let acts = 0
    port.onActivity!(() => { acts += 1 })
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    for (const type of ['keydown', 'pointerup']) for (const run of heard[type]!) (run as (event: object) => void)({ buttons: 0 })
    expect(acts).toBe(2)
  })

  it('uses the built-in theme where the build has no Muon theme', async () => {
    const sent: any[] = []
    const { port } = harness({
      request: async (method: string, params: any) => {
        if (method !== 'ui.prefs') return revision()
        if (params.theme_import) throw new Error('unknown preference')
        if (params.theme) sent.push(params.theme)
        return { theme: 'dark' }
      },
    })
    await port.theme('muon-light')
    port.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual(['light'])
    expect(port.progress.value.phase).toBe('ready')
  })
})
