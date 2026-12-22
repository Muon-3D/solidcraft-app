import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'

export interface MenuItem { label: string; select(): void; checked?: boolean; disabled?: boolean }

/** A button with a menu: arrows move, Escape or a click elsewhere closes, focus comes back. */
export function Menu({ label, items, children, class: extra, end }: {
  label: string; items: MenuItem[]; children: ComponentChildren; class?: string
  /** Opens leftwards, for a button near the right edge. */
  end?: boolean
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const entries = () => [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
  const close = (focus = true) => {
    setOpen(false)
    if (focus) trigger.current?.focus()
  }

  useLayoutEffect(() => {
    if (!open) return
    entries()[0]?.focus()
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) close(false) }
    // A click inside the editor frame never reaches this document, but it does take the focus.
    const left = () => close(false)
    document.addEventListener('pointerdown', outside)
    addEventListener('blur', left)
    return () => {
      document.removeEventListener('pointerdown', outside)
      removeEventListener('blur', left)
    }
  }, [open])

  function keys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      return close()
    }
    if (event.key === 'Tab') return close(false)
    const all = entries()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const step = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key]
    if (step === undefined) return
    event.preventDefault()
    all[(step + all.length) % all.length]?.focus()
  }

  return (
    <div class={end ? 'menu end' : 'menu'} ref={root}>
      <button type="button" ref={trigger} class={`button ghost ${extra ?? ''}`} aria-haspopup="menu" aria-expanded={open}
        aria-label={label} title={label} onClick={() => setOpen(!open)}>
        {children}
      </button>
      {open && (
        <div class="menu-list" role="menu" aria-label={label} ref={list} onKeyDown={keys}>
          {items.map((item) => (
            <button type="button" key={item.label} role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.checked} disabled={item.disabled} tabIndex={-1}
              onClick={() => { close(); item.select() }}>
              <span>{item.label}</span>
              {item.checked && <span class="tick" aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
