import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTheme } from '../src/theme.ts'

afterEach(() => vi.unstubAllGlobals())

function page() {
  let flip = (_light: boolean) => {}
  const media = { matches: false, addEventListener: (_: string, run: () => void) => { flip = (light) => { media.matches = light; run() } } }
  vi.stubGlobal('matchMedia', () => media)
  vi.stubGlobal('localStorage', { getItem: () => 'auto', setItem() {} })
  vi.stubGlobal('document', { documentElement: { dataset: {} }, querySelector: () => null })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
  return { flip: (light: boolean) => flip(light) }
}

describe('the theme switch', () => {
  it('counts only a press as the person’s choice, not the system changing', () => {
    const { flip } = page()
    const said: [string, boolean][] = []
    const theme = createTheme((id, chosen) => { said.push([id, chosen]) })
    flip(true)
    expect(said).toEqual([['muon-dark', false], ['muon-light', false]])
    said.length = 0
    theme.set('light')
    expect(said).toEqual([['muon-light', true]])
    said.length = 0
    theme.set('dark')
    expect(said.at(-1)).toEqual(['muon-dark', true])
  })
})
