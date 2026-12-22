import type { SaveFailure, SaveState } from '../drafts/autosave.ts'
import { clock, type Session } from '../session.ts'
import { Button } from './Button.tsx'
import { Icon, type IconName } from './Icon.tsx'

export const FAILURE: Record<SaveFailure, string> = {
  quota: 'This browser is out of space.',
  unavailable: 'This browser will not keep designs.',
  elsewhere: 'It was changed in another tab.',
  editor: 'The editor did not answer.',
  failed: 'The browser’s storage failed.',
  outdated: 'A newer version of this page changed its storage; reload after downloading.',
}

export function saveText(state: SaveState): string {
  if (state.kind === 'empty') return 'No changes yet'
  if (state.kind === 'editing') return 'Editing'
  if (state.kind === 'saved') return 'Saved on this device'
  if (state.kind === 'midEdit') return `Saved while a feature is being edited · ${clock(state.at)}`
  if (state.kind === 'unfinished') return `Recent work not saved · last saved ${clock(state.at)}`
  if (state.kind === 'unsure') return `May not be saved · last written ${clock(state.at)}`
  return 'Not saved'
}

/** The small state beside the design's name. "Saved" only once a write has completed. */
export function SaveChip({ session }: { session: Session }) {
  const state = session.saveState.value
  if (!state) return null
  const icon: IconName = state.kind === 'saved' || state.kind === 'empty' ? 'check' : state.kind === 'editing' ? 'dot' : 'alert'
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
      {state?.kind === 'unfinished' && design && !dead && (
        <div class="save-trouble" role="alert">
          <Icon name="alert" />
          <p>
            <strong>Recent work in {design.name} is not saved.</strong> The editor is still working. Last saved {clock(state.at)}.
          </p>
          <Button onClick={session.download}>Download design</Button>
        </div>
      )}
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
