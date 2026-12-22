// The shell's service worker: the page around the editor opens offline after one visit.
//
// It answers only the shell's own files. `/cad/` is left alone (the editor has its own worker), and so
// is every other address, so a missing file is still the server's 404. A page load asks the network
// first. The shell and the editor are used as a pair: while the editor's worker does not yet hold the
// editor a new shell was built for (a slow download), the earlier shell that matches the editor it
// does hold is served, so the person keeps working. The editor's page checks the pair too
// (assemble-site.mjs).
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
/** How the editor's worker names its caches (its sw.js in the CAD source), and marks a whole one. */
const EDITOR_PREFIX = `solidcraft-app ${new URL('cad/', self.location.href).pathname} `

/** The editors held whole, by the id the assembly put in their version. */
async function heldEditors() {
  const held = new Set()
  for (const name of await caches.keys()) {
    const id = name.startsWith(EDITOR_PREFIX) && /-muon-([0-9a-f]{16})$/.exec(name)?.[1]
    if (id && await caches.match(address('cad/build-complete'), { cacheName: name })) held.add(id)
  }
  return held
}

/** The editor a shell's page was built for. */
const builtFor = async (page) => /<meta name="muon-editor" content="([0-9a-f]{16})">/.exec(await page.clone().text())?.[1]

/** The shells kept here, newest first, each with its page. */
async function shells() {
  const found = []
  for (const name of (await caches.keys()).reverse()) {
    const page = name.startsWith(PREFIX) && await caches.match(address('index.html'), { cacheName: name, ignoreVary: true })
    if (page) found.push({ name, page })
  }
  return found
}

/** The page to show: the newest there is, unless only an earlier one matches the editor held. */
async function pageFor(request) {
  const newest = await networkFirst(request, address('index.html'))
  if (!newest.ok) return newest
  const held = await heldEditors()
  if (!held.size || held.has(await builtFor(newest))) return newest
  for (const { page } of await shells()) if (held.has(await builtFor(page))) return page
  return newest
}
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
    // Only this worker's caches: the editor keeps its own on the same origin. An earlier shell stays
    // while its editor is the one held.
    const held = await heldEditors()
    const needed = new Set([CACHE])
    for (const { name, page } of await shells()) if (held.has(await builtFor(page))) needed.add(name)
    for (const name of await caches.keys()) if (name.startsWith(PREFIX) && (RETIRE || !needed.has(name))) await caches.delete(name)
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
    if (DOCUMENTS.includes(url.pathname)) event.respondWith(pageFor(request))
    return
  }
  const file = url.pathname.slice(1)
  // Hashed files of this release or of an earlier shell still in use.
  if (file.startsWith('assets/')) {
    event.respondWith((async () => {
      for (const name of await caches.keys()) {
        const found = name.startsWith(PREFIX) && await caches.match(request.url, { cacheName: name, ignoreVary: true })
        if (found) return found
      }
      return fetch(request)
    })())
    return
  }
  if (FILES.some((listed) => listed.file === file)) event.respondWith(networkFirst(request, request.url))
})
