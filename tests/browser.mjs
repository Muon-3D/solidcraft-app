import assert from 'node:assert/strict'
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, sep } from 'node:path'
import { pipeline } from 'node:stream'
import { chromium } from 'playwright-core'

const types = {
  '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.js': 'text/javascript',
  '.json': 'application/json', '.mjs': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
}

// Use a fresh loopback origin per test run. Stream the CAD kernel instead of
// copying hundreds of megabytes into the test runner for every navigation.
export async function serve(directory) {
  const root = realpathSync(directory)
  const server = createServer((request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, 'http://localhost/').pathname)
      const file = realpathSync(join(root, path, path.endsWith('/') ? 'index.html' : ''))
      if (!file.startsWith(root + sep) || !statSync(file).isFile()) throw new Error('Outside site')
      response.writeHead(200, {
        'Content-Type': types[extname(file)] ?? 'application/octet-stream',
        'Content-Length': statSync(file).size,
        'X-Content-Type-Options': 'nosniff',
      })
      if (request.method === 'HEAD') return response.end()
      pipeline(createReadStream(file), response, () => {})
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/',
    close() { server.closeAllConnections(); server.close() },
  }
}

export async function launch() {
  const executablePath = process.env.CHROME ||
    ['/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      .find(file => existsSync(file))
  assert.ok(executablePath, 'Set CHROME to the local Chrome or Chromium executable')
  return chromium.launch({
    executablePath,
    args: [
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--enable-unsafe-swiftshader',
    ],
  })
}

export async function localOnly(context) {
  const errors = []
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  await context.route('**/*', route => {
    const { hostname, protocol } = new URL(route.request().url())
    if (hostname === '127.0.0.1' || hostname === 'localhost' || ['blob:', 'data:'].includes(protocol)) {
      return route.continue()
    }
    errors.push('Nonlocal request to ' + hostname)
    return route.abort()
  })
  return () => assert.deepEqual(errors, [])
}

/**
 * Collects what must not happen: page errors, a broken content policy, and requests off this machine.
 * It routes nothing, so the browser's caches and service workers behave as they would.
 */
export async function watch(context) {
  const errors = []
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error(`Content Security Policy: ${event.violatedDirective} blocked ${event.blockedURI} in ${location.pathname}`)
    })
  })
  context.on('page', (page) => {
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (/Content Security Policy/i.test(message.text())) errors.push(message.text()) })
  })
  context.on('request', (request) => {
    const { hostname, protocol } = new URL(request.url())
    if (!['127.0.0.1', 'localhost'].includes(hostname) && !['blob:', 'data:'].includes(protocol)) errors.push('Nonlocal request to ' + hostname)
  })
  const verify = () => assert.deepEqual(errors, [])
  verify.errors = errors
  return verify
}

/** Waits for an async check to hold. `waitForFunction` takes a promise itself for "true". */
export async function until(check, what, ms = 180_000) {
  for (const end = Date.now() + ms; !(await check());) {
    assert.ok(Date.now() < end, 'Timed out waiting for ' + what)
    await new Promise((done) => setTimeout(done, 200))
  }
}
