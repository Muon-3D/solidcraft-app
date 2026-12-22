// A browser can keep an editor that will never start: its page stored with another release's headers,
// which refuse its scripts (files copied before the server's policy changed), or an editor of another
// release that keeps being served. The editor's worker (the engine's own, `cargo xtask web-offline`)
// keeps such a copy for good, so the shell drops it and loads the editor once more. Only the editor's
// caches and worker go: designs are in IndexedDB and are not touched.

/** The editor worker's caches. */
const CACHES = ['solidcraft-app /cad/ ', 'solidcraft-app-pages /cad/']

/** Whether a policy lets every inline script of a page run. */
export async function allows(policy: string, html: string): Promise<boolean> {
  for (const [, attributes, body] of html.replace(/\r\n?/g, '\n').matchAll(/<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (body === undefined || /\ssrc\s*=/i.test(attributes!)) continue
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))
    if (!policy.includes(`'sha256-${btoa(String.fromCharCode(...digest))}'`)) return false
  }
  return true
}

/**
 * Drops the kept editor, but only once the server is reached and serves the editor the shell wants under
 * headers that let it start: offline, or in the middle of a deployment, what is kept stays.
 */
export async function dropKeptEditor(wanted: string): Promise<boolean> {
  try {
    // `reload`: the browser's HTTP cache may hold the wrong headers too.
    const page = await fetch('/cad/index.html', { cache: 'reload' })
    const html = await page.text()
    const policy = page.headers.get('Content-Security-Policy') ?? ''
    if (!page.ok || !html.includes(`var editor = "${wanted}"`) || !(await allows(policy, html))) return false
    await fetch('/cad/compute-worker.js', { cache: 'reload' }).catch(() => {})
    for (const registration of await navigator.serviceWorker?.getRegistrations() ?? []) {
      if (new URL(registration.scope).pathname.endsWith('/cad/')) await registration.unregister()
    }
    for (const name of await caches.keys()) if (CACHES.some((prefix) => name.startsWith(prefix))) await caches.delete(name)
    return true
  } catch {
    return false
  }
}

/** Watches the editor's frame and repairs it, once for each load of the shell. */
export function watchRelease(options: { mount: HTMLElement; wanted: string; restart(): void }) {
  let tried = false
  const frame = () => options.mount.querySelector('iframe')

  async function repair() {
    if (!tried) {
      tried = true
      if (await dropKeptEditor(options.wanted)) return options.restart()
    }
    // Said in the frame, where the port reads why the editor did not start.
    const root = frame()?.contentDocument?.documentElement
    if (root && !root.textContent?.includes('failed to start')) {
      root.innerHTML = '<body><div id="solidcraft_loading">Muon CAD failed to start: its files and the server’s rules do not match. Reload the page to try again.</div></body>'
    }
  }

  // A page whose scripts were refused loads all the same, and has not named itself.
  options.mount.addEventListener('load', () => {
    try {
      const inner = frame()?.contentWindow as (Window & { muonEditor?: string }) | null | undefined
      if (inner?.location.pathname.startsWith('/cad/') && inner.muonEditor === undefined) void repair()
    } catch { /* the browser's own error page */ }
  }, true)
  addEventListener('muon-editor-stuck', () => { void repair() })
}
