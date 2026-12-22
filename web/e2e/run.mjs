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
const newDesign = async (page) => {
  await button(page, 'New design').click()
  await frame(page).getByRole('button', { name: 'Add body' }).waitFor()
  await page.getByRole('status').filter({ hasText: 'No new changes' }).waitFor()
  assert.equal(await page.evaluate(() => document.querySelector('.editor-mount').inert), false, 'the frame stayed inert')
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
  await frame(page).getByRole('button', { name: 'Add body' }).click()
  await page.getByRole('status').filter({ hasText: 'Not downloaded' }).waitFor()
  await button(page, 'Undo').click()
  await frame(page).getByText('0 bodies').waitFor()
  await button(page, 'Redo').click()
  await frame(page).getByText('1 bodies').waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download').click()])
  assert.equal(download.suggestedFilename(), 'Bracket.sc')
  assert.match(readFileSync(await download.path(), 'utf8'), /"name":"Bracket","bodies":\["Body 1"\]/)
  await page.getByRole('status').filter({ hasText: 'No new changes' }).waitFor()
})

await check('open a file, and keep the design when one does not open', async (page) => {
  const choose = async (name, text) => {
    await page.getByLabel('Design file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) })
  }
  await choose('Plate.sc', JSON.stringify({ 'muon-fake-design': 1, name: 'x', bodies: ['A'] }))
  await button(page, 'Design Plate').waitFor()
  await frame(page).getByRole('button', { name: 'Add body' }).click()
  await page.getByText('Not downloaded').waitFor()
  await choose('Broken.json', '{"nope')
  await page.getByRole('dialog', { name: 'Discard changes to Plate?' }).waitFor()
  await button(page, 'Discard changes').click()
  await page.getByText('Could not open Broken.json (your current design is unchanged): not a design file.').waitFor()
  await button(page, 'Design Plate').waitFor()
  await frame(page).getByText('2 bodies').waitFor()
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

await check('the editor stops', async (page) => {
  await newDesign(page)
  await frame(page).getByRole('button', { name: 'Add body' }).click()
  await frame(page).getByRole('button', { name: 'Stop' }).click()
  await page.getByText('Changes since your last download cannot be recovered if you reopen it.').waitFor()
})

await check('the editor refuses calls', async (page) => {
  await newDesign(page)
  await frame(page).getByRole('button', { name: 'Fail' }).click()
  await button(page, 'Undo').click()
  await page.getByText('Could not undo: the fake editor was told to fail.').waitFor()
})

await check('the editor refuses a save', async (page) => {
  await newDesign(page)
  await frame(page).getByRole('button', { name: 'Add body' }).click()
  await page.getByText('Not downloaded').waitFor()
  await frame(page).getByRole('button', { name: 'Refuse save' }).click()
  await Promise.all([page.waitForEvent('download'), button(page, 'Download').click()])
  await page.getByText(/changed while it was saving/).waitFor()
  await page.getByText('Not downloaded').waitFor()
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
        await frame(page).getByRole('button', { name: 'Add body' }).click()
        await page.getByText('Not downloaded').waitFor()
        await shot(page, 'editor')
        await button(page, 'Muon CAD home').click()
        await shot(page, 'home-open-design')
        await page.locator('button.card').click()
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
        await frame(page).getByRole('button', { name: 'Add body' }).click()
        await frame(page).getByRole('button', { name: 'Stop' }).click()
        await page.getByRole('heading', { name: 'The editor stopped' }).waitFor()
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
