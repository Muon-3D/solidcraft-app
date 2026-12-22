// Our two editor themes and when to put them on. The editor takes themes as data (`ui.prefs`), so
// this needs no new build of it.
import dark from './themes/muon-dark.json'
import light from './themes/muon-light.json'
import type { EditorThemeId } from './port.ts'

const THEMES = { 'muon-dark': dark, 'muon-light': light } as const
const PARTS = ['name', 'base', 'colors', 'radii', 'icon_palette'] as const

type Ask = (params: object) => Promise<any>

const same = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null
    && Object.keys(a).length === Object.keys(b).length
    && Object.entries(a).every(([key, value]) => same(value, (b as Record<string, unknown>)[key])))

/**
 * Installs or updates our themes and puts `wanted` on. Themes a person imported stay. A theme a
 * person chose in the editor's preferences stays too, until they press the Theme switch (`chosen`).
 * Each request that imports also says which theme is to be on, so a lost answer leaves it right.
 *
 * Returns what the page is to record: `ours`, or the editor's own dark or light where it had to put
 * that on instead. Give it back as `recorded` next time. Until something is recorded, the editor's
 * dark and light are ours to replace: an earlier page saved them without anyone choosing.
 */
export async function applyLook(ask: Ask, wanted: EditorThemeId, chosen: boolean, recorded?: string): Promise<string | undefined> {
  const prefs = (await ask({})) ?? {}
  const current: string = prefs.theme
  const custom: { id?: string }[] = Array.isArray(prefs.custom_themes) ? prefs.custom_themes : []
  const ids: unknown[] = Array.isArray(prefs.theme_ids) ? prefs.theme_ids : []
  const held = (id: string) => custom.find((theme) => theme.id === id)
  // A build that carries our themes itself lists them without holding an imported copy.
  const builtIn = (id: string) => ids.includes(id) && !held(id)
  const met = Object.keys(THEMES).some((id) => held(id) || builtIn(id))
  // A new editor's own settings, which nobody chose. "System", light, or a day or night theme somebody did.
  const untouched = current === 'dark' && (prefs.theme_day ?? 'light') === 'light' && (prefs.theme_night ?? 'dark') === 'dark'
  const earlier = !recorded && (current === 'dark' || current === 'light')
  const follow = chosen || current in THEMES || current === recorded || earlier || (!met && untouched)
  const target = follow ? wanted : current
  const missing = Object.entries(THEMES)
    .filter(([id, theme]) => {
      const found = held(id) as Record<string, unknown> | undefined
      return !builtIn(id) && !(found && PARTS.every((part) => same(theme[part], found[part])))
    })
    // The wanted one first: only then can the first request choose it.
    .sort(([id]) => (id === wanted ? -1 : 1))
  try {
    for (const [, theme] of missing) await ask({ theme_import: theme, theme: target })
    if (!missing.length && current !== target) await ask({ theme: target })
    return 'ours'
  } catch (error) {
    if ((error as { kind?: string }).kind !== 'refused') throw error
    // No room, or a build that cannot take themes. A theme of their own stays.
    if (!follow) return recorded
    if (held(wanted) || builtIn(wanted)) {
      await ask({ theme: wanted })
      return 'ours'
    }
    const own = wanted === 'muon-light' ? 'light' : 'dark'
    await ask({ theme: own })
    return own
  }
}
