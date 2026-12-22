// Every kind of address against serve.mjs, the server we ship, over a site assembled from stand-ins.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { assemble } from '../assemble-site.mjs'
import { serve } from '../serve.mjs'
import { HASHED, IMMUTABLE, SITES, editorHashes, inlineScriptHashes, nginx } from '../site-headers.mjs'
import { makeEditor, makeShell } from './stand-in.mjs'

/** The `{ … }` blocks of the server, by location, and what is set outside them. */
function blocks(text) {
  const server = text.slice(text.indexOf('server {'))
  const found = []
  let outside = server
  for (const match of server.matchAll(/^  location (?:(=|~|\^~) )?(?:"([^"]*)"|(\S+)) \{/gm)) {
    let depth = 0
    let end = match.index + match[0].length - 1
    do {
      if (server[end] === '{') depth += 1
      if (server[end] === '}') depth -= 1
      end += 1
    } while (depth)
    const body = server.slice(match.index + match[0].length, end - 1)
    found.push({ kind: match[1] ?? '', at: match[2] ?? match[3], body })
    outside = outside.replace(server.slice(match.index, end), '')
  }
  return { found, outside }
}

/** The block nginx picks: exact, then the longest `^~` prefix, then the first pattern, then the longest prefix. */
function pick(found, path) {
  const exact = found.find((block) => block.kind === '=' && block.at === path)
  if (exact) return exact
  const prefix = found.filter((block) => (block.kind === '' || block.kind === '^~') && path.startsWith(block.at))
    .sort((a, b) => b.at.length - a.at.length)[0]
  if (prefix?.kind === '^~') return prefix
  return found.find((block) => block.kind === '~' && new RegExp(block.at).test(path)) ?? prefix
}

function differences(text, served) {
  const { found, outside } = blocks(text)
  const added = (part) => [...part.matchAll(/add_header (\S+) "([^"]*)"( always)?;/g)]
    .map(([, name, value, always]) => ({ name: name.toLowerCase(), value, always: Boolean(always) }))
  const wrong = []
  for (const [address, response] of Object.entries(served)) {
    const block = pick(found, address.split('?')[0])
    // A location with no header of its own inherits the server's.
    const own = added(block.body)
    const headers = own.length ? own : added(outside)
    const sent = (name) => headers.find((header) => header.name === name)
    const names = ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-robots-tag']
    for (const name of names) {
      if (sent(name)?.value !== response.headers[name] || !sent(name)?.always) wrong.push(`${address}: ${name}`)
    }
    // Errors and redirects are never cached by serve.mjs; nginx leaves them without a rule.
    if (response.status === 200) {
      const cache = sent('cache-control')
      if (cache?.value !== response.headers['cache-control'] || cache?.always) wrong.push(`${address}: cache-control`)
    } else if (sent('cache-control')?.always) wrong.push(`${address}: cache-control on an error`)
  }
  return wrong
}

