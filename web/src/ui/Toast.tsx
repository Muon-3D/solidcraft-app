import { useEffect } from 'preact/hooks'
import type { Notice } from '../session.ts'
import { Button } from './Button.tsx'
import { Icon } from './Icon.tsx'

/** Ordinary news is announced politely and fades; a failure stays until it is dismissed. */
export function Toast({ notice, onClose }: { notice: Notice | null; onClose(): void }) {
  useEffect(() => {
    if (!notice || notice.tone === 'danger') return
    const timer = setTimeout(onClose, 6000)
    return () => clearTimeout(timer)
  }, [notice?.id])
  return (
    <div class="toasts" role="status">
      {notice && (
        <div class={`toast ${notice.tone}`}>
          <Icon name={notice.tone === 'danger' ? 'alert' : 'check'} />
          <span>{notice.text}</span>
          <Button variant="ghost" icon="close" label="Dismiss" onClick={onClose} />
        </div>
      )}
    </div>
  )
}
