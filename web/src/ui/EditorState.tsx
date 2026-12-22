import type { Session } from '../session.ts'
import { Button } from './Button.tsx'
import { Icon } from './Icon.tsx'
import { Loading } from './Loading.tsx'

/** The editor failed to start, or stopped. The shell stays usable. */
export function EditorTrouble({ session }: { session: Session }) {
  const stopped = session.wasReady.value
  const title = stopped ? 'The editor stopped' : "The editor couldn't start"
  const { error = '' } = session.port.progress.value
  const detail = error.charAt(0).toUpperCase() + error.slice(1)
  return (
    <div class="trouble" role="alert">
      <h2><Icon name="alert" size={20} />{title}</h2>
      {detail !== title && <p>{detail}.</p>}
      {stopped && (
        <p class="muted">
          {session.dirty.value
            ? 'Changes since your last download cannot be recovered if you reopen it.'
            : 'Reopening starts the editor again with no design open.'}
        </p>
      )}
      <div class="trouble-actions">
        <Button variant="primary" onClick={() => session.reopen()}>{stopped ? 'Reopen' : 'Try again'}</Button>
        {!stopped && <Button onClick={() => session.reopen(true)}>Use compatibility mode</Button>}
      </div>
    </div>
  )
}

/** What covers the frame while it cannot be used. */
export function EditorCover({ session, small }: { session: Session; small: boolean }) {
  const progress = session.port.progress.value
  if (small) {
    return (
      <div class="cover">
        <h2>Open this on a computer to edit</h2>
        <p class="muted">The modelling editor needs a larger screen.</p>
        <Button onClick={session.home}>Back to home</Button>
      </div>
    )
  }
  if (progress.phase === 'failed') return <div class="cover"><EditorTrouble session={session} /></div>
  const waiting = session.pending.value
  if (progress.phase === 'ready' && !waiting) return null
  return (
    <div class="cover">
      {waiting && <h2>{waiting.label} when the editor is ready</h2>}
      <Loading progress={progress} onRetry={() => session.reopen()} />
    </div>
  )
}
