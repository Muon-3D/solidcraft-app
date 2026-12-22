// Our two editor themes and when to put them on. The editor takes themes as data (`ui.prefs`), so
// this needs no new build of it.
import dark from './themes/muon-dark.json'
import light from './themes/muon-light.json'
import type { EditorThemeId } from './port.ts'

const THEMES = { 'muon-dark': dark, 'muon-light': light } as const
/** What a new editor starts with: nobody chose these, so ours replaces them. */
const DEFAULTS = ['dark', 'light', 'system']
const PARTS = ['name', 'base', 'colors', 'radii', 'icon_palette'] as const

type Ask = (params: object) => Promise<any>

const same = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null
    && Object.keys(a).length === Object.keys(b).length
    && Object.entries(a).every(([key, value]) => same(value, (b as Record<string, unknown>)[key])))

/**
 * Installs or updates our themes and puts `wanted` on. Themes a person imported stay. A theme a
 * person chose in the editor's preferences stays too, until they use the Theme switch (`chosen`).
 */
export async function applyLook(ask: Ask, wanted: EditorThemeId, chosen: boolean): Promise<void> {
  const prefs = (await ask({})) ?? {}
  const current: string = prefs.theme
  const custom: { id?: string }[] = Array.isArray(prefs.custom_themes) ? prefs.custom_themes : []
  const ids: unknown[] = Array.isArray(prefs.theme_ids) ? prefs.theme_ids : []
  const held = (id: string) => custom.find((theme) => theme.id === id)
  // A build that carries our themes itself lists them without holding an imported copy.
  const builtIn = (id: string) => ids.includes(id) && !held(id)
  const met = Object.keys(THEMES).some((id) => held(id) || builtIn(id))
  const follow = chosen || current in THEMES || (!met && DEFAULTS.includes(current))
  let now = current
  for (const [id, theme] of Object.entries(THEMES)) {
    const found = held(id) as Record<string, unknown> | undefined
    if (builtIn(id) || (found && PARTS.every((part) => same(theme[part], found[part])))) continue
    // Importing also turns the theme on.
    await ask({ theme_import: theme })
    now = id
  }
  const target = follow ? wanted : current
  if (now !== target) await ask({ theme: target })
}
