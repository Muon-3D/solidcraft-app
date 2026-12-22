import { useEffect, useState } from 'preact/hooks'
import type { EditorProgress } from '../editor/port.ts'
import { PRODUCT_NAME } from '../name.ts'

/** How long a download runs before the shell says it is kept for next time. */
export const LARGE_AFTER_MS = 8000
/** How long without any movement before the shell says it is slow. */
export const SLOW_AFTER_MS = 45_000

const percent = ({ phase, received, total }: EditorProgress) =>
  phase === 'downloading' && total && received <= total ? Math.floor((received / total) * 100) : null

// No byte counts: the editor counts unpacked bytes, several times what crosses the network.
export function loadingText(progress: EditorProgress): string {
  if (progress.phase === 'starting') return 'Starting'
  const done = progress.received ? percent(progress) : null
  return done === null ? 'Fetching the editor' : `${done}%`
}

/** `megabytes` is what really crosses the network, measured at assembly; null when not known. */
export const largeText = (megabytes: number | null) =>
  `${megabytes ? `The first download is about ${megabytes} MB.` : 'This download is large.'} It is kept in this browser, so next time is quicker.`

const downloadSize = () => Number(document.querySelector<HTMLMetaElement>('meta[name="muon-editor-mb"]')?.content) || null

/** What a screen reader is told: it changes a handful of times, not with every byte. */
export function announcement(progress: EditorProgress): string {
  if (progress.phase === 'starting') return `Starting ${PRODUCT_NAME}`
  const quarter = Math.floor((percent(progress) ?? 0) / 25) * 25
  return quarter ? `Loading ${PRODUCT_NAME}, ${quarter} percent` : `Loading ${PRODUCT_NAME}`
}

/** Four layers of a part, laid down one after another. */
function Building() {
  return (
    <svg class="building" viewBox="0 0 96 88" aria-hidden="true">
      {[56, 46, 36, 26].map((y) => (
        <g class="layer" key={y}>
          <path class="left" d={`M12 ${y}L48 ${y + 18}v8L12 ${y + 8}Z`} />
          <path class="right" d={`M84 ${y}L48 ${y + 18}v8L84 ${y + 8}Z`} />
          <path class="top" d={`M48 ${y - 18}L84 ${y}L48 ${y + 18}L12 ${y}Z`} />
        </g>
      ))}
    </svg>
  )
}

/**
 * The engine's own numbers. With no known size there is no bar: none is made up. `screen` is the one
 * that covers the editor, with the drawing and the name.
 */
export function Loading({ progress, onRetry, screen }: { progress: EditorProgress; onRetry(): void; screen?: boolean }) {
  const [large, setLarge] = useState(false)
  const [slow, setSlow] = useState(false)
  const downloading = progress.phase === 'downloading'
  useEffect(() => {
    setLarge(false)
    if (!downloading) return
    const timer = setTimeout(() => setLarge(true), LARGE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [downloading])
  useEffect(() => {
    setSlow(false)
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [progress.phase, progress.received])
  const { total, received } = progress
  const known = percent(progress) !== null
  return (
    <div class="loading">
      {screen && <Building />}
      {screen && <p class="loading-title">Getting {PRODUCT_NAME} ready</p>}
      <p>{screen ? loadingText(progress) : `Getting ${PRODUCT_NAME} ready · ${loadingText(progress)}`}</p>
      {known ? <progress max={total!} value={received} aria-label="Editor download" /> : null}
      {/* The editor's worker keeps the download; a browser without workers cannot. */}
      {large && !slow && downloading && 'serviceWorker' in navigator && (
        <p>{largeText(downloadSize())}</p>
      )}
      {slow && (
        <p>
          This is taking longer than usual. <button type="button" class="link" onClick={onRetry}>Try again</button>
        </p>
      )}
      <span class="visually-hidden" role="status">{announcement(progress)}</span>
    </div>
  )
}
