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

  it('leaves a wait inside it, one with no wait_ms, and any call whose caller\'s wait is not known', () => {
    expect(clampHold(move, { id: 't1', wait_ms: 25_000 }, now + 60_000, now).cut).toBeUndefined()
    expect(clampHold(move, { id: 't1' }, now + 60_000, now).cut).toBeUndefined()
    expect(clampHold(move, { id: 't1', wait_ms: 180_000 }, undefined, now).cut).toBeUndefined()
  })

  it('leaves an op whose route ends its holds at the caller\'s deadline as asked', () => {
    const read = getOp('host_exec_read')!
    expect(read.holdsToAnswerBy).toBe(true)
    expect(clampHold(read, { host: 'h', job_id: 'hx-1', wait_ms: 600_000 }, now + 60_000, now).cut).toBeUndefined()
  })

  it('tells a read to call again, and a write that it goes on', () => {
    expect(holdCutNote({ tags: { readonly: true, remote: 'allow' } }, { askedMs: 180_000, waitMs: 55_000 })).toMatch(/waited 55s of the 180s .*call it again/i)
    expect(holdCutNote(move, { askedMs: 180_000, waitMs: 55_000 })).toMatch(/goes on by itself/)
  })
})

describe('an op run for a caller whose wait is known', () => {
  let server: http.Server
  let base = ''
  const bodies: Array<Record<string, unknown>> = []
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        bodies.push(raw ? JSON.parse(raw) as Record<string, unknown> : {})
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ state: 'moving', taskId: 't1', host: 'h' }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('sends the cut wait and says so in its answer', async () => {
    bodies.length = 0
    const out = await executeOp('task_move', { id: 't1', host: 'h', wait_ms: 180_000 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human', callerWaitsUntil: Date.now() + 60_000 })
    expect(out.ok).toBe(true)
    const sent = Number(bodies[0]?.wait_ms)
    expect(sent).toBeLessThanOrEqual(60_000 - HOLD_ANSWER_MARGIN_MS)
    expect(sent).toBeGreaterThan(50_000)
    expect(String((out as { result: { walnut_note?: unknown } }).result.walnut_note)).toMatch(/of the 180s wait_ms asked/)
  })

  it('sends the wait as asked with no caller wait known', async () => {
    bodies.length = 0
    const out = await executeOp('task_move', { id: 't1', host: 'h', wait_ms: 180_000 }, { origin: LOCAL_ORIGIN, apiBase: base, callerMode: 'human' })
    expect(out.ok).toBe(true)
    expect(bodies[0]?.wait_ms).toBe(180_000)
    expect(JSON.stringify(out)).not.toMatch(/wait_ms asked/)
  })
})
