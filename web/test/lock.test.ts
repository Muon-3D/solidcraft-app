import { afterEach, describe, expect, it } from 'vitest'
import { createTabLocks, type TabLocks } from '../src/drafts/lock.ts'
import { browser } from './tabs.ts'

let tabs: TabLocks[] = []
afterEach(() => {
  for (const tab of tabs) tab.close()
  tabs = []
})
function twoTabs(timeoutMs = 200) {
  const shared = browser()
  tabs = [createTabLocks({ ...shared.tab(), timeoutMs }), createTabLocks({ ...shared.tab(), timeoutMs })]
  return tabs as [TabLocks, TabLocks]
}

describe('tab lock', () => {
  it('refuses a second tab, which takes over only after the first has written', async () => {
    const [first, second] = twoTabs()
    const order: string[] = []
    first.onTakeover(async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      order.push('written ' + id)
      return true
    })
    expect(await first.acquire('d1')).toBe(true)
    expect(await first.acquire('d1')).toBe(true)
    expect(await second.acquire('d1')).toBe(false)
    expect(await second.acquire('d2')).toBe(true)
    expect(await second.takeOver('d1')).toBe('taken')
    order.push('taken')
    expect(order).toEqual(['written d1', 'taken'])
    expect(first.held('d1')).toBe(false)
    expect(second.held('d1')).toBe(true)
    expect(await first.acquire('d1')).toBe(false)
  })

  it('stays with the holder when it cannot write, or does not answer', async () => {
    const [first, second] = twoTabs()
    await first.acquire('d1')
    first.onTakeover(async () => false)
    expect(await second.takeOver('d1')).toBe('refused')
    first.onTakeover(async () => { throw new Error('no space') })
    expect(await second.takeOver('d1')).toBe('refused')
    first.onTakeover(() => new Promise(() => {}))
    expect(await second.takeOver('d1')).toBe('no-answer')
    expect(first.held('d1')).toBe(true)
    expect(second.held('d1')).toBe(false)
  })

  it('takes a design whose tab has gone', async () => {
    const [first, second] = twoTabs()
    await first.acquire('d1')
    first.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await second.acquire('d1')).toBe(true)
  })
})
