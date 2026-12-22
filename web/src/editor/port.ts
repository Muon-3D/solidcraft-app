import type { ReadonlySignal } from '@preact/signals'

// The contract across the frame boundary (design section 2). The first block is the design's
// interface as written; `ShellEditorPort` adds what the shell turned out to need.

export type EditorPhase = 'idle' | 'downloading' | 'starting' | 'ready' | 'failed'
export interface EditorProgress { phase: EditorPhase; received: number; total: number | null; error?: string }
export interface DesignState {
  documentId: string
  revision: number
  /** A drag or another open gesture: the design is between two states. */
  inProgress: boolean
  /** Work under way that may still change the design. Null when this editor cannot say. */
  computing?: boolean | null
  /** A feature's editor is open: the design that can be exported is rolled back to it. */
  featureEditing?: boolean
}
export interface DesignSnapshot extends DesignState { name: string; format: 'sc' | 'json'; bytes: Uint8Array<ArrayBuffer> }
export interface DesignInput { bytes: Uint8Array<ArrayBuffer>; format: 'sc' | 'json'; name: string }
export interface EditorCan { container: boolean; mesh: boolean; picture: boolean; push: boolean; prefs: boolean }
export type EditorThemeId = 'muon-dark' | 'muon-light'

export interface EditorPort {
  readonly progress: ReadonlySignal<EditorProgress>
  readonly can: EditorCan
  start(): void // loads the frame once; idempotent
  state(): Promise<DesignState>
  snapshot(): Promise<DesignSnapshot>
  mesh(): Promise<Uint8Array<ArrayBuffer> | null> // 3MF; null when the design has no body
  picture(): Promise<Uint8Array<ArrayBuffer> | null> // PNG, at most 1 MiB
  open(input: DesignInput): Promise<DesignState>
  run(command: string, params?: object): Promise<unknown>
  preferences(page?: string): Promise<void>
  /** `chosen`: the person pressed the switch, so it may replace a theme they picked in the editor. */
  theme(id: EditorThemeId, chosen?: boolean): Promise<void>
  onChange(listener: (state: DesignState) => void): () => void
}

export interface ShellEditorPort extends EditorPort {
  /**
   * Tells the editor the host has kept this revision (`document.saved`). False when the design
   * has changed since: that is "changed again", not an error.
   */
  markSaved(revision: number): Promise<boolean>
  /** Throws the frame away and loads it again, after a failure or a stop. The design is lost. */
  restart(options?: { compatibility?: boolean }): void
  /** Told of anything typed or clicked in the editor, before its effect can be seen. */
  onActivity?(listener: () => void): () => void
  /** True while a mouse button or finger is down in the editor. */
  pointerDown?(): boolean
}

export type EditorErrorKind = 'not-ready' | 'timeout' | 'stopped' | 'refused' | 'unsupported'

export class EditorError extends Error {
  readonly kind: EditorErrorKind
  constructor(kind: EditorErrorKind, message: string) {
    super(message)
    this.name = 'EditorError'
    this.kind = kind
  }
}

export const CALL_TIMEOUT_MS = 10_000
export const SLOW_CALL_TIMEOUT_MS = 120_000
export const POLL_MS = 1000
export const PICTURE_LIMIT = 1024 * 1024

export const sameState = (a: DesignState, b: DesignState) =>
  a.documentId === b.documentId && a.revision === b.revision && a.inProgress === b.inProgress && a.computing === b.computing && a.featureEditing === b.featureEditing
