import { useEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './session.ts'
import type { Theme } from './theme.ts'
import { About } from './ui/About.tsx'
import { Dialog } from './ui/Dialog.tsx'
import { EditorCover } from './ui/EditorState.tsx'
import { Home } from './ui/Home.tsx'
import { EarlierCopies } from './ui/Recovery.tsx'
import { SaveTrouble } from './ui/SaveState.tsx'
import { Settings } from './ui/Settings.tsx'
import { Toast } from './ui/Toast.tsx'
import { TopBar } from './ui/TopBar.tsx'

export const SMALL_SCREEN = '(max-width: 767px)'

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const changed = () => setMatches(media.matches)
    media.addEventListener('change', changed)
    return () => media.removeEventListener('change', changed)
  }, [query])
  return matches
}

/** `mount` holds the editor frame. It lives outside Preact's tree so a render never reloads it. */
export function App({ session, theme, mount }: { session: Session; theme: Theme; mount: HTMLElement }) {
  const [settings, setSettings] = useState(false)
  const [about, setAbout] = useState(false)
  const small = useMedia(SMALL_SCREEN)
  const stage = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const atHome = session.view.value === 'home'
  const question = session.question.value

  useEffect(() => { stage.current!.append(mount) }, [mount])
  // A covered or hidden frame must not take keys or focus.
  const failed = session.port.progress.value.phase === 'failed'
  const covered = atHome || small || failed || session.pending.value !== null || session.frozen.value || session.design.value === null
  useEffect(() => { mount.inert = covered }, [mount, covered])

  useEffect(() => {
    // Asks only when the draft is behind the editor.
    const leaving = (event: BeforeUnloadEvent) => {
      if (!session.dirty.peek()) return
      event.preventDefault()
      void session.flush()
    }
    addEventListener('beforeunload', leaving)
    return () => removeEventListener('beforeunload', leaving)
  }, [session])

  const open = () => picker.current!.click()
  return (
    <>
      <TopBar session={session} theme={theme} small={small} onOpen={open}
        settingsOpen={settings} onSettings={() => setSettings(!settings)} />
      <SaveTrouble session={session} />
      <div class="body">
        <div class="stage">
          {/* Preact puts nothing in here: moving a frame would reload it. */}
          <div ref={stage} />
          {atHome ? <Home session={session} onOpen={open} onAbout={() => setAbout(true)} small={small} /> : <EditorCover session={session} small={small} />}
        </div>
        {settings && <Settings session={session} theme={theme} onAbout={() => setAbout(true)} onClose={() => setSettings(false)} />}
      </div>
      <input ref={picker} type="file" accept=".sc,.json" hidden aria-label="Design file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) session.openFile(file)
        }} />
      {question && (
        <Dialog key={question.title} title={question.title} yes={question.yes} onClose={session.cancel}
          extra={question.extra && {
            label: question.extra.label,
            run: () => { session.question.value = null; question.extra!.run() },
          }}
          onYes={() => { session.question.value = null; question.run() }}>
          <p>{question.body}</p>
        </Dialog>
      )}
      <EarlierCopies session={session} />
      {about && <About onClose={() => setAbout(false)} />}
      <Toast notice={session.notice.value} onClose={() => { session.notice.value = null }} />
    </>
  )
}
