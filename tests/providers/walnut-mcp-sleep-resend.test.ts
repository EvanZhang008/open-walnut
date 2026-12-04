/**
 * A Walnut call whose answer was lost while this machine slept is sent again under its own call
 * id, once, and its answer is the call's (src/providers/lost-call-follow.ts).
 *
 * 2026-11-28, a Mac asleep on battery that dark-woke every 10 to 20 minutes: a task_update sent in a
 * dark wake came back `hub_timeout` at the next one, op_result said `lost`, and only the model's own
 * resend under the id (answered "applied" by the applied-ops ledger) got it through. The session's
 * MCP server now does that resend, and only that: across a sleep, and only when op_result says
 * nothing of the call can apply twice (lost with no write unanswered, or unknown on a server that
 * holds every call since before this one left). A write still running, freed while it ran, or
 * answered 5xx has no answer in the ledger, and a copy would apply it a second time.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { createWalnutMcpHandler } from '../../src/providers/walnut-mcp-stdio.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'

const formatError = (e: { code: string; message: string }) => [`walnut: ${e.code}: ${e.message}`]
const LOST: GatewayResponse = { ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } }

const T0 = 1_700_000_000_000
const iso = (ms: number) => new Date(ms).toISOString()

function clocks() {
  let wall = T0
  let mono = 1_000
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  return { sleep(ms: number) { wall += ms }, awake(ms: number) { wall += ms; mono += ms } }
}

afterEach(() => { __resetSleepLedgerForTest(null) })

type Sent = { name: string; args?: Record<string, unknown>; callId?: string }

/** A gateway whose first answer to the call is lost (after `during` ran), and op_result says `state`. */
function gateway(during: () => void, opResult: GatewayResponse) {
  const sent: Sent[] = []
  let calls = 0
  const request = async (_op: string, payload: Record<string, unknown>): Promise<GatewayResponse> => {
    const p = payload as unknown as Sent
    sent.push(p)
    if (p.name === 'op_result') return opResult
    if (++calls === 1) { during(); return LOST }
    return { ok: true, result: { id: 't1', phase: 'WAITING' } }
  }
  return { sent, handle: createWalnutMcpHandler({ request, formatError, lostFollowMs: 1, lostPauseMs: 0 }) }
}

async function taskUpdate(handle: ReturnType<typeof createWalnutMcpHandler>) {
  const reply = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'task_update', arguments: { id: 't1', phase: 'WAITING' } } })
  return reply?.result as { isError?: boolean; content: Array<{ text: string }> }
}

describe('a call whose answer was lost across a sleep', () => {
  it('is sent again under its own id once op_result says it ended having written nothing, and succeeds', async () => {
    const c = clocks()
    const { sent, handle } = gateway(() => { c.awake(2_000); c.sleep(17 * 60_000); c.awake(500) }, { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 0, writes_unanswered: 0 } })
    const result = await taskUpdate(handle)
    expect(result.isError).toBeFalsy()
    expect(result.content[0].text).toContain('"phase":"WAITING"')
    const calls = sent.filter((s) => s.name === 'task_update')
    expect(calls).toHaveLength(2)
    // The same call: its id and its arguments, so the server runs it at most once.
    expect(calls[1].callId).toBe(calls[0].callId)
    expect(calls[1].args).toEqual(calls[0].args)
    expect(sent.filter((s) => s.name === 'op_result')[0].args).toEqual({ call_id: calls[0].callId })
  })

  it('is sent again when op_result says "unknown" on a server that holds every call since before it left', async () => {
    const c = clocks()
    const { sent, handle } = gateway(() => c.sleep(10 * 60_000), { ok: true, result: { call_id: 'x', state: 'unknown', held_since: iso(T0 - 3_600_000) } })
    expect((await taskUpdate(handle)).isError).toBeFalsy()
    expect(sent.filter((s) => s.name === 'task_update')).toHaveLength(2)
  })

  // Each of these could apply a write a second time, or the server does not say it cannot.
  for (const [why, result] of [
    ['a write it sent still runs or was freed while it ran, or answered 5xx', { call_id: 'x', state: 'lost', writes_sent: 2, writes_unanswered: 1 }],
    ['it wrote, every write answered: a re-run may take another branch and write under another op id', { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 0 }],
    ['a server that counts unanswered writes but not the ones sent', { call_id: 'x', state: 'lost', writes_unanswered: 0 }],
    ['an older server, which does not count its unanswered writes', { call_id: 'x', state: 'lost' }],
    ['a restart forgot the call and which writes it sent', { call_id: 'x', state: 'applied', writes: [{ state: 'recorded', status: 200 }] }],
    ['the server started after the call left: it may have run in the one before', { call_id: 'x', state: 'unknown', held_since: iso(T0 + 1_000) }],
    ['an older server, which does not say since when it holds every call', { call_id: 'x', state: 'unknown' }],
  ] as Array<[string, Record<string, unknown>]>) {
    it(`is never sent again when ${why}`, async () => {
      const c = clocks()
      const { sent, handle } = gateway(() => c.sleep(10 * 60_000), { ok: true, result })
      expect((await taskUpdate(handle)).isError).toBe(true)
      expect(sent.filter((s) => s.name === 'task_update')).toHaveLength(1)
    })
  }

  it('a call that wrote is never sent again awake either: the loss is told as before', async () => {
    const c = clocks()
    const { sent, handle } = gateway(() => c.awake(20_000), { ok: true, result: { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 0 } })
    const result = await taskUpdate(handle)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('hub_timeout')
    expect(sent.filter((s) => s.name === 'task_update')).toHaveLength(1)
  })

  it('is never sent again while op_result says it still runs, or when no op_result answers (an older server)', async () => {
    for (const opResult of [
      { ok: true, result: { call_id: 'x', state: 'running' } },
      { ok: false, error: { code: 'internal', message: 'unknown op: op_result' } },
    ] as GatewayResponse[]) {
      const c = clocks()
      const { sent, handle } = gateway(() => c.sleep(10 * 60_000), opResult)
      expect((await taskUpdate(handle)).isError).toBe(true)
      expect(sent.filter((s) => s.name === 'task_update')).toHaveLength(1)
    }
  })

  it('a done answer op_result read is the answer, with no resend', async () => {
    const c = clocks()
    const { sent, handle } = gateway(() => c.sleep(10 * 60_000), { ok: true, result: { call_id: 'x', state: 'done', ok: true, result: { id: 't1', phase: 'WAITING' } } })
    const result = await taskUpdate(handle)
    expect(result.isError).toBeFalsy()
    expect(sent.filter((s) => s.name === 'task_update')).toHaveLength(1)
  })
})
