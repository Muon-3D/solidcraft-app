import { computed, effect, signal } from '@preact/signals'
import type { EditorThemeId } from './editor/port.ts'

// The shell owns the choice. public/theme-init.js applies the same rules before first paint.
export type ThemeChoice = 'dark' | 'light' | 'auto'
export const THEME_KEY = 'muon3d-cad:theme'

export const parseChoice = (value: string | null): ThemeChoice => (value === 'light' || value === 'auto' ? value : 'dark')
export const resolveTheme = (choice: ThemeChoice, systemLight: boolean): 'dark' | 'light' =>
  choice === 'light' || (choice === 'auto' && systemLight) ? 'light' : 'dark'

/** `chosen` is true only for a person's own press on the switch, never for the system changing. */
export function createTheme(apply: (editorTheme: EditorThemeId, chosen: boolean) => void) {
  const media = matchMedia('(prefers-color-scheme: light)')
  const systemLight = signal(media.matches)
  media.addEventListener('change', () => { systemLight.value = media.matches })
  let stored: string | null = null
  try { stored = localStorage.getItem(THEME_KEY) } catch { /* storage may be refused */ }
  const choice = signal(parseChoice(stored))
  const theme = computed(() => resolveTheme(choice.value, systemLight.value))
  const editorTheme = (name: 'dark' | 'light'): EditorThemeId => (name === 'light' ? 'muon-light' : 'muon-dark')

  effect(() => {
    const name = theme.value
    document.documentElement.dataset.theme = name
    const ground = getComputedStyle(document.documentElement).getPropertyValue('--m3d-bg').trim()
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ground)
    apply(editorTheme(name), false)
  })

  return {
    choice,
    set(next: ThemeChoice) {
      choice.value = next
      try { localStorage.setItem(THEME_KEY, next) } catch { /* kept for this visit only */ }
      // Said even when the colours do not change, as from Dark to Auto at night.
      apply(editorTheme(theme.peek()), true)
    },
  }
}
export type Theme = ReturnType<typeof createTheme>
