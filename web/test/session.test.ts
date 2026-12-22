import { signal } from '@preact/signals'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTabLocks, type TabLocks } from '../src/drafts/lock.ts'
import { createDraftStore, DATABASE } from '../src/drafts/store.ts'
import { createFakeEditor } from '../src/editor/fake.ts'
import { createSession, fileName, type Session } from '../src/session.ts'
import { parseChoice, resolveTheme } from '../src/theme.ts'
import { freshFactory, manualClock, settle, text, until } from './helpers.ts'
import { browser } from './tabs.ts'

let open: TabLocks[] = []
afterEach(() => {
  for (const locks of open) locks.close()
  open = []
  vi.restoreAllMocks()
})

/** One tab. Give two of them the same `world` to share a browser. */
function world() {
  return { factory: freshFactory(), shared: browser() }
}
function setup({ small = false, hosted = true, where = world() } = {}) {
  const port = createFakeEditor({ hosted })
  const downloads: { name: string; bytes: Uint8Array }[] = []
  const clock = manualClock()
  const store = createDraftStore({ factory: where.factory, now: clock.now })
  const locks = createTabLocks({ ...where.shared.tab(), timeoutMs: 200 })
  open.push(locks)
  const hidden = signal(false)
  const session = createSession(port, {
    small: () => small, store, locks, hidden, now: clock.now, setTimer: clock.setTimer,
    download: (name, bytes) => downloads.push({ name, bytes }),
  })
  return { port, session, downloads, clock, store, locks, hidden, where }
}
type Tab = ReturnType<typeof setup>

const idle = async (session: Session) => {
  // Long enough for a choice to take its lock and begin.
  await settle()
  await until(() => !session.working.value && !session.pending.value, 'the session')
  await settle()
}
/** A new design with one body, written. */
async function bracket(tab: Tab) {
  tab.session.newDesign()
  await idle(tab.session)
  tab.session.rename('Bracket')
  await idle(tab.session)
  await tab.port.run('solid.box')
  await tab.clock.advance(801)
  await until(() => tab.session.saveState.value?.kind === 'saved', 'the save')
  return tab.session.design.value!.id
}
const bodies = async (tab: Tab, id: string) =>
  JSON.parse(text(await createDraftStore({ factory: tab.where.factory }).read(id))!.replace(/^SCFAKE\n/, '')).bodies.length
const file = (name: string, content: string) =>
  ({ name, size: content.length, arrayBuffer: async () => new TextEncoder().encode(content).buffer as ArrayBuffer })
const saved = JSON.stringify({ 'muon-fake-design': 1, name: 'Plate', bodies: ['Body'] })
const quotaFull = () => vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
  throw new DOMException('full', 'QuotaExceededError')
})

