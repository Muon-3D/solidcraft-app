import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { Button } from './Button.tsx'

/** A 344 px panel on the right. It pushes the editor; below 1100 px it overlays with a scrim. */
export function Panel({ title, onClose, children }: { title: string; onClose(): void; children: ComponentChildren }) {
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current!.focus()
    return () => before?.focus()
  }, [])
  return (
    <>
      <div class="scrim" onClick={onClose} />
      <aside class="panel" ref={panel} tabIndex={-1} aria-label={title}
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
        <header>
          <h2>{title}</h2>
          <Button variant="ghost" icon="close" label={`Close ${title}`} onClick={onClose} />
        </header>
        {children}
      </aside>
    </>
  )
}
