import { useEffect, useState } from 'preact/hooks'
import type { EditorProgress } from '../editor/port.ts'

/** How long without any movement before the shell says it is slow. */
export const SLOW_AFTER_MS = 45_000

const megabytes = (bytes: number) => Math.round(bytes / 1e6)

export function loadingText({ phase, received, total }: EditorProgress): string {
  const lead = 'Getting the editor ready'
  if (phase === 'starting') return `${lead} · starting`
  if (phase !== 'downloading' || !received) return `${lead}…`
  return total ? `${lead} · ${megabytes(received)} of ${megabytes(total)} MB` : `${lead} · ${megabytes(received)} MB`
}

/** The engine's own numbers. With no known size there is no bar: none is made up. */
export function Loading({ progress, onRetry }: { progress: EditorProgress; onRetry(): void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [progress.phase, progress.received])
  const { phase, received, total } = progress
  const known = phase === 'downloading' && total && received <= total
  return (
    <div class="loading">
      <p>{loadingText(progress)}</p>
      {known ? <progress max={total} value={received} aria-label="Editor download" /> : null}
      {slow && (
        <p class="muted">
          This is taking longer than usual. <button type="button" class="link" onClick={onRetry}>Try again</button>
        </p>
      )}
    </div>
  )
}
