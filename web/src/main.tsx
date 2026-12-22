import { render } from 'preact'
import { App, SMALL_SCREEN } from './app.tsx'
import { createFrameEditor } from './editor/frame.ts'
import { createSession } from './session.ts'
import { createTheme } from './theme.ts'

declare const __EDITOR_URL__: string
declare const __EDITOR_COMPAT_URL__: string

const mount = document.createElement('div')
mount.className = 'editor-mount'

const port = createFrameEditor({ url: __EDITOR_URL__, compatibilityUrl: __EDITOR_COMPAT_URL__, mount })
const small = () => matchMedia(SMALL_SCREEN).matches
const session = createSession(port, {
  small,
  download(name, bytes) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  },
})
const theme = createTheme((id) => { port.theme(id).catch(() => {}) })

render(<App session={session} theme={theme} mount={mount} />, document.getElementById('app')!)

// The page is up; the engine loads behind it, unless the person is saving data or could not use it.
const saving = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
if (!saving && !small()) port.start()
