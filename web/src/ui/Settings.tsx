import { PRODUCT_NAME } from '../name.ts'
import type { Session } from '../session.ts'
import type { Theme, ThemeChoice } from '../theme.ts'
import { Button } from './Button.tsx'
import { Panel } from './Panel.tsx'

export const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'auto', label: 'Auto' },
]

export function Settings({ session, theme, onClose }: { session: Session; theme: Theme; onClose(): void }) {
  // Read the signal so the button follows the editor.
  const ready = session.port.progress.value.phase === 'ready' && session.port.can.prefs
  const usable = ready && session.design.value !== null
  return (
    <Panel title="Settings" onClose={onClose}>
      <fieldset class="segments">
        <legend>Theme</legend>
        {THEMES.map((entry) => (
          <label key={entry.value}>
            <input type="radio" name="theme" checked={theme.choice.value === entry.value} onChange={() => theme.set(entry.value)} />
            <span>{entry.label}</span>
          </label>
        ))}
      </fieldset>
      <section>
        <h3>Modelling</h3>
        <Button disabled={!usable} onClick={() => { onClose(); session.preferences() }}>Modelling preferences…</Button>
        <p class="muted small">{usable ? 'Units, mouse and shortcuts.' : 'Open a design first.'}</p>
      </section>
      <section>
        <h3>About and licences</h3>
        <p class="muted small">
          {PRODUCT_NAME}. Fonts: <a href="/fonts/OFL-Inter.txt" target="_blank" rel="noopener">Inter</a> and{' '}
          <a href="/fonts/OFL-KronaOne.txt" target="_blank" rel="noopener">Krona One</a>, SIL Open Font License.
          Interface built with Preact, MIT License. The editor lists its own licences.
        </p>
      </section>
    </Panel>
  )
}
