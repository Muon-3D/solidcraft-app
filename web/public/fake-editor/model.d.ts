export interface FakeModel {
  revision(): { document_id: string; revision: number }
  name(): string
  bodies(): { name: string }[]
  dirty(): boolean
  subscribe(listener: (state: { document_id: string; revision: number; in_progress: boolean }) => void): () => void
  execute(command: string, params?: any): unknown
  exportJson(): { document_id: string; name: string; revision: number; dirty: boolean; format: string; text: string }
  exportContainer(): { reply: { document_id: string; name: string; revision: number }; bytes: Uint8Array<ArrayBuffer> }
  importJson(text: string, name?: string): { revision: number }
  importContainer(bytes: Uint8Array, name?: string): { revision: number }
  saved(revision: number): { revision: number; dirty: boolean }
  mesh(): Uint8Array<ArrayBuffer>
  picture(): Uint8Array<ArrayBuffer>
}
export function createModel(): FakeModel
