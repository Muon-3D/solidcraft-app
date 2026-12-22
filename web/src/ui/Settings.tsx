import { useEffect, useState } from 'preact/hooks'
import { PRODUCT_NAME } from '../name.ts'
import type { Session } from '../session.ts'
import type { Theme, ThemeChoice } from '../theme.ts'
import { Button } from './Button.tsx'
import { Panel } from './Panel.tsx'
import { size } from './Recovery.tsx'

export const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'auto', label: 'Auto' },
]

/** What the drafts take up, whether the browser may clear them, and dropping old checkpoints. */
function Storage({ session }: { session: Session }) {
  const [usage, setUsage] = useState<string | null>(null)
  const [kept, setKept] = useState<boolean | null>(null)
  const [round, setRound] = useState(0)
  useEffect(() => {
    let shown = true
    session.usage().then(({ drafts, bytes }) => {
      if (shown) setUsage(`${drafts} ${drafts === 1 ? 'design' : 'designs'}, ${size(bytes)} with earlier copies.`)
    }, () => { if (shown) setUsage('This browser’s storage cannot be read.') })
    navigator.storage?.persisted?.().then((value) => { if (shown) setKept(value) }, () => {})
    return () => { shown = false }
  }, [round])
  return (
    <section>
      <h3>Storage on this device</h3>
      <p class="muted small">{usage ?? 'Counting…'}</p>
      {kept !== null && (
        <p class="muted small">
          {kept ? 'The browser keeps them unless you clear site data.' : 'The browser may clear them if the device runs short of space.'}
        </p>
      )}
      <Button onClick={() => { void session.deleteCheckpoints().then(() => setRound(round + 1)) }}>Delete old checkpoints</Button>
      <p class="muted small">Each design keeps its two newest copies.</p>
    </section>
  )
}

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
      <Storage session={session} />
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
