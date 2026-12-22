import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { Button } from './Button.tsx'

/** The native dialog: it traps focus, closes on Escape and gives focus back. */
export function Dialog({ title, yes, onYes, onClose, extra, children }: {
  title: string; yes: string; onYes(): void; onClose(): void; children: ComponentChildren
  extra?: { label: string; run(): void }
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    const before = document.activeElement as HTMLElement | null
    element.showModal()
    element.querySelector<HTMLInputElement>('input')?.select()
    return () => {
      element.close()
      before?.focus()
    }
  }, [])
  return (
    <dialog ref={dialog} class="dialog" aria-label={title} onCancel={(event) => { event.preventDefault(); onClose() }}>
      <form onSubmit={(event) => { event.preventDefault(); onYes() }}>
        <h2>{title}</h2>
        {children}
        <div class="dialog-actions">
          {extra && <Button class="extra" onClick={extra.run}>{extra.label}</Button>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit">{yes}</Button>
        </div>
      </form>
    </dialog>
  )
}
