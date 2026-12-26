/**
 * A call this host's Walnut stopped under (a deploy, an update): its socket breaks with no word, and the
 * next server says what became of it (src/providers/lost-call-follow.ts recoverLostCall).
 *
 * 2026-12-24 and 12-25, 16 deploys' stops: four `host_exec_read` in flight failed at once though a read
 * may always go again, and two browser steps came back "it may have run" with nothing to look with, while
 * the next server held a record of their write as cut. Now a read goes again under its id; a write is never
 * sent twice, and its caller is told which of its writes were answered and which did not end.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { createWalnutMcpHandler } from '../../src/providers/walnut-mcp-stdio.js'
import { LOST_FOLLOW_GRACE_MS, LOST_FOLLOW_MS, RESEND_SKEW_MS, followWithinWaitMs, gatewayRelayOnLinkOf, keptWords, stoppedUnderCall } from '../../src/providers/lost-call-follow.js'
import { NO_REPLY, brokeAfterSend } from '../../src/providers/host-exec-run-id.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'
import { armAwakeForTest, recoverLostCall } from './lost-call-test-kit.js'

const T0 = 1_700_000_000_000
const ACT = 'POST /api/browser/act'
const HELD_SINCE = new Date(T0 - 60_000).toISOString()
afterEach(() => { __resetSleepLedgerForTest(null) })

const answer = (o: Record<string, unknown>): GatewayResponse => ({ ok: true, result: { call_id: 'oc-1', ...o } })
const CUT = answer({ state: 'cut', writes: [{ route: 'POST /api/browser/open', state: 'done', status: 200, outcome: 'applied' }, { route: ACT, state: 'done', outcome: 'cut' }] })
const APPLIED = answer({ state: 'applied', writes: [{ route: ACT, state: 'done', status: 200, outcome: 'applied' }] })

/** Each state op_result may say, and what a lost write's caller gets: sent again, its answer, what its writes did, or the loss as told before. */
const STATES: Record<string, { says: GatewayResponse; end: 'answered' | 'resent' | 'kept' | null }> = {
  running: { says: answer({ state: 'running' }), end: null },
  done: { says: answer({ state: 'done', ok: true, result: { did: true } }), end: 'answered' },
  lost: { says: answer({ state: 'lost', writes_sent: 1, writes_unanswered: 1 }), end: null },
  unknown: { says: answer({ state: 'unknown', held_since: HELD_SINCE }), end: 'resent' },
  applied: { says: APPLIED, end: 'kept' },
  cut: { says: CUT, end: 'kept' },
}

function recover(says: GatewayResponse) {
  const c = armAwakeForTest(T0)
  const startedAt = c.mark()
  let resends = 0
  const run = recoverLostCall({
    callId: 'oc-1', startedAt, rerun: false, readOnly: false, waitMs: 60_000,
    read: async () => says,
    sleep: async (ms) => { c.awake(ms) },
    resend: async () => { resends++; return { ok: true, result: { resent: true } } },
  })
  return { run, resends: () => resends }
}

