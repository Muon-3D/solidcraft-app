// Serves an assembled site with the rules of site-headers.mjs. Loopback only unless told otherwise.
//   node serve.mjs [site] [port] [host]
import { createReadStream, realpathSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, posix, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { COMPRESSED, EDITOR_DOCUMENTS, EDITOR_QUERY, SITES, TYPES, editorHashes, headersFor } from './site-headers.mjs'

const ENCODINGS = [['br', '.br'], ['gzip', '.gz']]

const fileAt = (path) => {
  try {
    const stat = statSync(path)
    return stat.isFile() ? stat : null
  } catch {
    return null
  }
}

// `policy` and `delay` are for the tests: the script hashes of another release, and a slow connection.
export async function serve(directory, { port = 0, host = '127.0.0.1', site = SITES.staging, policy, delay } = {}) {
  const root = realpathSync.native(directory)
  // Read again when a new release lands under a running server.
  let cached = { mtime: null, hashes: [] }
  const hashes = () => {
    if (policy) return policy
    const mtime = fileAt(join(root, 'cad/index.html'))?.mtimeMs ?? null
    if (mtime !== cached.mtime) cached = { mtime, hashes: editorHashes(root) }
    return cached.hashes
  }

  function handle(request, response) {
    const [raw, ...rest] = request.url.split('?')
    const query = rest.join('?')
    let path
    try {
      path = decodeURIComponent(raw)
    } catch {
      path = null
    }
    const end = (status, headers = {}, at = '/') => {
      const all = { ...headersFor(at, { site, hashes: hashes() }), 'Cache-Control': 'no-store', ...headers }
      response.writeHead(status, { ...all, 'Content-Length': 0 }).end()
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return end(405, { Allow: 'GET, HEAD' })
    if (!path?.startsWith('/') || path.includes('\0') || path.includes('\\') || posix.normalize(path) !== path) return end(404)

    const editorQuery = new RegExp(EDITOR_QUERY).test(query)
    if (path === '/cad') return end(editorQuery ? 301 : 302, { Location: editorQuery ? `/cad/?${query}` : '/' }, path)
    // A page load of the editor without the embed is sent to the shell. The editor's service worker
    // reads the same page with fetch(), and must get it.
    const editorDocument = EDITOR_DOCUMENTS.includes(path)
    if (editorDocument && !editorQuery && request.headers['sec-fetch-dest'] !== 'empty') return end(302, { Location: '/' }, path)

    // Compressed copies are only ever sent in place of their file, and hidden files never.
    if (/\.(br|gz)$/.test(path) || path.split('/').some((part) => part.startsWith('.'))) return end(404, {}, path)
    const wanted = join(root, path, path.endsWith('/') ? 'index.html' : '')
    let file
    try {
      file = realpathSync.native(wanted)
    } catch {
      return end(404, {}, path)
    }
    // The name must be exact (no other capitals, no link out of the site).
    if (file !== wanted || !file.startsWith(root + sep) || !fileAt(file)) return end(404, {}, path)

    const type = TYPES[extname(file)] ?? 'application/octet-stream'
    const headers = { ...headersFor(path, { site, hashes: hashes() }), 'Content-Type': type }
    let body = file
    if (COMPRESSED.includes(extname(file))) {
      headers.Vary = 'Accept-Encoding'
      const accepted = String(request.headers['accept-encoding'] ?? '').split(',')
        .map((entry) => entry.trim().split(';'))
        .filter(([, q]) => !/^\s*q=0(\.0*)?$/.test(q ?? ''))
        .map(([name]) => name)
      const found = ENCODINGS.find(([name, suffix]) => accepted.includes(name) && fileAt(file + suffix))
      if (found) {
        headers['Content-Encoding'] = found[0]
        body = file + found[1]
      }
    }
    if (editorDocument) headers.Vary = [headers.Vary, 'Sec-Fetch-Dest'].filter(Boolean).join(', ')
    const stat = statSync(body)
    headers.ETag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${headers['Content-Encoding'] ?? 'plain'}"`
    if (request.headers['if-none-match'] === headers.ETag) return response.writeHead(304, headers).end()
    response.writeHead(200, { ...headers, 'Content-Length': stat.size })
    if (request.method === 'HEAD') return response.end()
    pipeline(createReadStream(body), response, () => {})
  }

  const answer = (request, response) => {
    try {
      handle(request, response)
    } catch (error) {
      console.error(error)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  }
  const server = createServer((request, response) => {
    const wait = delay?.(request.url) ?? 0
    if (wait) setTimeout(answer, wait, request, response).unref()
    else answer(request, response)
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(port, host, done)
  })
  return {
    url: `http://${host}:${server.address().port}/`,
    close() { server.closeAllConnections(); return new Promise((done) => server.close(done)) },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [directory = 'site', port = '8080', host = '127.0.0.1'] = process.argv.slice(2)
  const site = await serve(directory, { port: Number(port), host })
  console.log('Muon CAD on ' + site.url)
}
