import { useState } from 'preact/hooks'
import { PRODUCT_NAME, PRODUCT_SHORT } from '../name.ts'
import type { Session } from '../session.ts'
import type { Theme } from '../theme.ts'
import { Button } from './Button.tsx'
import { Dialog } from './Dialog.tsx'
import { Icon } from './Icon.tsx'
import { Menu } from './Menu.tsx'
import { SaveChip } from './SaveState.tsx'
import { THEMES } from './Settings.tsx'

export function TopBar({ session, theme, small, onOpen, settingsOpen, onSettings }: {
  session: Session; theme: Theme; small: boolean; onOpen(): void; settingsOpen: boolean; onSettings(): void
}) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const design = session.design.value
  const editing = session.view.value === 'editor' && design !== null && !small
  const usable = session.port.progress.value.phase === 'ready' && !session.working.value

  return (
    <header class="topbar">
      <button type="button" class="lockup" onClick={session.home} aria-label={`${PRODUCT_NAME} home`}>
        <span class="lockup-line">
          <span class="wordmark">MUON3D</span><span class="rule" /><span class="product">{PRODUCT_SHORT}</span>
        </span>
      </button>
      {editing && (
        <>
          <Menu label={`Design ${design.name}`} class="design-name" items={[
            { label: 'Rename…', select: () => setRenaming(design.name), disabled: !usable },
            { label: 'Download', select: session.download, disabled: !usable },
            { label: 'New design', select: session.newDesign },
            { label: 'Open a file…', select: onOpen },
          ]}>
            <span class="name">{design.name}</span><Icon name="down" />
          </Menu>
          <SaveChip session={session} />
          <span class="spacer" />
          <Button variant="ghost" icon="undo" label="Undo" disabled={!usable} onClick={session.undo} />
          <Button variant="ghost" icon="redo" label="Redo" disabled={!usable} onClick={session.redo} />
        </>
      )}
      <span class="spacer" />
      {editing && <Button icon="download" disabled={!usable} onClick={session.download}>Download</Button>}
      <Menu label="Theme" class="round" end items={THEMES.map((entry) => ({
        label: entry.label, checked: theme.choice.value === entry.value, select: () => theme.set(entry.value),
      }))}>
        <Icon name="theme" />
      </Menu>
      <Button variant="ghost" icon="settings" label="Settings" aria-expanded={settingsOpen} onClick={onSettings} />
      <span class="visually-hidden" role="status">
        {editing && session.saveState.value?.kind === 'failed' ? 'Not saved' : editing ? 'Changes are saved on this device' : ''}
      </span>
      {renaming !== null && (
        <Dialog title="Rename design" yes="Rename" onClose={() => setRenaming(null)}
          onYes={() => { session.rename(renaming); setRenaming(null) }}>
          <label class="field">
            <span>Name</span>
            <input value={renaming} maxLength={128} required onInput={(event) => setRenaming(event.currentTarget.value)} />
          </label>
        </Dialog>
      )}
    </header>
  )
}
