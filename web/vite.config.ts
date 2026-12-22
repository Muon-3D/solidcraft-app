/// <reference types="vitest/config" />
import { createReadStream, rmSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { PRODUCT_NAME } from './src/name.ts'

const root = fileURLToPath(new URL('.', import.meta.url))

const productName: Plugin = {
  name: 'product-name',
  transformIndexHtml: (html) => html.replaceAll('%PRODUCT_NAME%', PRODUCT_NAME),
}

// The fake editor is for development and tests. It never ships.
const dropFakeEditor: Plugin = {
  name: 'drop-fake-editor',
  apply: 'build',
  closeBundle() {
    rmSync(join(root, 'dist/fake-editor'), { recursive: true, force: true })
  },
}

// `CAD_BUILD=<folder> npm run dev` serves a local editor build at /cad/ in place of the fake one.
function localEditor(folder: string): Plugin {
  const types: Record<string, string> = {
    '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json',
  }
  const base = resolve(folder)
  return {
    name: 'local-editor',
    configureServer(server) {
      server.middlewares.use('/cad', (request, response, next) => {
        const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
        const file = join(base, path, path.endsWith('/') ? 'index.html' : '')
        if (!file.startsWith(base + sep)) return next()
        try {
          if (!statSync(file).isFile()) return next()
        } catch {
          return next()
        }
        response.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream')
        response.setHeader('Content-Length', statSync(file).size)
        createReadStream(file).pipe(response)
      })
    },
  }
}

export default defineConfig(({ command }) => {
  const build = process.env.CAD_BUILD
  // The frame address is a constant of the build. Page parameters never reach it.
  const fake = command === 'serve' && !build
  return {
    plugins: [productName, dropFakeEditor, ...(build ? [localEditor(build)] : [])],
    define: {
      __SHELL_WORKER__: JSON.stringify(command === 'build'),
      __EDITOR_URL__: JSON.stringify(fake ? '/fake-editor/index.html' : '/cad/?embed=editor'),
      __EDITOR_COMPAT_URL__: JSON.stringify(fake ? '/fake-editor/index.html' : '/cad/?embed=editor&webgl'),
    },
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
    build: { target: 'es2022' },
    test: { include: ['test/**/*.test.ts'] },
  }
})
