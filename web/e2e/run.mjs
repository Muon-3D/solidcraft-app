// The shell in a real browser, against the fake editor: the port suite through a real frame,
// the flows, the failure states and screenshots.
//   node e2e/run.mjs [screenshot folder]
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { launch, localOnly, serve } from '../../tests/browser.mjs'

const web = fileURLToPath(new URL('..', import.meta.url))
const shots = process.argv[2] && resolve(process.argv[2])
if (shots) mkdirSync(shots, { recursive: true })

const server = await createServer({ root: web, server: { port: 0 }, logLevel: 'error' })
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await launch()
let failed = 0

async function open({ width = 1280, height = 720, storage = {}, theme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, hasTouch: width < 500 })
  const verify = await localOnly(context)
  await context.addInitScript(({ storage, theme }) => {
    // The first blank page has no storage to set.
    if (window !== window.top || !location.protocol.startsWith('http') || sessionStorage.getItem('set')) return
    sessionStorage.setItem('set', '1')
    localStorage.setItem('muon3d-cad:theme', theme)
    for (const [key, value] of Object.entries(storage)) localStorage.setItem('fake-editor:' + key, value)
  }, { storage: { ms: '300', ...storage }, theme })
  const page = await context.newPage()
  await page.goto(url)
  return { context, page, verify }
}

// E2E_ONLY=<regex> runs only the checks whose names match.
const only = process.env.E2E_ONLY && new RegExp(process.env.E2E_ONLY)

async function check(name, run, options) {
  if (only && !only.test(name)) return
  const session = await open(options)
  try {
    await run(session.page)
    session.verify()
    console.log('ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 6).join('\n     '))
  } finally {
    await session.context.close()
  }
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const frame = (page) => page.frameLocator('iframe.editor-frame')
const chip = (page, text) => page.locator('.save-state').filter({ hasText: text }).waitFor()
const addBody = (page) => frame(page).getByRole('button', { name: 'Add body' }).click()
const bodies = (page, count) => frame(page).getByText(`${count} bodies`).waitFor()
/** A new design with one body, saved. */
const savedDesign = async (page) => {
  await newDesign(page)
  await addBody(page)
  await chip(page, 'Saved on this device')
}
/**
 * Makes every further write fail as a full disk does. Injected: Chrome's quota override does not
 * reach IndexedDB writes of a page that is already open.
 */
const fillDisk = async (page) => {
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = () => { throw new DOMException('full', 'QuotaExceededError') }
    window.freeDisk = () => { IDBObjectStore.prototype.add = add }
  })
  return () => page.evaluate(() => window.freeDisk())
}
const card = (page, name) => page.locator('.drafts li', { hasText: name }).locator('button.card')
const newDesign = async (page) => {
  await button(page, 'New design').click()
  await frame(page).getByRole('button', { name: 'Add body' }).waitFor()
  await chip(page, 'No changes yet')
  // The frame is released just after the state is drawn.
  await page.waitForFunction(() => !document.querySelector('.editor-mount').inert, null, { timeout: 5000 })
}

for (const host of ['', 'none']) {
  await check(`port suite through the frame, ${host ? 'without' : 'with'} the host interface`, async (page) => {
    const results = await page.evaluate(async () => {
      const { conformance } = await import('/src/editor/conformance.ts')
      const { createFrameEditor } = await import('/src/editor/frame.ts')
      const results = []
      for (const test of conformance) {
        const mount = document.body.appendChild(document.createElement('div'))
        try {
          await test.run(createFrameEditor({ url: '/fake-editor/index.html', mount }))
          results.push({ name: test.name })
        } catch (error) {
          results.push({ name: test.name, error: String(error.message ?? error) })
        }
        mount.remove()
      }
      return results
    })
    for (const result of results) console.log('     %s %s %s', result.error ? 'x' : '.', result.name, result.error ?? '')
    assert.ok(results.length >= 9 && results.every((r) => !r.error))
  }, { storage: host ? { host } : {} })
}

