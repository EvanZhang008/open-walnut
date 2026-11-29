/**
 * A route watch target, read as the route its server records the requests under.
 *
 * Real use names a request by the template its router matched (`GET /api/sessions/:sessionId/history`,
 * request-record.ts). A watch kept its route target as its setter wrote it, and its verdict matched
 * names letter for letter: 2026-11-27, `route:GET /api/sessions/:id/history` ended "No use" with 0
 * uses while that route served 5,687 requests in four days, and `route:GET /api/v1/org/avatars/:id.png`
 * with 0 while `.../:file` served 192. Now:
 *   - a route target is the route this server's own router serves its path with (web/route-template-of.ts,
 *     handed to answeredTemplates at the server's start), when that route has the target's literal parts
 *     where the target has them: a parameter's name, or its shape within one part, never decides; a
 *     literal part only a parameter route takes (`/api/sessions/working-dirs` under
 *     `/api/sessions/:sessionId`) names no route, one a later route of its own serves after the
 *     parameter route hands it on (`GET /api/v1/tasks/enriched`) names that route, while a splat takes the rest of the path as Express
 *     does (`DELETE /api/v1/notes/attachment/*path` is served, and recorded, as `DELETE /api/v1/notes/*path`);
 *   - a target with no method is a route if any method of its path is served;
 *   - with no router to ask (a replica's test, a bare test), parameter names are left out;
 *   - set refuses a target no route serves, and keeps the name the server records (actions.ts);
 *   - a route a Walnut tool calls (its op's bind) counts that tool's calls too: a tool's own request is
 *     counted under its op, never its route (web/middleware/request-logger.ts), so a route only tools
 *     reach read "No use" (2026-11-28: 113 of 224 route targets judged read 0 uses, most of them routes
 *     like `POST /api/v1/hosts/:host/exec` that sessions call only through host_exec).
 */
import { answeredTemplates } from './record.js'
import { registerMemoryHolder } from '../observability/memory-ledger.js'

const PARAM_RE = /:[A-Za-z_$][\w$]*/g
const SPLAT_RE = /\*[A-Za-z_$][\w$]*|\*/g
const MAX_CACHED = 500
/** A target no route served is asked again after this long: a plugin's routes may mount later. */
const NONE_KEPT_MS = 10 * 60_000

/** A template with its parameters' names left out: `/api/sessions/:` for both `:id` and `:sessionId`. */
export function routeShape(template: string): string {
  return template.replace(PARAM_RE, ':').replace(SPLAT_RE, '*')
}

/**
 * A path a template stands for, each parameter a sample value: what the router is asked about. The
 * value is shaped like an id (normalize.ts looksLikeId), so a router mounted under a parameter names it
 * `:id` as the recorder does, never by the sample.
 */
const SAMPLE = 'x0000000a1b2'
export function samplePathOf(template: string): string {
  return template.replace(PARAM_RE, () => SAMPLE).replace(SPLAT_RE, () => `${SAMPLE}/${SAMPLE}`)
}

export const ROUTE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

function methodAndPath(want: string): { method: string; path: string } | null {
  const m = /^(GET|POST|PUT|PATCH|DELETE) (\/\S*)$/.exec(want)
  return m ? { method: m[1]!, path: m[2]! } : null
}

/** Whether a served template is the route a wanted one names: the same literal parts where it has them. */
function sameRoute(wanted: string, served: string): boolean {
  const a = wanted.replace(/\/+$/, '').split('/')
  const b = served.replace(/\/+$/, '').split('/')
  for (let i = 0; i < a.length; i++) {
    const w = a[i]!
    const s = b[i]
    if (s === undefined) return false
    // A splat takes the rest of the path.
    if (s.startsWith('*')) return true
    const wParam = /[:*]/.test(w)
    const sParam = /[:*]/.test(s)
    if (wParam !== sParam) return false
    if (!wParam && w !== s) return false
  }
  return a.length === b.length
}

const cache = new Map<string, { name: string | null; at: number }>()
/** The tools that call each route target asked about (toolsCallingRoute), asked again after NONE_KEPT_MS: a plugin's tools may load later. */
const toolsCache = new Map<string, { tools: ReadonlySet<string>; at: number }>()
// At most MAX_CACHED targets in each, a target two route names of about 80 characters, or a few tool
// names (memory-ledger.test.ts: every module cache is on the ledger).
registerMemoryHolder({
  name: 'usage-watch.route-targets', budgetBytes: MAX_CACHED * 4 * 200 * 2,
  read: () => {
    let chars = 0
    for (const [k, v] of cache) chars += k.length + (v.name?.length ?? 0)
    for (const [k, v] of toolsCache) { chars += k.length; for (const t of v.tools) chars += t.length }
    return { entries: cache.size + toolsCache.size, chars }
  },
})

