import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { DraftHead } from '../drafts/model.ts'
import type { Session } from '../session.ts'
import { Button } from './Button.tsx'
import { Icon } from './Icon.tsx'
import { Menu } from './Menu.tsx'
import { saveText } from './SaveState.tsx'

export function when(at: number, now = Date.now()): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return 'today ' + time
  return date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + time
}

export const size = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} kB` : `${(bytes / 1e6).toFixed(1)} MB`)

/** The designs kept in this browser, and the one in the editor. */
export function Recovery({ session, small }: { session: Session; small: boolean }) {
  const drafts = session.drafts.value
  const trouble = session.storeTrouble.value
  const open = session.design.value
  const state = session.saveState.value
  const unlisted = open && !drafts?.some((head) => head.id === open.id)

  return (
    <>
      {trouble && (
        <div class="trouble" role="alert">
          <h2><Icon name="alert" size={20} />Saved designs cannot be read</h2>
          <p>{trouble.replace(/\.?$/, '.')} Download anything you want to keep.</p>
          <div class="trouble-actions"><Button onClick={() => void session.refresh()}>Try again</Button></div>
        </div>
      )}
      {(unlisted || !!drafts?.length) && (
        <section class="drafts" aria-label="Your designs">
          <h2>On this device</h2>
          <ul>
            {unlisted && (
              <li>
                <button type="button" class="card" onClick={session.resume} disabled={small}>
                  <strong>{open.name}</strong>
                  <span class="muted">Open now · {state ? saveText(state).toLowerCase() : ''}</span>
                </button>
              </li>
            )}
            {drafts?.map((head) => <Card key={head.id} session={session} head={head} small={small} />)}
          </ul>
        </section>
      )}
    </>
  )
}

function Card({ session, head, small }: { session: Session; head: DraftHead; small: boolean }) {
  const current = session.design.value?.id === head.id
  const state = session.saveState.value
  const note = current && state
    ? `Open now · ${state.kind === 'saved' ? 'saved ' + when(state.at) : saveText(state).toLowerCase()}`
    : `Saved ${when(head.savedAt)}${head.midEdit ? ' while a feature was being edited' : ''} · ${size(head.size)}`
  const openIt = () => (current ? session.resume() : void session.openDraft(head.id, head.name))
  return (
    <li>
      <button type="button" class="card" onClick={small ? undefined : openIt} disabled={small}>
        <strong>{head.name}</strong>
        <span class="muted">{note}</span>
      </button>
      <Menu label={`More for ${head.name}`} class="round" end items={[
        ...(small ? [] : [
          { label: 'Open', select: openIt },
          { label: 'Open a copy', select: () => session.openCopy(head.id, head.name) },
        ]),
        { label: 'Download', select: () => void session.downloadDraft(head.id) },
        { label: 'Earlier copies…', select: () => void session.showEarlier(head) },
        { label: 'Delete…', select: () => void session.remove(head) },
      ]}>
        <Icon name="more" />
      </Menu>
    </li>
  )
}

/** Copies kept from earlier in a design's life, further apart the older they are. */
export function EarlierCopies({ session }: { session: Session }) {
  const shown = session.earlier.value
  const dialog = useRef<HTMLDialogElement>(null)
  const [small, setSmall] = useState(false)
  useLayoutEffect(() => {
    if (!shown) return
    const before = document.activeElement as HTMLElement | null
    dialog.current!.showModal()
    return () => before?.focus()
  }, [shown])
  useEffect(() => { setSmall(matchMedia('(max-width: 767px)').matches) }, [shown])
  if (!shown) return null
  const { head, copies } = shown
  const close = () => { session.earlier.value = null }
  return (
    <dialog ref={dialog} class="dialog earlier" aria-label={`Earlier copies of ${head.name}`}
      onCancel={(event) => { event.preventDefault(); close() }}>
      <h2>Earlier copies of {head.name}</h2>
      <p class="muted small">
        Kept about every ten minutes of work for the last three hours, then one an hour for a day and one a day for 30 days.
      </p>
      {copies.length ? (
        <ul>
          {copies.map((copy) => (
            <li key={copy.seq}>
              <span>{when(copy.savedAt)}<span class="muted small"> · {size(copy.size)}{copy.beforeEdit ? ' · before a feature was edited' : ''}</span></span>
              {!small && <Button onClick={() => session.openCopy(head.id, copy.name, copy.seq)}>Open a copy</Button>}
              <Button variant="ghost" icon="download" label={`Download the copy from ${when(copy.savedAt)}`}
                onClick={() => void session.downloadDraft(head.id, copy.seq)} />
            </li>
          ))}
        </ul>
      ) : <p>There are none yet.</p>}
      <div class="dialog-actions"><Button onClick={close}>Close</Button></div>
    </dialog>
  )
}
