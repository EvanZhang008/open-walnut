/**
 * A wait_ms past what the caller still waits is cut to it, and the answer says so (src/ops/hold-clamp.ts).
 *
 * 2026-12-04: task_move takes wait_ms up to 180 s, and a session's call through its host's gateway
 * waits 60 s: such a hold ended hub_timeout by construction instead of answering "moving".
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeOp } from '../../../src/ops/executor.js'
import { getOp } from '../../../src/ops/index.js'
import { HOLD_ANSWER_MARGIN_MS, clampHold, holdCutNote } from '../../../src/ops/hold-clamp.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'

const now = 1_700_000_000_000

describe('clampHold', () => {
  const move = getOp('task_move')!
  it('cuts a wait past the caller\'s wait to it, less the way back', () => {
    const out = clampHold(move, { id: 't1', host: 'h', wait_ms: 180_000 }, now + 60_000, now)
    expect(out.args.wait_ms).toBe(60_000 - HOLD_ANSWER_MARGIN_MS)
    expect(out.cut).toEqual({ askedMs: 180_000, waitMs: 60_000 - HOLD_ANSWER_MARGIN_MS })
  })

  it('leaves a wait inside it, and any call whose caller\'s wait is not known or not a number', () => {
    expect(clampHold(move, { id: 't1', wait_ms: 25_000 }, now + 60_000, now).cut).toBeUndefined()
    expect(clampHold(move, { id: 't1' }, now + 60_000, now).cut).toBeUndefined()
    expect(clampHold(move, { id: 't1', wait_ms: 180_000 }, undefined, now).cut).toBeUndefined()
    expect(clampHold(move, { id: 't1', wait_ms: 180_000 }, Number.NaN, now).cut).toBeUndefined()
    expect(clampHold(move, { id: 't1', wait_ms: 180_000 }, Number.POSITIVE_INFINITY, now).cut).toBeUndefined()
  })

  it('cuts a call that names no wait_ms from the op\'s default one', () => {
    // task_move waits 25 s by default (ops/wait-args.ts): a caller with 20 s left gets 15.
    const out = clampHold(move, { id: 't1', host: 'h' }, now + 20_000, now)
    expect(out.args.wait_ms).toBe(20_000 - HOLD_ANSWER_MARGIN_MS)
    expect(out.cut).toEqual({ askedMs: 25_000, waitMs: 20_000 - HOLD_ANSWER_MARGIN_MS })
  })

  it('a caller with no time left gets a wait of 0, never below', () => {
    expect(clampHold(move, { id: 't1', wait_ms: 180_000 }, now + 1_000, now).args.wait_ms).toBe(0)
    expect(clampHold(move, { id: 't1', wait_ms: 180_000 }, now - 5_000, now).args.wait_ms).toBe(0)
  })

  it('leaves an op whose route ends its holds at the caller\'s deadline as asked', () => {
    const read = getOp('host_exec_read')!
    expect(read.holdsToAnswerBy).toBe(true)
    expect(clampHold(read, { host: 'h', job_id: 'hx-1', wait_ms: 600_000 }, now + 60_000, now).cut).toBeUndefined()
  })

  it('tells a read to call again, and a write that it goes on', () => {
    expect(holdCutNote({ tags: { readonly: true, remote: 'allow' } }, { askedMs: 180_000, waitMs: 55_000 }, 55_210)).toMatch(/waited 55s of the 180s .*call it again/i)
    // A write says how its caller follows it, in its own words (WalnutOp.waitCutNext).
    expect(holdCutNote(move, { askedMs: 180_000, waitMs: 55_000 }, 55_210)).toContain(move.waitCutNext!)
  })

  it('says how long the call really took, and nothing when it answered before its wait ran out', () => {
    expect(holdCutNote(move, { askedMs: 180_000, waitMs: 83_000 }, 31_000)).toBeUndefined()
    expect(holdCutNote(move, { askedMs: 180_000, waitMs: 0 }, 12_000)).toMatch(/waited 12s of the 180s/)
  })
})

describe('an op run for a caller whose wait is known', () => {
  let server: http.Server
  let base = ''
  const bodies: Array<Record<string, unknown>> = []
  /** Whether the route holds the call for the wait it was given, as a move that still copies does. */
  let holds = true
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        const body = raw ? JSON.parse(raw) as Record<string, unknown> : {}
        bodies.push(body)
        const answer = () => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ state: holds ? 'moving' : 'done', taskId: 't1', host: 'h' }))
        }
        if (holds && Number(body.wait_ms) < 10_000) setTimeout(answer, Number(body.wait_ms)); else answer()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('sends the cut wait and says so in its answer', async () => {
    bodies.length = 0
    const out = await executeOp('task_move', { id: 't1', host: 'h', wait_ms: 180_000 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human', callerWaitsUntil: Date.now() + HOLD_ANSWER_MARGIN_MS + 1_000 })
    expect(out.ok).toBe(true)
    expect(Number(bodies[0]?.wait_ms)).toBeLessThanOrEqual(1_000)
    expect(String((out as { result: { walnut_note?: unknown } }).result.walnut_note)).toMatch(/of the 180s wait_ms asked/)
  })

  it('a call that answers before its cut wait ran out says nothing of a wait', async () => {
    bodies.length = 0
    holds = false
    try {
      const out = await executeOp('task_move', { id: 't1', host: 'h', wait_ms: 180_000 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human', callerWaitsUntil: Date.now() + 60_000 })
      expect(out.ok).toBe(true)
      expect(Number(bodies[0]?.wait_ms)).toBeLessThanOrEqual(60_000 - HOLD_ANSWER_MARGIN_MS)
      expect(JSON.stringify(out)).not.toMatch(/wait_ms asked|It goes on by itself/)
    } finally { holds = true }
  })

  it('a copy under the same call id gets the first run\'s answer, its note too, and nothing runs twice', async () => {
    bodies.length = 0
    const opts = { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' as const, callId: 'oc-holdclamp-copy-0001' }
    const args = { id: 't1', host: 'h', wait_ms: 180_000 }
    const first = await executeOp('task_move', { ...args }, { ...opts, callerWaitsUntil: Date.now() + HOLD_ANSWER_MARGIN_MS + 1_000 })
    // The copy comes on a later relay attempt, with less of the caller's wait left: matched all the same.
    const copy = await executeOp('task_move', { ...args }, { ...opts, callerWaitsUntil: Date.now() + HOLD_ANSWER_MARGIN_MS + 500 })
    expect(bodies).toHaveLength(1)
    expect(copy).toEqual(first)
    expect(String((copy as { result: { walnut_note?: unknown } }).result.walnut_note)).toMatch(/of the 180s wait_ms asked/)
  })

  it('sends the wait as asked with no caller wait known', async () => {
    bodies.length = 0
    const out = await executeOp('task_move', { id: 't1', host: 'h', wait_ms: 180_000 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect(out.ok).toBe(true)
    expect(bodies[0]?.wait_ms).toBe(180_000)
    expect(JSON.stringify(out)).not.toMatch(/wait_ms asked/)
  })
})
