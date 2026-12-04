/**
 * The server's own call to its API waits at least what its caller still waits (src/ops/self-call-deadline.ts).
 *
 * 2026-12-04: self-calls gave up at the executor's 10 s while the relay that asked waited 20 s, so
 * a slow server answered hub_timeout with half its caller's time unused, reads included. A read is
 * never tried again in the server: its client sends a lost read again (providers/lost-call-follow.ts).
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { executeOp } from '../../../src/ops/executor.js'
import { definePluginOp, removePluginOps } from '../../../src/ops/registry.js'
import { CLIENT_HOLD_MAX_MS, withAnswerBy } from '../../../src/lib/answer-by.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import { SELF_CALL_ANSWER_MARGIN_MS, SELF_CALL_LATE_MS, selfCallTimeoutMs } from '../../../src/ops/self-call-deadline.js'

describe('the self-call deadline', () => {
  const now = 1_700_000_000_000
  it('is the op\'s own with no caller deadline, or one that is not a number', () => {
    expect(selfCallTimeoutMs(10_000, undefined, now)).toBe(10_000)
    expect(selfCallTimeoutMs(10_000, Number.NaN, now)).toBe(10_000)
  })

  it('is raised to what a relayed caller still waits, less the way back, reads and writes alike', () => {
    expect(selfCallTimeoutMs(10_000, now + 20_000, now)).toBe(20_000 - SELF_CALL_ANSWER_MARGIN_MS)
    // Never below the op's own while the caller still waits: a long op keeps its time.
    expect(selfCallTimeoutMs(660_000, now + 20_000, now)).toBe(660_000)
    expect(selfCallTimeoutMs(10_000, now + 5_000, now)).toBe(10_000)
    // Never past what the HTTP client itself holds.
    expect(selfCallTimeoutMs(10_000, now + 14 * 60_000, now)).toBe(CLIENT_HOLD_MAX_MS)
  })

  it('is short once the caller\'s deadline has passed: a later self-call of a handler runs on for nobody', () => {
    expect(selfCallTimeoutMs(10_000, now + SELF_CALL_ANSWER_MARGIN_MS, now)).toBe(SELF_CALL_LATE_MS)
    expect(selfCallTimeoutMs(660_000, now - 5_000, now)).toBe(SELF_CALL_LATE_MS)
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

  it('a read and a write wait past their own 200 ms while their caller still waits', async () => {
    answer = () => 600
    for (const name of ['self_call_test_read', 'self_call_test_write']) {
      hits = 0
      expect((await run(name, 3_000)).ok, name).toBe(true)
      expect(hits).toBe(1)
    }
  })

  it('a read that gets no answer in its caller\'s time is lost after one try, never tried again in here', async () => {
    answer = () => 'never'
    const out = await run('self_call_test_read', SELF_CALL_ANSWER_MARGIN_MS + 700)
    expect(out).toMatchObject({ ok: false, lost: true })
    expect(Object.keys(out)).not.toContain('timedOut')
    expect(hits).toBe(1)
  })

  it('with no caller deadline an op waits its own time, as before', async () => {
    answer = () => 600
    const out = await executeOp('self_call_test_write', {}, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect(out).toMatchObject({ ok: false, lost: true, message: expect.stringContaining('timed out after 200ms') })
  })
})