await check('new, rename, undo, redo, download', async (page) => {
  await newDesign(page)
  await button(page, 'Design Untitled').click()
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('Bracket')
  await button(page, 'Rename').click()
  await button(page, 'Design Bracket').waitFor()
  await addBody(page)
  await chip(page, 'Saved on this device')
  await button(page, 'Undo').click()
  await frame(page).getByText('0 bodies').waitFor()
  await button(page, 'Redo').click()
  await frame(page).getByText('1 bodies').waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download').click()])
  assert.equal(download.suggestedFilename(), 'Bracket.sc')
  assert.match(readFileSync(await download.path(), 'utf8'), /"name":"Bracket","bodies":\["Body 1"\]/)
  await page.getByText('Downloaded Bracket.sc.').waitFor()
})

await check('open a file, and keep the design when one does not open', async (page) => {
  const choose = async (name, text) => {
    await page.getByLabel('Design file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) })
  }
  await choose('Plate.sc', JSON.stringify({ 'muon-fake-design': 1, name: 'x', bodies: ['A'] }))
  await button(page, 'Design Plate').waitFor()
  await addBody(page)
  await choose('Broken.json', '{"nope')
  await page.getByText('Could not open Broken.json (your current design is unchanged): not a design file.').waitFor()
  await button(page, 'Design Plate').waitFor()
  await bodies(page, 2)
  await chip(page, 'Saved on this device')
})

await check('real progress from the loading element, and a queued choice', async (page) => {
  const line = page.getByText(/Getting the editor ready · \d+ of 93 MB/)
  await line.waitFor()
  const bar = page.getByRole('progressbar', { name: 'Editor download' })
  const first = Number(await bar.getAttribute('value'))
  await page.waitForTimeout(700)
  assert.ok(Number(await bar.getAttribute('value')) > first, 'the bar did not move')
  assert.equal(await bar.getAttribute('max'), '93400000')
  await button(page, 'New design').click()
  await page.getByRole('heading', { name: 'Starting a new design when the editor is ready' }).waitFor()
  await button(page, 'Design Untitled').waitFor()
}, { storage: { ms: '3000' } })

await check('the editor fails to start', async (page) => {
  await page.getByRole('heading', { name: "The editor couldn't start" }).waitFor()
  await page.getByText('The download was interrupted.').waitFor()
  await button(page, 'New design').click()
  await page.getByRole('alert').waitFor()
  await page.evaluate(() => localStorage.setItem('fake-editor:load', 'ok'))
  await button(page, 'Try again').click()
  await button(page, 'Design Untitled').waitFor()
}, { storage: { load: 'fail', ms: '600' } })

await check('the editor hangs while loading: the shell stays usable', async (page) => {
  await page.getByText(/Getting the editor ready · 23 of 93 MB/).waitFor()
  await button(page, 'Settings').click()
  await page.getByRole('complementary', { name: 'Settings' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('complementary', { name: 'Settings' }).waitFor({ state: 'detached' })
  await button(page, 'New design').click()
  await page.getByText(/when the editor is ready/).waitFor()
  await button(page, 'Muon CAD home').click()
  await button(page, 'Open a file').waitFor()
}, { storage: { load: 'stall', ms: '1000' } })

await check('the editor page does not load', async (page) => {
  await page.getByText('The editor page did not load.').waitFor({ timeout: 40_000 })
  await button(page, 'Use compatibility mode').waitFor()
}, { storage: { load: 'lost' } })

await check('the editor stops answering, then is reopened', async (page) => {
  await newDesign(page)
  await frame(page).getByRole('button', { name: 'Hang' }).click()
  await button(page, 'Download').click()
  await page.getByRole('heading', { name: 'The editor stopped' }).waitFor({ timeout: 30_000 })
  await page.getByText('The editor stopped responding.').waitFor()
  await button(page, 'Reopen').click()
  await button(page, 'New design').waitFor()
  await newDesign(page)
})

await check('the editor stops: the saved work comes back on reopen', async (page) => {
  await savedDesign(page)
  await frame(page).getByRole('button', { name: 'Stop' }).click()
  await page.getByText(/^Your work from .+ is safe\.( Anything done after that is lost\.)?$/).waitFor({ timeout: 30_000 })
  await button(page, 'Reopen').click()
  await button(page, 'Design Untitled').waitFor()
  await bodies(page, 1)
  await chip(page, 'Saved on this device')
})

await check('the editor refuses calls', async (page) => {
  await newDesign(page)
  await frame(page).getByRole('button', { name: 'Fail' }).click()
  await button(page, 'Undo').click()
  await page.getByText('Could not undo: the fake editor was told to fail.').waitFor()
})

await check('edit, kill the page, reopen: what was older than 4 s is back', async (page) => {
  await savedDesign(page)
  // Edits that never pause, so only the 4 s rule can save them.
  const added = [Date.now()]
  while (Date.now() - added[0] < 9000) {
    await addBody(page)
    added.push(Date.now())
    await page.waitForTimeout(400)
  }
  const killed = Date.now()
  const context = page.context()
  const cdp = await context.newCDPSession(page)
  // The renderer dies: no unload, no pagehide, no chance to flush.
  const crashed = page.waitForEvent('crash')
  cdp.send('Page.crash').catch(() => {})
  await crashed
  const next = await context.newPage()
  await next.goto(url)
  // One second of slack for a loaded machine.
  const owed = added.filter((at) => killed - at > 5000).length
  assert.ok(owed > 3, 'the run was too short to show anything')
  await card(next, 'Untitled').click()
  await button(next, 'Design Untitled').waitFor({ timeout: 20_000 })
  await next.waitForFunction(() => document.querySelector('iframe.editor-frame').contentWindow.fake?.model.bodies().length)
  const back = await next.evaluate(() => document.querySelector('iframe.editor-frame').contentWindow.fake.model.bodies().length)
  console.log('     %d bodies added, %d owed, %d back', added.length, owed, back)
  assert.ok(back >= owed && back <= added.length, `${back} back, ${owed} owed`)
})

await check('out of space: said at once, offered as a download, saved when there is room', async (page) => {
  await savedDesign(page)
  const restore = await fillDisk(page)
  await addBody(page)
  await chip(page, 'Not saved')
  await page.getByRole('alert').filter({ hasText: 'Untitled is not saved. This browser is out of space.' }).waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download design').click()])
  assert.match(readFileSync(await download.path(), 'utf8'), /"Body 1","Body 2"/)
  await button(page, 'Design Untitled').click()
  await page.getByRole('menuitem', { name: 'New design' }).click()
  await page.getByRole('dialog', { name: 'Untitled is not saved' }).waitFor()
  await button(page, 'Cancel').click()
  await restore()
  await addBody(page)
  await chip(page, 'Saved on this device')
  await page.getByText('is not saved.').waitFor({ state: 'detached' })
})

await check('a second tab is refused, then takes over with the last edit', async (page) => {
  await savedDesign(page)
  const other = await page.context().newPage()
  await other.goto(url)
  await card(other, 'Untitled').click()
  await other.getByRole('dialog', { name: 'Untitled is open in another tab' }).waitFor()
  await addBody(page)
  await button(other, 'Take over').click()
  await button(other, 'Design Untitled').waitFor({ timeout: 20_000 })
  await bodies(other, 2)
  await page.getByText('Untitled is now open in another tab.').waitFor()
  assert.equal(await page.evaluate(() => document.querySelector('.editor-mount').inert), true)
})

await check('storage cleared while open: said, and the open design written again', async (page) => {
  await savedDesign(page)
  await page.evaluate(() => new Promise((resolve) => {
    indexedDB.deleteDatabase('muon3d-cad:drafts').onsuccess = resolve
  }))
  await page.getByText(/storage was cleared.*is being saved again/).waitFor({ timeout: 15_000 })
  await chip(page, 'Saved on this device')
  await button(page, 'Muon CAD home').click()
  await card(page, 'Untitled').waitFor()
})

await check('a browser that keeps nothing says so', async (page) => {
  await page.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('no', 'SecurityError') } })
  await page.reload()
  await page.getByRole('heading', { name: 'Saved designs cannot be read' }).waitFor()
  await newDesign(page)
  await addBody(page)
  await page.getByRole('alert').filter({ hasText: 'This browser will not keep designs.' }).waitFor()
})

