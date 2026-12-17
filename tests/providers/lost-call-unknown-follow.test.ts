/**
 * A lost write whose op_result first says `unknown` is read on within the follow
 * (src/providers/lost-call-follow.ts followLostCall), so its answer is found once the relay reaches
 * the server.
 *
 * 2026-12-17 03:09Z: a task_send came back hub_timeout with all of its caller's wait spent; op_result
 * said `unknown` at once (the Mac had not seen the call yet: the relay sat on a stalled link), the
 * client stopped there and told a loss, and the Mac delivered the message 8.6 s later.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { LOST_FOLLOW_MS, LOST_UNKNOWN_POLL_MAX_MS } from '../../src/providers/lost-call-follow.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'
import { armAwakeForTest, recoverLostCall } from './lost-call-test-kit.js'

const T0 = 1_700_000_000_000
const WAIT_MS = 60_000
const HELD_SINCE = new Date(T0 - 3_600_000).toISOString()
const UNKNOWN: GatewayResponse = { ok: true, result: { call_id: 'oc-1', state: 'unknown', writes: [], held_since: HELD_SINCE, resend_ids: true } }
const DONE: GatewayResponse = { ok: true, result: { call_id: 'oc-1', state: 'done', ok: true, result: { messageId: 'm-1', delivered: true } } }

afterEach(() => { __resetSleepLedgerForTest(null) })

/** op_result answers these in turn (the last one again after that); the faked clock moves by each pause. */
function follow(answers: GatewayResponse[], spentMs: number) {
  const c = armAwakeForTest(T0)
  const startedAt = c.mark()
  // The call took this much of its caller's wait before it came back hub_timeout.
  c.awake(spentMs)
  const reads: number[] = []
  const pauses: number[] = []
  let resends = 0
  const run = recoverLostCall({
    callId: 'oc-1', startedAt, rerun: false, readOnly: false, waitMs: WAIT_MS,
    read: async () => { reads.push(Date.now()); return answers[Math.min(reads.length - 1, answers.length - 1)]! },
    sleep: async (ms) => { pauses.push(ms); c.awake(ms) },
    resend: async () => { resends++; return { ok: true, result: { resent: true } } },
  })
  return { run, reads, pauses, resends: () => resends }
}

describe('a lost write that op_result does not know yet', () => {
  it('unknown, then done: the follow reads on and answers what the call did', async () => {
    const f = follow([UNKNOWN, UNKNOWN, DONE], WAIT_MS)
    const end = await f.run
    expect(end).toEqual({ kind: 'answered', resp: { ok: true, result: { messageId: 'm-1', delivered: true } } })
    expect(f.reads).toHaveLength(3)
    expect(f.resends()).toBe(0)
  })

  it('unknown throughout: read on with a bounded backoff, ended within the follow, and the loss is told', async () => {
    const f = follow([UNKNOWN], WAIT_MS)
    expect(await f.run).toBeNull()
    expect(f.reads.length).toBeGreaterThan(2)
    expect(f.pauses[0]).toBe(1_000)
    expect(Math.max(...f.pauses)).toBeLessThanOrEqual(LOST_UNKNOWN_POLL_MAX_MS)
    expect(f.pauses.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(LOST_FOLLOW_MS)
    expect(f.resends()).toBe(0)
  })

  it('unknown from a server run that started after the call left, or from an older server: the follow ends at once, as before', async () => {
    const later: GatewayResponse = { ok: true, result: { call_id: 'oc-1', state: 'unknown', writes: [], held_since: new Date(T0 + 5_000).toISOString(), resend_ids: true } }
    const older: GatewayResponse = { ok: true, result: { call_id: 'oc-1', state: 'unknown' } }
    for (const first of [later, older]) {
      const f = follow([first, DONE], WAIT_MS)
      expect(await f.run).toBeNull()
      expect(f.reads).toHaveLength(1)
    }
  })

  it('unknown with time left to send it again under its id: it goes at once, as before', async () => {
    const f = follow([UNKNOWN, DONE], 20_000)
    const end = await f.run
    expect(end).toMatchObject({ kind: 'resent', why: 'nothing_applied' })
    expect(f.reads).toHaveLength(1)
    expect(f.resends()).toBe(1)
  })
})