/** Each Walnut tool that calls one route of this server (its op's bind): `{op, route}`. */
export type ToolRoute = { op: string; route: string }

/**
 * The route each op calls by its bind, under /api/v1 unless it names /api/ itself (as the executor
 * builds it). An op with a handler of its own runs that instead and may call other routes
 * (approval_list by id, trigger_list for a task), so it names none (2026-11-29 review).
 */
export function toolRoutesOf(ops: ReadonlyArray<{ name: string; bind?: { method: string; path: string }; handler?: unknown }>): ToolRoute[] {
  return ops.flatMap((o) => (o.bind && !o.handler ? [{ op: o.name, route: `${o.bind.method} ${o.bind.path.startsWith('/api/') ? '' : '/api/v1'}${o.bind.path}` }] : []))
}
let toolRoutes: () => readonly ToolRoute[] = () => []

/** The tools' routes, handed in at the server's start (server.ts); none in a bare test. */
export function setToolRoutes(read: () => readonly ToolRoute[]): void {
  toolRoutes = read
  toolsCache.clear()
}

/**
 * The tools whose calls go to the route a target (after `route:`) names: one route by its served name
 * (or its shape with no router to ask), a target with no method any method of its path.
 */
export function toolsCallingRoute(want: string): ReadonlySet<string> {
  const kept = toolsCache.get(want)
  if (kept && Date.now() - kept.at < NONE_KEPT_MS) return kept.tools
  const nameOf = (route: string) => servedRouteName(route) ?? route
  const out = new Set<string>()
  try {
    const target = want.includes(' ') ? routeShape(nameOf(want)) : null
    for (const t of toolRoutes()) {
      const theirs = routeShape(nameOf(t.route))
      if (target ? theirs === target : theirs.endsWith(` ${routeShape(want)}`)) out.add(t.op)
    }
  } catch { /* no tools named: the route's own requests only */ }
  if (toolsCache.size >= MAX_CACHED) toolsCache.clear()
  toolsCache.set(want, { tools: out, at: Date.now() })
  return out
}

/**
 * The name real use records a route target's requests under (`GET /api/sessions/:sessionId/history`
 * for `GET /api/sessions/:id/history`), null when no route of this server serves it, undefined when
 * there is no router to ask or the target names no method.
 */
export function servedRouteName(want: string): string | null | undefined {
  // A target with no method: a route when any method of its path is served (the path is its name).
  if (want.startsWith('/')) {
    const served = ROUTE_METHODS.map((m) => servedRouteName(`${m} ${want}`))
    if (served.every((x) => x === undefined)) return undefined
    return served.some((x) => typeof x === 'string') ? want : null
  }
  const t = methodAndPath(want)
  if (!t) return undefined
  const kept = cache.get(want)
  if (kept && (kept.name !== null || Date.now() - kept.at < NONE_KEPT_MS)) return kept.name
  const served = answeredTemplates.routed(t.method, samplePathOf(t.path))
  if (served === undefined) return undefined
  // The first route the path reaches that is the one named: a parameter route may hand a literal
  // part on to a later route of its own (`next()`), which is the one real use records then.
  const name = served.find((s) => s.startsWith(`${t.method} `) && sameRoute(t.path, s.slice(t.method.length + 1))) ?? null
  if (cache.size >= MAX_CACHED) cache.clear()
  cache.set(want, { name, at: Date.now() })
  return name
}

/** Whether a recorded route name (`GET /api/x/:id`) is the route a target's text (after `route:`) names. */
export function routeTargetCovers(want: string, name: string): boolean {
  if (name === want) return true
  // A target with no method covers the path under every method.
  if (!want.includes(' ')) return routeShape(name).endsWith(` ${routeShape(want)}`)
  const served = servedRouteName(want)
  if (served) return name === served || routeShape(name) === routeShape(served)
  return routeShape(name) === routeShape(want)
}

export function _resetRouteTargetsForTesting(): void {
  cache.clear()
  toolsCache.clear()
  toolRoutes = () => []
}