await check('closing asks only when the draft is behind', async (page) => {
  await savedDesign(page)
  const asks = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  assert.equal(await asks(), false)
  await addBody(page)
  await page.locator('.save-state.editing').waitFor()
  assert.equal(await asks(), true)
})

await check('screen readers hear the state that is shown, and private windows are warned of', async (page) => {
  await page.getByText('A private window keeps nothing after it is closed.').waitFor()
  const told = () => page.locator('.topbar .visually-hidden[role="status"]').textContent()
  await newDesign(page)
  assert.equal((await told()).trim(), 'No changes yet')
  await addBody(page)
  await chip(page, 'Saved on this device')
  assert.equal((await told()).trim(), 'Saved on this device')
})

await check('no page parameter reaches the frame', async (page) => {
  await page.goto(url + '?open=https%3A%2F%2Fexample.org%2Fa.sc&webgl&library=1&embed=viewer#x')
  await page.locator('iframe.editor-frame').waitFor({ state: 'attached' })
  assert.equal(await page.locator('iframe.editor-frame').getAttribute('src'), '/fake-editor/index.html')
})

await check('the theme is set before first paint and reaches the editor', async (page) => {
  await page.addInitScript(() => {
    if (window !== window.top) return
    new MutationObserver((_, observer) => {
      if (!document.body) return
      window.themeAtBody = document.documentElement.dataset.theme
      observer.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  await page.reload()
  assert.equal(await page.evaluate(() => window.themeAtBody), 'light')
  await newDesign(page)
  await page.waitForFunction(() => document.querySelector('iframe.editor-frame').contentWindow.fake.prefs.theme === 'muon-light')
  await button(page, 'Theme').click()
  await page.getByRole('menuitemradio', { name: 'Dark' }).click()
  await page.waitForFunction(() => document.querySelector('iframe.editor-frame').contentWindow.fake.prefs.theme === 'muon-dark')
  await button(page, 'Settings').click()
  await button(page, 'Modelling preferences…').click()
  await page.waitForFunction(() => document.querySelector('iframe.editor-frame').contentWindow.fake.prefs.open === 'General')
}, { theme: 'light' })

await check('small screen: home works, the editor is not loaded', async (page) => {
  await button(page, 'New design').click()
  await page.getByRole('heading', { name: 'Open this on a computer to edit' }).waitFor()
  assert.equal(await page.locator('iframe').count(), 0)
  await button(page, 'Back to home').click()
  await button(page, 'Open a file').waitFor()
}, { width: 390, height: 844 })

// The built shell, served as files: no inline script, no fake editor, and /cad/ is the editor.
if (existsSync(join(web, 'dist/index.html')) && (!only || only.test('built shell'))) {
  const site = await serve(join(web, 'dist'))
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const verify = await localOnly(context)
  const page = await context.newPage()
  try {
    const html = readFileSync(join(web, 'dist/index.html'), 'utf8')
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), 'inline script in the built page')
    assert.ok(html.includes('<title>Muon CAD</title>'))
    assert.ok(!existsSync(join(web, 'dist/fake-editor')), 'the fake editor shipped')
    await page.goto(site.url)
    await button(page, 'New design').waitFor()
    assert.equal(await page.locator('iframe.editor-frame').getAttribute('src'), '/cad/?embed=editor')
    await page.getByText('The editor page did not load.').waitFor({ timeout: 40_000 })
    if (shots) await page.screenshot({ path: join(shots, '1280x720-dark-built-no-editor.png') })
    verify()
    console.log('ok   built shell')
  } catch (error) {
    failed += 1
    console.log('FAIL built shell\n     ' + error.message)
  }
  await context.close()
  site.close()
}

if (shots) {
  for (const theme of ['dark', 'light']) {
    await check(`screenshots of recovery ${theme}`, async (page) => {
      const sizes = { wide: [1280, 720], middle: [840, 650], narrow: [390, 844] }
      const every = async (view) => {
        for (const [name, [width, height]] of Object.entries(sizes)) {
          await page.setViewportSize({ width, height })
          await page.screenshot({ path: join(shots, `${width}x${height}-${theme}-${view}.png`) })
        }
        await page.setViewportSize({ width: 1280, height: 720 })
      }
      await savedDesign(page)
      const restore = await fillDisk(page)
      await addBody(page)
      await page.getByText('This browser is out of space.').waitFor()
      await every('full-disk')
      await button(page, 'Muon CAD home').click()
      await every('full-disk-home')
      await button(page, 'New design').click()
      await page.getByRole('dialog', { name: 'Untitled is not saved' }).waitFor()
      await every('unsaved-dialog')
      await button(page, 'Cancel').click()
      // The design that could not be saved is still the one in the editor.
      await restore()
      await addBody(page)
      await chip(page, 'Saved on this device')

      const other = await page.context().newPage()
      await other.goto(url)
      await card(other, 'Untitled').waitFor()
      for (const [name, [width, height]] of Object.entries(sizes)) {
        if (name === 'narrow') continue
        await other.setViewportSize({ width, height })
        await card(other, 'Untitled').click()
        await other.getByRole('dialog').waitFor()
        await other.screenshot({ path: join(shots, `${width}x${height}-${theme}-second-tab.png`) })
        await button(other, 'Cancel').click()
      }
      await other.close()

      await button(page, 'Muon CAD home').click()
      await button(page, 'More for Untitled').click()
      await every('card-menu')
      await page.getByRole('menuitem', { name: 'Earlier copies…' }).click()
      await every('earlier-copies')
      await button(page, 'Close').click()
      await button(page, 'More for Untitled').click()
      await page.getByRole('menuitem', { name: 'Delete…' }).click()
      await every('delete')
      await button(page, 'Cancel').click()
      await button(page, 'Settings').click()
      await every('storage-settings')
      await page.keyboard.press('Escape')
      await page.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('no', 'SecurityError') } })
      await page.reload()
      await page.getByRole('heading', { name: 'Saved designs cannot be read' }).waitFor()
      await every('unreadable')
    }, { theme })
  }
  for (const [width, height] of [[1280, 720], [840, 650], [390, 844]]) {
    for (const theme of ['dark', 'light']) {
      const size = { width, height, theme }
      const shot = (page, view) => page.screenshot({ path: join(shots, `${width}x${height}-${theme}-${view}.png`) })
      await check(`screenshots ${width}x${height} ${theme}`, async (page) => {
        await page.evaluate(() => document.fonts.ready)
        if (width < 768) {
          await shot(page, 'home')
          await button(page, 'Settings').click()
          await shot(page, 'settings')
          await page.keyboard.press('Escape')
          await button(page, 'New design').click()
          await shot(page, 'editor-small')
          return
        }
        await page.getByText(/\d+ of 93 MB/).waitFor()
        await page.waitForTimeout(1200)
        await shot(page, 'home-loading')
        await button(page, 'New design').click()
        await shot(page, 'queued')
        await button(page, 'Design Untitled').waitFor({ timeout: 20_000 })
        await addBody(page)
        await chip(page, 'Editing')
        await shot(page, 'editor-editing')
        await chip(page, 'Saved on this device')
        await shot(page, 'editor')
        await button(page, 'Muon CAD home').click()
        await shot(page, 'home-open-design')
        await card(page, 'Untitled').click()
        await button(page, 'Settings').click()
        await shot(page, 'settings')
        await page.keyboard.press('Escape')
        await button(page, 'Design Untitled').click()
        await shot(page, 'menu')
        await page.getByRole('menuitem', { name: 'Rename…' }).click()
        await page.getByRole('dialog', { name: 'Rename design' }).waitFor()
        await shot(page, 'rename')
        await page.keyboard.press('Escape')
        await Promise.all([page.waitForEvent('download'), button(page, 'Download').click()])
        await page.getByText('Downloaded Untitled.sc.').waitFor()
        await shot(page, 'downloaded')
        await addBody(page)
        await chip(page, 'Saved on this device')
        await frame(page).getByRole('button', { name: 'Stop' }).click()
        await page.getByRole('heading', { name: 'The editor stopped' }).waitFor({ timeout: 30_000 })
        await shot(page, 'stopped')
      }, { ...size, storage: { ms: '4000' } })
      if (width < 768) continue
      await check(`screenshots of failures ${width}x${height} ${theme}`, async (page) => {
        await page.getByRole('heading', { name: "The editor couldn't start" }).waitFor()
        await shot(page, 'failed-home')
        await button(page, 'New design').click()
        await shot(page, 'failed-editor')
      }, { ...size, storage: { load: 'fail', ms: '600' } })
    }
  }
}

await browser.close()
await server.close()
console.log(failed ? `${failed} failed` : 'All browser checks passed')
process.exit(failed ? 1 : 0)