describe('what a lost write\'s caller is told, by what op_result says', () => {
  it.each(Object.entries(STATES))('%s', async (_state, { says, end }) => {
    const r = recover(says)
    expect((await r.run)?.kind ?? null).toBe(end)
    expect(r.resends()).toBe(end === 'resent' ? 1 : 0)
  })

  it('every state the route can answer has a row above', () => {
    const route = fs.readFileSync(path.resolve(__dirname, '../../src/web/routes/op-calls-v1.ts'), 'utf-8')
    const lines = route.split('\n').filter((l) => /^\s+const state = /.test(l))
    expect(lines).toHaveLength(2)
    const named = new Set(lines.flatMap((l) => [...l.replace(/===\s*'[a-z]+'/g, '').matchAll(/'([a-z]+)'/g)].map((m) => m[1])))
    expect([...named].sort()).toEqual(Object.keys(STATES).sort())
  })

  it('a record that names no write tells nothing: the loss is told as before', async () => {
    expect(await recover(answer({ state: 'cut', writes: [] })).run).toBeNull()
    expect(await recover(answer({ state: 'applied' })).run).toBeNull()
  })

  it('the words name each write and how it ended, the read, and never "send it again"', () => {
    const cut = keptWords('browser', 'oc-1', 'cut', [{ route: 'POST /api/browser/open', status: 200 }, { route: ACT }])
    expect(cut).toContain(`${ACT} had not ended, so it may have happened in full, in part or not at all`)
    expect(cut).toContain('Before it: POST /api/browser/open answered 200 (done)')
    expect(cut).toContain('op_result {"call_id":"oc-1"}')
    const applied = keptWords('task_update', 'oc-1', 'applied', [{ route: 'PATCH /api/tasks/:id', status: 200 }, { route: 'POST /api/x', status: 409 }, { route: 'POST /api/y', status: 500 }])
    expect(applied).toContain('PATCH /api/tasks/:id answered 200 (done)')
    expect(applied).toContain('POST /api/x answered 409 (refused, so not done)')
    expect(applied).toContain('POST /api/y answered 500 (it failed, and may have done a part)')
    expect(applied).toContain('Do not send it again')
    // The ledger keeps no write that failed (web/middleware/op-id.ts settles), so what it does not name may have run.
    expect(applied).toContain('A write not named here may have run too')
    expect(applied).not.toMatch(/did not run/)
  })
})

describe('a client that does not know whether the op only reads (the CLI, whose socket broke)', () => {
  /** op_result on the server that came up after the call left: nothing kept, and nothing says a copy is safe. */
  const AFTER = answer({ state: 'unknown', held_since: new Date(T0 + 5_000).toISOString(), resend_ids: true })
  const ask = async (says: GatewayResponse, isRead: boolean, spentMs = 0, relayOnLink: boolean | undefined = gatewayRelayOnLinkOf(stoppedUnderCall('gone'))) => {
    const c = armAwakeForTest(T0)
    const startedAt = c.mark()
    c.awake(spentMs)
    const order: string[] = []
    const end = await recoverLostCall({
      callId: 'oc-1', startedAt, rerun: false, readOnly: false, waitMs: 60_000, relayOnLink,
      isRead: async () => { order.push('row'); return isRead },
      read: async () => { order.push('op_result'); return says },
      sleep: async (ms) => { c.awake(ms) },
      resend: async () => { order.push('again'); return { ok: true, result: {} } },
    })
    return { order, end: end?.kind ?? null }
  }

  it('asks once the next server answered, and only then sends a read again', async () => {
    expect(await ask(AFTER, true)).toEqual({ order: ['op_result', 'row', 'again'], end: 'resent' })
    expect(await ask(AFTER, false)).toEqual({ order: ['op_result', 'row'], end: null })
  })

  /**
   * Where the next server's `held_since` may fall beside the moment the call left: a deploy's next server
   * runs a second or so before the old one stops, so a call sent in between left after it. 2026-12-25
   * 17:55:58Z and 12-26 05:01:38Z: two reads there were followed for their whole wait and never sent again.
   */
  it.each([
    ['long before', -60_000, true],
    ['just outside the clock margin', -RESEND_SKEW_MS - 1, true],
    ['inside the clock margin', -RESEND_SKEW_MS, false],
    ['a second before (a hand-over)', -1_000, false],
    ['70 ms before (a hand-over)', -70, false],
    ['the same millisecond', 0, false],
    ['after', 5_000, false],
  ])('held since %s: one look, then a read goes again and a write only where nothing of it ran', async (_when, offsetMs, safe) => {
    const says = answer({ state: 'unknown', held_since: new Date(T0 + offsetMs).toISOString(), resend_ids: true })
    expect(await ask(says, true)).toEqual({ order: safe ? ['op_result', 'again'] : ['op_result', 'row', 'again'], end: 'resent' })
    expect(await ask(says, false)).toEqual({ order: safe ? ['op_result', 'again'] : ['op_result', 'row'], end: safe ? 'resent' : null })
  })

  it('never asks where the record already says, where no server answers, or with no wait left', async () => {
    expect((await ask(CUT, true)).order).toEqual(['op_result'])
    expect((await ask({ ok: false, error: { code: 'hub_unreachable', message: 'no server' } }, true)).order).toEqual(['op_result'])
    expect((await ask(AFTER, true, 55_000)).order).toEqual(['op_result'])
  })

  it('a stopped server is waited for as long as the call would have waited, not for the usual follow', () => {
    // 2026-12-24: 62 s between a busy host's stop and its next socket.
    const c = armAwakeForTest(T0)
    const startedAt = c.mark()
    c.awake(5_000)
    expect(followWithinWaitMs(startedAt, 90_000, true)).toBe(85_000 + LOST_FOLLOW_GRACE_MS)
    expect(followWithinWaitMs(startedAt, 90_000)).toBe(LOST_FOLLOW_MS)
  })
})

