// An editor that cannot start in this shell: its page stored with another release's headers, which
// refuse its scripts (files copied before the server's policy changed), or an editor of another release
// that the editor's worker still starts (a slow download).
//
// The editor's worker (the engine's own, `cargo xtask web-offline`) does not mend either by itself. So
// the shell puts the release it wants into that worker's cache itself, file by file, and loads the frame
// again. Nothing is deleted and no worker is removed, so another tab goes on working. Designs are in
// IndexedDB and are not touched.

/** How the editor's worker names its caches, and marks a whole one (its sw.js in the CAD source). */
const CACHE_PREFIX = 'solidcraft-app /cad/ '
/** Files whose stored headers are a policy, so a kept copy is fetched again. */
const DOCUMENTS = ['index.html', 'compute-worker.js']

interface Build { version: string; files: { file: string; sha256: string; size: number }[] }
type Outcome = 'filled' | 'other-release' | 'unreachable'

const address = (file: string) => new URL(`/cad/${file}`, location.href).href
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')

/** Whether a policy lets every inline script of a page run. */
export async function allows(policy: string, html: string): Promise<boolean> {
  for (const [, attributes, body] of html.replace(/\r\n?/g, '\n').matchAll(/<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (body === undefined || /\ssrc\s*=/i.test(attributes!)) continue
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))
    if (!policy.includes(`'sha256-${btoa(String.fromCharCode(...digest))}'`)) return false
  }
  return true
}

async function read(response: Response, count: (bytes: number) => void): Promise<ArrayBuffer> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  const reader = response.body!.getReader()
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    parts.push(next.value)
    count(next.value.byteLength)
  }
  return new Blob(parts).arrayBuffer()
}

/**
 * Keeps the editor `wanted` whole, as its own worker would. Offline, or in the middle of a deployment,
 * what is kept stays as it was.
 */
export async function fill(wanted: string, progress: (received: number, total: number) => void): Promise<Outcome> {
  try {
    const build = await (await fetch(address('build.json'), { cache: 'no-store' })).json() as Build
    if (!build.version.endsWith(`-muon-${wanted}`)) return 'other-release'
    const name = CACHE_PREFIX + build.version
    // The lock the worker takes for a cache in use, so that it does not sweep this one away.
    return await navigator.locks.request(name, { mode: 'shared' }, async (): Promise<Outcome> => {
      const cache = await caches.open(name)
      const missing = []
      for (const file of build.files) {
        if (DOCUMENTS.includes(file.file) || !await cache.match(address(file.file))) missing.push(file)
      }
      const total = missing.reduce((sum, file) => sum + file.size, 0)
      let received = 0
      for (const { file, sha256 } of missing) {
        // `reload` for a page or worker: the browser's HTTP cache may hold the wrong headers too.
        const response = await fetch(address(file), DOCUMENTS.includes(file) ? { cache: 'reload' } : {})
        if (!response.ok) return 'unreachable'
        const body = await read(response, (bytes) => progress(received += bytes, total))
        if (hex(await crypto.subtle.digest('SHA-256', body)) !== sha256) return 'unreachable'
        if (file === 'index.html' && !await allows(response.headers.get('Content-Security-Policy') ?? '', new TextDecoder().decode(body))) {
          return 'unreachable'
        }
        await cache.put(address(file), new Response(body, { headers: response.headers }))
      }
      // The worker's marks: whole, and in use again.
      await cache.delete(address('build-retired'))
      await cache.put(address('build-complete'), new Response(build.version))
      return 'filled'
    }) as Outcome
  } catch {
    return 'unreachable'
  }
}

export interface ReleaseOptions {
  mount: HTMLElement
  wanted: string
  restart(): void
  /** Whether reloading the page would lose nothing. */
  idle(): boolean
}

const RELOADED = 'muon-cad:reloaded'

/** Watches the editor's frame and mends it, once for each load of the shell. */
export function watchRelease(options: ReleaseOptions) {
  let tried = false
  const frame = () => options.mount.querySelector('iframe')

  /** Written in the frame, in the words of the editor's loading screen, which the port reads. */
  function say(text: string) {
    const page = frame()?.contentDocument
    if (!page?.documentElement) return
    let line = page.getElementById('solidcraft_progress_text')
    if (!page.getElementById('solidcraft_loading') || !line) {
      page.documentElement.innerHTML = '<body><div id="solidcraft_loading"><p id="solidcraft_progress_text"></p></div></body>'
      line = page.getElementById('solidcraft_progress_text')!
    }
    line.textContent = text
  }

  const fail = (why: string) => say(`Muon CAD failed to start: ${why}. Reload the page to try again.`)

  async function mend() {
    if (tried) return fail('its files and the server’s rules do not match')
    tried = true
    say('Loading')
    const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1)
    const outcome = await fill(options.wanted, (received, total) => say(`Loading ${megabytes(received)} / ${megabytes(total)} MB`))
    if (outcome === 'filled') return options.restart()
    if (outcome === 'unreachable') return fail('the editor could not be downloaded')
    // This page is older than the server's release: reload it, once, if that loses nothing.
    try {
      if (options.idle() && sessionStorage.getItem(RELOADED) !== options.wanted) {
        sessionStorage.setItem(RELOADED, options.wanted)
        return location.reload()
      }
    } catch { /* storage may be refused: the person reloads */ }
    fail('Muon CAD was updated')
  }

  // A page whose scripts were refused loads all the same, and has not named itself.
  options.mount.addEventListener('load', () => {
    try {
      const inner = frame()?.contentWindow as (Window & { muonEditor?: string }) | null | undefined
      if (inner?.location.pathname.startsWith('/cad/') && inner.muonEditor === undefined) void mend()
    } catch { /* the browser's own error page */ }
  }, true)
  addEventListener('muon-editor-stuck', () => { void mend() })
}