describe('session', () => {
  it('keeps a choice made before the editor is ready, then runs it', async () => {
    const { port, session } = setup()
    session.newDesign()
    expect(session.pending.value?.label).toBe('Starting a new design')
    expect(session.view.value).toBe('editor')
    await idle(session)
    expect(session.design.value?.name).toBe('Untitled')
    expect(session.dirty.value).toBe(false)
    expect(session.saveState.value).toEqual({ kind: 'empty' })
    expect(port.fake.loads).toBe(1)
  })

  it('renames, undoes, redoes and downloads', async () => {
    const tab = setup()
    const { port, session, downloads } = tab
    session.newDesign()
    await idle(session)
    session.rename('  Bracket ')
    await idle(session)
    expect(session.design.value?.name).toBe('Bracket')
    expect(session.dirty.value).toBe(true)
    await port.run('solid.box')
    session.undo()
    await idle(session)
    expect(await port.mesh()).toBeNull()
    session.redo()
    await idle(session)
    expect(await port.mesh()).not.toBeNull()
    session.download()
    await idle(session)
    expect(downloads.map((d) => d.name)).toEqual(['Bracket.sc'])
    expect(session.notice.value?.text).toBe('Downloaded Bracket.sc.')
  })

  it('writes the design before replacing it, and lists both', async () => {
    const tab = setup()
    const id = await bracket(tab)
    await tab.port.run('solid.box')
    // Not yet written: replacing it must write it first.
    tab.session.openFile(file('Plate.sc', saved))
    await idle(tab.session)
    await tab.clock.advance(1)
    await until(() => tab.session.saveState.value?.kind === 'saved')
    expect(tab.session.question.value).toBeNull()
    expect(await bodies(tab, id)).toBe(2)
    await tab.session.refresh()
    expect(tab.session.drafts.value?.map((d) => d.name).sort()).toEqual(['Bracket', 'Plate'])
    expect(tab.locks.held(id)).toBe(false)

    void tab.session.openDraft(id, 'Bracket')
    await idle(tab.session)
    expect(tab.session.design.value).toEqual({ id, name: 'Bracket' })
    expect(tab.session.saveState.value?.kind).toBe('saved')
    expect(await tab.port.mesh()).not.toBeNull()
    await tab.port.run('solid.box')
    await tab.clock.advance(801)
    await until(() => tab.session.saveState.value?.kind === 'saved')
    expect(await bodies(tab, id)).toBe(3)
  })

  it('asks before replacing a design that cannot be written', async () => {
    const tab = setup()
    const id = await bracket(tab)
    quotaFull()
    await tab.port.run('solid.box')
    tab.session.newDesign()
    await idle(tab.session)
    expect(tab.session.question.value?.title).toBe('Bracket is not saved')
    expect(tab.session.design.value?.id).toBe(id)
    expect(tab.session.saveState.value).toEqual({ kind: 'failed', reason: 'quota' })
    tab.session.question.value!.extra!.run()
    await idle(tab.session)
    expect(tab.downloads.map((d) => d.name)).toEqual(['Bracket.sc'])
    tab.session.question.value = null
    tab.session.newDesign()
    await idle(tab.session)
    tab.session.question.value!.run()
    await idle(tab.session)
    expect(tab.session.design.value?.name).toBe('Untitled')
    expect(await bodies(tab, id)).toBe(1)
  })

  it('keeps the design when a file does not open, and goes on saving it', async () => {
    const tab = setup()
    const id = await bracket(tab)
    tab.session.openFile(file('Broken.json', '{"nope'))
    await idle(tab.session)
    expect(tab.session.notice.value?.text).toContain('your current design is unchanged')
    expect(tab.session.design.value?.id).toBe(id)
    expect(tab.session.frozen.value).toBe(false)
    await tab.port.run('solid.box')
    await tab.clock.advance(801)
    await until(() => tab.session.saveState.value?.kind === 'saved')
    expect(await bodies(tab, id)).toBe(2)
  })

  it('opens a file, going by its contents, and returns home when the first one fails', async () => {
    const { session } = setup()
    session.openFile(file('Broken.sc', 'PKnonsense'))
    await idle(session)
    expect(session.view.value).toBe('home')
    expect(session.design.value).toBeNull()
    session.openFile(file('Plate.sc', saved))
    await idle(session)
    expect(session.design.value?.name).toBe('Plate')
  })

  it('keeps a document the editor opens by itself in a draft of its own', async () => {
    const tab = setup()
    const id = await bracket(tab)
    await tab.port.run('file.new', { name: 'Made inside' })
    await tab.clock.advance(10)
    await until(() => tab.session.design.value?.name === 'Made inside')
    expect(tab.session.design.value!.id).not.toBe(id)
    expect(tab.session.notice.value?.text).toContain('Bracket is kept on this device')
    expect(await bodies(tab, id)).toBe(1)
  })

  it('opens the last saved draft again after the editor stops', async () => {
    const tab = setup()
    const id = await bracket(tab)
    await idle(tab.session)
    tab.session.reopen()
    await idle(tab.session)
    expect(tab.port.fake.loads).toBe(2)
    expect(tab.session.design.value).toEqual({ id, name: 'Bracket' })
    expect(await tab.port.mesh()).not.toBeNull()
    expect(await bodies(tab, id)).toBe(1)
  })

  it('refuses a second tab, which may open a copy or take over', async () => {
    const first = setup()
    const id = await bracket(first)
    const second = setup({ where: first.where })
    await second.session.openDraft(id, 'Bracket')
    expect(second.session.question.value?.title).toBe('Bracket is open in another tab')
    expect(second.session.design.value).toBeNull()

    second.session.question.value!.extra!.run()
    second.session.question.value = null
    await idle(second.session)
    await second.clock.advance(1)
    expect(second.session.design.value?.name).toBe('Bracket (copy)')
    expect(second.session.design.value?.id).not.toBe(id)

    // Edited but not yet written when the other tab takes over.
    await first.port.run('solid.box')
    await second.session.openDraft(id, 'Bracket')
    second.session.question.value!.run()
    second.session.question.value = null
    await until(() => second.session.design.value?.id === id, 'the takeover')
    await idle(second.session)
    expect(first.session.design.value).toBeNull()
    expect(first.session.view.value).toBe('home')
    expect(first.session.notice.value?.text).toBe('Bracket is now open in another tab.')
    expect(await bodies(second, id)).toBe(2)
    expect(await second.port.mesh()).not.toBeNull()
  })

  it('keeps a design it cannot write when another tab asks for it', async () => {
    const first = setup()
    const id = await bracket(first)
    const second = setup({ where: first.where })
    quotaFull()
    await first.port.run('solid.box')
    await second.session.openDraft(id, 'Bracket')
    second.session.question.value!.run()
    second.session.question.value = null
    await until(() => second.session.question.value !== null)
    expect(second.session.question.value!.body).toContain('could not save it')
    expect(first.session.design.value?.id).toBe(id)
    expect(first.locks.held(id)).toBe(true)
  })

  it('deletes only after asking, and not while another tab has it', async () => {
    const first = setup()
    const id = await bracket(first)
    const second = setup({ where: first.where })
    const [head] = await second.store.list(null)
    await second.session.remove(head!)
    expect(second.session.question.value).toBeNull()
    expect(second.session.notice.value?.text).toContain('open in another tab')
    first.session.newDesign()
    await idle(first.session)
    await second.session.remove(head!)
    expect(second.session.question.value?.title).toBe('Delete Bracket?')
    second.session.cancel()
    expect(second.locks.held(id)).toBe(false)
    await second.session.remove(head!)
    second.session.question.value!.run()
    await until(() => second.session.notice.value?.text === 'Deleted Bracket.')
    expect(await second.store.list(null)).toEqual([])
  })

  it('shows only the drafts of who is signed in', async () => {
    const tab = setup()
    await bracket(tab)
    const theirs = (await tab.store.read(tab.session.design.value!.id))!
    await tab.store.put({ ...theirs, id: 'theirs', owner: 'account-2' })
    await tab.session.refresh()
    expect(tab.session.drafts.value?.map((d) => d.id)).not.toContain('theirs')
    expect(tab.session.drafts.value).toHaveLength(1)
  })

  it('says when the storage is cleared under an open design', async () => {
    const tab = setup()
    const id = await bracket(tab)
    tab.where.factory.deleteDatabase(DATABASE)
    await until(() => tab.session.notice.value !== null)
    await tab.clock.advance(5001)
    await until(() => tab.session.notice.value?.text.includes('Bracket is being saved again') === true)
    expect(await bodies(tab, id)).toBe(1)
  })

  it('keeps a design whose editor has gone quiet, though it may come back with more', async () => {
    const first = setup()
    const id = await bracket(first)
    const second = setup({ where: first.where })
    await first.port.run('solid.box')
    const { state, snapshot, progress } = first.port
    first.port.state = first.port.snapshot = async () => { throw new Error('The editor did not answer in time.') }
    ;(progress as { value: unknown }).value = { phase: 'failed', received: 0, total: null, error: 'stopped responding' }
    await second.session.openDraft(id, 'Bracket')
    second.session.question.value!.run()
    second.session.question.value = null
    await until(() => second.session.question.value !== null)
    expect(second.session.question.value!.title).toBe('Bracket stayed in the other tab')
    expect(first.session.design.value?.id).toBe(id)
    // It comes back, and the edit is still there to be written.
    Object.assign(first.port, { state, snapshot })
    await first.session.flush()
    expect(await bodies(first, id)).toBe(2)
  })

  it('writes the result of a long command before it starts another design', async () => {
    const tab = setup()
    const id = await bracket(tab)
    tab.port.fake.set({ computing: true })
    tab.session.newDesign()
    await settle()
    await tab.clock.advance(2000)
    expect(tab.session.design.value?.id).toBe(id)
    await tab.port.run('solid.box')
    tab.port.fake.set({ computing: false })
    await tab.clock.advance(1000)
    await idle(tab.session)
    expect(tab.session.design.value?.name).toBe('Untitled')
    expect(await bodies(tab, id)).toBe(2)
  })

  it('a first file that hangs the editor goes home with a message on reopen', async () => {
    const tab = setup()
    const open = tab.port.open
    tab.port.open = () => new Promise(() => {})
    tab.session.openFile(file('Plate.sc', saved))
    await settle()
    await settle()
    tab.session.reopen()
    await settle()
    expect(tab.session.view.value).toBe('home')
    expect(tab.session.frozen.value).toBe(false)
    expect(tab.session.notice.value?.text).toContain('Opening Plate did not finish')
    tab.port.open = open
    tab.session.openFile(file('Plate.sc', saved))
    await idle(tab.session)
    expect(tab.session.design.value?.name).toBe('Plate')
  })

  it('downloading from home does not let this tab write over another’s work', async () => {
    const first = setup()
    const id = await bracket(first)
    const second = setup({ where: first.where })
    second.session.openCopy(id, 'Bracket')
    await idle(second.session)
    await first.port.run('solid.box')
    await first.clock.advance(801)
    await until(() => first.session.saveState.value?.kind === 'saved')
    await second.session.downloadDraft(id)
    await expect(second.store.put((await second.store.read(id))!)).rejects.toMatchObject({ kind: 'elsewhere' })
  })

  it('changing who is signed in re-owns a signed-out design, or closes it', async () => {
    const tab = setup()
    const id = await bracket(tab)
    expect(await tab.session.setOwner('account-1', 'keep')).toBe(true)
    expect(tab.session.design.value?.id).toBe(id)
    expect((await tab.store.read(id))!.owner).toBe('account-1')
    await tab.port.run('solid.box')
    expect(await tab.session.setOwner(null, 'keep')).toBe(true)
    // Another account's design is written and closed, never handed on.
    expect(tab.session.design.value).toBeNull()
    expect(tab.session.view.value).toBe('home')
    expect((await tab.store.read(id))!.owner).toBe('account-1')
    expect(await bodies(tab, id)).toBe(2)
    expect(tab.session.drafts.value).toEqual([])
    expect(tab.locks.held(id)).toBe(false)
  })

  it('does not change owner over a design it cannot write', async () => {
    const tab = setup()
    const id = await bracket(tab)
    quotaFull()
    await tab.port.run('solid.box')
    expect(await tab.session.setOwner('account-1', 'close')).toBe(false)
    expect(tab.session.design.value?.id).toBe(id)
  })

  it('leaves the owner alone when the design cannot be written', async () => {
    const tab = setup()
    const id = await bracket(tab)
    quotaFull()
    await tab.port.run('solid.box')
    expect(await tab.session.setOwner('account-1', 'keep')).toBe(false)
    expect(tab.session.owner.value).toBeNull()
    expect((await tab.store.read(id))!.owner).toBeNull()
    expect((await tab.store.list(null)).map((d) => d.id)).toEqual([id])
  })

  it('cancels a file still opening when who is signed in changes', async () => {
    const tab = setup()
    const id = await bracket(tab)
    const open = tab.port.open
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let loading = false
    tab.port.open = async (input) => { loading = true; await held; return open(input) }
    tab.session.openFile(file('Plate.sc', saved))
    await until(() => loading, 'the load')
    expect(await tab.session.setOwner('account-1', 'close')).toBe(true)
    release()
    await settle()
    await settle()
    expect(tab.session.design.value).toBeNull()
    expect(tab.session.view.value).toBe('home')
    expect(tab.port.fake.loads).toBe(2)
    expect(await tab.store.list('account-1')).toEqual([])
    expect((await tab.store.list(null)).map((d) => d.id)).toEqual([id])
    expect(tab.session.working.value).toBe(false)
  })

  it('says, on opening, that a design was saved while a feature was being edited', async () => {
    const tab = setup()
    const id = await bracket(tab)
    tab.port.fake.set({ featureEditing: true })
    await tab.port.run('solid.box')
    await tab.clock.advance(900)
    await until(() => tab.session.saveState.value?.kind === 'midEdit')
    const second = setup({ where: { factory: tab.where.factory, shared: browser() } })
    void second.session.openDraft(id, 'Bracket')
    await idle(second.session)
    expect(second.session.notice.value?.text).toContain('while a feature was being edited')
  })

  it('does not load the editor on a small screen', () => {
    const { port, session, locks } = setup({ small: true })
    session.newDesign()
    expect(session.view.value).toBe('editor')
    expect(port.fake.loads).toBe(0)
    expect(locks.held('anything')).toBe(false)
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
