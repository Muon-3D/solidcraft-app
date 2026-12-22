import { PRODUCT_NAME } from '../name.ts'
import { CREDIT } from './About.tsx'
import type { Session } from '../session.ts'
import { Button } from './Button.tsx'
import { elsewhere, EditorTrouble, touchDevice } from './EditorState.tsx'
import { Loading } from './Loading.tsx'
import { Recovery } from './Recovery.tsx'

export function Home({ session, onOpen, onAbout, small }: { session: Session; onOpen(): void; onAbout(): void; small: boolean }) {
  const progress = session.port.progress.value
  return (
    <main class="home">
      <div class="home-inner">
        <h1>{PRODUCT_NAME}</h1>
        <p class="muted">Parametric 3D design in your browser.</p>
        {/* A narrow screen has no modelling: both of these would end at that message. */}
        {small ? <p class="home-actions">{elsewhere(touchDevice())}.</p> : (
          <div class="home-actions">
            <Button variant="primary" class="large" icon="plus" onClick={session.newDesign}>New design</Button>
            <Button class="large" icon="folder" onClick={onOpen}>Open a file</Button>
          </div>
        )}
        {progress.phase === 'failed' ? <EditorTrouble session={session} />
          : progress.phase === 'downloading' || progress.phase === 'starting'
            ? <Loading progress={progress} onRetry={() => session.reopen()} /> : null}
        <Recovery session={session} small={small} />
        <p class="muted small">
          Designs are kept in this browser, on this device only. Clearing site data removes them, so download the ones you need elsewhere. A private window keeps nothing after it is closed.
        </p>
        <p class="credit small">
          {CREDIT} <button type="button" class="link" onClick={onAbout}>About {PRODUCT_NAME}</button>
        </p>
      </div>
    </main>
  )
}
