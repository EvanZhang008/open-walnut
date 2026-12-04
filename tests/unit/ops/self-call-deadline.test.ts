/**
 * The server's own call to its API waits at least what its caller still waits, and a read whose
 * first try timed out goes once more inside that time (src/ops/self-call-deadline.ts).
 *
 * 2026-12-04: self-calls gave up at the executor's 10 s while the relay that asked waited 20 s, so
 * a slow server answered hub_timeout with half its caller's time unused, reads included.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { executeOp } from '../../../src/ops/executor.js'
import { definePluginOp, removePluginOps } from '../../../src/ops/registry.js'
import { withAnswerBy } from '../../../src/lib/answer-by.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import {
  READ_RETRY_MIN_MS, READ_RETRY_RESERVE_MS, SELF_CALL_ANSWER_MARGIN_MS, readRetryMs, selfCallTimeoutMs,
} from '../../../src/ops/self-call-deadline.js'

describe('the self-call deadline', () => {
  const now = 1_700_000_000_000
  it('is the op\'s own with no caller deadline', () => {
    expect(selfCallTimeoutMs(10_000, false, undefined, now)).toBe(10_000)
    expect(readRetryMs(undefined, now)).toBeNull()
  })

  it('is raised to what a relayed caller still waits, less the way back; a read keeps its reserve', () => {
    expect(selfCallTimeoutMs(10_000, false, now + 20_000, now)).toBe(20_000 - SELF_CALL_ANSWER_MARGIN_MS)
    expect(selfCallTimeoutMs(10_000, true, now + 20_000, now)).toBe(20_000 - SELF_CALL_ANSWER_MARGIN_MS - READ_RETRY_RESERVE_MS)
    // Never below the op's own: a long op keeps its time.
    expect(selfCallTimeoutMs(660_000, true, now + 20_000, now)).toBe(660_000)
    expect(selfCallTimeoutMs(10_000, false, now + 5_000, now)).toBe(10_000)
  })

  it('leaves a read one more try only with time for it', () => {
    expect(readRetryMs(now + SELF_CALL_ANSWER_MARGIN_MS + READ_RETRY_MIN_MS, now)).toBe(READ_RETRY_MIN_MS)
    expect(readRetryMs(now + SELF_CALL_ANSWER_MARGIN_MS + READ_RETRY_MIN_MS - 1, now)).toBeNull()
  })
})

describe('an op run for a relayed caller', () => {
  const OWNER = 'self-call-deadline-test'
  let server: http.Server
  let base = ''
  let hits = 0
  /** How the server answers the nth request: after `ms`, or never. */
  let answer: (n: number) => number | 'never' = () => 0
  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      const at = answer(++hits)
      if (at === 'never') return
      setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') }, at)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    for (const readonly of [true, false]) {
      definePluginOp(OWNER, {
        name: readonly ? 'self_call_test_read' : 'self_call_test_write', title: 't', description: 't', input: { x: z.string().optional() },
        bind: { method: readonly ? 'GET' : 'POST', path: '/self-call-test' }, timeoutMs: 200,
        tags: { readonly, remote: 'allow' },
      })
    }
  })
  afterAll(() => { removePluginOps(OWNER); server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())) })
  beforeEach(() => { hits = 0 })

  const run = (name: string, callerWaitsMs: number) =>
    withAnswerBy(Date.now() + callerWaitsMs, () => executeOp(name, {}, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' }), { fresh: true })

  it('a write waits past its own 200 ms while its caller still waits', async () => {
    answer = () => 600
    const out = await run('self_call_test_write', 3_000)
    expect(out.ok).toBe(true)
    expect(hits).toBe(1)
  })

  it('a read whose first try timed out goes once more, and its answer is the call\'s, not lost', async () => {
    answer = (n) => (n === 1 ? 'never' : 0)
    const out = await run('self_call_test_read', SELF_CALL_ANSWER_MARGIN_MS + READ_RETRY_RESERVE_MS + 1_000)
    expect(out).toMatchObject({ ok: true })
    expect((out as { retry?: true }).retry).toBeUndefined()
    expect(hits).toBe(2)
  })

  it('a read with no time left for one more try, and any write, is lost after one try', async () => {
    answer = () => 'never'
    for (const name of ['self_call_test_read', 'self_call_test_write']) {
      hits = 0
      const out = await run(name, SELF_CALL_ANSWER_MARGIN_MS + 700)
      expect(out).toMatchObject({ ok: false, lost: true })
      expect((out as { timedOut?: unknown }).timedOut).toBeUndefined()
      expect(hits).toBe(1)
    }
  })

  it('with no caller deadline an op waits its own time, as before', async () => {
    answer = () => 600
    const out = await executeOp('self_call_test_write', {}, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect(out).toMatchObject({ ok: false, lost: true, message: expect.stringContaining('timed out after 200ms') })
  })
})
