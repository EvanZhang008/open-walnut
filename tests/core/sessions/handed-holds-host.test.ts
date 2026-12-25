/**
 * The host's half of a hold its leader handed over (src/core/sessions/handed-holds.ts
 * queueLinesOnHost, the host routes' `enqueue`): each held line is queued here under its hold, and
 * this host's own queue-after-turn sends it when this host's turn ends, the leader there or not; a
 * cold hold is put back in line in front of a line that goes now; a reason that is not one that
 * crosses is never taken as a hold. A lone quiet line of held notes (host-quiet-notes.ts) opens this
 * host's quiet turn for its row, and only when nothing else waits here.
 *
 * Real: a host replica's role and own-row writer, its queue file, the real queue-after-turn on the
 * real bus; only the runner's "is a turn running" answer is scripted.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handed-holds-host', { CLOUD_MODE: false }))

import { SESSION_QUEUE_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import * as sessionDb from '../../../src/core/session-db.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { queueLinesOnHost } from '../../../src/core/sessions/handed-holds.js'
import { startQueueAfterTurn, stopQueueAfterTurn } from '../../../src/core/sessions/queue-after-turn.js'
import { AFTER_TURN_REASON, COLD_HOLD_REASON, STOP_PARKED_REASON } from '../../../src/core/relay-fates.js'
import { buildPeerWrapper } from '../../../src/core/peers/peer-wrapper.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { frameForSource } from '../../../src/core/sessions/send-frame.js'
import { HELD_NOTES_ROW_PREFIX, isQuietTurn, noteTurnStart, quietTurnRow, resetQuietTurnsForTest, stampHostQuietFact } from '../../../src/core/sessions/quiet-turn.js'
import fs from 'node:fs'
import path from 'node:path'
import { markProcessing } from '../../../src/core/session-message-queue.js'

const KEY = 'devbox'
const OWN = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const running = new Set<string>()
const sends: Array<{ sessionId: string; source: string }> = []

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  // The store as the leader's copy made it, then this host replica's own row in it.
  sessionDb.applySessionCopy({ rows: [] })
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = KEY
  _resetServerRoleForTesting()
  sessionDb.allowOwnRowWrites(KEY)
  await tracker.createSessionRecord(OWN, '', 'Marina', '/tmp', { host: KEY, judge: 'host' } as never)
  vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid: string) => running.has(sid))
  bus.subscribe('test-host-holds-sends', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push({ sessionId: (e.data as { sessionId: string }).sessionId, source: e.source })
  }, { global: true, interest: [EventNames.SESSION_SEND] })
  await startQueueAfterTurn()
})

afterAll(async () => {
  stopQueueAfterTurn()
  bus.unsubscribe('test-host-holds-sends')
  vi.restoreAllMocks()
  sessionDb.allowOwnRowWrites(null)
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(async () => {
  await fsp.rm(SESSION_QUEUE_FILE, { force: true }).catch(() => {})
  resetCache()
  sends.length = 0
  running.clear()
  resetQuietTurnsForTest()
})

const until = async (fn: () => Promise<boolean> | boolean, ms = 8_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)) }
}

describe('a host keeps and releases the holds its leader handed it', () => {
  it('a leader\'s queue row (its envelopes, then notes and hints) is queued here as it is, never wrapped again', async () => {
    // 2026-11-24: rows whose hints sat after their envelopes read as typed words here, so this host
    // wrapped each whole as "Walnut (peer)" and the sender's envelope became escaped words.
    running.add(OWN)
    const reply = buildPeerWrapper('Done: the fix is on main.', { title: 'Review C8', shortId: '11111111', sessionId: '11111111-2222-4333-8444-555555555555', taskId: 't-review', host: 'local' })
    const notice = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'status', note: 'status changes of tasks you follow, not a work request' }, body: 'A task you follow completed.' })
    const row = `${notice}\n\n${reply}\n\n${renderHintBlock('team-guidance', 'Team guidance from Walnut VP: lessons.')}`
    for (const [id, sentBy] of [['qm-row-agent', 'agent'], ['qm-row-unmarked', undefined]] as const) {
      await queueLinesOnHost(OWN, [{ id, message: row, ...(sentBy ? { sentBy } : {}), held: { reason: AFTER_TURN_REASON } }], 'peer')
      const queued = (await getQueue(OWN)).find((m) => m.id === id)!
      expect(queued.message).toBe(row)
      expect(queued.message).not.toContain('&lt;walnut-message')
    }
    // The same row framed as a fresh send would have been wrapped whole: the case this guards.
    expect(frameForSource(row, 'peer')).toContain('&lt;walnut-message')
    // Loose words in a handed row are framed on their own; its envelopes stay as they are.
    await queueLinesOnHost(OWN, [{ id: 'qm-row-loose', message: `${reply}\nand one loose line`, sentBy: 'agent', held: { reason: AFTER_TURN_REASON } }], 'peer')
    const loose = (await getQueue(OWN)).find((m) => m.id === 'qm-row-loose')!.message
    expect(loose.startsWith(reply)).toBe(true)
    expect(loose).toContain('and one loose line')
    expect(loose).not.toContain('&lt;walnut-message')
    // Plain words an agent sent still read as an agent's, never a person's.
    await queueLinesOnHost(OWN, [{ id: 'qm-row-plain', message: 'deploy it', sentBy: 'agent', held: { reason: AFTER_TURN_REASON } }], 'peer')
    expect((await getQueue(OWN)).find((m) => m.id === 'qm-row-plain')!.message).toMatch(/^<walnut-message kind="peer-note" from="Walnut \(peer\)"/)
    running.delete(OWN)
  })

  it('a line held for the turn\'s end waits here and goes out when this host\'s turn ends', async () => {
    running.add(OWN)
    await tracker.updateSessionRecord(OWN, { process_status: 'running' })
    await queueLinesOnHost(OWN, [{ id: 'qm-after-1', message: 'next, please', sentBy: 'person', held: { reason: AFTER_TURN_REASON } }], 'queue-hold')
    expect((await getQueue(OWN)).map((m) => [m.id, m.status, m.parkedReason])).toEqual([['qm-after-1', 'parked', AFTER_TURN_REASON]])
    await new Promise((r) => setTimeout(r, 600))
    expect(sends).toEqual([])
    // The turn ends here: the host's own result event, as its runner says it.
    running.delete(OWN)
    await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
    bus.emit(EventNames.SESSION_RESULT, { sessionId: OWN, result: 'done', isError: false }, ['main-ai'], { source: 'session-runner' })
    await until(() => sends.some((s) => s.sessionId === OWN))
    expect((await getQueue(OWN)).find((m) => m.id === 'qm-after-1')?.status).not.toBe('parked')
  })

  it('a held line that names the stand-in that sent it goes out here as that stand-in\'s own send', async () => {
    // 2026-12-25: this host released every row not the person's as `api-agent`, a task's send, which
    // reopens a finished task. The line says which stand-in sent it (host-api.ts QueuedLine.standIn).
    for (const [id, standIn, source] of [
      ['qm-after-run', 'test-run', 'test-run'],
      ['qm-after-browser', 'browser-automation', 'browser-automation'],
      // An older leader's line names none, and a word this version does not know is no stand-in: a task's, as before.
      ['qm-after-older', undefined, 'api-agent'],
      ['qm-after-newer', 'something-newer', 'api-agent'],
    ] as const) {
      sends.length = 0
      running.add(OWN)
      await tracker.updateSessionRecord(OWN, { process_status: 'running' })
      await queueLinesOnHost(OWN, [{ id, message: 'Is the page up?', sentBy: 'agent', ...(standIn ? { standIn } : {}), held: { reason: AFTER_TURN_REASON } }], 'queue-hold')
      const row = (await getQueue(OWN)).find((m) => m.id === id)!
      expect([row.status, row.parkedReason, row.sentBy], id).toEqual(['parked', AFTER_TURN_REASON, 'agent'])
      if (source === 'api-agent') expect(row, id).not.toHaveProperty('standIn')
      else expect(row.standIn, id).toBe(standIn)
      running.delete(OWN)
      await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
      bus.emit(EventNames.SESSION_RESULT, { sessionId: OWN, result: 'done', isError: false }, ['main-ai'], { source: 'session-runner' })
      await until(() => sends.some((s) => s.sessionId === OWN))
      expect(sends, id).toEqual([{ sessionId: OWN, source }])
      // Its turn took the row: the next line of this test starts with an empty queue.
      await fsp.rm(SESSION_QUEUE_FILE, { force: true }).catch(() => {})
      resetCache()
    }
  })

  it('a cold hold is queued held, and a line that goes now puts it back in line in front of itself', async () => {
    await queueLinesOnHost(OWN, [{ id: 'qm-cold-1', message: 'fyi', sentBy: 'agent', held: { reason: COLD_HOLD_REASON, coldSend: { source: 'api-agent' } } }], 'queue-hold')
    const held = (await getQueue(OWN)).find((m) => m.id === 'qm-cold-1')!
    expect([held.status, held.parkedReason, held.coldSend]).toEqual(['parked', COLD_HOLD_REASON, { source: 'api-agent' }])
    await queueLinesOnHost(OWN, [{ id: 'qm-now-1', message: 'now', sentBy: 'person' }], 'mobile')
    const q = await getQueue(OWN)
    expect(q.map((m) => [m.id, m.status])).toEqual([['qm-cold-1', 'pending'], ['qm-now-1', 'pending']])
  })

  it('a reason that is not one that crosses is queued as a line that goes now, never parked', async () => {
    await queueLinesOnHost(OWN, [{ id: 'qm-odd-1', message: 'x', sentBy: 'person', held: { reason: STOP_PARKED_REASON } }], 'mobile')
    expect((await getQueue(OWN)).map((m) => [m.id, m.status])).toEqual([['qm-odd-1', 'pending']])
  })
})

describe('a quiet line of held notes its leader sends alone', () => {
  const quietLine = (n: string) => ({ id: `${HELD_NOTES_ROW_PREFIX}${n}`, message: `notes ${n}`, quiet: 'held-notes' as const })

  it('opens this host\'s quiet turn for its row: the drain takes it alone and the turn stays quiet; a resend is the same turn', async () => {
    await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
    const line = quietLine('a')
    expect(await queueLinesOnHost(OWN, [line], 'held-notes')).toEqual({ quiet: true })
    expect(quietTurnRow(OWN)).toBe(line.id)
    expect(isQuietTurn(OWN)).toBe(true)
    // The answer to the first send was lost: the leader sends it again, and it is still that quiet turn.
    expect(await queueLinesOnHost(OWN, [line], 'held-notes')).toEqual({ quiet: true })
    expect((await getQueue(OWN)).map((m) => m.id)).toEqual([line.id])
    // This host's drain lets it go alone (it is the quiet turn's own row), and the turn stays quiet.
    expect((await markProcessing(OWN)).map((m) => m.id)).toEqual([line.id])
    expect(isQuietTurn(OWN)).toBe(true)
  })

  it('declines when another row waits here, or a cold hold, or a turn runs: no quiet turn, and no cold hold put in front of it', async () => {
    await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
    await queueLinesOnHost(OWN, [{ id: 'qm-now-q', message: 'now', sentBy: 'person' }], 'mobile')
    expect(await queueLinesOnHost(OWN, [quietLine('b')], 'held-notes')).toEqual({ quiet: false })
    expect(quietTurnRow(OWN)).toBeUndefined()
    // Kept here, never lost.
    expect((await getQueue(OWN)).map((m) => m.id)).toContain(quietLine('b').id)

    await fsp.rm(SESSION_QUEUE_FILE, { force: true }).catch(() => {})
    resetCache()
    await queueLinesOnHost(OWN, [{ id: 'qm-cold-q', message: 'fyi', sentBy: 'agent', held: { reason: COLD_HOLD_REASON, coldSend: { source: 'api-agent' } } }], 'queue-hold')
    expect(await queueLinesOnHost(OWN, [quietLine('c')], 'held-notes')).toEqual({ quiet: false })
    expect(quietTurnRow(OWN)).toBeUndefined()
    expect((await getQueue(OWN)).find((m) => m.id === 'qm-cold-q')?.status).toBe('parked')

    await fsp.rm(SESSION_QUEUE_FILE, { force: true }).catch(() => {})
    resetCache()
    running.add(OWN)
    expect(await queueLinesOnHost(OWN, [quietLine('d')], 'held-notes')).toEqual({ quiet: false })
    expect(quietTurnRow(OWN)).toBeUndefined()
    running.delete(OWN)
  })

  it('the facts of its quiet turn go to the leader stamped quiet, across a raise of the turn\'s generation; a real turn\'s are not', async () => {
    await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
    const line = quietLine('s')
    expect(await queueLinesOnHost(OWN, [line], 'held-notes')).toEqual({ quiet: true })
    expect((await markProcessing(OWN)).map((m) => m.id)).toEqual([line.id])
    // The write raised the generation to 4 (no record of it); the CLI's turn start raises it to 5,
    // which the runner records (claude-code-session.ts noteQuietTurnStart).
    noteTurnStart(OWN, 5)
    const delivered = stampHostQuietFact('session:messages-delivered', { sessionId: OWN, count: 1, messageIds: [line.id], turnGen: 4 })
    const result = stampHostQuietFact('session:result', { sessionId: OWN, turnGen: 5, isError: false })
    expect(delivered).toMatchObject({ quiet: 'held-notes', turnGen: 4 })
    expect(result).toMatchObject({ quiet: 'held-notes', turnGen: 5 })
    // Every other fact of the quiet turn while it runs (a tool use, its line) is stamped too.
    expect(stampHostQuietFact('session:turn-settled', { sessionId: OWN, turnGen: 5 })).toMatchObject({ quiet: 'held-notes' })
    expect(stampHostQuietFact('session:tool-use', { sessionId: OWN, toolName: 'Bash' })).toMatchObject({ quiet: 'held-notes' })
    // Another generation's result, another row's delivery, or a fact of no quiet turn: not stamped.
    expect(stampHostQuietFact('session:result', { sessionId: OWN, turnGen: 6 })).not.toHaveProperty('quiet')
    expect(stampHostQuietFact('session:messages-delivered', { sessionId: OWN, messageIds: ['qm-other'], turnGen: 6 })).not.toHaveProperty('quiet')
    resetQuietTurnsForTest()
    expect(stampHostQuietFact('session:result', { sessionId: OWN, turnGen: 5 })).not.toHaveProperty('quiet')
    // The host's emitter, and the stand-down replay, stamp every fact they keep for the leader so.
    const boot = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/session-channel/host-boot.ts'), 'utf8')
    expect(boot).toMatch(/const stamp = \(name: string, data: unknown\): unknown => stampHostQuietFact\(name, turnEnd\(name, data\)\)/)
    expect(boot).toMatch(/standDownRef \? standDownRef\.stamp\(name, data\) : stamp\(name, data\)/)
    expect(boot).toMatch(/startStandDownSide\(\{[\s\S]{0,300}\bstamp, replay/)
  })

  it('a session whose task this host\'s copy lacks reads held for the user: a held-notes row waits for the next message', async () => {
    const { heldForUserNow } = await import('../../../src/core/sessions/held-for-user.js')
    const sid = 'cccccccc-2222-4222-8222-cccccccccccc'
    await tracker.createSessionRecord(sid, 't-not-in-copy', 'Marina', '/tmp', { host: KEY, judge: 'host' } as never)
    expect(await heldForUserNow(sid)).toBe(true)
  })

  it('a resend of a quiet row this host ran already opens no quiet turn', async () => {
    await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
    const line = quietLine('r')
    expect(await queueLinesOnHost(OWN, [line], 'held-notes')).toEqual({ quiet: true })
    // It ran and left the queue; its quiet turn ended.
    const { removeProcessed } = await import('../../../src/core/session-message-queue.js')
    await markProcessing(OWN)
    await removeProcessed(OWN, [line.id])
    resetQuietTurnsForTest()
    expect(await queueLinesOnHost(OWN, [line], 'held-notes')).toEqual({ quiet: false })
    expect(quietTurnRow(OWN)).toBeUndefined()
    expect(await getQueue(OWN)).toEqual([])
  })

  it('a quiet line with another line in its send is never carried quiet', async () => {
    await tracker.updateSessionRecord(OWN, { process_status: 'idle' })
    expect(await queueLinesOnHost(OWN, [quietLine('e'), { id: 'qm-with-e', message: 'more', sentBy: 'agent' }], 'held-notes')).toEqual({ quiet: false })
    expect(quietTurnRow(OWN)).toBeUndefined()
  })
})
