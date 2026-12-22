// The assembled site in a real browser, under its own headers: the built shell, a stand-in editor and
// the real editor's service worker. Run `npm run build:web` first. `npm run test:site`
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assemble } from '../assemble-site.mjs'
import { serve } from '../serve.mjs'
import { SITES, editorHashes } from '../site-headers.mjs'
import { launch, until, watch } from './browser.mjs'
import { makeEditor } from './stand-in.mjs'

const shell = fileURLToPath(new URL('../web/dist', import.meta.url))
assert.ok(existsSync(join(shell, 'index.html')), 'Run `npm run build:web` first')
const work = mkdtempSync(join(tmpdir(), 'muon-cad-site-'))
const releases = {}
for (const name of ['one', 'two']) {
  makeEditor(join(work, 'build-' + name), { version: '0.0.0-' + name, padding: 1e6 })
  releases[name] = join(work, name)
  await assemble(releases[name], join(work, 'build-' + name), shell)
}
// What a half-updated browser would hold: the first release's shell with the second's editor.
releases.mixed = join(work, 'mixed')
cpSync(releases.one, releases.mixed, { recursive: true })
rmSync(join(releases.mixed, 'cad'), { recursive: true })
cpSync(join(releases.two, 'cad'), join(releases.mixed, 'cad'), { recursive: true })

const browser = await launch()
let failed = 0
let site
const start = async (release, options) => { site = await serve(releases[release], options) }
/** Another release at the same address. */
const deploy = async (release, options = {}) => {
  const { port } = new URL(site.url)
  await site.close()
  await start(release, { ...options, port: Number(port) })
}

async function check(name, run) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const verify = await watch(context)
  await context.addInitScript(() => { try { localStorage.setItem('fake-editor:ms', '200') } catch { /* a blank page */ } })
  const page = await context.newPage()
  try {
    await run(page, verify)
    console.log('ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 8).join('\n     '))
  } finally {
    await context.close()
    await site?.close()
  }
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const editor = (page) => page.frames().find((frame) => frame.url().includes('/cad/'))
async function design(page) {
  await button(page, 'New design').click()
  await page.locator('.save-state').filter({ hasText: 'No changes yet' }).waitFor()
  const frame = page.frameLocator('iframe.editor-frame')
  await frame.getByRole('button', { name: 'Add body' }).click()
  await frame.getByText('1 bodies').waitFor()
}
const version = async (page) => {
  await page.waitForFunction(() => document.querySelector('iframe.editor-frame')?.contentWindow?.standIn?.worker === 42)
  return editor(page).evaluate(() => window.standIn.version)
}
/** Until both workers hold their whole release. */
const kept = async (page) => {
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => navigator.serviceWorker.controller)
  await until(() => editor(page).evaluate(async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('solidcraft-app /cad/ ') && await caches.match(new URL('build-complete', location.href).href, { cacheName: name })) return true
    }
    return false
  }), 'the editor to be kept')
}

await check('a design under the site’s own policy: Wasm, a compute worker and no violation', async (page, verify) => {
  await start('one')
  await page.goto(site.url)
  await design(page)
  assert.equal(await version(page), '0.0.0-one')
  assert.equal(await editor(page).evaluate(() => window.standIn.page), 42)
  await kept(page)
  verify()
  // The same watch does see a violation: the editor may not reach another origin, even on this machine.
  const other = site.url.replace('127.0.0.1', 'localhost')
  assert.equal(await editor(page).evaluate((url) => fetch(url).then(() => 'reached', () => 'blocked'), other), 'blocked')
  await page.waitForTimeout(200)
  assert.ok(verify.errors.some((error) => /connect-src/.test(error)), 'the violation was not seen')
})

await check('after one visit the shell and the editor work with the server gone', async (page, verify) => {
  await start('one')
  await page.goto(site.url)
  await design(page)
  await kept(page)
  await site.close()
  await page.reload()
  await design(page)
  assert.equal(await version(page), '0.0.0-one')
  verify()
})

await check('with both workers running: /cad/ leaves for the shell, a missing file is still 404', async (page) => {
  await start('one')
  await page.goto(site.url)
  await design(page)
  await kept(page)
  for (const path of ['cad/', 'cad/?sample', 'cad/index.html', 'cad/?embed=editor&open=x']) {
    await page.goto(site.url + path)
    await button(page, 'New design').waitFor()
    assert.equal(new URL(page.url()).pathname, '/', path)
  }
  for (const path of ['/nothing', '/cad/nothing.wasm', '/classic/']) {
    assert.equal(await page.evaluate(async (path) => (await fetch(path)).status, path), 404, path)
  }
  // An empty 404 is the browser's own error page, not the shell.
  await assert.rejects(page.goto(site.url + 'nothing'), /ERR_HTTP_RESPONSE_CODE_FAILURE/)
})

