import { clock, type Session } from '../session.ts'
import { Button } from './Button.tsx'
import { Icon } from './Icon.tsx'
import { Loading } from './Loading.tsx'

/** Why a narrow window does not edit: a phone needs a computer, a desktop only needs more room. */
export const elsewhere = (touch: boolean) => (touch ? 'Open this on a computer to edit' : 'Make this window wider to edit')
/** A finger for a pointer: a phone or a tablet, not a desktop window made narrow. */
export const touchDevice = () => matchMedia('(pointer: coarse)').matches

/** The engine's reason as a sentence, without the address of the file that failed. */
export function readable(error: string): string {
  const plain = error.replace(/\s*fetching '[^']*'/, '').trim()
  return plain.charAt(0).toUpperCase() + plain.slice(1)
}

/** What is safe, said no more strongly than is known. */
function stoppedText(session: Session): string {
  const design = session.design.value
  if (!design) return 'Reopening starts the editor again with no design open.'
  const at = session.savedAt()
  const behind = session.dirty.value
  if (at !== null) return `Your work from ${clock(at)} is safe.${behind ? ' Anything done after that is lost.' : ''}`
  return behind ? `${design.name} was never saved on this device. Reopening loses it.` : 'Nothing had been changed.'
}

/** The editor failed to start, or stopped. The shell stays usable. */
export function EditorTrouble({ session }: { session: Session }) {
  const stopped = session.wasReady.value
  const title = stopped ? 'The editor stopped' : "The editor couldn't start"
  const { error = '' } = session.port.progress.value
  const detail = readable(error)
  const open = session.design.value ?? session.recovering.value
  const saved = open && (session.savedAt() !== null || session.recovering.value) ? open.id : null
  return (
    <div class="trouble" role="alert">
      <h2><Icon name="alert" size={20} />{title}</h2>
      {detail !== title && <p>{detail}.</p>}
      {stopped && <p class="muted">{stoppedText(session)}</p>}
      <div class="trouble-actions">
        <Button variant="primary" onClick={() => session.reopen()}>{stopped ? 'Reopen' : 'Try again'}</Button>
        {saved && <Button onClick={() => session.downloadDraft(saved)}>Download the saved copy</Button>}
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
        <h2>{elsewhere(touchDevice())}</h2>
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
      <Loading screen progress={progress} onRetry={() => session.reopen()} />
      {waiting && <h2>{waiting.label} when the editor is ready</h2>}
    </div>
  )
}
