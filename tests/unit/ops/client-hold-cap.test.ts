/**
 * One HTTP call to Walnut never asks its route to hold past what the HTTP client itself allows
 * (src/ops/executor.ts CLIENT_HOLD_MAX_MS).
 *
 * 2026-12-03: a session's `walnut tools call host_exec_read` with wait_ms 600000 sent an answer-by
 * 11 minutes out, so the route held the read; Bun's fetch cut the request at 360 140 ms on its own
 * clock and the call was counted hub_timeout with "timed out after 660000ms". Through a host's
 * gateway the same read answers "keeps running" after about 10 s, because the gateway's deadline
 * is short. The cap makes every direct call do the same before the client's limit.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { CLIENT_HOLD_MAX_MS, executeOp } from '../../../src/ops/executor.js'
import { listOps } from '../../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import { TIME_LIMIT_MAX_S } from '../../../src/core/cron/trigger-time-limit.js'

/**
 * The ops whose own deadline is longer than the cap. Each one's route reads the caller's answer-by
 * and answers "still running, read again" before it (src/core/hosts/host-exec.ts budgetLeft,
 * src/web/routes/subagents-v1.ts waitFor, src/core/routines/trigger-test-run.ts). A new long op
 * joins this list only once its route does the same; otherwise its direct calls are cut at the
 * cap's deadline with nothing to read back.
 */
const HOLDS_TO_ANSWER_BY = [
  'host_exec', 'host_exec_pinned', 'host_exec_read', 'host_http', 'host_mcp_call',
  'subagent_read', 'subagent_run', 'subagent_send', 'trigger_test',
].sort()

/**
 * Ops past the cap whose route does not wait for anything: it runs its work to its own bound, under
 * Bun's 360 s, and its deadline only covers a slow start. An MCP tool call is held to 300 s
 * (src/web/routes/mcp-servers.ts MAX_CALL_TIMEOUT_MS); a Bitwarden sync to bw's sync and export,
 * 120 s and 180 s (src/core/vault/sources/bitwarden/run.ts).
 */
const ENDS_ON_ITS_OWN = ['mcp_call', 'mcp_read', 'mcp_tools', 'password_sync_bitwarden'].sort()

/** Bun's fetch cuts a request at 360 s, Node's (undici) at 300 s without headers. */
const CLIENT_LIMITS_MS = { bun: 360_000, node: 300_000 }

afterEach(() => { vi.restoreAllMocks() })

describe('the client hold cap', () => {
  it('stays inside every client runtime\'s own request limit, with room for the answer to come back', () => {
    for (const limit of Object.values(CLIENT_LIMITS_MS)) expect(CLIENT_HOLD_MAX_MS).toBeLessThanOrEqual(limit - 10_000)
  })

  it('every op that may wait longer than the cap is one whose route answers at the caller\'s deadline', () => {
    const long = listOps({ includeDeprecated: true }).filter((op) => {
      const t = op.timeoutMs
      const ms = typeof t === 'function' ? t({ timeoutSeconds: TIME_LIMIT_MAX_S, testId: 'x' }) : t
      return (ms ?? 0) > CLIENT_HOLD_MAX_MS
    }).map((op) => op.name).sort()
    expect(long).toEqual([...HOLDS_TO_ANSWER_BY, ...ENDS_ON_ITS_OWN].sort())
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
