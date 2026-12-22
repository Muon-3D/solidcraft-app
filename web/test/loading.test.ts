import { describe, expect, it } from 'vitest'
import { elsewhere, readable } from '../src/ui/EditorState.tsx'
import { announcement, largeText, loadingText } from '../src/ui/Loading.tsx'

const at = (phase: 'downloading' | 'starting', received: number, total: number | null) => ({ phase, received, total })

describe('the loading words', () => {
  it('sends a phone to a computer, and asks a narrow desktop window to be wider', () => {
    expect(elsewhere(true)).toBe('Open this on a computer to edit')
    expect(elsewhere(false)).toBe('Make this window wider to edit')
  })
  it('gives the reason for a failed start without the address', () => {
    expect(readable("failed to fetch Wasm: 500 Internal Server Error fetching 'http://x/cad/a_bg.wasm'"))
      .toBe('Failed to fetch Wasm: 500 Internal Server Error')
    expect(readable('NoAdapter')).toBe('NoAdapter')
  })
  it('names the real download size only when it is known', () => {
    expect(largeText(70)).toBe('The first download is about 70 MB. It is kept in this browser, so next time is quicker.')
    expect(largeText(null)).toBe('This download is large. It is kept in this browser, so next time is quicker.')
  })
  it('gives the true progress, then says it is starting', () => {
    expect(loadingText(at('downloading', 0, null))).toBe('Fetching the editor')
    expect(loadingText(at('downloading', 107e6, 267e6))).toBe('40%')
    expect(loadingText(at('downloading', 12e6, null))).toBe('Fetching the editor')
    expect(loadingText(at('starting', 0, null))).toBe('Starting')
  })
  it('tells a screen reader only at each quarter', () => {
    const said = new Set(Array.from({ length: 101 }, (_, i) => announcement(at('downloading', i * 2.67e6, 267e6))))
    expect(said.size).toBeLessThanOrEqual(5)
    expect(announcement(at('downloading', 107e6, 267e6))).toBe('Loading Design, 25 percent')
    expect(announcement(at('starting', 0, null))).toBe('Starting Design')
  })
})
