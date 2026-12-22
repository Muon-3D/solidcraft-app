// A draft is the copy of a design kept in this browser (design section 5).

export interface Draft {
  id: string // local UUID, stable for the design
  owner: string | null // account id; null when made signed out
  item: string | null // Library item
  base: number | null // cloud version this draft descends from
  name: string
  format: 'sc' | 'json'
  bytes: Uint8Array<ArrayBuffer>
  sha256: string
  revision: number
  savedAt: number
  cloud: { version: number; sha256: string } | null
  pending: { version: number; sha256: string; startedAt: number } | null
  conflict: { current: number } | null
  /** Written while a feature was open for editing, so rolled back to that feature. */
  midEdit?: boolean
}

/** A draft without its bytes. `seq` orders the writes, whatever the clock says. */
export type DraftHead = Omit<Draft, 'bytes'> & { seq: number; size: number; beforeEdit?: boolean }

/** `damaged` counts newer copies that could not be read: this one is older than the last write. */
export type StoredDraft = Draft & { damaged?: number }

/** What a draft keeps that the editor does not know. */
export type DraftMeta = Pick<Draft, 'id' | 'owner' | 'item' | 'base' | 'cloud' | 'pending' | 'conflict'>

export const newMeta = (owner: string | null, id: string = crypto.randomUUID()): DraftMeta =>
  ({ id, owner, item: null, base: null, cloud: null, pending: null, conflict: null })

export const metaOf = ({ id, owner, item, base, cloud, pending, conflict }: Draft): DraftMeta =>
  ({ id, owner, item, base, cloud, pending, conflict })

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** What is known about a draft beside its design. Changed with `patch`, never by a write of bytes. */
export type DraftPatch = Partial<Pick<Draft, 'owner' | 'item' | 'base' | 'cloud' | 'pending' | 'conflict'>>

export type StoreErrorKind =
  | 'quota' // out of space
  | 'unavailable' // this browser will not keep anything
  | 'elsewhere' // somebody else wrote this draft since it was read here
  | 'damaged' // no copy can be read
  | 'outdated' // a newer version of this page changed the storage
  | 'failed'

export class StoreError extends Error {
  readonly kind: StoreErrorKind
  constructor(kind: StoreErrorKind, message: string) {
    super(message)
    this.name = 'StoreError'
    this.kind = kind
  }
}
