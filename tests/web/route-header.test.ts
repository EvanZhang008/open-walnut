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
import { createCalendarAliasRouter } from '../../src/web/routes/calendar-alias.js'
import type { IntegrationRegistry } from '../../src/core/integration-registry.js'

const SRC = path.resolve(__dirname, '../../src')
const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))
  .map((f) => ({ f: f.replaceAll('\\', '/'), src: fs.readFileSync(path.join(SRC, f), 'utf8').replace(/^\s*(?:\*|\/\/).*$/gm, '') }))

/** The text a file gives `name` (a string, or a template of others), and the file's own source to read that in. */
function constantOf(name: string, src: string): { text: string; src: string } | undefined {
  const text = new RegExp(`\\bconst ${name}(?:\\s*:[^=\\n]+)?\\s*=\\s*('[^'\\n]*'|"[^"\\n]*"|\`[^\`]*\`)`).exec(src)?.[1]
  if (text) return { text, src }
  // Brought in from another file: the one that exports it (two of that name cannot be told apart).
  if (!new RegExp(`\\b(?:import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}|const\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=\\s*await import)`).test(src)) return undefined
  const from = files.filter((x) => new RegExp(`\\bexport const ${name}\\b`).test(x.src))
  return from.length === 1 && from[0]!.src !== src ? constantOf(name, from[0]!.src) : undefined
}

/**
 * A path argument in `src` as every string it can be: a literal, a list, a template or a constant's
 * name. Undefined: it cannot be told.
 */
function pathsOf(arg: string, src: string, depth = 0): string[] | undefined {
  const text = arg.trim()
  if (depth > 5) return undefined
  if (text.startsWith('[')) {
    const all = text.slice(1, -1).split(',').filter((x) => x.trim()).map((x) => pathsOf(x, src, depth + 1))
    return all.some((x) => !x) ? undefined : all.flatMap((x) => x!)
  }
  if (/^(?:'[^']*'|"[^"]*")$/.test(text)) return [text.slice(1, -1)]
  if (/^`[^`]*`$/.test(text)) {
    let out = ['']
    for (const [i, part] of text.slice(1, -1).split(/\$\{([^}]*)\}/).entries()) {
      const values = i % 2 ? pathsOf(part, src, depth + 1) : [part]
      if (!values) return undefined
      out = out.flatMap((head) => values.map((v) => head + v))
    }
    return out
  }
  if (!/^\w+$/.test(text)) return undefined
  const found = constantOf(text, src)
  return found && pathsOf(found.text, found.src, depth + 1)
}

const ARG = /(\[[^\]]*\]|'[^']*'|"[^"]*"|`[^`]*`|[\w.]+)/.source
/** Every path with a parameter that a router of the server declares. */
const declared = [...new Set(files.flatMap(({ src }) => [...src.matchAll(new RegExp(`\\b\\w*(?:[rR]outer|app)\\.(?:get|post|put|patch|delete|all)\\(\\s*${ARG}\\s*,`, 'g'))]
  .flatMap((m) => pathsOf(m[1]!, src) ?? []).filter((p) => p.startsWith('/') && p.includes(':'))))]

/** Every mount in `src` that holds a parameter, or whose path cannot be told: `<file> <path>`. */
function mountsWithValue(f: string, src: string): string[] {
  return [...src.matchAll(new RegExp(`\\.use\\(\\s*${ARG}\\s*,`, 'g'))].flatMap((m) => {
    const paths = pathsOf(m[1]!, src)
    return paths ? paths.filter((p) => /:\w/.test(p)).map((p) => `${f} ${p}`) : [`${f} ${m[1]!} (not told)`]
  })
}

const KNOWN = [
  // A plugin's own routes: below its mount, which routeForPage cuts.
  'web/plugin-route-dispatcher.ts /:pluginId',
  'web/plugin-route-dispatcher.ts route.path (not told)',
  // Body parsers and refusals.
  'replica/backend-door.ts /api/plugins/:pluginId',
  'web/server.ts /api/plugins/:pluginId',
  'web/server.ts /api/v1/tasks/:id/board',
  'web/routes/engine-switch-v1.ts /tasks/:id/switch-engine',
  'web/routes/host-started-tasks-v1.ts /tasks/:id',
  'web/routes/task-move-v1.ts /tasks/:id/carry-plan',
  'web/routes/task-move-v1.ts /tasks/:id/move',
  'web/routes/task-move-v1.ts /tasks/:id/move-check',
  'web/routes/transfer-v1.ts /hosts/:host/profile',
  'web/routes/transfer-v1.ts /tasks/:id/transfer',
].sort()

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
  const registry = { get: (id: string) => (id === 'zebra-plugin' || id === 'calendar' ? { httpRoutes: [{ path: '/', handler: plugin }, { path: '/of/:owner', handler: plugin }] } : undefined) } as unknown as IntegrationRegistry
  const plugins = createPluginRouteDispatcher(registry)
  app.use('/api/plugins', plugins)
  app.use('/api/calendar', createCalendarAliasRouter(registry, false, plugins))
  app.use('/api', router)
  server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { server.closeAllConnections?.(); await new Promise<void>((r) => server.close(() => r())) })

const named = async (url: string) => (await fetch(base + url)).headers.get(ROUTE_HEADER)

describe('an answer names its route', () => {
  it('by the template, for every route of the server with a parameter, never by a value', async () => {
    expect(declared.length).toBeGreaterThan(400)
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

  it('the calendar\'s other address says its name once', async () => {
    expect(await named('/api/calendar/events/zebra')).toBe('/api/calendar/events/:event')
    expect(await named('/api/calendar/of/zebra/events/zebra')).toBe('/api/calendar/*/events/:event')
  })

  it('an address written in capitals says no value either', async () => {
    expect(await named('/api/Plugins/zebra-plugin/of/zebra/events/zebra')).toBe('/api/plugins/:pluginId/*/events/:event')
    expect(await named('/API/PLUGINS/zebra-plugin/events/zebra')).toBe('/api/plugins/:pluginId/events/:event')
    expect(await named('/api/Calendar/of/zebra/events/zebra')).toBe('/api/calendar/*/events/:event')
  })

  it('no other mount of the server holds a parameter with a router under it, however its path is written', () => {
    const mounts = [...new Set(files.flatMap(({ f, src }) => mountsWithValue(f, src)))].sort()
    // Each is the plugins' own, or middleware with no route under it (it names none).
    expect(mounts, 'a router mounted here would put the parameter\'s value in the header (work-memory-routes.ts routeForPage)').toEqual(KNOWN)
    const seen = mountsWithValue('web/server.ts', `
      import { BOARD_BODY_PATH, BRIDGE_SEND_PATH } from './elsewhere.js'
      const HERE = '/api/v1/tasks/:id'
      app.use(BOARD_BODY_PATH, x); app.use(HERE, x); app.use(\`\${HERE}/more\`, x); app.use(['/a', HERE], x); app.use(somePath, x)
      app.use('/api/v1/tasks', x); app.use(x); app.use(BRIDGE_SEND_PATH, x)`)
    expect(seen).toEqual(['web/server.ts /api/v1/tasks/:id/board', 'web/server.ts /api/v1/tasks/:id', 'web/server.ts /api/v1/tasks/:id/more', 'web/server.ts /api/v1/tasks/:id', 'web/server.ts somePath (not told)'])
  })
})