const work = mkdtempSync(join(tmpdir(), 'muon-cad-headers-'))
const staging = SITES.staging
let server
let failed = 0
const check = async (name, run) => {
  try {
    await run()
    console.log('ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 8).join('\n     '))
  }
}

try {
  const build = join(work, 'build')
  const shell = join(work, 'shell')
  const site = join(work, 'site')
  const names = makeEditor(build)
  makeShell(shell)
  await assemble(site, build, shell)
  writeFileSync(join(work, 'secret.txt'), 'outside the site')
  symlinkSync(join(work, 'secret.txt'), join(site, 'link.txt'))
  server = await serve(site)

  // node:http sends the path and headers exactly as given, and leaves the body compressed.
  const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const url = new URL(server.url)
    request({ host: url.hostname, port: url.port, path, method, headers }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject).end()
  })
  const csp = (response) => Object.fromEntries(response.headers['content-security-policy'].split('; ')
    .map((directive) => { const [name, ...values] = directive.split(' '); return [name, values] }))
  const asset = `/assets/index-AAAAAAAA.js`
  const editorPage = '/cad/?embed=editor'
  const paths = ['/', '/index.html', asset, '/sw.js', '/theme-init.js', '/manifest.webmanifest', '/icons/muon-cad-32.png',
    editorPage, '/cad/sw.js', '/cad/build.json', '/cad/compute-worker.js', `/cad/${names.script}`, `/cad/${names.module}`, '/robots.txt']

  await check('every file has the common headers, no wildcard, and no cross-origin isolation', async () => {
    for (const path of paths) {
      const response = await get(path)
      assert.equal(response.status, 200, path)
      assert.equal(response.headers['x-content-type-options'], 'nosniff', path)
      assert.equal(response.headers['referrer-policy'], 'no-referrer', path)
      assert.equal(response.headers['x-robots-tag'], 'noindex', path)
      // Nothing uses shared memory, and COOP would cut the tabs the shell opens off from it.
      assert.equal(response.headers['cross-origin-opener-policy'], undefined, path)
      assert.equal(response.headers['cross-origin-embedder-policy'], undefined, path)
      assert.ok(!response.headers['content-security-policy'].includes('*'), 'wildcard at ' + path)
    }
  })

  await check('the shell may reach Muon, the editor only its own origin', async () => {
    for (const path of ['/', asset, '/sw.js']) {
      const policy = csp(await get(path))
      assert.deepEqual(policy['connect-src'], ["'self'", staging.console, staging.library], path)
      assert.deepEqual(policy['script-src'], ["'self'"], path)
      assert.deepEqual(policy['frame-src'], ["'self'", staging.console], path)
      assert.deepEqual(policy['form-action'], [staging.console], path)
      assert.deepEqual(policy['object-src'], ["'none'"], path)
      assert.deepEqual(policy['base-uri'], ["'none'"], path)
    }
    for (const path of [editorPage, '/cad/sw.js', '/cad/compute-worker.js', `/cad/${names.script}`, '/cad/nothing']) {
      const policy = csp(await get(path))
      assert.deepEqual(policy['default-src'], ["'self'"], path)
      assert.deepEqual(policy['connect-src'], ["'self'"], path)
      assert.deepEqual(policy['worker-src'], ["'self'", 'blob:'], path)
      assert.ok(!policy['script-src'].includes("'unsafe-inline'") && !policy['script-src'].includes("'unsafe-eval'"), path)
    }
  })

  await check('the editor allows exactly the inline scripts of its page', async () => {
    const page = readFileSync(join(site, 'cad/index.html'), 'utf8')
    const hashes = editorHashes(site)
    assert.equal(hashes.length, 5) // the guard, two of the fake editor's and two of the stand-in's
    assert.deepEqual(csp(await get(editorPage))['script-src'], ["'self'", "'wasm-unsafe-eval'", ...hashes])
    assert.deepEqual(inlineScriptHashes(page), hashes)
    assert.deepEqual(inlineScriptHashes('<!-- <script>no</script> --><script src="a.js"></script><script>a\r\nb</script>'),
      inlineScriptHashes('<script>a\nb</script>'))
    assert.deepEqual(inlineScriptHashes(readFileSync(join(site, 'index.html'), 'utf8')), [], 'the shell has an inline script')
  })

  await check('frame rules', async () => {
    const ancestors = async (path) => csp(await get(path))['frame-ancestors']
    assert.deepEqual(await ancestors('/'), ["'none'"])
    assert.deepEqual(await ancestors('/index.html'), ["'none'"])
    assert.deepEqual(await ancestors(editorPage), ["'self'", ...staging.embedHosts])
    // Not there until W4 and W8; the rules already are.
    assert.deepEqual(await ancestors('/embed.html'), staging.embedHosts)
    assert.deepEqual(await ancestors('/auth/callback.html'), ["'self'"])
    assert.deepEqual(await ancestors('/auth/logout.html'), [staging.console])
    assert.deepEqual(await ancestors('/classic/'), ["'none'"])
  })

  await check('only hashed files are kept for long', async () => {
    for (const path of paths) {
      const clean = path.split('?')[0]
      const hashed = HASHED.some((pattern) => new RegExp(pattern).test(clean))
      assert.equal((await get(path)).headers['cache-control'], hashed ? IMMUTABLE : 'no-cache', path)
    }
    assert.equal((await get(asset)).headers['cache-control'], IMMUTABLE)
    assert.equal((await get(`/cad/${names.module}`)).headers['cache-control'], IMMUTABLE)
  })

  await check('a missing or wrong file is 404, never the page', async () => {
    for (const path of ['/nothing', '/assets/index-BBBBBBBB.js', '/cad/nothing', '/cad/solidcraft-web-0000000000000000_bg.wasm',
      '/embed.html', '/classic/', '/designs/1', '/assets', '/assets/', `/cad/${names.module}.br`, '/.hidden', '/../secret.txt',
      '/%2e%2e/secret.txt', '/cad/../index.html', '/cad//index.html', '/link.txt', '/INDEX.HTML', '/%', '/a%00b', '/a%5cb']) {
      const response = await get(path)
      assert.equal(response.status, 404, path)
      assert.equal(response.body.length, 0, path)
      assert.equal(response.headers['cache-control'], 'no-store', path)
      assert.equal(response.headers['x-content-type-options'], 'nosniff', path)
    }
    assert.equal((await get('/', {}, 'POST')).status, 405)
  })

  await check('the editor is served only as the embed', async () => {
    const navigate = { 'sec-fetch-dest': 'document' }
    const framed = { 'sec-fetch-dest': 'iframe' }
    for (const path of ['/cad', '/cad/', '/cad/index.html', '/cad/?sample', '/cad/?embed=viewer', '/cad/?embed=editor&open=x',
      '/cad/?open=x&embed=editor', '/cad/?embed=editor&embed=no', '/cad/%69ndex.html']) {
      for (const headers of [navigate, framed, {}]) {
        const response = await get(path, headers)
        assert.equal(response.status, 302, path)
        assert.equal(response.headers.location, '/', path)
        assert.equal(response.headers['cache-control'], 'no-store', path)
      }
    }
    for (const path of ['/cad/?embed=editor', '/cad/?embed=editor&webgl', '/cad/index.html?embed=editor']) {
      assert.equal((await get(path, framed)).status, 200, path)
    }
    const short = await get('/cad?embed=editor', framed)
    assert.deepEqual([short.status, short.headers.location], [301, '/cad/?embed=editor'])
    // The editor's service worker keeps the page by fetching it without a query.
    const fetched = await get('/cad/index.html', { 'sec-fetch-dest': 'empty' })
    assert.equal(fetched.status, 200)
    assert.match(fetched.headers.vary, /Sec-Fetch-Dest/)
  })

  await check('types, and the Wasm compressed', async () => {
    const type = async (path) => (await get(path)).headers['content-type']
    assert.equal(await type(`/cad/${names.module}`), 'application/wasm')
    assert.equal(await type(`/cad/${names.script}`), 'text/javascript; charset=utf-8')
    assert.equal(await type('/manifest.webmanifest'), 'application/manifest+json')
    assert.equal(await type('/'), 'text/html; charset=utf-8')
    const original = readFileSync(join(site, 'cad', names.module))
    for (const [accept, encoding, expand] of [['br, gzip', 'br', zlib.brotliDecompressSync], ['gzip', 'gzip', zlib.gunzipSync],
      ['br;q=0, gzip', 'gzip', zlib.gunzipSync], ['identity', undefined, (bytes) => bytes]]) {
      const response = await get(`/cad/${names.module}`, { 'accept-encoding': accept })
      assert.equal(response.headers['content-encoding'], encoding, accept)
      assert.equal(response.headers['content-type'], 'application/wasm', accept)
      assert.equal(response.headers.vary, 'Accept-Encoding', accept)
      assert.equal(Number(response.headers['content-length']), response.body.length, accept)
      assert.ok(expand(response.body).equals(original), accept)
      if (encoding) assert.ok(response.body.length < original.length)
    }
    const head = await get(`/cad/${names.module}`, { 'accept-encoding': 'br' }, 'HEAD')
    assert.ok(head.status === 200 && head.body.length === 0 && Number(head.headers['content-length']) > 0)
    const first = await get('/sw.js')
    const again = await get('/sw.js', { 'if-none-match': first.headers.etag })
    assert.deepEqual([again.status, again.body.length], [304, 0])
  })

  await check('each nginx location sends what serve.mjs sends', async () => {
    const text = nginx({ root: '/srv/cad', hashes: editorHashes(site) })
    const served = {}
    for (const path of ['/', '/index.html', asset, '/sw.js', '/fonts/nothing', '/embed.html', '/auth/callback.html',
      '/auth/logout.html', '/classic/', '/cad', editorPage, '/cad/index.html?embed=editor', '/cad/sw.js',
      `/cad/${names.script}`, `/cad/${names.module}`, `/cad/${names.module}.br`, '/.hidden']) {
      served[path] = await get(path)
    }
    assert.deepEqual(differences(text, served), [])
    assert.ok(text.includes('brotli_static on;') && text.includes('if ($muon_cad_leave) { return 302 /; }'))
    assert.ok(!text.includes('try_files $uri /index.html'), 'a fallback to the page')
    assert.equal(readdirSync(site).includes('nginx.conf'), false)
    // The check itself notices two policies in each other's places, and a year's caching of the wrong files.
    const [shellRule, editorRule] = [served['/'], served[editorPage]].map((response) => response.headers['content-security-policy'])
    const swapped = text.replaceAll(shellRule, '\0').replaceAll(editorRule, shellRule).replaceAll('\0', editorRule)
    assert.ok(differences(swapped, served).length > 0, 'swapped policies were not noticed')
    assert.ok(differences(text.replaceAll('no-cache', IMMUTABLE), served).length > 0, 'wrong caching was not noticed')
  })
} finally {
  await server?.close()
  rmSync(work, { recursive: true, force: true })
}
if (failed) process.exit(1)
