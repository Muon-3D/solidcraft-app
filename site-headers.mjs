// The only table of the site's address and header rules. serve.mjs applies it, `nginx()` prints it as a
// server block, and the assembly stamps the editor with a hash of it.
//   node site-headers.mjs <assembled site> [root on the server]   prints the nginx example
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Where each deployment talks and who may frame it. Staging only: a production entry is added when the
 * address is switched (docs/hosting.md). `uploads` are the Library's bucket origins, not yet known.
 */
export const SITES = {
  staging: {
    console: 'https://staging-accounts.muon3d.com',
    library: 'https://staging-models.muon3d.com',
    uploads: [],
    embedHosts: ['https://staging-app.muon3d.com'],
    index: false,
  },
}

/** The only queries the editor is served with. Anything else is the full upstream app, which is never served. */
export const EDITOR_QUERY = '^embed=editor(&webgl)?$'
export const EDITOR_DOCUMENTS = ['/cad/', '/cad/index.html']

/** Files named after their contents, which may be kept for ever. */
export const HASHED = [
  '^/assets/.+-[A-Za-z0-9_-]{8}\\.(js|css|woff2|png|svg)$',
  '^/cad/(.*/)?[^/]+-[0-9a-f]{16}(_bg)?\\.(js|wasm|css)$',
]
export const IMMUTABLE = 'public, max-age=31536000, immutable'
export const REVALIDATE = 'no-cache'

export const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.md': 'text/plain; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
}
/** Kept compressed beside the file as .br and .gz. */
export const COMPRESSED = ['.css', '.html', '.js', '.json', '.md', '.mjs', '.otf', '.svg', '.ttf', '.txt', '.wasm', '.webmanifest']

