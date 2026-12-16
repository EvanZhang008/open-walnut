/**
 * A start the host answered while the leader holds no row of its session (answered-rows.ts): the
 * leader asks the host for that row at the answer and again (1 s, 3 s, 10 s, 30 s, then each
 * minute) until it lands; still missing at 30 s, a warn names the host and the session and one
 * Walnut Health item per host is raised, recovered once the row lands. Nothing more is asked once
 * the row is here or nothing is owed (no hand names it). At the 15-minute bound it is checked once
 * more, then Walnut gives up: a warn, and the item stays saying so. An item an earlier run left is
 * recovered when the leader's channels start.
 *
 * 2026-12-15: a session ran to its end on a host and never showed on the leader: the one ask at the
 * answer brought no row back, nobody asked again, and nothing said so. Real here: the hands and rows
 * in the store (handed-sessions.ts, session-tracker applyHostChannelBatch); the clock is the test's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answered-rows'))
const raised: Array<{ key: string; title: string; body: string; host?: string; needsYou?: unknown }> = []
const recovered: string[] = []
const recoveredAtBoot: string[][] = []
vi.mock('../../../src/core/notifications/health-items.js', () => ({
  hostLabel: async (k: string) => k,
  recoverHealthItems: async (keys: string[]) => { recoveredAtBoot.push(keys); return true },
  healthConditions: () => ({
    raise: async (key: string, item: () => Promise<{ title: string; body: string; host?: string; needsYou?: unknown }>) => { const i = await item(); raised.push({ key, title: i.title, body: i.body, host: i.host, needsYou: i.needsYou }) },
    recover: async (key: string) => { recovered.push(key) },
    reset: () => {},
  }),
}))

import { _resetSessionTrackerForTesting, applyHostChannelBatch, createSessionRecord } from '../../../src/core/session-tracker.js'
import { writeHandOverMark } from '../../../src/core/session-channel/handover-marks.js'
import { closeDb, getDb } from '../../../src/core/session-db.js'
import { noteLeaderDrop } from '../../../src/core/session-channel/leader-drops.js'
import { dropHand, handStart, settleAnswer } from '../../../src/core/session-channel/handed-sessions.js'
import { _resetRefusedSessionsForTesting } from '../../../src/core/session-channel/refused-sessions.js'
import { GIVE_UP_MS, SLOW_CHECK_MS, _resetOwedRowsForTesting, owedRowWritten, owedRowsNow, resumeOwedRowWatches, stopOwedRowWatches, watchOwedRow } from '../../../src/core/session-channel/answered-rows.js'
import { _setActiveLeaderSideForTesting } from '../../../src/core/session-channel/leader-boot.js'
import type { LeaderSide } from '../../../src/core/session-channel/leader-side.js'
import fs from 'node:fs'
import path from 'node:path'
import { upsertNotification } from '../../../src/core/notifications/store.js'
import { log } from '../../../src/logging/index.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { settleBackgroundWork } from '../../helpers/background-work.js'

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
  recoveredAtBoot.length = 0
})
afterEach(async () => {
  // A host-run send's or start's work after the call ends before the next test removes the store
  // (tests/helpers/background-work.ts); the resets run even when that wait fails.
  try {
    await settleBackgroundWork()
  } finally {
    _setActiveLeaderSideForTesting(null)
    _resetOwedRowsForTesting()
    vi.restoreAllMocks()
    closeDb()
    _resetSessionTrackerForTesting()
  }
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
    expect(owedRowsNow()).toEqual([{ host: HOST, sid: 'acp-owed-1', overdue: true, givenUp: false }])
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

  // 2026-12-17: a late row applied at 03:10:08 was said reached, and its item cleared, only at the
  // next ask's check (03:10:55). The apply tells the watch (leader-boot.ts noteHostJudged).
  it('a late row the leader applies ends its watch at that moment: the reached line and the recovery come then, no ask after', async () => {
    const info = vi.spyOn(log.session, 'info')
    await answered('acp-owed-now')
    watchOwedRow(HOST, 'acp-owed-now', deps())
    advanceTo(30_000)
    await until(() => raised.length === 1, 'the Health item')
    advanceTo(45_000)
    expect((await bornRow('acp-owed-now')).written).toEqual(['acp-owed-now'])
    owedRowWritten('acp-owed-now')
    expect(owedRowsNow()).toEqual([])
    expect(info.mock.calls.some(([m]) => String(m).includes('late row of a session reached this leader'))).toBe(true)
    await until(() => recovered.length === 1, 'the recovery')
    const asked = asks.length
    advanceTo(200_000)
    expect(asks.length, 'no ask after the row landed').toBe(asked)
  })

  it('a row written for another session, or while the row is still owed, ends no watch and asks nothing more', async () => {
    await answered('acp-owed-still')
    watchOwedRow(HOST, 'acp-owed-still', deps())
    owedRowWritten('acp-owed-other')
    owedRowWritten('acp-owed-still')
    expect(owedRowsNow()).toEqual([{ host: HOST, sid: 'acp-owed-still', overdue: false, givenUp: false }])
    expect(asks).toHaveLength(1)
  })

  it('the leader tells the watches of every host row it applies (leader-boot.ts, through noteHostJudged)', () => {
    // noteHostJudged runs for every row a batch wrote, of facts, rows frames and rows parts (leader-apply.ts).
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/core/session-channel/leader-boot.ts'), 'utf8')
    expect(src).toMatch(/noteHostJudged: \(sid, host\) => \{ noteHostJudged\(sid, host\); owedRows\.owedRowWritten\(sid\) \}/)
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

  it('a host that never sends it: checked once more at the bound, then Walnut gives up; a warn, and the item stays saying so', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    const info = vi.spyOn(log.session, 'info')
    await answered('acp-owed-4')
    watchOwedRow(HOST, 'acp-owed-4', deps())
    advanceTo(60 * 60_000)
    // Not asked any more, still looked for (slowly) while its hand stands.
    expect(owedRowsNow()).toEqual([{ host: HOST, sid: 'acp-owed-4', overdue: true, givenUp: true }])
    expect(asks.at(-1)!.at).toBeLessThan(GIVE_UP_MS)
    const gaveUp = warn.mock.calls.find(([m]) => String(m).includes('stopped asking'))
    expect(gaveUp?.[1]).toMatchObject({ hostId: HOST, sessionId: 'acp-owed-4', waitedMs: GIVE_UP_MS })
    await until(() => raised.length === 2, 'the item raised again')
    expect(raised[1]!.body).toContain('Walnut stopped asking')
    expect(raised[1]!.body).toContain('not shown')
    await tick()
    expect(recovered).toEqual([])
    expect(info.mock.calls.some(([m]) => String(m).includes('no longer owed'))).toBe(false)
  })

  it('a row that lands after Walnut gave up is found by the slow check: the item recovers', async () => {
    await answered('acp-owed-7')
    watchOwedRow(HOST, 'acp-owed-7', deps())
    advanceTo(GIVE_UP_MS + 1)
    await until(() => raised.length === 2, 'the give-up item')
    const asked = asks.length
    expect((await bornRow('acp-owed-7')).written).toEqual(['acp-owed-7'])
    advanceTo(GIVE_UP_MS + SLOW_CHECK_MS)
    expect(owedRowsNow()).toEqual([])
    expect(asks).toHaveLength(asked)
    await until(() => recovered.length === 1, 'the recovery')
  })

  it('a given-up session whose hand runs out stays in the item as never shown, said once; the item does not recover', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    const hand = await answered('acp-owed-13')
    watchOwedRow(HOST, 'acp-owed-13', deps())
    advanceTo(GIVE_UP_MS + 1)
    await until(() => raised.length === 2, 'the give-up item')
    // The hand ends (its 24 h ran out): the next slow check finds nothing owed.
    await dropHand(hand)
    advanceTo(GIVE_UP_MS + SLOW_CHECK_MS)
    expect(owedRowsNow()).toEqual([])
    expect(warn.mock.calls.filter(([m]) => String(m).includes('ran out'))).toHaveLength(1)
    await until(() => raised.length === 3, 'the item rebuilt')
    expect(raised[2]!.body).toContain('not shown')
    await tick()
    expect(recovered).toEqual([])
  })

  it('one late row landing while another of the host stays late rebuilds the item for the other, never recovers it', async () => {
    await answered('acp-owed-8')
    await answered('acp-owed-9')
    watchOwedRow(HOST, 'acp-owed-8', deps())
    watchOwedRow(HOST, 'acp-owed-9', deps())
    advanceTo(30_000)
    await until(() => raised.length === 2, 'both late')
    expect((await bornRow('acp-owed-8')).written).toEqual(['acp-owed-8'])
    advanceTo(90_000)
    await until(() => raised.length === 3, 'the item rebuilt')
    expect(owedRowsNow().map((w) => w.sid)).toEqual(['acp-owed-9'])
    await tick()
    expect(recovered).toEqual([])
  })

  it('stopOwedRowWatches (the leader side stops): no more asks or items; the leader\'s stop path calls it', async () => {
    await answered('acp-owed-10')
    watchOwedRow(HOST, 'acp-owed-10', deps())
    stopOwedRowWatches()
    advanceTo(60 * 60_000)
    expect(asks.map((a) => a.at)).toEqual([0])
    expect(owedRowsNow()).toEqual([])
    await tick()
    expect(raised).toEqual([])
    const boot = fs.readFileSync(path.resolve(__dirname, '../../../src/core/session-channel/leader-boot.ts'), 'utf8')
    const stopPath = boot.slice(boot.indexOf('  return () => {\n    unlisten()'))
    expect(stopPath).toContain('owedRows.stopOwedRowWatches()')
    // The resume starts once the side is active (its asks have a side to go through), never before.
    const activeAt = boot.indexOf('  active = side\n  standing = standingNow')
    expect(activeAt).toBeGreaterThan(0)
    expect(boot.indexOf('owedRows.resumeOwedRowWatches()')).toBeGreaterThan(activeAt)
    expect(boot.indexOf('resumeOwedRowWatches')).toBeGreaterThan(activeAt)
  })

  it('a row that lands between the last ask and the bound is found by the last check: no give-up', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    await answered('acp-owed-5')
    watchOwedRow(HOST, 'acp-owed-5', deps())
    advanceTo(GIVE_UP_MS - 1)
    expect(owedRowsNow()).toHaveLength(1)
    expect((await bornRow('acp-owed-5')).written).toEqual(['acp-owed-5'])
    advanceTo(GIVE_UP_MS)
    expect(owedRowsNow()).toEqual([])
    expect(warn.mock.calls.some(([m]) => String(m).includes('stopped asking'))).toBe(false)
    await until(() => recovered.length === 1, 'the recovery')
  })
})

describe('the leader\'s channels start', () => {
  it('every open owed-rows item an earlier run left is recovered; items of another kind are left', async () => {
    const item = (key: string) => ({ kind: 'operation-error', severity: 'warning', title: 't', body: 'b', dedupKey: key, recoveryKey: key, category: 'Sessions', host: HOST }) as never
    await upsertNotification(item(`host-session-rows:${HOST}`))
    await upsertNotification(item('host-session-rows:farbox'))
    await upsertNotification(item(`host-session-ownership:${HOST}`))
    await resumeOwedRowWatches()
    expect(recoveredAtBoot).toHaveLength(1)
    expect([...recoveredAtBoot[0]!].sort()).toEqual(['host-session-rows:farbox', `host-session-rows:${HOST}`])
  })

  it('a hand an earlier run watched (a session with no row here) is watched again, as late: its host\'s item stays until the row lands', async () => {
    const resyncs: string[][] = []
    _setActiveLeaderSideForTesting({ resyncNow: (_h: string, sids: readonly string[]) => { resyncs.push([...sids]) } } as unknown as LeaderSide)
    await answered('acp-owed-11')
    const item = (key: string) => ({ kind: 'operation-error', severity: 'warning', title: 't', body: 'b', dedupKey: key, recoveryKey: key, category: 'Sessions', host: HOST }) as never
    await upsertNotification(item(`host-session-rows:${HOST}`))
    await upsertNotification(item('host-session-rows:farbox'))
    await resumeOwedRowWatches()
    expect(owedRowsNow()).toEqual([{ host: HOST, sid: 'acp-owed-11', overdue: true, givenUp: false }])
    expect(resyncs).toEqual([['acp-owed-11']])
    expect(recoveredAtBoot).toEqual([['host-session-rows:farbox']])
    // Its host's item is rebuilt at once with the session it still owes.
    await until(() => raised.length === 1, 'the rebuilt item')
    expect(raised[0]).toMatchObject({ key: `host-session-rows:${HOST}`, host: HOST })
    // The row lands; the watch's next check (1 s on) recovers the host's item.
    expect((await bornRow('acp-owed-11')).written).toEqual(['acp-owed-11'])
    await vi.waitFor(() => expect(recovered).toEqual([`host-session-rows:${HOST}`]), { timeout: 5_000 })
  })

  it('a seeded session whose leader row exists is watched again when no hand-over of it is pending; one with a pending hand-over, or deleted here, is not', async () => {
    _setActiveLeaderSideForTesting({ resyncNow: () => {} } as unknown as LeaderSide)
    for (const [sid, task] of [['50000000-0000-4000-8000-0000000000b1', 't-seed-1'], ['50000000-0000-4000-8000-0000000000b2', 't-seed-2'], ['50000000-0000-4000-8000-0000000000b3', 't-seed-3']] as const) {
      await createSessionRecord(sid, task, 'p', '/w', { host: HOST, title: 'Seeded', initialProcessStatus: 'idle' })
      await handStart(HOST, sid, { taskId: task })
    }
    // The second start's answer has not come: its hand-over mark stands, and its own path watches it.
    writeHandOverMark({ sid: '50000000-0000-4000-8000-0000000000b2', host: HOST, kind: 'start', since: Date.now() })
    // The third was deleted here, and the host has not answered the delete: its row is owed to no one.
    noteLeaderDrop(getDb()!, '50000000-0000-4000-8000-0000000000b3', HOST)
    await resumeOwedRowWatches()
    expect(owedRowsNow().map((w) => w.sid)).toEqual(['50000000-0000-4000-8000-0000000000b1'])
  })

  it('a stop while a resume still reads leaves it all undone: nothing armed, asked or recovered', async () => {
    const resyncs: string[][] = []
    _setActiveLeaderSideForTesting({ resyncNow: (_h: string, sids: readonly string[]) => { resyncs.push([...sids]) } } as unknown as LeaderSide)
    await answered('acp-owed-12')
    await upsertNotification({ kind: 'operation-error', severity: 'warning', title: 't', body: 'b', dedupKey: 'host-session-rows:farbox', recoveryKey: 'host-session-rows:farbox', category: 'Sessions', host: 'farbox' } as never)
    const resuming = resumeOwedRowWatches()
    stopOwedRowWatches()
    await resuming
    expect(owedRowsNow()).toEqual([])
    expect(resyncs).toEqual([])
    expect(recoveredAtBoot).toEqual([])
    await tick()
    expect(raised).toEqual([])
  })

  it('a host a watch of this run already said late is left to that watch', async () => {
    await answered('acp-owed-6')
    watchOwedRow(HOST, 'acp-owed-6', deps())
    advanceTo(30_000)
    await upsertNotification({ kind: 'operation-error', severity: 'warning', title: 't', body: 'b', dedupKey: `host-session-rows:${HOST}`, recoveryKey: `host-session-rows:${HOST}`, category: 'Sessions', host: HOST } as never)
    await resumeOwedRowWatches()
    expect(recoveredAtBoot).toEqual([])
  })

  it('reads the store once, off the loop thread: no synchronous store read in a leader\'s start', () => {
    // A leader's start on a cold store holds the loop with every sync read it makes
    // (tests/core/session-store-boot-budget.test.ts): the hands come from one read off the loop, and
    // the watches it arms are not read again when they start.
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/core/session-channel/answered-rows.ts'), 'utf8')
    const start = src.indexOf('export async function resumeOwedRowWatches')
    const body = src.slice(start, src.indexOf('\n}\n', start))
    expect(start).toBeGreaterThan(0)
    expect(body).toContain('await readSessionRowsOffLoop(OWED_HANDS_SQL')
    for (const sync of ['getDb(', 'handsNow(', 'handOverMarkStands(', 'storeState(', 'stateOf(', 'prepare(', 'prepared(', 'getSessionByClaudeId(']) expect(body, sync).not.toContain(sync)
    expect(body).toContain('{ overdue: true, owed: true }')
  })
})
