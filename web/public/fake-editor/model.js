// A small in-memory document that behaves as the editor does across the boundary.
// Shared by the fake editor page and FakeEditorPort. Development and tests only.

const MARK = 'muon-fake-design'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const CONTAINER = 'SCFAKE\n'

export function createModel() {
  let ids = 0
  let revision = 0
  let documentId = ''
  let design = { name: 'Untitled', bodies: [] }
  let undo = []
  let redo = []
  let savedRevision = 0
  const listeners = new Set()

  const copy = () => structuredClone(design)
  const moved = () => {
    revision += 1
    for (const listener of [...listeners]) listener({ document_id: documentId, revision, in_progress: false })
  }
  const replace = (next) => {
    design = next
    undo = []
    redo = []
    documentId = 'fake-' + ++ids
    moved()
    savedRevision = revision
  }
  const change = (edit) => {
    undo.push(copy())
    redo = []
    edit()
    moved()
  }
  replace(design)

  const text = () => JSON.stringify({ [MARK]: 1, ...design })
  const read = (source, name) => {
    let parsed
    try {
      parsed = JSON.parse(source)
    } catch {
      throw new Error('not a design file')
    }
    if (parsed?.[MARK] !== 1 || !Array.isArray(parsed.bodies)) throw new Error('not a design file')
    return { name: name?.trim() || parsed.name, bodies: parsed.bodies }
  }

  return {
    revision: () => ({ document_id: documentId, revision }),
    name: () => design.name,
    bodies: () => design.bodies.map((body) => ({ name: body })),
    dirty: () => revision !== savedRevision,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    execute(command, params = {}) {
      switch (command) {
        case 'solid.box':
          change(() => design.bodies.push(params.body_name ?? 'Body ' + (design.bodies.length + 1)))
          return {}
        case 'component.rename': {
          const name = String(params.name ?? '').trim()
          if (!name || name.length > 128) throw new Error('component.rename: name must be 1 to 128 characters')
          change(() => { design.name = name })
          return { name }
        }
        case 'file.new':
          replace({ name: params.name ?? 'Untitled', bodies: [] })
          return { name: design.name }
        case 'edit.undo':
        case 'edit.redo': {
          const [from, to] = command === 'edit.undo' ? [undo, redo] : [redo, undo]
          if (!from.length) throw new Error(command === 'edit.undo' ? 'nothing to undo' : 'nothing to redo')
          to.push(copy())
          design = from.pop()
          moved()
          return {}
        }
        default:
          throw new Error('unknown command ' + command)
      }
    },
    exportJson() {
      return { document_id: documentId, name: design.name, revision, dirty: revision !== savedRevision, format: 'json', text: text() }
    },
    exportContainer() {
      const { text: _, ...reply } = this.exportJson()
      return { reply: { ...reply, format: 'container' }, bytes: encoder.encode(CONTAINER + text()) }
    },
    importJson(source, name) {
      replace(read(source, name))
      return { name: design.name, features: design.bodies.length, errors: 0, revision }
    },
    importContainer(bytes, name) {
      const source = decoder.decode(bytes)
      if (source.startsWith(CONTAINER)) return this.importJson(source.slice(CONTAINER.length), name)
      return this.importJson(source, name)
    },
    saved(at) {
      if (at !== revision) throw new Error(`the design changed since revision ${at} (now ${revision})`)
      savedRevision = at
      return { revision, dirty: false }
    },
    mesh: () => encoder.encode('PK\u0003\u0004 fake 3mf ' + design.bodies.length),
    picture: () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  }
}
