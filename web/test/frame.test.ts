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
    expect(readLoading(page('Muon CAD failed to start: network error. Reload the page to try again.'), undefined))
      .toMatchObject({ phase: 'failed', error: 'network error' })
    expect(readLoading(page('Muon CAD failed to start: NoAdapter. A browser with WebGPU or WebGL2 is required.'), {})?.error)
      .toBe('NoAdapter')
    expect(readLoading(page(null), {})?.phase).toBe('ready')
    expect(readLoading(page('Starting…', { done: true }), {})?.phase).toBe('ready')
    expect(readLoading(page('Starting…'), {})?.phase).toBe('starting')
    expect(readLoading(page(null), undefined)).toBeNull()
  })
})

function harness(app: Partial<SolidcraftApi>, doc: Document = page(null)) {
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
  const port = createFrameEditor({ url: '/cad/?embed=editor', compatibilityUrl: '/cad/?embed=editor&webgl', mount, visible: () => true })
  return { port, created, window }
}
const revision = () => Promise.resolve({ document_id: 'd', revision: 1 })

describe('the frame port', () => {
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
    await vi.advanceTimersByTimeAsync(20_000)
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
    const themes: string[] = []
    const { port } = harness({
      request: async (method: string, params: any) => {
        if (method !== 'ui.prefs') return revision()
        themes.push(params.theme)
        if (params.theme.startsWith('muon')) throw new Error('no such theme')
        return {}
      },
    })
    await port.theme('muon-light')
    port.start()
    await vi.advanceTimersByTimeAsync(200)
    expect(themes).toEqual(['muon-light', 'light'])
  })
})
