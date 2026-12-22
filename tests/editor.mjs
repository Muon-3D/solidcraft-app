// The real editor inside the shell, served with the site's own headers. Needs a site assembled from a
// real build. `npm run test:editor -- [site] [screenshot folder]`
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '../serve.mjs'
import { launch, watch } from './browser.mjs'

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
  const newDesign = async () => {
    await button('New design').click()
    await chip('No changes yet')
    await page.waitForFunction(() => !document.querySelector('.editor-mount').inert)
  }

  await page.goto(site.url)
  await newDesign()
  assert.equal(await editor().title(), 'Muon CAD')
  await run('solid.box', { length: 30, width: 20, height: 10, body_name: 'Plate' })
  await chip('Saved on this device')
  await button('Undo').click()
  await editor().waitForFunction(async () => (await window.solidcraft.inspect()).bodies.length === 0)
  await button('Redo').click()
  await editor().waitForFunction(async () => (await window.solidcraft.inspect()).bodies.length === 1)
  await capture('editor-part')

  const [download] = await Promise.all([page.waitForEvent('download'), button('Download').click()])
  const file = join(work, download.suggestedFilename())
  await download.saveAs(file)
  assert.ok(readFileSync(file).length > 0)
  await button('Muon CAD home').click()
  await newDesign()
  await page.getByLabel('Design file').setInputFiles(file)
  await editor().waitForFunction(async () => (await window.solidcraft.inspect()).bodies.length === 1)
  assert.ok(Math.abs((await volumes())[0] - 6000) < 0.001)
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

  await page.goto(site.url + 'cad/?sample')
  assert.equal(new URL(page.url()).pathname, '/')
  verify()
  console.log('The editor passed under the site’s headers')
} finally {
  await browser?.close()
  await site.close()
  rmSync(work, { recursive: true, force: true })
}
