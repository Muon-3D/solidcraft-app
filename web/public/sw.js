// The shell's service worker: the page around the editor opens offline after one visit.
//
// It answers only the shell's own files. `/cad/` is left alone (the editor has its own worker), and so
// is every other address, so a missing file is still the server's 404. A page load asks the network
// first, so an old shell is only used when the server cannot be reached, and a new one arrives with or
// without the editor. Which editor may run in it is for the editor's page and web/src/editor/repair.ts.
//
// The assembly writes the release and its files into the line below. Unassembled ("dev") the worker
// does nothing and unregisters.
/* @build */ const RELEASE = "dev", FILES = [];
const RETIRE = RELEASE === 'dev'

const PREFIX = 'muon-cad-shell '
const CACHE = PREFIX + RELEASE
const TIMEOUT_MS = 4000
const DOCUMENTS = ['/', '/index.html']

/** The address a listed file is asked for at. */
const address = (file) => new URL(file === 'index.html' ? './' : file, self.location.href).href
const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')

// Every file or none: a release that lands while this one downloads fails the install.
async function keep() {
  const cache = await caches.open(CACHE)
  await Promise.all(FILES.map(async ({ file, sha256 }) => {
    const response = await fetch(address(file), { cache: 'no-cache' })
    if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`)
    const body = await response.arrayBuffer()
    if (hex(await crypto.subtle.digest('SHA-256', body)) !== sha256) throw new Error(`${file}: not this release's`)
    await cache.put(address(file), new Response(body, { headers: response.headers }))
  }))
}

self.addEventListener('install', (event) => {
  event.waitUntil(RETIRE ? self.skipWaiting() : keep().then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Only this worker's caches: the editor keeps its own on the same origin.
    for (const name of await caches.keys()) if (name.startsWith(PREFIX) && (RETIRE || name !== CACHE)) await caches.delete(name)
    if (RETIRE) return self.registration.unregister()
    await self.clients.claim()
  })())
})

const kept = (url) => caches.match(url, { cacheName: CACHE, ignoreVary: true })

async function networkFirst(request, key) {
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(request.url, { cache: 'no-cache', signal: limit.signal })
    if (response.status < 500) return response
    return (await kept(key)) ?? response
  } catch (error) {
    const found = await kept(key)
    if (found) return found
    // Nothing kept: let the request go on without the limit.
    if (limit.signal.aborted) return fetch(request)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (RETIRE || request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    // The query (`?library=…`) is the page's to read; every such page is the same file.
    if (DOCUMENTS.includes(url.pathname)) event.respondWith(networkFirst(request, address('index.html')))
    return
  }
  const file = url.pathname.slice(1)
  if (!FILES.some((listed) => listed.file === file)) return
  event.respondWith(file.startsWith('assets/')
    ? kept(request.url).then((found) => found ?? fetch(request))
    : networkFirst(request, request.url))
})
