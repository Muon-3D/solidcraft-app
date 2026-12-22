// The real editor inside the shell, served with the site's own headers. Needs a site assembled from a
// real build. `npm run test:editor -- [site] [screenshot folder]`
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '../serve.mjs'
import { launch, until, watch } from './browser.mjs'

const [directory = 'site', captures] = process.argv.slice(2)
if (captures) mkdirSync(captures, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'muon-cad-editor-'))
const site = await serve(directory)
let browser
try {
  browser = await launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true })
  const verify = await watch(context)
  const page = await context.newPage()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const chip = (text) => page.locator('.save-state').filter({ hasText: text }).waitFor({ timeout: 60_000 })
  const editor = () => page.frames().find((frame) => frame.url().includes('/cad/'))
  const run = (id, params = {}) => editor().evaluate(([id, params]) => window.solidcraft.execute(id, params), [id, params])
  const volumes = () => editor().evaluate(async () => (await window.solidcraft.inspect({ measure: true })).bodies.map((body) => body.volume_mm3))
  const capture = async (name) => {
    if (!captures) return
    await page.waitForTimeout(800)
    await page.screenshot({ path: join(captures, name + '.png') })
  }
  const bodies = (count) => until(async () => (await volumes()).length === count, count + ' bodies')
  const newDesign = async () => {
    await button('New design').click()
    await chip('No changes yet')
    await page.waitForFunction(() => !document.querySelector('.editor-mount').inert)
  }

  await page.goto(site.url)
  await newDesign()
  assert.equal(await editor().title(), 'Design')
  await run('solid.box', { length: 30, width: 20, height: 10, body_name: 'Plate' })
  await chip('Saved on this device')
  await button('Undo').click()
  await bodies(0)
  await button('Redo').click()
  await bodies(1)
  await capture('editor-part')

  const [download] = await Promise.all([page.waitForEvent('download'), button('Download').click()])
  const file = join(work, download.suggestedFilename())
  await download.saveAs(file)
  assert.ok(readFileSync(file).length > 0)
  await button('Design home').click()
  await newDesign()
  await page.getByLabel('Design file').setInputFiles(file)
  await bodies(1)
  const reopened = await volumes()
  assert.ok(reopened.length === 1 && Math.abs(reopened[0] - 6000) < 0.001, 'volumes after reopening: ' + JSON.stringify(reopened))
  console.log('Undo, redo, %s downloaded and reopened · 6000 mm³', download.suggestedFilename())

  // Escape closes the editor's preferences without a click in the editor first.
  await button('Settings').click()
  await button('Modelling preferences…').click()
  await page.waitForTimeout(1500)
  await capture('editor-preferences')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1500)
  await capture('editor-preferences-closed')
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'editor-frame', 'the keys did not go to the editor')

  // Our themes on the real editor.
  const prefs = (params = {}) => editor().evaluate((params) => (window.realRequest ?? window.solidcraft.request)('ui.prefs', params), params)
  const themeIs = (id) => until(async () => (await prefs()).theme === id, 'the theme ' + id, 30_000)
  const press = async (name) => {
    await button('Theme').click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
  }
  await page.emulateMedia({ colorScheme: 'dark' })
  await press('Auto')
  await themeIs('muon-dark')
  // A theme of the person's own stays when the system changes; a press on the switch replaces it.
  await prefs({ theme_import: { format: 'solidcraft-theme/1', name: 'Mine', base: 'dark', colors: { accent: '#ff00ff' } } })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForTimeout(3000)
  assert.equal((await prefs()).theme, 'mine', 'the system change replaced their theme')
  await press('Light')
  await themeIs('muon-light')
  assert.ok((await prefs()).custom_themes.some((theme) => theme.id === 'mine'), 'their imported theme went')
  console.log('Their own theme stayed through a system change and went at a press on the switch')

  // A hidden tab whose editor does not answer: the theme is sent again once it is seen.
  await press('Auto')
  await themeIs('muon-light')
  await page.evaluate(() => {
    window.hiddenTab = true
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.hiddenTab ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await editor().evaluate(() => {
    const app = window.solidcraft, request = app.request
    window.realRequest = (...args) => request.apply(app, args)
    window.holding = true
    app.request = (method, params) => (method === 'ui.prefs' && window.holding ? new Promise(() => {}) : request.call(app, method, params))
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(12_000)
  assert.equal((await prefs()).theme, 'muon-light')
  await editor().evaluate(() => { window.holding = false })
  await page.evaluate(() => {
    window.hiddenTab = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await themeIs('muon-dark')
  console.log('The theme was sent again once the tab was seen')

  // The embedded editor keeps no preferences, so a built-in dark or light saved earlier cannot come back.
  await prefs({ theme: 'light' })
  await page.evaluate(() => localStorage.removeItem('muon3d-cad:editor-theme'))
  await page.reload()
  await newDesign()
  await themeIs('muon-dark')
  assert.ok(!(await prefs()).custom_themes.some((theme) => theme.id === 'mine'), 'the editor kept preferences after all')
  assert.equal(await page.evaluate(() => localStorage.getItem('muon3d-cad:editor-theme')), 'ours')
  console.log('After a reload the editor had forgotten its preferences and wore ours')

  await page.goto(site.url + 'cad/?sample')
  assert.equal(new URL(page.url()).pathname, '/')
  verify()
  console.log('The editor passed under the site’s headers')
} finally {
  await browser?.close()
  await site.close()
  rmSync(work, { recursive: true, force: true })
}