/** The CSP hashes of every inline script in a page, in order. */
export function inlineScriptHashes(html) {
  const hashes = []
  // One pass, so a script tag inside a comment is skipped, and a "<!--" inside a script is kept.
  for (const [, attributes, body] of html.replace(/\r\n?/g, '\n').matchAll(/<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (body === undefined || /\ssrc\s*=/i.test(attributes)) continue
    hashes.push(`'sha256-${createHash('sha256').update(body).digest('base64')}'`)
  }
  return hashes
}

const policy = (directives) => Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`).join('; ')

/** `/` and `/embed.html`, and every other page of the shell: the only pages that may talk to Muon's services. */
function shellPolicy(site, frameAncestors) {
  return policy({
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'img-src': ["'self'", 'blob:', 'data:'],
    'connect-src': ["'self'", site.console, site.library, ...site.uploads],
    'frame-src': ["'self'", site.console],
    'frame-ancestors': frameAncestors,
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': [site.console],
  })
}

/** `/cad/`: the editor shares the shell's origin, so it may talk to nothing but that origin. */
function editorPolicy(site, hashes) {
  return policy({
    'default-src': ["'self'"],
    'script-src': ["'self'", "'wasm-unsafe-eval'", ...hashes],
    // The editor sets `style` attributes on the elements it makes for files.
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'blob:', 'data:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'"],
    'worker-src': ["'self'", 'blob:'],
    // Every ancestor is checked: the shell, and Control around the shell.
    'frame-ancestors': ["'self'", ...site.embedHosts],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  })
}

function contentPolicy(path, site, hashes) {
  if (path === '/cad' || path.startsWith('/cad/')) return editorPolicy(site, hashes)
  // The old app keeps its own page rules; only its framing is set here.
  if (path.startsWith('/classic/')) return "frame-ancestors 'none'"
  if (path === '/embed.html') return shellPolicy(site, site.embedHosts)
  if (path === '/auth/callback.html') return shellPolicy(site, ["'self'"])
  if (path === '/auth/logout.html') return shellPolicy(site, [site.console])
  return shellPolicy(site, ["'none'"])
}

/**
 * The headers of one address. No COOP or COEP: nothing uses shared memory, and COOP would cut the tabs
 * the shell opens off from it.
 */
export function headersFor(path, { site = SITES.staging, hashes = [] } = {}) {
  return {
    'Content-Security-Policy': contentPolicy(path, site, hashes),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...(site.index ? {} : { 'X-Robots-Tag': 'noindex' }),
    'Cache-Control': HASHED.some((pattern) => new RegExp(pattern).test(path)) ? IMMUTABLE : REVALIDATE,
  }
}

/** The inline scripts of an assembled site's editor page (none when there is no editor). */
export function editorHashes(root) {
  try {
    return inlineScriptHashes(readFileSync(join(root, 'cad/index.html'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

/** An nginx server block with the same rules. Regenerate it for every release: the script hashes change. */
export function nginx({ root, hashes, site = SITES.staging, serverName = 'cad.staging.example' }) {
  const headers = (path, extra = []) => {
    const { 'Cache-Control': cache, ...rest } = headersFor(path, { site, hashes })
    return [
      ...Object.entries(rest).map(([name, value]) => `    add_header ${name} "${value}" always;`),
      // Not `always`: a missing file must not be cached for a year.
      `    add_header Cache-Control "${extra.includes('immutable') ? IMMUTABLE : cache}";`,
    ].join('\n')
  }
  const editorDocument = (path) => `  location = ${path} {
    if ($muon_cad_leave) { return 302 /; }
    try_files /cad/index.html =404;
    add_header Vary "Sec-Fetch-Dest" always;
${headers(path)}
  }`
  const exact = (path) => `  location = ${path} {
    try_files $uri =404;
${headers(path)}
  }`
  return `# Printed by \`node site-headers.mjs\`; do not edit. brotli_static needs the ngx_brotli module.
# $muon_cad_leave: a page load of the editor without ?embed=editor. The editor's service worker reads
# the same page with fetch() (Sec-Fetch-Dest: empty), which is allowed.
map "$http_sec_fetch_dest|$args" $muon_cad_leave {
  default 1;
  "~^empty\\|" 0;
  "~\\|${EDITOR_QUERY.slice(1)}" 0;
}

server {
  listen 443 ssl;
  server_name ${serverName};
  # ssl_certificate and ssl_certificate_key: the host's own.
  root ${root};
  absolute_redirect off;
  # For the answers of a location that sets none of its own: redirects and refused files.
${Object.entries(headersFor('/', { site, hashes })).filter(([name]) => name !== 'Cache-Control')
    .map(([name, value]) => `  add_header ${name} "${value}" always;`).join('\n')}
  include mime.types;
  types { application/manifest+json webmanifest; text/javascript mjs; }
  gzip_static on;
  brotli_static on;
  gzip_vary on;

  location = /cad {
    if ($args ~ "${EDITOR_QUERY}") { return 301 /cad/?$args; }
    return 302 /;
${headers('/cad')}
  }
${EDITOR_DOCUMENTS.map(editorDocument).join('\n')}
  location ~ "^/cad/.*\\.(br|gz)$" {
    return 404;
${headers('/cad/x')}
  }
  location ~ "\\.(br|gz)$" { return 404; }
  location ~ /\\. { return 404; }
  location ~ "${HASHED[1]}" {
    try_files $uri =404;
${headers('/cad/x', ['immutable'])}
  }
  location /cad/ {
    try_files $uri =404;
${headers('/cad/x')}
  }
  location ~ "${HASHED[0]}" {
    try_files $uri =404;
${headers('/assets/x', ['immutable'])}
  }
${['/embed.html', '/auth/callback.html', '/auth/logout.html'].map(exact).join('\n')}
  # The old app, kept for people to export their designs.
  location ^~ /classic/ {
    try_files $uri $uri/index.html =404;
${headers('/classic/')}
  }
  location = / {
    try_files /index.html =404;
${headers('/')}
  }
  location / {
    try_files $uri =404;
${headers('/')}
  }
}
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [site = 'site', root] = process.argv.slice(2)
  process.stdout.write(nginx({ root: root ?? resolve(site), hashes: editorHashes(site) }))
}
