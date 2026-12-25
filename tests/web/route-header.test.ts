/**
 * Every answer names the route that gave it by its template (src/lib/route-header.ts), and no value
 * of a parameter ever reaches that header: every route the server declares is asked with a word in
 * place of each of its parameters, and every mount of the server is a literal path but the plugins'.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { ROUTE_HEADER } from '../../src/lib/route-header.js'
import { meterRequests } from '../../src/web/middleware/work-memory-routes.js'
import { createPluginRouteDispatcher } from '../../src/web/plugin-route-dispatcher.js'
import type { IntegrationRegistry } from '../../src/core/integration-registry.js'

const SRC = path.resolve(__dirname, '../../src')
const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))
  .map((f) => ({ f: f.replaceAll('\\', '/'), src: fs.readFileSync(path.join(SRC, f), 'utf8') }))

/** Every path with a parameter that a router of the server declares. */
const declared = [...new Set(files.flatMap(({ src }) => [...src.matchAll(/\b\w*(?:[rR]outer|app)\.(?:get|post|put|patch|delete|all)\(\s*'([^']*:[^']*)'/g)].map((m) => m[1]!)))]

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use(meterRequests)
  const router = express.Router()
  declared.forEach((p, i) => { const one = express.Router(); one.get(p, (_req, res) => { res.json({ ok: true }) }); router.use(`/r${i}`, one) })
  router.get('/text/:name', (_req, res) => { res.type('application/json').send('{"ok":true}') })
  router.use((_req, res) => { res.setHeader(ROUTE_HEADER, '/zebra'); res.status(404).json({}) })
  const plugin = express.Router()
  plugin.get('/events/:event', (_req, res) => { res.json({}) })
  const registry = { get: (id: string) => (id === 'zebra-plugin' ? { httpRoutes: [{ path: '/', handler: plugin }, { path: '/of/:owner', handler: plugin }] } : undefined) } as unknown as IntegrationRegistry
  app.use('/api/plugins', createPluginRouteDispatcher(registry))
  app.use('/api', router)
  server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { server.closeAllConnections?.(); await new Promise<void>((r) => server.close(() => r())) })

const named = async (url: string) => (await fetch(base + url)).headers.get(ROUTE_HEADER)

describe('an answer names its route', () => {
  it('by the template, for every route of the server with a parameter, never by a value', async () => {
    expect(declared.length).toBeGreaterThan(100)
    const wrong: string[] = []
    for (const [i, p] of declared.entries()) {
      const url = p.replace(/\*(\w+)/g, 'zebra/$1').replace(/[{}]/g, '').replace(/:(\w+)(?:\([^)]*\))?\??/g, 'zebra')
      const got = await named(`/api/r${i}${url}`)
      // A path that is no plain template (an optional part, a pattern) names none.
      const plain = /^[A-Za-z0-9_\-/:.*]+$/.test(p)
      if (/zebra/i.test(got ?? '') || (plain && got !== `/api/r${i}${p}`)) wrong.push(`${p} -> ${got}`)
    }
    expect(wrong).toEqual([])
  })

  it('an answer sent as text too; one no route gave names none, whatever set it', async () => {
    expect(await named('/api/text/zebra')).toBe('/api/text/:name')
    expect(await named('/api/no-such/zebra')).toBeNull()
  })

  it('a plugin\'s route without the plugin\'s name, nor what its mount holds', async () => {
    expect(await named('/api/plugins/zebra-plugin/events/zebra')).toBe('/api/plugins/:pluginId/events/:event')
    expect(await named('/api/plugins/zebra-plugin/of/zebra/events/zebra')).toBe('/api/plugins/:pluginId/*/events/:event')
  })

  it('no other mount of the server holds a parameter with a router under it', () => {
    const mounts = files.flatMap(({ f, src }) => [...src.matchAll(/\.use\(\s*(\[[^\]]*\]|'[^']*'|`[^`]*`|"[^"]*")/g)]
      .filter((m) => /:\w|\$\{/.test(m[1]!)).map((m) => `${f} ${m[1]!}`))
    // Each is the plugins' own, or a middleware with no route under it (it names none).
    expect(mounts.sort()).toEqual([
      "replica/backend-door.ts '/api/plugins/:pluginId'",
      "web/plugin-route-dispatcher.ts '/:pluginId'",
      "web/routes/engine-switch-v1.ts '/tasks/:id/switch-engine'",
      "web/routes/task-move-v1.ts '/tasks/:id/move'",
      "web/routes/transfer-v1.ts ['/tasks/:id/transfer', '/hosts/:host/profile']",
      "web/server.ts '/api/plugins/:pluginId'",
    ])
  })
})
