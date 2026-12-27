/**
 * A route watch target is the route its server records the requests under
 * (src/core/usage-watch/route-target.ts).
 *
 * 2026-11-27: watches ended "No use" on routes in daily use: `route:GET /api/sessions/:id/history` read 0
 * uses while `GET /api/sessions/:sessionId/history` served 5,687 requests in four days, and
 * `route:GET /api/v1/org/avatars/:id.png` 0 while `.../:file` served 192. Real use counted them; the
 * verdict matched names letter for letter. Pinned:
 *   - a target is judged, reported and rung as the route the router serves its path with, whatever its
 *     parameters are named, with no router too (parameter names left out);
 *   - a literal part only a parameter route takes names no route; one a later route serves names it;
 *   - set refuses a target no route serves, naming the routes recorded lately, and keeps the name the
 *     server records;
 *   - a watch that ended short on such a target is judged again, quietly.
 * The same against the real app's router: tests/e2e/usage-watch-route-targets.test.ts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetUsageRecorderForTesting, answeredTemplates, flushUsage, recordHttp, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { getWatch, judgeWatch, newWatch, putWatch, rejudgeEnded, targetCovers, type Watch } from '../../../src/core/usage-watch/watches.js'
import { _resetRouteTargetsForTesting, routeShape, servedRouteName, setToolRoutes, toolRoutesOf, toolsCallingRoute } from '../../../src/core/usage-watch/route-target.js'
import { armedWatchesFor } from '../../../src/core/usage-watch/watches.js'
import { targetEvents } from '../../../src/core/usage-watch/report.js'
import { runUsageWatchAction } from '../../../src/core/usage-watch/actions.js'
import { rejudgeEndedWatches, routeDeps, stopRealUse } from '../../../src/core/usage-watch/runtime.js'

const T0 = Date.parse('2026-11-25T10:00:00Z')
const H = 3_600_000
let dir = ''

/** A router of these routes, in this order, as Express matches them (web/route-template-of.ts). */
const ROUTES = [
  'GET /api/sessions/:sessionId/history',
  'GET /api/sessions/:sessionId',
  'GET /api/v1/org/avatars/:file',
  'DELETE /api/v1/notes/*path',
  // A parameter route that hands `enriched` on to the route of its own (task-v1.ts).
  'GET /api/v1/tasks/:id',
  'GET /api/v1/tasks/enriched',
]
function routes(method: string, url: string): string[] {
  const p = url.split('?')[0]!
  return ROUTES.filter((r) => {
    const [m, t] = r.split(' ') as [string, string]
    return m === method && new RegExp(`^${t.split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s.startsWith('*') ? '.+' : s)).join('/')}$`).test(p)
  })
}
const router = (method: string, url: string): string | null => routes(method, url)[0] ?? null

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-target-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
  _resetRouteTargetsForTesting()
  answeredTemplates.resolveWith(router, routes)
})

