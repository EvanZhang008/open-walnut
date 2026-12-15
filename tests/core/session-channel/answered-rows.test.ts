/**
 * A start the host answered while the leader holds no row of its session (answered-rows.ts): the
 * leader asks the host for that row at the answer and again (1 s, 3 s, 10 s, 30 s, then each
 * minute) until it lands; still missing at 30 s, a warn names the host and the session and one
 * Walnut Health item per host is raised, recovered once the row lands. Nothing more is asked once
 * the row is here or nothing is owed (no hand names it).
 *
 * 2026-12-15: a session ran to its end on a host and never showed on the leader: the one ask at the
 * answer brought no row back, nobody asked again, and nothing said so. Real here: the hands and rows
 * in the store (handed-sessions.ts, session-tracker applyHostChannelBatch); the clock is the test's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answered-rows'))
const raised: Array<{ key: string; title: string; host?: string; needsYou?: unknown }> = []
const recovered: string[] = []
vi.mock('../../../src/core/notifications/health-items.js', () => ({
  hostLabel: async (k: string) => k,
  healthConditions: () => ({
    raise: async (key: string, item: () => Promise<{ title: string; host?: string; needsYou?: unknown }>) => { const i = await item(); raised.push({ key, title: i.title, host: i.host, needsYou: i.needsYou }) },
    recover: async (key: string) => { recovered.push(key) },
    reset: () => {},
  }),
}))

import { _resetSessionTrackerForTesting, applyHostChannelBatch } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/session-db.js'
import { dropHand, handStart, settleAnswer } from '../../../src/core/session-channel/handed-sessions.js'
import { _resetRefusedSessionsForTesting } from '../../../src/core/session-channel/refused-sessions.js'
import { _resetOwedRowsForTesting, owedRowsNow, watchOwedRow } from '../../../src/core/session-channel/answered-rows.js'
import { log } from '../../../src/logging/index.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const HOST = 'marina-box'

/** The test's clock: timers run in order as it moves. */
let clock = 0
let timers: Array<{ at: number; fn: () => void; dead: boolean }> = []
const after = (ms: number, fn: () => void) => { const t = { at: clock + ms, fn, dead: false }; timers.push(t); return { cancel: () => { t.dead = true } } }
function advanceTo(ms: number): void {
  for (;;) {
    const due = timers.filter((t) => !t.dead && t.at <= ms).sort((a, b) => a.at - b.at)[0]
    if (!due) break
    due.dead = true
    clock = due.at
    due.fn()
  }
  clock = ms
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await tick() }
}

let asks: Array<{ at: number; sids: string[] }> = []
const deps = () => ({ ask: (_h: string, sids: string[]) => { asks.push({ at: clock, sids }) }, after, now: () => clock })

/** The leader handed HOST an open start and the host answered `sid`, with no row here yet. */
async function answered(sid: string): Promise<string> {
  const hand = await handStart(HOST, null, { taskId: '' })
  expect(await settleAnswer(HOST, sid, hand, { taskId: '' })).toEqual({ ok: true, row: false })
  return hand
}
const bornRow = (sid: string) => applyHostChannelBatch({
  hostId: HOST, renames: [], cursor: { logId: 'L', seq: 1 },
  rows: [{ sid, born: true, seq: 1, patch: { claudeSessionId: sid, taskId: '', project: 'p', host: HOST, judge: 'host', process_status: 'running', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
})

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetRefusedSessionsForTesting()
  _resetOwedRowsForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  clock = 0
  timers = []
  asks = []
  raised.length = 0
  recovered.length = 0
})
afterEach(() => {
  _resetOwedRowsForTesting()
  vi.restoreAllMocks()
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('a start answered with no row on the leader', () => {
  it('is asked for again with backoff; at 30 s a warn and a Health item name it; once the row lands asking stops and the item recovers', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    await answered('acp-owed-1')
    watchOwedRow(HOST, 'acp-owed-1', deps())
    expect(asks).toEqual([{ at: 0, sids: ['acp-owed-1'] }])
    advanceTo(10_000)
    expect(asks.map((a) => a.at)).toEqual([0, 1_000, 3_000, 10_000])
    expect(raised).toEqual([])
    advanceTo(30_000)
    expect(asks.map((a) => a.at)).toEqual([0, 1_000, 3_000, 10_000, 30_000])
    await until(() => raised.length === 1, 'the Health item')
    expect(raised[0]).toMatchObject({ key: `host-session-rows:${HOST}`, host: HOST })
    expect(raised[0]!.needsYou).toBeUndefined()
    const said = warn.mock.calls.find(([m]) => String(m).includes('has not reached this leader'))
    expect(said?.[1]).toMatchObject({ hostId: HOST, sessionId: 'acp-owed-1' })
    expect(owedRowsNow()).toEqual([{ host: HOST, sid: 'acp-owed-1', overdue: true }])
    // Still asking each minute; then the row lands, the next check stops and recovers.
    advanceTo(90_000)
    expect(asks.at(-1)).toEqual({ at: 90_000, sids: ['acp-owed-1'] })
    expect((await bornRow('acp-owed-1')).written).toEqual(['acp-owed-1'])
    advanceTo(150_000)
    expect(asks.at(-1)!.at).toBe(90_000)
    expect(owedRowsNow()).toEqual([])
    await until(() => recovered.length === 1, 'the recovery')
    expect(recovered).toEqual([`host-session-rows:${HOST}`])
  })

  it('a row that lands before the first ask again: one ask, no warn, no item', async () => {
    await answered('acp-owed-2')
    watchOwedRow(HOST, 'acp-owed-2', deps())
    expect((await bornRow('acp-owed-2')).written).toEqual(['acp-owed-2'])
    advanceTo(60_000)
    expect(asks.map((a) => a.at)).toEqual([0])
    expect(owedRowsNow()).toEqual([])
    await tick()
    expect(raised).toEqual([])
  })

  it('nothing owed any more (its hand dropped: the start taken back): asking stops, nothing raised', async () => {
    const hand = await answered('acp-owed-3')
    watchOwedRow(HOST, 'acp-owed-3', deps())
    advanceTo(3_000)
    await dropHand(hand)
    advanceTo(60_000)
    expect(asks.map((a) => a.at)).toEqual([0, 1_000, 3_000])
    expect(owedRowsNow()).toEqual([])
    await tick()
    expect(raised).toEqual([])
  })

  it('a host that never sends it: Walnut stops asking at the give-up bound and says so', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    await answered('acp-owed-4')
    watchOwedRow(HOST, 'acp-owed-4', deps())
    advanceTo(60 * 60_000)
    expect(owedRowsNow()).toEqual([])
    expect(asks.at(-1)!.at).toBeLessThanOrEqual(15 * 60_000)
    expect(warn.mock.calls.some(([m]) => String(m).includes('stopped asking'))).toBe(true)
  })
})
