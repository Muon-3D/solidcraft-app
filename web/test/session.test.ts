import { describe, expect, it } from 'vitest'
import { createFakeEditor } from '../src/editor/fake.ts'
import { createSession, fileName } from '../src/session.ts'
import { parseChoice, resolveTheme } from '../src/theme.ts'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
function setup({ small = false, hosted = true } = {}) {
  const port = createFakeEditor({ hosted })
  const downloads: { name: string; bytes: Uint8Array }[] = []
  const session = createSession(port, { small: () => small, download: (name, bytes) => downloads.push({ name, bytes }) })
  return { port, session, downloads }
}
const file = (name: string, content: string) =>
  ({ name, size: content.length, arrayBuffer: async () => new TextEncoder().encode(content).buffer as ArrayBuffer })
const saved = JSON.stringify({ 'muon-fake-design': 1, name: 'Plate', bodies: ['Body'] })

describe('session', () => {
  it('keeps a choice made before the editor is ready, then runs it', async () => {
    const { port, session } = setup()
    session.newDesign()
    expect(session.pending.value?.label).toBe('Starting a new design')
    expect(session.view.value).toBe('editor')
    await settle()
    expect(session.pending.value).toBeNull()
    expect(session.design.value).toEqual({ name: 'Untitled' })
    expect(session.dirty.value).toBe(false)
    expect(port.fake.loads).toBe(1)
  })

  it('renames, undoes, redoes and downloads', async () => {
    const { port, session, downloads } = setup()
    session.newDesign()
    await settle()
    session.rename('  Bracket ')
    await settle()
    expect(session.design.value?.name).toBe('Bracket')
    expect(session.dirty.value).toBe(true)
    await port.run('solid.box')
    session.undo()
    await settle()
    expect(await port.mesh()).toBeNull()
    session.redo()
    await settle()
    expect(await port.mesh()).not.toBeNull()
    session.download()
    await settle()
    expect(downloads.map((d) => d.name)).toEqual(['Bracket.sc'])
    expect(session.dirty.value).toBe(false)
    expect(session.notice.value?.text).toBe('Downloaded Bracket.sc.')
  })

  it('does not call a design saved when the editor refuses', async () => {
    const { port, session, downloads } = setup()
    session.newDesign()
    await settle()
    await port.run('solid.box')
    port.markSaved = async () => false
    session.download()
    await settle()
    expect(downloads).toHaveLength(1)
    expect(session.dirty.value).toBe(true)
    expect(session.notice.value?.text).toContain('changed while it was saving')
  })

  it('asks before throwing away changes, and keeps them if a file does not open', async () => {
    const { port, session } = setup()
    session.newDesign()
    await settle()
    await port.run('solid.box')
    session.openFile(file('Broken.json', '{"nope'))
    expect(session.question.value?.title).toBe('Discard changes to Untitled?')
    session.question.value!.run()
    await settle()
    expect(session.design.value?.name).toBe('Untitled')
    expect(session.dirty.value).toBe(true)
    expect(session.notice.value).toMatchObject({ tone: 'danger' })
    expect(session.notice.value?.text).toContain('your current design is unchanged')
  })

  it('opens a file, going by its contents, and returns home when the first one fails', async () => {
    const { session } = setup()
    session.openFile(file('Broken.sc', 'PKnonsense'))
    await settle()
    await settle()
    expect(session.view.value).toBe('home')
    expect(session.design.value).toBeNull()
    session.openFile(file('Plate.sc', saved))
    await settle()
    expect(session.design.value).toEqual({ name: 'Plate' })
    expect(session.dirty.value).toBe(false)
  })

  it('does not load the editor on a small screen', () => {
    const { port, session } = setup({ small: true })
    session.newDesign()
    expect(session.view.value).toBe('editor')
    expect(port.fake.loads).toBe(0)
  })
})

describe('names and themes', () => {
  it('makes safe file names', () => {
    expect(fileName('Bracket', 'sc')).toBe('Bracket.sc')
    expect(fileName('../a/b:c*', 'json')).toBe('-a-b-c-.json')
    expect(fileName('  ', 'sc')).toBe('Untitled.sc')
  })
  it('defaults to dark and follows the system only on auto', () => {
    expect(parseChoice(null)).toBe('dark')
    expect(parseChoice('nonsense')).toBe('dark')
    expect(resolveTheme('dark', true)).toBe('dark')
    expect(resolveTheme('auto', true)).toBe('light')
    expect(resolveTheme('light', false)).toBe('light')
  })
})
