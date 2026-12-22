import { PRODUCT_NAME } from '../name.ts'
import type { Session } from '../session.ts'
import { Button } from './Button.tsx'
import { EditorTrouble } from './EditorState.tsx'
import { Loading } from './Loading.tsx'

export function Home({ session, onOpen }: { session: Session; onOpen(): void }) {
  const progress = session.port.progress.value
  const design = session.design.value
  return (
    <main class="home">
      <div class="home-inner">
        <h1>{PRODUCT_NAME}</h1>
        <p class="muted">Parametric 3D design in your browser.</p>
        <div class="home-actions">
          <Button variant="primary" class="large" icon="plus" onClick={session.newDesign}>New design</Button>
          <Button class="large" icon="folder" onClick={onOpen}>Open a file</Button>
        </div>
        {design && (
          <button type="button" class="card" onClick={session.resume}>
            <strong>{design.name}</strong>
            <span class="muted">Open now · {session.dirty.value ? 'not downloaded' : 'no new changes'}</span>
          </button>
        )}
        <p class="muted small">Designs are not kept in this browser yet. Download a design to keep it.</p>
        {progress.phase === 'failed' ? <EditorTrouble session={session} />
          : progress.phase === 'downloading' || progress.phase === 'starting'
            ? <Loading progress={progress} onRetry={() => session.reopen()} /> : null}
      </div>
    </main>
  )
}
