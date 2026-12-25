/**
 * Every request as labelled work of the memory meter (core/observability/work-memory.ts), named by
 * its route's template: what it grew shows on the `memory burst` line. Mounted first on the app
 * (web/server.ts), so no route, parser or router can answer outside it.
 *
 * Its own (synchronous) stretches: the chain up to the first await, the route's part after the body
 * was read (runRequest, called by the request logger past the parsers), and the answer's JSON.
 */
import type { NextFunction, Request, Response } from 'express'
import { ROUTE_HEADER } from '../../lib/route-header.js'
import { openWork, type Work } from '../../core/observability/work-memory.js'
import { isLongPoll, registeredTemplate } from '../../core/usage-watch/normalize.js'
import { streamKindOfType } from './stream-answer.js'

const works = new WeakMap<Request, Work>()

/** A path with its ids folded (`/api/sessions/:id/history`), so one route reads as one row. */
export function routeShape(path: string): string {
  return path.split('/').map((seg) => (/\d/.test(seg) && seg.length >= 8) || seg.length > 40 ? ':id' : seg).join('/')
}

/** `GET /api/tasks/:id` once Express matched it; before that, or with no route, the path with its ids folded. */
function labelOf(req: Request): string {
  const template = req.route ? templateOf(req.baseUrl, req.route.path) : 'unmatched'
  if (template !== 'unmatched') return `${req.method} ${template}`
  const path = (req.originalUrl ?? '').split('?')[0] ?? ''
  // The pages and their files: one row, never one per built file name.
  return /^\/(?:api|bridge|git|host-api)(?:\/|$)/.test(path) ? `${req.method} ${routeShape(path)}` : `${req.method} (page files)`
}

/** registeredTemplate, remembered: a request asks once or twice, and the same few hundred routes are asked for. */
const templates = new Map<string, string>()
function templateOf(baseUrl: string, routePath: unknown): string {
  if (typeof routePath !== 'string') return 'unmatched'
  const key = `${baseUrl} ${routePath}`
  let t = templates.get(key)
  if (t === undefined) {
    if (templates.size >= 1_000) templates.clear()
    templates.set(key, (t = registeredTemplate(baseUrl, routePath)))
  }
  return t
}

/**
 * The template an answer is named by for the page (ROUTE_HEADER), or undefined with no route. Express
 * keeps a mount's own path as the URL had it, so what follows `/api/plugins/` there is the plugin's
 * name, and past it a plugin's mount may hold a parameter's value: neither is said. The calendar's
 * other address (routes/calendar-alias.ts) reaches its plugin under its own name twice, said once. The
 * other mounts that hold a parameter have no route under them (guard: tests/web/route-header.test.ts).
 */
export function routeForPage(req: Pick<Request, 'baseUrl' | 'route'>): string | undefined {
  const path: unknown = req.route?.path
  if (typeof path !== 'string') return undefined
  // Express matches a mount whatever the case of its letters, and keeps them as the URL had them.
  const plugin = /^\/api\/(?:plugins\/[^/]+|(calendar)\/calendar)(\/.+)?$/i.exec(req.baseUrl)
  const template = templateOf(plugin ? `/api/${plugin[1] ? 'calendar' : 'plugins/:pluginId'}${plugin[2] ? '/*' : ''}` : req.baseUrl, path)
  return template === 'unmatched' ? undefined : template
}

export function meterRequests(req: Request, res: Response, next: NextFunction): void {
  const work = openWork(() => labelOf(req))
  works.set(req, work)
  res.once('close', () => work.end())
  const target = res as unknown as Record<string, (...a: unknown[]) => unknown>
  // The answer's JSON is written in here. A route that sends text of its own wrote it before `send`.
  const json = target.json!
  target.json = function (this: unknown, ...a: unknown[]) { return work.run(() => json.apply(this, a)) }
  // Every answer written whole passes here, `json` too. A name a plugin's own answer carried is not the server's.
  const send = target.send!
  target.send = function (this: unknown, ...a: unknown[]) {
    if (!res.headersSent) {
      const route = routeForPage(req)
      if (route) res.setHeader(ROUTE_HEADER, route)
      else res.removeHeader(ROUTE_HEADER)
    }
    return send.apply(this, a)
  }
  // A feed stays open for hours with nothing to do: only what it writes in its own stretches is its.
  for (const name of ['flushHeaders', 'write']) {
    const write = target[name]!
    target[name] = function (this: unknown, ...a: unknown[]) {
      const out = write.apply(this, a)
      if (streamKindOfType(res.getHeader('content-type')) === 'feed') work.rest()
      return out
    }
  }
  work.run(next)
}

/** The rest of the request, from a middleware past the body parsers. */
export function runRequest(req: Request, next: NextFunction): void {
  const work = works.get(req)
  if (!work) { next(); return }
  if (isLongPoll(req.originalUrl, req.body)) work.rest()
  work.run(() => next())
}