const cards = (page) => page.locator('.drafts li')
const wanted = (page) => page.locator('meta[name="muon-editor"]').getAttribute('content')
/** Until the frame holds this release and has started. */
const running = (page, name) => until(async () => {
  try {
    return await page.evaluate(() => document.querySelector('iframe.editor-frame')?.contentWindow?.standIn?.version) === '0.0.0-' + name
  } catch {
    return false // The page is reloading.
  }
}, 'release ' + name, 60_000)

await check('a new release replaces both, shell and editor', async (page, verify) => {
  await start('one')
  await page.goto(site.url)
  await design(page)
  await kept(page)
  const before = await wanted(page)
  await deploy('two')
  await page.reload()
  await running(page, 'two')
  assert.notEqual(await wanted(page), before)
  await design(page)
  verify()
})

await check('a release kept under the old policy is repaired by the page, and drafts stay', async (page) => {
  await start('one')
  await page.goto(site.url)
  await design(page)
  await page.locator('.save-state').filter({ hasText: 'Saved on this device' }).waitFor()
  await kept(page)
  // The new files under the old release's script hashes, as between copying files and reloading nginx.
  await deploy('two', { policy: editorHashes(releases.one) })
  await page.reload()
  await until(() => page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (name.includes('0.0.0-two') && await caches.match(new URL('cad/build-complete', location.href).href, { cacheName: name })) return true
    }
    return false
  }), 'the second release to be kept', 60_000)
  await deploy('two')
  await page.reload()
  await running(page, 'two')
  assert.equal(await cards(page).count(), 1, 'the draft is gone')
  await design(page)
})

await check('a slow download after a release: the old pair keeps working, then the new one takes over', async (page) => {
  await start('one')
  await page.goto(site.url)
  await design(page)
  await kept(page)
  const before = await wanted(page)
  // Longer than the editor's worker waits (20 s) before it starts its kept copy.
  await deploy('two', { delay: (url) => (url.endsWith('_bg.wasm') ? 35_000 : 0) })
  await page.reload()
  await running(page, 'one')
  assert.equal(await wanted(page), before)
  await design(page)
  await until(() => page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (name.includes('0.0.0-two') && await caches.match(new URL('cad/build-complete', location.href).href, { cacheName: name })) return true
    }
    return false
  }), 'the second release to finish downloading', 90_000)
  await page.reload()
  await running(page, 'two')
  assert.notEqual(await wanted(page), before)
})

await check('an old shell never runs a new editor', async (page) => {
  await start('mixed')
  let loads = 0
  // Not 'load': the editor asks for the reload before the first page has finished loading.
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) loads += 1 })
  await page.goto(site.url)
  await page.getByRole('heading', { name: "The editor couldn't start" }).waitFor({ timeout: 30_000 })
  await page.getByText(/different releases/).waitFor()
  assert.equal(await editor(page).evaluate(() => typeof window.solidcraft), 'undefined')
  assert.equal(loads, 2, 'one reload, not a loop')
  await deploy('two')
  await page.reload()
  await design(page)
  assert.equal(await version(page), '0.0.0-two')
})

await check('frames: only the listed hosts may frame the editor, and nobody the shell', async (page) => {
  const outer = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end(`<!doctype html><iframe src="${new URL(request.url, 'http://x').searchParams.get('src')}"></iframe>`)
  })
  await new Promise((done) => outer.listen(0, '127.0.0.1', done))
  const host = `http://localhost:${outer.address().port}`
  const framed = async (path) => {
    await page.goto(`${host}/?src=${encodeURIComponent(site.url + path)}`)
    await page.waitForLoadState('load')
    const inner = page.frames()[1]
    return inner.url().startsWith(site.url) && await inner.title() === 'Muon CAD'
  }
  try {
    await start('one')
    assert.equal(await framed(''), false, 'the shell was framed')
    assert.equal(await framed('cad/?embed=editor'), false, 'the editor was framed')
    await site.close()
    await start('one', { site: { ...SITES.staging, embedHosts: [host] } })
    assert.equal(await framed('cad/?embed=editor'), true, 'a listed host was refused')
    assert.equal(await framed(''), false, 'the shell was framed')
  } finally {
    outer.closeAllConnections()
    outer.close()
  }
})

await browser.close()
rmSync(work, { recursive: true, force: true })
if (failed) process.exit(1)
