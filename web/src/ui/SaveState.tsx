import type { SaveFailure, SaveState } from '../drafts/autosave.ts'
import type { Session } from '../session.ts'
import { Button } from './Button.tsx'
import { Icon, type IconName } from './Icon.tsx'

export const FAILURE: Record<SaveFailure, string> = {
  quota: 'This browser is out of space.',
  unavailable: 'This browser will not keep designs.',
  elsewhere: 'It was changed in another tab.',
  editor: 'The editor did not answer.',
  failed: 'The browser’s storage failed.',
}

export function saveText(state: SaveState): string {
  if (state.kind === 'empty') return 'No changes yet'
  if (state.kind === 'editing') return 'Editing'
  if (state.kind === 'saved') return 'Saved on this device'
  return 'Not saved'
}

/** The small state beside the design's name. "Saved" only once a write has completed. */
export function SaveChip({ session }: { session: Session }) {
  const state = session.saveState.value
  if (!state) return null
  const icon: IconName = state.kind === 'failed' ? 'alert' : state.kind === 'editing' ? 'dot' : 'check'
  return (
    <span class={`save-state ${state.kind}`}>
      <Icon name={icon} />
      <span>{saveText(state)}</span>
    </span>
  )
}

/** A failure to save is said in full, wherever the person is, with a way out. */
export function SaveTrouble({ session }: { session: Session }) {
  const state = session.saveState.value
  const design = session.design.value
  // A dead editor has its own screen, which says what is safe.
  const dead = session.port.progress.value.phase === 'failed'
  const failed = state?.kind === 'failed' && design && !(dead && state.reason === 'editor') ? state : null
  return (
    <>
      {failed && (
        <div class="save-trouble" role="alert">
          <Icon name="alert" />
          <p><strong>{design!.name} is not saved.</strong> {FAILURE[failed.reason]} Download it to keep your latest changes.</p>
          <Button variant="primary" onClick={session.download} disabled={dead}>Download design</Button>
        </div>
      )}
    </>
  )
}
