/**
 * A lost call (`hub_timeout`) on an awake machine is sent again under its own call id, once, by the
 * one rule (src/providers/lost-call-follow.ts recoverLostCall), within what is left of the caller's
 * wait: a read at once, any other call only when op_result says nothing of it can apply twice.
 *
 * 2026-12-04: while a deploy's build starved the server, its own call to its API gave up at 10 s and
 * every such call came back hub_timeout, reads among them; none was sent again, because the old rule
 * resent only a call this machine had slept under.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { createWalnutMcpHandler } from '../../src/providers/walnut-mcp-stdio.js'
import { LOST_RESEND_MIN_MS, armAwakeForTest, recoverLostCall } from './lost-call-test-kit.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'

const formatError = (e: { code: string; message: string }) => [`walnut: ${e.code}: ${e.message}`]
const LOST: GatewayResponse = { ok: false, error: { code: 'hub_timeout', message: "the Walnut server's own call to its API got no answer" } }
const LOST_READ: GatewayResponse = { ok: false, error: { ...LOST.error, readOnly: true } }
const NO_ANSWER: GatewayResponse = { ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } }
const T0 = 1_700_000_000_000

afterEach(() => { __resetSleepLedgerForTest(null) })

type Sent = { name: string; args?: Record<string, unknown>; callId?: string; waitMs?: number }

/** A gateway that loses the first answer of the call (after `during`), and answers op_result with `opResult`. */
function gateway(first: GatewayResponse, opResult: GatewayResponse, during: () => void = () => {}, rows: unknown[] = []) {
  const sent: Sent[] = []
  let calls = 0
  const request = async (op: string, payload: Record<string, unknown>, ms?: number): Promise<GatewayResponse> => {
    if (op === 'tools.list') return { ok: true, result: { ops: rows } }
    const p = { ...(payload as unknown as Sent), ...(ms !== undefined ? { waitMs: ms } : {}) }
    sent.push(p)
    if (p.name === 'op_result') return opResult
    if (++calls === 1) { during(); return first }
    return { ok: true, result: { id: 't1', answered: true } }
  }
  return { sent, handle: createWalnutMcpHandler({ request, formatError, lostFollowMs: 1, callWaitMs: 60_000 }) }
}

async function call(handle: ReturnType<typeof createWalnutMcpHandler>, name: string, args: Record<string, unknown> = { id: 't1' }) {
  const reply = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  return reply?.result as { isError?: boolean; content: Array<{ text: string }> }
}

const ofOp = (sent: Sent[], name: string) => sent.filter((s) => s.name === name)

