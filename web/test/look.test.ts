import { describe, expect, it } from 'vitest'
import { applyLook } from '../src/editor/look.ts'
import dark from '../src/editor/themes/muon-dark.json'
import light from '../src/editor/themes/muon-light.json'

const slug = (name: string) => name.toLowerCase().replace(/\s+/g, '-')

/** `ui.prefs` as the editor answers it: importing adds or replaces by id and turns the theme on. */
function editor(start: { theme?: string; theme_day?: string; theme_night?: string; custom_themes?: any[]; full?: boolean } = {}) {
  const prefs = { theme: 'dark', theme_day: 'light', theme_night: 'dark', ...start, custom_themes: [...(start.custom_themes ?? [])] }
  const sent: any[] = []
  const ask = async (params: any) => {
    if (Object.keys(params).length) sent.push(params)
    if (params.theme_import && start.full) throw Object.assign(new Error('at most 64 imported themes'), { kind: 'refused' })
    if (params.theme_import) {
      const { format: _f, order: _o, provenance: _p, ...theme } = params.theme_import
      const id = slug(theme.name)
      const at = prefs.custom_themes.findIndex((entry) => entry.id === id)
      prefs.custom_themes.splice(at < 0 ? prefs.custom_themes.length : at, at < 0 ? 0 : 1, { ...theme, id })
      prefs.theme = id
    }
    if (params.theme) prefs.theme = params.theme
    return structuredClone(prefs)
  }
  return { prefs, sent, ask }
}
const imports = (sent: any[]) => sent.filter((params) => params.theme_import).map((params) => params.theme_import.name)
const installed = () => [dark, light].map((theme) => ({ ...structuredClone(theme), id: slug(theme.name) }))

describe('our editor themes', () => {
  it('installs both in a new editor and puts the wanted one on', async () => {
    const app = editor()
    await applyLook(app.ask, 'muon-light', false)
    // The wanted one first, so the first request can already choose it.
    expect(imports(app.sent)).toEqual(['Muon Light', 'Muon Dark'])
    expect(app.prefs.theme).toBe('muon-light')
  })

  it('sends nothing when they are there and on', async () => {
    const app = editor({ theme: 'muon-dark', custom_themes: installed() })
    await applyLook(app.ask, 'muon-dark', false)
    expect(app.sent).toEqual([])
  })

  it('replaces an older version of ours and keeps the person’s own', async () => {
    const [old, current] = installed()
    old!.colors.accent = 'older'
    const mine = { id: 'mine', name: 'Mine', base: 'dark', colors: {} }
    const app = editor({ theme: 'muon-dark', custom_themes: [mine, old, current] })
    await applyLook(app.ask, 'muon-dark', false)
    expect(imports(app.sent)).toEqual(['Muon Dark'])
    expect(app.prefs.custom_themes.map((theme) => theme.id)).toEqual(['mine', 'muon-dark', 'muon-light'])
    expect(app.prefs.custom_themes[1]!.colors.accent).toBe(dark.colors.accent)
    expect(app.prefs.theme).toBe('muon-dark')
  })

  it('leaves a theme chosen in the editor at start, and after an update of ours', async () => {
    for (const theme of ['mine', 'gruvbox-dark']) {
      const app = editor({ theme })
      await applyLook(app.ask, 'muon-dark', false)
      expect(app.prefs.theme).toBe(theme)
    }
    const app = editor({ theme: 'light', custom_themes: installed() })
    await applyLook(app.ask, 'muon-dark', false, 'ours')
    expect(app.prefs.theme).toBe('light')
  })

  it('follows the Theme switch whatever the editor had', async () => {
    const app = editor({ theme: 'mine', custom_themes: installed() })
    await applyLook(app.ask, 'muon-light', true)
    expect(app.prefs.theme).toBe('muon-light')
  })

  it('respects system, and a day and night choice, made before we were there', async () => {
    for (const start of [{ theme: 'system' }, { theme: 'system', theme_day: 'mine' }, { theme: 'system', theme_night: 'mine' }, { theme: 'mine' }]) {
      const app = editor(start)
      await applyLook(app.ask, 'muon-light', false)
      expect(app.prefs.theme).toBe(start.theme)
    }
  })

  it('replaces the built-in dark or light an earlier page saved, until it has recorded its own', async () => {
    for (const theme of ['dark', 'light']) {
      const app = editor({ theme })
      expect(await applyLook(app.ask, 'muon-dark', false)).toBe('ours')
      expect(app.prefs.theme).toBe('muon-dark')
      // Chosen in the editor afterwards, it is theirs.
      app.prefs.theme = theme
      await applyLook(app.ask, 'muon-dark', false, 'ours')
      expect(app.prefs.theme).toBe(theme)
    }
  })

  it('chooses the theme in the same request as each import, so a lost answer leaves it right', async () => {
    for (const [start, expected] of [[{ theme: 'dark' }, 'muon-light'], [{ theme: 'mine' }, 'mine']] as const) {
      const app = editor(start)
      await applyLook(app.ask, 'muon-light', false)
      expect(app.sent.map((params) => params.theme)).toEqual([expected, expected])
    }
  })

  it('a refused import leaves their theme, and falls back only when the switch is followed', async () => {
    const theirs = editor({ theme: 'mine', full: true })
    await applyLook(theirs.ask, 'muon-light', false)
    expect(theirs.prefs.theme).toBe('mine')
    const fresh = editor({ full: true })
    expect(await applyLook(fresh.ask, 'muon-light', false)).toBe('light')
    expect(fresh.prefs.theme).toBe('light')
    // What the page itself put on still follows the system.
    await applyLook(fresh.ask, 'muon-dark', false, 'light')
    expect(fresh.prefs.theme).toBe('dark')
  })
})
