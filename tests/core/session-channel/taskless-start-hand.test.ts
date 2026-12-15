/**
 * A start with no task (a subagent lane) on a host that names the session id itself: the leader keeps
 * an open hand with no task, the host keeps that hand for the start (host-port.ts StartBundles
 * putHand / handFor) and echoes it on the start's born row, and the leader admits that row at once
 * (handed-sessions.ts handForNewSession: a hand with no task admits a row with none).
 *
 * 2026-12-15: putHand dropped a hand with no task id and handFor answered undefined for one, so the
 * born row of every task-less start went with no echo, was refused, and the session showed on the
 * leader only once the start's answer made it ask for the row (6 s late). Real here: the host's
 * StartBundles, emitter, fact log and channel, the leader's channel, apply and store; only the bus
 * consumers of the leader are stubs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-taskless-start-hand'))

import { _resetSessionTrackerForTesting, applyHostChannelBatch, type HostChannelBatch, type HostChannelBatchResult } from '../../../src/core/session-tracker.js'
import { closeDb, sessionJudgeInStore } from '../../../src/core/session-db.js'
import { handStart, handsNow, settleAnswer } from '../../../src/core/session-channel/handed-sessions.js'
import { _resetRefusedSessionsForTesting } from '../../../src/core/session-channel/refused-sessions.js'
import { FactLog } from '../../../src/core/session-channel/fact-log.js'
import { HostChannel, attachLeaderChannel, type ChannelFrame, type ChannelLink } from '../../../src/core/session-channel/channel.js'
import { createHostEmitter, type HostEmitter } from '../../../src/core/session-channel/host-emitter.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { createLeaderApply } from '../../../src/core/session-channel/leader-apply.js'
import type { LeaderSideDeps } from '../../../src/core/session-channel/leader-side.js'
import { EventBus, EventNames } from '../../../src/core/event-bus.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import type { SessionRecord } from '../../../src/core/types.js'

const HOST = 'marina-box'
const SID = 'acp-0f0e0d0c0b0a'
const STRAY = 'acp-5a5a5a5a5a5a'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await tick(2) }
}

let dir = ''
let log: FactLog
let emitter: HostEmitter | null = null
let rowFn: ((row: SessionRecord) => void) | null = null
/** Closes both ends of the link (no frame or ack goes after a test). */
let cut: (() => void) | null = null
const results: HostChannelBatchResult[] = []
const emitted: string[] = []
const asked: string[][] = []

function row(sid: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: sid, taskId: '', project: 'p', process_status: 'running', mode: 'default', host: HOST, judge: 'host',
    startedAt: '2026-12-15T00:00:00.000Z', lastActiveAt: '2026-12-15T00:00:00.000Z', messageCount: 0, title: 'Lane', ...over,
  } as SessionRecord
}

