/**
 * What op_result says before a client sends a lost call again by itself (src/ops/op-calls.ts).
 *
 * A copy under the call's id applies nothing twice only for a write the applied-ops ledger holds
 * an answer for. A write still running, one whose op id was freed while its handler ran, or one
 * answered 5xx (never kept: a retry may change it) has none, and a copy would run it again. So the
 * call keeps the op ids it sent, and unansweredWrites counts those with no answer kept.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { _resetOpCallsForTesting, callsHeldSince, opCallOf, runOnce, unansweredWrites } from '../../src/ops/op-calls.js'

afterEach(() => { _resetOpCallsForTesting() })

describe('the writes a call sent and their answers', () => {
  it('a call keeps the op ids of the writes it sent, read once it ended', async () => {
    const sent: string[] = []
    await runOnce('oc-aaaaaaaaaaaa', 'task_update', { id: 't1' }, 's1', async () => {
      sent.push('oc-aaaaaaaaaaaa-r1-0', 'oc-aaaaaaaaaaaa-r2-0')
      return { ok: false, lost: true, message: 'Walnut request timed out after 10000ms: PATCH /tasks/t1' }
    }, Date.now, () => sent)
    expect(opCallOf('oc-aaaaaaaaaaaa')?.sentWrites).toEqual(['oc-aaaaaaaaaaaa-r1-0', 'oc-aaaaaaaaaaaa-r2-0'])
  })

  it('a write with no answer kept counts: running, gone from the ledger (freed, or answered 5xx)', () => {
    const sent = ['w-0', 'w-1', 'w-2']
    expect(unansweredWrites(sent, [{ opId: 'w-0', state: 'recorded' }, { opId: 'w-1', state: 'recorded' }, { opId: 'w-2', state: 'recorded' }])).toBe(0)
    expect(unansweredWrites(sent, [{ opId: 'w-0', state: 'recorded' }, { opId: 'w-1', state: 'running' }, { opId: 'w-2', state: 'recorded' }])).toBe(1)
    // w-2 answered 5xx, or its id was freed while it ran: the ledger has no row for it.
    expect(unansweredWrites(sent, [{ opId: 'w-0', state: 'recorded' }, { opId: 'w-1', state: 'recorded' }])).toBe(1)
    expect(unansweredWrites([], [])).toBe(0)
  })

  it('every call that reached this process since callsHeldSince is still held', () => {
    const before = Date.now()
    _resetOpCallsForTesting()
    expect(callsHeldSince()).toBeGreaterThanOrEqual(before)
  })
})
