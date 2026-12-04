/**
 * One HTTP call to Walnut never asks its route to hold past what the HTTP client itself allows
 * (src/ops/executor.ts CLIENT_HOLD_MAX_MS).
 *
 * 2026-12-03: a session's `walnut tools call host_exec_read` with wait_ms 600000 sent an answer-by
 * 11 minutes out, so the route held the read; Bun's fetch cut the request at 360 140 ms on its own
 * clock and the call was counted hub_timeout with "timed out after 660000ms". Through a host's
 * gateway the same read answers "keeps running" after about 10 s, because the gateway's deadline
 * is short. The cap makes every direct call do the same before the client's limit.
 *
 * The same for a call through a host's gateway, against its caller's own wait (the MCP server's 60 s):
 * an op that may run past it ends its holds at its caller's deadline (WalnutOp.holdsToAnswerBy),
 * takes a wait_ms the executor cuts (ops/hold-clamp.ts), or is work listed in WORK_BOUND.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { CLIENT_HOLD_MAX_MS, executeOp } from '../../../src/ops/executor.js'
import { getOp, listOps } from '../../../src/ops/index.js'
import type { WalnutOp } from '../../../src/ops/registry.js'
import { cliWaitMs, mcpWaitMs } from '../../../src/providers/gateway-request.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import { TIME_LIMIT_MAX_S } from '../../../src/core/cron/trigger-time-limit.js'

/** An op's longest own deadline (trigger_test's grows with the check's own limit). */
function longestMs(op: WalnutOp): number {
  const t = op.timeoutMs
  return (typeof t === 'function' ? t({ timeoutSeconds: TIME_LIMIT_MAX_S, testId: 'x' }) : t) ?? 0
}

/**
 * Ops past the shortest client wait whose answer does not wait for anything: each runs its work to
 * its own bound, and an answer that comes after its caller stopped waiting is read back with
 * op_result (providers/lost-call-follow.ts). `cap`: past the cap too, so under Bun's 360 s.
 */
const WORK_BOUND: Record<string, { why: string; cap?: true }> = {
  // An MCP tool call is held to 300 s (src/web/routes/mcp-servers.ts MAX_CALL_TIMEOUT_MS).
  mcp_call: { why: 'the MCP server call itself, held to 300 s', cap: true },
  mcp_read: { why: 'the MCP server read itself, held to 300 s', cap: true },
  mcp_tools: { why: 'the MCP server list itself, held to 300 s', cap: true },
  // bw's sync and export, 120 s and 180 s (src/core/vault/sources/bitwarden/run.ts).
  password_sync_bitwarden: { why: 'a Bitwarden sync and export', cap: true },
  // The user's rule (2026-11-06, task-v1.ts AGENT_START_ANSWER_MS): an agent's start answers once its session is up.
  // Known residual: that hold is 110 s against the MCP server's 60 s wait, so a slow start through a
  // host's gateway ends hub_timeout and its client reads the answer with op_result (lost-call-follow.ts).
  task_create: { why: 'a start answers once its session is up or failed, never left to come up unseen' },
  task_start: { why: 'a start answers once its session is up or failed, never left to come up unseen' },
  session_start: { why: 'task_start under its retired name' },
  task_update_bulk: { why: 'up to 50 writes in one call' },
  task_complete_bulk: { why: 'up to 50 writes in one call' },
  team_stop: { why: 'stops every session of a team, one after another' },
}

/** Bun's fetch cuts a request at 360 s, Node's (undici) at 300 s without headers. */
const CLIENT_LIMITS_MS = { bun: 360_000, node: 300_000 }

afterEach(() => { vi.restoreAllMocks() })

const ROOT = path.resolve(__dirname, '../../..')
const READS_THE_DEADLINE = /withCallerAnswerBy|parseAnswerBy|budgetLeft|ambientAnswerBy/
const normalize = (p: string) => p.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, ':x')

/**
 * The route files that register `path` (its params named any way), by the route strings they hold;
 * with none, the files that register it under a router mounted at its first segment (cron.ts's
 * '/check-test' under '/routines'), when what is left still names a segment of its own.
 */