/** The host's side (bundles, emitter, channel) linked to the leader's, frames delivered in order. */
async function linked(bundles: StartBundles): Promise<void> {
  const host = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [] })
  emitter = createHostEmitter({
    log, channel: host, hostKey: HOST, ownRows: async () => [], bus: new EventBus(),
    rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
    handOf: (r) => bundles.handFor(r.taskId, r.claudeSessionId),
  })
  await emitter.start()
  const deps = {
    applyBatch: async (b: HostChannelBatch) => { const r = await applyHostChannelBatch(b); results.push(r); return r },
    noteHostJudged: () => {}, noteLive: () => {}, noteRename: () => {}, noteBorn: () => {},
    emit: (name: string) => { emitted.push(name) },
    ownerOf: (sid: string) => sessionJudgeInStore(sid)?.host ?? null,
    log: () => {},
  } as unknown as LeaderSideDeps
  const apply = createLeaderApply(deps, { askResync: (_h, sids) => { asked.push([...sids]) }, refuseRevoked: () => {}, isRevoked: () => false, taskOf: () => undefined })
  let hostSide: ReturnType<HostChannel['attach']> | null = null
  let up = true
  cut = () => { if (!up) return; up = false; hostSide?.onClose(); leader.onClose() }
  const toLeader: ChannelLink = { send: (f: ChannelFrame) => { if (up) queueMicrotask(() => { if (up) leader.onFrame(f) }) }, close: () => cut?.() }
  const toHost: ChannelLink = { send: (f: ChannelFrame) => { if (up) queueMicrotask(() => { if (up) hostSide!.onFrame(f) }) }, close: () => cut?.() }
  let caughtUp = false
  const leader = attachLeaderChannel(toHost, {
    walnutId: 'w1', hostId: HOST, permit: () => ({ permitNumber: 0, epoch: 1 }), ackEveryMs: 1,
    loadCursor: async () => null,
    apply: (h, recs, next) => apply.applyRecs(h, recs, next),
    applyRows: (h, rows, next, frame) => apply.applyRows(h, rows, next, frame),
    onCaughtUp: () => { caughtUp = true },
  })
  hostSide = host.attach(toLeader)
  await until(() => caughtUp, 'the link to catch up')
}

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetRefusedSessionsForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'taskless-hand-'))
  log = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
  results.length = 0
  emitted.length = 0
  asked.length = 0
  rowFn = null
})
afterEach(async () => {
  cut?.()
  cut = null
  emitter?.stop()
  emitter = null
  await log.flush()
  await log.close()
  await fsp.rm(dir, { recursive: true, force: true })
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('a task-less host start whose born row beats the start\'s answer', () => {
  it('is applied at once under its hand, with no refusal, and its answer then finds the row', async () => {
    const hand = await handStart(HOST, null, { taskId: '' })
    expect(hand).toMatch(/^[0-9a-f]{18}$/)
    const bundles = new StartBundles()
    // The host's start route keeps the hand of a start with no task (host-routes.ts start).
    bundles.putHand('start-lane-1', '', hand)
    await linked(bundles)
    // The session's first row is written inside the start, before any answer goes back.
    await bundles.run('start-lane-1', async () => { rowFn!(row(SID)) })
    await until(() => sessionJudgeInStore(SID) !== null, 'the born row on the leader')
    expect(sessionJudgeInStore(SID)).toEqual({ host: HOST, judgedByHost: true })
    expect(results.flatMap((r) => r.refused ?? [])).toEqual([])
    expect(results.flatMap((r) => r.skipped)).toEqual([])
    expect(asked).toEqual([])
    expect(emitted).toContain(EventNames.SESSION_STARTED)
    // The hand is used up by that row; the answer that follows names a row the leader holds.
    expect(handsNow()).toEqual([])
    expect(await settleAnswer(HOST, SID, hand, { taskId: '' })).toEqual({ ok: true, row: true })
  })

  it('an unrelated task-less born row while a lane start is in flight does not take the lane\'s hand; the lane\'s row still lands at once', async () => {
    const hand = await handStart(HOST, null, { taskId: '' })
    const bundles = new StartBundles()
    bundles.putHand('start-lane-2', '', hand)
    await linked(bundles)
    // Another session with no task, written outside the lane's start: no echo, so it is refused, and the hand stays.
    rowFn!(row(STRAY))
    await until(() => results.some((r) => (r.refused ?? []).includes(STRAY)), 'the stray row refused')
    expect(sessionJudgeInStore(STRAY)).toBeNull()
    expect(handsNow()).toEqual([{ host: HOST, sid: null }])
    await bundles.run('start-lane-2', async () => { rowFn!(row(SID)) })
    await until(() => sessionJudgeInStore(SID) !== null, 'the lane\'s born row on the leader')
    expect(results.flatMap((r) => r.refused ?? [])).toEqual([STRAY])
    expect(handsNow()).toEqual([])
  })

  it('outside a start, a task-less row takes only its own start\'s hand (its id); a row of a task takes its task\'s newest', () => {
    const bundles = new StartBundles()
    bundles.putHand('start-a', '', 'aa'.repeat(9))
    expect(bundles.handFor(undefined, SID)).toBeUndefined()
    expect(bundles.handFor('', SID)).toBeUndefined()
    expect(bundles.handFor('')).toBeUndefined()
    // A seeded task-less start: its start id is its session's.
    bundles.putHand(SID, '', 'dd'.repeat(9), SID)
    expect(bundles.handFor('', SID)).toBe('dd'.repeat(9))
    // A row of a task never takes a task-less start's hand, nor the reverse.
    expect(bundles.handFor('task-1', 'x')).toBeUndefined()
    bundles.putHand('start-t', 'task-1', 'bb'.repeat(9))
    expect(bundles.handFor('task-1', 'x')).toBe('bb'.repeat(9))
    expect(bundles.handFor('', 'start-t')).toBeUndefined()
  })

  it('a sibling task-less row born inside the lane\'s own run after the lane\'s row does not take the lane\'s hand', async () => {
    const hand = await handStart(HOST, null, { taskId: '' })
    const bundles = new StartBundles()
    bundles.putHand('start-lane-3', '', hand)
    await linked(bundles)
    await bundles.run('start-lane-3', async () => { rowFn!(row(SID)); rowFn!(row(STRAY)) })
    await until(() => sessionJudgeInStore(SID) !== null && results.some((r) => (r.refused ?? []).includes(STRAY)), 'the lane\'s row in, the sibling refused')
    expect(sessionJudgeInStore(STRAY)).toBeNull()
    expect(results.flatMap((r) => r.refused ?? [])).toEqual([STRAY])
    // Unit view: the run's first task-less row is its session; the same session asks again and gets it; a sibling never does.
    const b = new StartBundles()
    b.putHand('start-x', '', 'ee'.repeat(9))
    expect(await b.run('start-x', async () => [b.handFor('', SID), b.handFor('', STRAY), b.handFor(undefined, SID)])).toEqual(['ee'.repeat(9), undefined, 'ee'.repeat(9)])
    // A seeded lane's run hands its hand only to its named session.
    b.putHand('start-y', '', 'ff'.repeat(9), 'acp-named-y')
    expect(await b.run('start-y', async () => [b.handFor('', STRAY), b.handFor('', 'acp-named-y')])).toEqual([undefined, 'ff'.repeat(9)])
  })

  it('inside a start, its own hand answers for a row of its task (none or one), never for another task', async () => {
    const bundles = new StartBundles()
    bundles.putHand('start-a', '', 'aa'.repeat(9))
    bundles.putHand('start-b', '', 'cc'.repeat(9))
    bundles.putHand('start-t', 'task-1', 'bb'.repeat(9))
    expect(await bundles.run('start-a', async () => bundles.handFor(undefined, SID))).toBe('aa'.repeat(9))
    expect(await bundles.run('start-b', async () => bundles.handFor('', SID))).toBe('cc'.repeat(9))
    expect(await bundles.run('start-a', async () => bundles.handFor('task-1', SID))).toBe('bb'.repeat(9))
    expect(await bundles.run('start-t', async () => bundles.handFor('', SID))).toBeUndefined()
  })
})
