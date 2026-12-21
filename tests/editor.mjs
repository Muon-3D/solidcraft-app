import assert from 'node:assert/strict'
import { join } from 'node:path'
import { launch, localOnly, serve } from './browser.mjs'

const [directory = 'site', captures] = process.argv.slice(2)
const site = await serve(directory)
let browser
try {
  browser = await launch()
  const desktop = { width: 1280, height: 720 }
  const context = await browser.newContext({ viewport: desktop })
  const verify = await localOnly(context)
  const page = await context.newPage()
  async function capture(view) {
    if (!captures) return
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.screenshot({ path: join(captures, view + '.png') })
  }
  for (const mode of ['home', 'sample', 'embed=editor']) {
    await page.goto(site.url + '?webgl&' + mode, { waitUntil: 'commit' })
    await page.waitForFunction(() => window.solidcraft && !document.getElementById('solidcraft_loading'),
      null, { timeout: 180_000 })
    assert.equal(await page.title(), 'Muon CAD')
    assert.equal(await page.evaluate(async () => (await window.solidcraft.inspect()).bodies.length),
      mode === 'sample' ? 1 : 0)
    if (mode === 'embed=editor') {
      const volume = await page.evaluate(async () => {
        const api = window.solidcraft
        await api.execute('solid.box', { length: 30, width: 20, height: 10, body_name: 'Plate' })
        await api.execute('edit.undo')
        if ((await api.inspect()).bodies.length) throw new Error('Undo left a body behind')
        await api.execute('edit.redo')
        const saved = await api.request('document.export')
        await api.request('document.import', { text: saved.text, name: 'Plate' })
        return (await api.inspect({ measure: true })).bodies[0].volume_mm3
      })
      assert.ok(Math.abs(volume - 6000) < 0.001)
      console.log('Undo, redo and document round trip · %d mm³', volume)
    }
    await capture(mode === 'embed=editor' ? 'embedded' : mode)
    if (mode === 'sample') {
      await page.setViewportSize({ width: 840, height: 650 })
      await page.waitForFunction(() => document.querySelector('canvas').width === 840)
      await capture('compact')
      await page.setViewportSize(desktop)
    }
    console.log('Muon CAD · %s passed', mode)
  }
  verify()
  console.log('Local-only editor smoke passed')
} finally {
  await browser?.close()
  site.close()
}