describe('a lost call on an awake machine', () => {
  it('a read the lost answer names read-only goes again at once under its id, without op_result', async () => {
    const c = armAwakeForTest(T0)
    const { sent, handle } = gateway(LOST_READ, NO_ANSWER, () => c.awake(18_000))
    const result = await call(handle, 'task_get')
    expect(result.isError).toBeFalsy()
    const calls = ofOp(sent, 'task_get')
    expect(calls).toHaveLength(2)
    expect(calls[1].callId).toBe(calls[0].callId)
    expect(ofOp(sent, 'op_result')).toHaveLength(0)
    // Within what is left of the caller's 60 s: 18 s of it went on the first try.
    expect(calls[1].waitMs).toBe(42_000)
  })

  it('a read the server\'s catalog names read-only goes again too, when the lost answer says nothing', async () => {
    const c = armAwakeForTest(T0)
    const { sent, handle } = gateway(NO_ANSWER, NO_ANSWER, () => c.awake(20_000), [{ name: 'task_get', readonly: true, inputSchema: { type: 'object' } }])
    await handle({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} })
    expect((await call(handle, 'task_get')).isError).toBeFalsy()
    expect(ofOp(sent, 'task_get')).toHaveLength(2)
  })

  it('a write goes again once op_result says it ended having written nothing', async () => {
    const c = armAwakeForTest(T0)
    const { sent, handle } = gateway(LOST, { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 0, writes_unanswered: 0 } }, () => c.awake(15_000))
    expect((await call(handle, 'task_update', { id: 't1', phase: 'WAITING' })).isError).toBeFalsy()
    const calls = ofOp(sent, 'task_update')
    expect(calls).toHaveLength(2)
    expect(calls[1].callId).toBe(calls[0].callId)
    expect(calls[1].args).toEqual(calls[0].args)
  })

  it('a write goes again when op_result says no call since before it left reached that server', async () => {
    const c = armAwakeForTest(T0)
    const { sent, handle } = gateway(LOST, { ok: true, result: { call_id: 'x', state: 'unknown', held_since: new Date(T0 - 3_600_000).toISOString() } }, () => c.awake(15_000))
    expect((await call(handle, 'task_update')).isError).toBeFalsy()
    expect(ofOp(sent, 'task_update')).toHaveLength(2)
  })

  for (const [why, opResult] of [
    ['it wrote', { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 0 } }],
    ['it still runs', { ok: true, result: { call_id: 'x', state: 'running' } }],
    ['op_result got no answer either', NO_ANSWER],
  ] as Array<[string, GatewayResponse]>) {
    it(`a write is never sent again when ${why}`, async () => {
      const c = armAwakeForTest(T0)
      const { sent, handle } = gateway(LOST, opResult, () => c.awake(15_000))
      const result = await call(handle, 'task_update')
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('hub_timeout')
      expect(ofOp(sent, 'task_update')).toHaveLength(1)
    })
  }

  it('a read the caller re-ran by its id is never sent again', async () => {
    const c = armAwakeForTest(T0)
    const { sent, handle } = gateway(LOST_READ, NO_ANSWER, () => c.awake(15_000))
    expect((await call(handle, 'task_get', { id: 't1', _call_id: 'oc-0123456789abcdef' })).isError).toBe(true)
    expect(ofOp(sent, 'task_get')).toHaveLength(1)
  })

  it('a read with less of the caller\'s wait left than the shortest relay is told lost, not sent again', async () => {
    const c = armAwakeForTest(T0)
    const { sent, handle } = gateway(LOST_READ, NO_ANSWER, () => c.awake(60_000 - LOST_RESEND_MIN_MS + 1))
    expect((await call(handle, 'task_get')).isError).toBe(true)
    expect(ofOp(sent, 'task_get')).toHaveLength(1)
  })
})

describe('the one rule (recoverLostCall)', () => {
  it('gives a call this machine slept under a whole wait again, and says it slept', async () => {
    const c = armAwakeForTest(T0)
    const startedAt = c.mark()
    c.awake(5_000); c.sleep(10 * 60_000); c.awake(55_000)
    const waits: number[] = []
    const lines: string[] = []
    const end = await recoverLostCall({
      callId: 'oc-0123456789abcdef', startedAt, rerun: false, readOnly: true, waitMs: 90_000,
      read: async () => NO_ANSWER, resend: async (ms) => { waits.push(ms); return { ok: true, result: {} } }, note: (l) => lines.push(l),
    })
    expect(end).toMatchObject({ kind: 'resent', why: 'read', slept: true })
    expect(waits).toEqual([90_000])
    expect(lines.join('\n')).toContain('the machine slept under it')
  })

  it('a done answer op_result read is the answer, with no resend', async () => {
    armAwakeForTest(T0)
    let resent = 0
    const end = await recoverLostCall({
      callId: 'oc-0123456789abcdef', startedAt: armAwakeForTest(T0).mark(), rerun: false, readOnly: false, waitMs: 90_000, followMs: 1,
      read: async () => ({ ok: true, result: { state: 'done', ok: true, result: { id: 't1' } } }),
      resend: async () => { resent++; return NO_ANSWER },
    })
    expect(end).toEqual({ kind: 'answered', resp: { ok: true, result: { id: 't1' } } })
    expect(resent).toBe(0)
  })
})