afterEach(() => {
  answeredTemplates.resolveWith(null)
  _resetRouteTargetsForTesting()
  stopRealUse()
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Five hours recorded, minute by minute, the history route read `n` times in the second. */
function live(n = 30): void {
  for (let m = 0; m < 5 * 60; m++) {
    const at = T0 + m * 60_000
    if (m >= 60 && m < 60 + n) recordHttp({ method: 'GET', template: '/api/sessions/:sessionId/history', status: 200, ms: 40, waits: false, now: at })
    if (m === 70) recordHttp({ method: 'GET', template: '/api/v1/org/avatars/:file', status: 200, ms: 5, waits: false, now: at })
    flushUsage(at)
  }
}

const watchOf = (targets: string[], checks = {}) => newWatch({ taskId: 't1', targets, checks, who: 'this task', checkAt: T0 + 5 * H, createdAt: T0 })

describe('a route target is the route its server records', () => {
  it('reads the route the router serves its path with, whatever its parameters are named', () => {
    expect(servedRouteName('GET /api/sessions/:id/history')).toBe('GET /api/sessions/:sessionId/history')
    expect(servedRouteName('GET /api/v1/org/avatars/:id.png')).toBe('GET /api/v1/org/avatars/:file')
    expect(servedRouteName('DELETE /api/v1/notes/*rest')).toBe('DELETE /api/v1/notes/*path')
    expect(servedRouteName('GET /api/sessions/:sessionId/history')).toBe('GET /api/sessions/:sessionId/history')
    // A literal part a parameter route catches is no route of its own.
    expect(servedRouteName('GET /api/sessions/working-dirs')).toBeNull()
    expect(servedRouteName('GET /api/nothing/here')).toBeNull()
    expect(servedRouteName('POST /api/sessions/:id/history')).toBeNull()
    // A literal part a parameter route hands on is the later route's own.
    expect(servedRouteName('GET /api/v1/tasks/enriched')).toBe('GET /api/v1/tasks/enriched')
    expect(servedRouteName('GET /api/v1/tasks/:taskId')).toBe('GET /api/v1/tasks/:id')
    // A splat takes the rest of the path, as Express serves it.
    expect(servedRouteName('DELETE /api/v1/notes/attachment/*path')).toBe('DELETE /api/v1/notes/*path')
    // With no method: a route when any method serves its path, named by its path.
    expect(servedRouteName('/api/sessions/:id/history')).toBe('/api/sessions/:id/history')
    expect(servedRouteName('/api/nothing/here')).toBeNull()
  })

  it('set takes a route no router template names when real use records requests under that very name', async () => {
    // A plugin's routes go through one dispatcher, so real use records them by their own paths.
    for (let m = 0; m < 3; m++) {
      recordHttp({ method: 'GET', template: '/api/plugins/acme/signin/state', status: 200, ms: 4, waits: false, now: T0 + m * 60_000 })
      flushUsage(T0 + m * 60_000)
    }
    const ctx = { callerTask: 't1', taskInfo: async (id: string) => ({ id, title: id, complete: false }), now: T0 + 5 * H }
    expect(servedRouteName('GET /api/plugins/acme/signin/state')).toBeNull()
    const ok = await runUsageWatchAction({ action: 'set', targets: ['route:GET /api/plugins/acme/signin/state'] }, ctx) as { watch: { targets: string[] } }
    expect(ok.watch.targets).toEqual(['route:GET /api/plugins/acme/signin/state'])
    const any = await runUsageWatchAction({ action: 'set', targets: ['route:/api/plugins/acme/signin/state'] }, ctx) as { watch: { targets: string[] } }
    expect(any.watch.targets).toEqual(['route:/api/plugins/acme/signin/state'])
    expect(judgeWatch(watchOf(['route:GET /api/plugins/acme/signin/state'], { min_uses: 1 }), T0 + 5 * H).results[0]).toMatchObject({ uses: 3 })
    // Another method, or a path never recorded, is still no route.
    await expect(runUsageWatchAction({ action: 'set', targets: ['route:POST /api/plugins/acme/signin/state'] }, ctx)).rejects.toMatchObject({ code: 'bad_target' })
    const never = runUsageWatchAction({ action: 'set', targets: ['route:GET /api/plugins/acme/signin/other'] }, ctx)
    await expect(never).rejects.toMatchObject({ code: 'bad_target' })
    await expect(never).rejects.toThrow(/recorded lately: route:GET \/api\/plugins\/acme\/signin\/state.*A plugin route is taken once/)
    // A parameter is matched by its place, not its name.
    recordHttp({ method: 'GET', template: '/api/plugins/acme/items/:id', status: 200, ms: 4, waits: false, now: T0 })
    flushUsage(T0)
    const param = await runUsageWatchAction({ action: 'set', targets: ['route:GET /api/plugins/acme/items/:itemId'] }, ctx) as { watch: { targets: string[] } }
    expect(param.watch.targets).toEqual(['route:GET /api/plugins/acme/items/:itemId'])
    // Older than the last 7 days is no proof the route is still served.
    const later = { ...ctx, now: T0 + 8 * 24 * H }
    await expect(runUsageWatchAction({ action: 'set', targets: ['route:GET /api/plugins/acme/signin/state'] }, later)).rejects.toMatchObject({ code: 'bad_target' })
  })

  it('judges, reports and rings it under that name; with no router, parameter names are left out', () => {
    live()
    const v = judgeWatch(watchOf(['route:GET /api/sessions/:id/history']), T0 + 5 * H)
    expect(v.state).toBe('passed')
    expect(v.results[0]).toMatchObject({ target: 'route:GET /api/sessions/:id/history', uses: 30 })
    expect(targetCovers('route:GET /api/v1/org/avatars/:id.png', 'http', 'GET /api/v1/org/avatars/:file')).toBe(true)
    expect(targetCovers('route:GET /api/sessions/working-dirs', 'http', 'GET /api/sessions/:sessionId')).toBe(false)
    answeredTemplates.resolveWith(null)
    _resetRouteTargetsForTesting()
    expect(targetCovers('route:GET /api/sessions/:id/history', 'http', 'GET /api/sessions/:sessionId/history')).toBe(true)
    expect(targetCovers('route:GET /api/sessions/working-dirs', 'http', 'GET /api/sessions/:sessionId')).toBe(false)
    expect(routeShape('/api/sessions/:sessionId/history')).toBe(routeShape('/api/sessions/:id/history'))
  })

  it('set refuses a target no route serves, naming the routes recorded lately, and keeps the recorded name', async () => {
    live()
    const ctx = { callerTask: 't1', taskInfo: async (id: string) => ({ id, title: id, complete: false }), now: T0 + 5 * H }
    const bad = runUsageWatchAction({ action: 'set', targets: ['route:GET /api/sessions/:id/historyy'] }, ctx)
    await expect(bad).rejects.toMatchObject({ code: 'bad_target' })
    await expect(bad).rejects.toThrow(/no route this server serves.*recorded lately: route:GET \/api\/sessions\/:sessionId\/history/)
    const ok = await runUsageWatchAction({ action: 'set', targets: ['route:GET /api/sessions/:id/history', 'route:GET /api/v1/org/avatars/:id.png', 'op:task_get'] }, ctx) as { watch: { id: string; targets: string[] }; outcome: string }
    expect(ok.watch.targets).toEqual(['route:GET /api/sessions/:sessionId/history', 'route:GET /api/v1/org/avatars/:file', 'op:task_get'])
    expect(ok.outcome).toContain('route:GET /api/sessions/:id/history is recorded as route:GET /api/sessions/:sessionId/history')
    // A target with no method is kept as written when a method serves it, refused when none does.
    const any = await runUsageWatchAction({ action: 'set', targets: ['route:/api/sessions/:id/history'] }, ctx) as { watch: { targets: string[] } }
    expect(any.watch.targets).toEqual(['route:/api/sessions/:id/history'])
    await expect(runUsageWatchAction({ action: 'set', targets: ['route:/api/nothing/here'] }, ctx)).rejects.toMatchObject({ code: 'bad_target' })
    // No router to ask (a replica, a test): taken as written, judged with its parameter names left out.
    answeredTemplates.resolveWith(null)
    _resetRouteTargetsForTesting()
    const kept = await runUsageWatchAction({ action: 'set', targets: ['route:GET /api/x/:id'] }, ctx) as { watch: { targets: string[] } }
    expect(kept.watch.targets).toEqual(['route:GET /api/x/:id'])
  })
})

describe('a route a Walnut tool calls counts the tool\'s calls', () => {
  // 2026-11-28: 113 of 224 route targets judged read 0 uses, most of them routes sessions call only
  // through a tool (a tool's own request counts under its op, never its route).
  const toolCalls = (op: string, n: number, cls: 'ok' | 'error' = 'ok') => {
    for (let i = 0; i < n; i++) recordOpCall({ op, client: 'cli', cls, size: 100, overLimit: false, ms: 50, now: T0 + 2 * H + i * 60_000 })
    flushUsage(T0 + 3 * H)
  }

  it('a route a tool\'s op calls is used by every call of the tool, and says so; one no tool calls is as before', () => {
    setToolRoutes(() => [{ op: 'host_exec', route: 'POST /api/v1/hosts/:host/exec' }, { op: 'task_list', route: 'GET /api/v1/tasks' }])
    toolCalls('host_exec', 25)
    toolCalls('task_list', 3)
    // Named with other parameter names than the tool's bind: the same route.
    const r = judgeWatch(watchOf(['route:POST /api/v1/hosts/:h/exec', 'route:GET /api/v1/routines']), T0 + 5 * H)
    expect(r.results[0]).toMatchObject({ target: 'route:POST /api/v1/hosts/:h/exec', uses: 25, ok: true, notes: ['25 of its uses are calls of op:host_exec, which call this route'] })
    expect(r.results[1]).toMatchObject({ target: 'route:GET /api/v1/routines', uses: 0, notes: [] })
    // A tool's time is its own (a read that waits for output, the relay to a host), never the route's.
    for (let i = 0; i < 25; i++) recordOpCall({ op: 'host_exec', client: 'cli', cls: 'ok', size: 100, overLimit: false, ms: 12_000, now: T0 + 3 * H + i * 60_000 })
    flushUsage(T0 + 4 * H)
    const slow = judgeWatch(watchOf(['route:POST /api/v1/hosts/:host/exec']), T0 + 5 * H)
    expect(slow.results[0]).toMatchObject({ uses: 50, ok: true })
    expect(slow.results[0]!.p95Ms).toBeUndefined()
    // A tool's failures of its own are the route's too.
    toolCalls('host_exec', 25, 'error')
    const failed = judgeWatch(watchOf(['route:POST /api/v1/hosts/:host/exec']), T0 + 5 * H)
    expect(failed.results[0]!.ok).toBe(false)
    expect(failed.results[0]!.notes.join(' ')).toMatch(/failures/)
  })

  it('a tool\'s route is its op\'s bind; an op with a handler of its own names none', async () => {
    const { listOps } = await import('../../../src/ops/index.js')
    const ops = listOps()
    const routes = toolRoutesOf(ops)
    const names = new Set(routes.map((t) => t.op))
    for (const o of ops) {
      if (!o.bind) continue
      // A handler runs instead of the bind and may call other routes (approval_list by id).
      expect(names.has(o.name), o.name).toBe(!o.handler)
    }
    expect(names.has('approval_list')).toBe(false)
    expect(routes.find((t) => t.op === 'task_get')).toEqual({ op: 'task_get', route: 'GET /api/tasks/:id' })
    expect(routes.find((t) => t.op === 'usage_watch')).toEqual({ op: 'usage_watch', route: 'POST /api/v1/usage-watch' })
    // Served by the real router: tests/e2e/usage-watch-route-targets.test.ts.
  })

  it('a call that never reached the route is none of its uses; its p95 is judged on its timed requests alone', () => {
    setToolRoutes(() => [{ op: 'host_exec_read', route: 'GET /api/v1/hosts/:host/exec/:jobId' }])
    // 2026-11-29 review: 30 tool calls and one 6 s request failed the route on a p95 of that one request.
    toolCalls('host_exec_read', 30)
    recordHttp({ method: 'GET', template: '/api/v1/hosts/:host/exec/:jobId', status: 200, ms: 6_000, waits: false, now: T0 + 2 * H })
    flushUsage(T0 + 3 * H)
    const one = judgeWatch(watchOf(['route:GET /api/v1/hosts/:host/exec/:jobId']), T0 + 5 * H)
    expect(one.results[0]).toMatchObject({ uses: 31, ok: true, p95Ms: expect.any(Number) })
    // Calls of a host away, and arguments refused before any request: no request reached the route.
    for (let i = 0; i < 40; i++) recordOpCall({ op: 'host_exec_read', client: 'cli', cls: i % 2 ? 'unreachable' : 'bad_args', size: 100, overLimit: false, ms: 50, now: T0 + 3 * H + i * 60_000 })
    flushUsage(T0 + 4 * H + 60_000)
    expect(judgeWatch(watchOf(['route:GET /api/v1/hosts/:host/exec/:jobId']), T0 + 5 * H).results[0]).toMatchObject({ uses: 31 })
  })

  it('an op\'s alarm goes to a watch on the op first; a route watch hears only its failures, and its problems list them', () => {
    setToolRoutes(() => [{ op: 'host_exec', route: 'POST /api/v1/hosts/:host/exec' }])
    const onRoute = { ...watchOf(['route:POST /api/v1/hosts/:host/exec']), taskId: 'route-task', shipAt: T0 + 30 * 60_000 }
    putWatch(onRoute)
    const ERRORS = 'usage.op.errors{op=host_exec}'
    const CUT = 'usage.op.cut{op=host_exec}'
    // Only the route watch: it hears the tool's failures, never its sizes.
    expect(armedWatchesFor('op', 'host_exec', T0 + H, ERRORS).map((w) => w.taskId)).toEqual(['route-task'])
    expect(armedWatchesFor('op', 'host_exec', T0 + H, CUT)).toEqual([])
    expect(armedWatchesFor('op', 'host_exec', T0 + H)).toEqual([])
    // A watch on the op itself comes first, though the route's ship is newer.
    putWatch({ ...watchOf(['op:host_exec']), taskId: 'op-task', shipAt: T0 })
    for (const alarm of [ERRORS, CUT]) expect(armedWatchesFor('op', 'host_exec', T0 + H, alarm).map((w) => w.taskId)).toEqual(['op-task'])
    // The route's own requests still go to the route watch.
    expect(armedWatchesFor('http', 'POST /api/v1/hosts/:host/exec', T0 + H).map((w) => w.taskId)).toEqual(['route-task'])
    // Its recent problems hold the tool's failures, not its sizes.
    toolCalls('host_exec', 2, 'error')
    recordOpCall({ op: 'host_exec', client: 'mcp', cls: 'ok', size: 90_000, overLimit: true, ms: 50, now: T0 + 3 * H })
    flushUsage(T0 + 4 * H)
    expect(targetEvents('route:POST /api/v1/hosts/:host/exec').map((e) => e.problem)).toEqual(['error', 'error'])
  })
})

describe('a watch that ended short on a route target of no use', () => {
  const short = (targets: string[]): Watch => ({
    ...watchOf(targets), state: 'too_little_use', checkedAt: T0 + 5 * H + 60_000,
    result: targets.map((target) => ({ target, uses: 0, ok: true, notes: [] })),
  })

  it('is judged again by the route its server records, quietly', async () => {
    live()
    const again = rejudgeEnded(short(['route:GET /api/sessions/:id/history']))
    expect(again).toMatchObject({ state: 'passed', results: [expect.objectContaining({ uses: 30 })] })
    // Still short where it was: none is kept.
    expect(rejudgeEnded(short(['route:GET /api/nothing/here']))).toMatchObject({ state: 'too_little_use' })
    // A route no client called and no tool's op calls may be one a tool reaches through steps of its own.
    expect(rejudgeEnded(short(['route:GET /api/nothing/here']))?.summary).toContain('a Walnut tool that reaches this route through steps of its own counts under its op:<tool>')
    const told: string[] = []
    const saved = { ...routeDeps }
    Object.assign(routeDeps, { enabled: async () => true, deliver: async (to: string) => { told.push(to); return { ok: true } } })
    try {
      const w = short(['route:GET /api/sessions/:id/history'])
      putWatch(w)
      await rejudgeEndedWatches(T0 + 6 * H)
      expect(getWatch(w.id)).toMatchObject({ state: 'passed', result: [expect.objectContaining({ uses: 30 })] })
      expect(told).toEqual([])
    } finally {
      Object.assign(routeDeps, saved)
    }
  })

  // 2026-12-27: too little use tells nobody, so a failure found under it later is told, or nobody ever knows.
  it('that fails when judged again is told', async () => {
    live()
    const told: string[] = []
    const saved = { ...routeDeps }
    Object.assign(routeDeps, {
      enabled: async () => true, taskInfo: async (id: string) => ({ id, title: id, complete: false }),
      deliver: async (_to: string, text: string) => { told.push(text); return { ok: true, detail: 'told' } },
    })
    try {
      const w = { ...short(['route:GET /api/sessions/:id/history']), checks: { max_p95_ms: 1 } }
      putWatch(w)
      await rejudgeEndedWatches(T0 + 6 * H)
      expect(getWatch(w.id)?.state).toBe('failed')
      expect(told).toEqual([expect.stringContaining('Judged again (it had read Too little use): Failed: ')])
    } finally {
      Object.assign(routeDeps, saved)
    }
  })
})