function routeFilesOf(opPath: string): string[] {
  const dir = path.join(ROOT, 'src/web/routes')
  const holding = (want: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).filter((f) =>
    [...fs.readFileSync(path.join(dir, f), 'utf-8').matchAll(/\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].some((m) => normalize(m[1]) === want))
  const exact = holding(normalize(opPath))
  const mounted = normalize(opPath.replace(/^\/[^/]+/, ''))
  return exact.length || !/\/[^:/]/.test(mounted) ? exact : holding(mounted)
}

/** The shortest a session's call waits for its answer through its host's gateway (the MCP server's). */
const SHORTEST_CLIENT_WAIT_MS = Math.min(mcpWaitMs({}), cliWaitMs({}))

describe('the client hold cap', () => {
  it('stays inside every client runtime\'s own request limit, with room for the answer to come back', () => {
    for (const limit of Object.values(CLIENT_LIMITS_MS)) expect(CLIENT_HOLD_MAX_MS).toBeLessThanOrEqual(limit - 10_000)
  })

  it('every op that may wait longer than the cap is one whose route answers at the caller\'s deadline', () => {
    const long = listOps({ includeDeprecated: true }).filter((op) => longestMs(op) > CLIENT_HOLD_MAX_MS)
    const loose = long.filter((op) => !op.holdsToAnswerBy && !WORK_BOUND[op.name]?.cap).map((op) => op.name)
    expect(loose).toEqual([])
    expect(long.map((op) => op.name)).toEqual(expect.arrayContaining(['host_exec_read', 'subagent_run', 'trigger_test']))
  })

  /**
   * 2026-12-04: a hold asked for past its caller's wait (task_move's wait_ms up to 180 s against the
   * MCP server's 60 s) ended hub_timeout by construction. Each op that may wait past the shortest
   * client wait either ends its holds at the caller's deadline (holdsToAnswerBy), takes a wait_ms the
   * executor cuts to what its caller waits (ops/hold-clamp.ts), or is work listed above.
   */
  it('every op that may run past the shortest client wait answers inside it, or is work that is read back', () => {
    expect(SHORTEST_CLIENT_WAIT_MS).toBe(60_000)
    const loose = listOps({ includeDeprecated: true })
      .filter((op) => longestMs(op) > SHORTEST_CLIENT_WAIT_MS && !op.holdsToAnswerBy && !op.input.wait_ms && !WORK_BOUND[op.name])
      .map((op) => `${op.name} (${longestMs(op)} ms)`)
    expect(loose).toEqual([])
    // Listed work still is: a name gone from the registry or now short is taken off the list.
    const stale = Object.keys(WORK_BOUND).filter((name) => { const op = getOp(name); return !op || longestMs(op) <= SHORTEST_CLIENT_WAIT_MS })
    expect(stale).toEqual([])
  })

  it('every op marked holdsToAnswerBy reaches a route that reads its caller\'s deadline', () => {
    const marked = listOps({ includeDeprecated: true }).filter((op) => op.holdsToAnswerBy)
    expect(marked.length).toBeGreaterThan(10)
    const unread: string[] = []
    for (const op of marked) {
      const paths = [op.bind?.path, ...(op.routes ?? []).map((r) => r.path)].filter((p): p is string => !!p)
      const files = paths.flatMap(routeFilesOf)
      if (!files.length || !files.every((f) => READS_THE_DEADLINE.test(fs.readFileSync(path.join(ROOT, 'src/web/routes', f), 'utf-8')))) {
        unread.push(`${op.name} (${paths.join(', ')}: ${files.join(', ') || 'no route found'})`)
      }
    }
    expect(unread).toEqual([])
  })
})

describe('what the executor sends and says', () => {
  let server: http.Server
  let base = ''
  const seen: Array<string | undefined> = []
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push(req.headers['x-walnut-answer-by'] as string | undefined)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ result: { parsed: { fire: false }, wouldFire: false, durationMs: 1 }, timeLimit: { seconds: 280, line: 'ran 0 s of its 280 s limit' } }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('a call whose own deadline is past the cap asks its route to answer by the cap', async () => {
    seen.length = 0
    const before = Date.now()
    const out = await executeOp('trigger_test', { run: 'bash x.sh', timeoutSeconds: 280 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect(out.ok).toBe(true)
    expect(seen).toHaveLength(1)
    const by = Number(seen[0])
    expect(by).toBeGreaterThanOrEqual(before + CLIENT_HOLD_MAX_MS)
    expect(by).toBeLessThanOrEqual(Date.now() + CLIENT_HOLD_MAX_MS)
  })

  it('a cut by the HTTP client\'s own limit says how long the call really ran, still as hub_timeout', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'))
    const out = await executeOp('trigger_test', { run: 'bash x.sh', timeoutSeconds: 280 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect(out.ok).toBe(false)
    const message = (out as { message: string }).message
    expect(message).toMatch(/^Walnut request timed out after \d+ms, cut by the HTTP client's own limit before its \d+ms deadline/)
    expect(message).not.toMatch(/after 5\d{5}ms/)
  })

  it('Node\'s own cut (undici\'s headers timeout, a "fetch failed") reads the same way', async () => {
    const cut = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(cut)
    const out = await executeOp('trigger_test', { run: 'bash x.sh', timeoutSeconds: 280 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect((out as { message: string }).message).toMatch(/^Walnut request timed out after \d+ms, cut by the HTTP client's own limit/)
  })
})