type Sent = { name: string; args?: Record<string, unknown>; callId?: string }
const RESET = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
const NO_SOCKET = Object.assign(new Error('connect ENOENT /x/agent-gateway.sock'), { code: 'ENOENT' })

/** A gateway whose socket breaks under the first call, and which answers from then on. */
function gateway(broke: unknown, opResult: GatewayResponse) {
  const sent: Sent[] = []
  let calls = 0
  const request = async (op: string, payload: Record<string, unknown>): Promise<GatewayResponse> => {
    if (op === 'tools.list') return { ok: true, result: { ops: [{ name: 'host_exec_read', readonly: true, resendsLost: true, inputSchema: { type: 'object' } }] } }
    const p = payload as unknown as Sent
    sent.push(p)
    if (p.name === 'op_result') return opResult
    if (++calls === 1) throw broke
    return { ok: true, result: { again: true } }
  }
  const handle = createWalnutMcpHandler({ request, formatError: (e) => [`walnut: ${e.code}: ${e.message}`], lostFollowMs: 1, lostPauseMs: 0, callWaitMs: 60_000 })
  return { sent, handle }
}

async function call(handle: ReturnType<typeof createWalnutMcpHandler>, name: string, args: Record<string, unknown> = {}) {
  await handle({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} })
  const reply = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  const result = reply?.result as { isError?: boolean; content: Array<{ text: string }> }
  return { failed: !!result.isError, text: result.content.map((c) => c.text).join('\n') }
}

describe('an MCP call whose socket broke after it was sent', () => {
  it('a read goes again under its id', async () => {
    armAwakeForTest(T0)
    const g = gateway(RESET, STATES.unknown.says)
    const r = await call(g.handle, 'host_exec_read', { host: 'h', job_id: 'hx-abcd' })
    expect(r.failed, r.text).toBe(false)
    const reads = g.sent.filter((s) => s.name === 'host_exec_read')
    expect(reads).toHaveLength(2)
    expect(reads[1].callId).toBe(reads[0].callId)
  })

  it('a write the stop cut is not sent again, and its caller is told which one', async () => {
    armAwakeForTest(T0)
    const g = gateway(RESET, CUT)
    const r = await call(g.handle, 'browser', { action: 'act' })
    expect(r.failed).toBe(true)
    expect(r.text).toContain(`${ACT} had not ended`)
    expect(g.sent.filter((s) => s.name === 'browser')).toHaveLength(1)
  })

  it('a write nothing is known of keeps the broken socket\'s words, and is not sent again', async () => {
    armAwakeForTest(T0)
    const g = gateway(RESET, { ok: false, error: { code: 'hub_timeout', message: 'primary server timed out' } })
    const r = await call(g.handle, 'browser', { action: 'act' })
    expect(r.failed).toBe(true)
    expect(r.text).toContain('ECONNRESET')
    expect(g.sent.filter((s) => s.name === 'browser')).toHaveLength(1)
  })

  it('a call that was never sent, cancelled, or out of time is no broken one', () => {
    expect(brokeAfterSend(RESET)).toBe(true)
    expect(brokeAfterSend(new Error('agent socket closed without a response'))).toBe(true)
    expect(brokeAfterSend(NO_SOCKET)).toBe(false)
    expect(brokeAfterSend(Object.assign(new Error('x'), { code: 'cancelled' }))).toBe(false)
    expect(brokeAfterSend(Object.assign(new Error('x'), { code: NO_REPLY }))).toBe(false)
  })
})
