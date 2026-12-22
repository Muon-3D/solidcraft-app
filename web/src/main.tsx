import { signal } from '@preact/signals'
import { render } from 'preact'
import { App, SMALL_SCREEN } from './app.tsx'
import { createTabLocks } from './drafts/lock.ts'
import { createDraftStore } from './drafts/store.ts'
import { createFrameEditor } from './editor/frame.ts'
import { watchRelease } from './editor/repair.ts'
import { createSession } from './session.ts'
import { createTheme } from './theme.ts'

declare const __EDITOR_URL__: string
declare const __EDITOR_COMPAT_URL__: string
declare const __SHELL_WORKER__: boolean

const mount = document.createElement('div')
mount.className = 'editor-mount'

const port = createFrameEditor({ url: __EDITOR_URL__, compatibilityUrl: __EDITOR_COMPAT_URL__, mount })
const small = () => matchMedia(SMALL_SCREEN).matches
const hidden = signal(document.visibilityState === 'hidden')
document.addEventListener('visibilitychange', () => { hidden.value = document.visibilityState === 'hidden' })
addEventListener('pagehide', () => { hidden.value = true })
addEventListener('pageshow', () => { hidden.value = false })

const session = createSession(port, {
  small,
  hidden,
  store: createDraftStore(),
  locks: createTabLocks(),
  busy: () => port.pointerDown?.() ?? false,
  // Not asked for again once granted or refused: the browser remembers.
  persist: () => { navigator.storage?.persist?.().catch(() => {}) },
  download(name, bytes) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  },
})
// Named by the assembly; a shell on its own has none.
const wanted = document.querySelector<HTMLMetaElement>('meta[name="muon-editor"]')?.content
if (wanted) {
  watchRelease({
    mount, wanted, restart: () => port.restart(),
    // Nothing that a reload of the page would lose.
    idle: () => session.pending.peek() === null && !session.dirty.peek(),
  })
}
// Another tab may have saved or deleted since this list was drawn.
addEventListener('focus', () => { void session.refresh() })
const theme = createTheme((id, chosen) => { port.theme(id, chosen).catch(() => {}) })

const root = document.getElementById('app')!
root.textContent = '' // The name shown while this script loaded.
render(<App session={session} theme={theme} mount={mount} />, root)

// The page is up; the engine loads behind it, unless the person is saving data or could not use it.
const saving = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
if (!saving && !small()) port.start()

// After the page is up, so it costs the first visit nothing. Only a built shell has a worker.
if (__SHELL_WORKER__ && 'serviceWorker' in navigator) {
  const register = () => { navigator.serviceWorker.register('/sw.js').catch(() => {}) }
  if (document.readyState === 'complete') register()
  else addEventListener('load', register)
}
