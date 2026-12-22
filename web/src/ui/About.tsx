import { useLayoutEffect, useRef } from 'preact/hooks'
import { PRODUCT_NAME } from '../name.ts'
import { Button } from './Button.tsx'

export const CREDIT = `${PRODUCT_NAME} is built on SolidCraft, an open-source CAD by the SolidCraft contributors.`
const PROJECT = 'https://github.com/tangency-labs/solidcraft'

const Outside = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
)

/** Whose work this is, and the licences it comes under. */
export function About({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    const before = document.activeElement as HTMLElement | null
    element.showModal()
    return () => {
      element.close()
      before?.focus()
    }
  }, [])
  return (
    <dialog ref={dialog} class="dialog about" aria-label={`About ${PRODUCT_NAME}`}
      onCancel={(event) => { event.preventDefault(); onClose() }}>
      <div class="about-inner">
        <h2>About {PRODUCT_NAME}</h2>
        <p>{CREDIT} Thank you to them.</p>
        <p>Muon3D’s version is modified. It is not made or endorsed by the SolidCraft contributors.</p>
        <p><Outside href={PROJECT}>The SolidCraft project on GitHub</Outside></p>
        <section>
          <h3>Licences</h3>
          <p>SolidCraft’s code is licensed under MIT or Apache-2.0, at your choice.</p>
          <ul>
            <li><Outside href="/licences/LICENSE-MIT.txt">MIT License</Outside></li>
            <li><Outside href="/licences/LICENSE-APACHE.txt">Apache License 2.0</Outside></li>
            <li><Outside href="/licences/NOTICE.txt">Notice</Outside></li>
            <li><Outside href="/licences/THIRD-PARTY-LICENSES.txt">Third-party licences</Outside></li>
            <li><Outside href="/licences/FONTS.txt">Fonts in the editor: IBM Plex and others</Outside></li>
            <li><Outside href="/fonts/OFL-Inter.txt">Inter font, SIL Open Font License</Outside></li>
            <li><Outside href="/fonts/OFL-KronaOne.txt">Krona One font, SIL Open Font License</Outside></li>
          </ul>
          <p>The page around the editor is built with Preact, MIT License.</p>
        </section>
        <div class="dialog-actions">
          <Button variant="primary" onClick={onClose}>Close</Button>
        </div>
      </div>
    </dialog>
  )
}
