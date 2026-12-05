/**
 * The gone mark of a held row (src/core/session-channel/held-gone.ts, org/host-held-lines.ts): the
 * host's fact that starts or lets go of a row the leader handed it is marked in the store inside the
 * channel's apply transaction, beside the rows, so a leader that stops before the bus reaches the
 * ledger, or restarts between a put-back and the re-delivery, never holds that line again (review
 * 2026-12-05, M2 round 2, P5). Real sessions.sqlite in a test home, the leader side over an
 * in-memory socket to a real HostChannel and fact log. Invented bakery data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-held-gone'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { closeDb, getDb } from '../../../src/core/session-db.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { noteHostJudged, _resetJudgeOfForTesting } from '../../../src/core/sessions/judge-of.js'
import { _resetSessionTrackerForTesting, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { applyHanded } from '../../helpers/handed-rows.js'
import { HELD_KEEP_MS, forgetHeldOnHost, heldOnHost, noteHeldOnHost, noteHostReportsLines, resetHostHeldForTesting, startHostHeldLines } from '../../../src/core/org/host-held-lines.js'
import { goneIdsOf } from '../../../src/core/session-channel/held-gone.js'
import { createLeaderSide, type ChannelSocket, type LeaderSide } from '../../../src/core/session-channel/leader-side.js'
import { HostChannel, isChannelFrame } from '../../../src/core/session-channel/channel.js'
import { FactLog } from '../../../src/core/session-channel/fact-log.js'

const HOST = 'oven-box'
const SID = 'a11ce000-0000-4000-8000-00000000c0de'
const OVEN = 'th-0000000000a1'
let n = 0
const row = (words: string) => ({
  id: `qm-1796400000000-${String(++n).padStart(6, '0')}`,
  message: composeHinted(words, { before: [renderHintBlock('threads', `filed under thread ${OVEN} "Oven plan"`)], after: [] }),
  enqueuedAt: new Date(Date.UTC(2026, 11, 5, 9, 0, n)).toISOString(),
})
const born = (sid: string): Record<string, unknown> => ({
  claudeSessionId: sid, taskId: 'task-oven', project: 'Bakery', process_status: 'running', mode: 'default', host: HOST, judge: 'host',
  startedAt: '2026-12-05T09:00:00.000Z', lastActiveAt: '2026-12-05T09:00:00.000Z', messageCount: 1,
  statusRevision: 1, statusUpdatedAt: '2026-12-05T09:00:00.000Z',
})
const fact = (name: string, data: Record<string, unknown>) => bus.emit(name, { sessionId: SID, ...data }, ['*'], { source: 'host-channel' })
function turnEnd(): string {
  let trace = ''
  bus.subscribe('test-trace', (e) => { trace = e.traceId }, { global: true, interest: [EventNames.SESSION_RESULT] })
  fact(EventNames.SESSION_RESULT, { result: 'done', isError: false })
  bus.unsubscribe('test-trace')
  return trace
}
const heldIds = (trace?: string) => (heldOnHost(SID, HOST, trace).get(OVEN) ?? []).map((l) => l.id)
const table = () => getDb()!.prepare('SELECT id, gone FROM session_host_held ORDER BY id').all() as Array<{ id: string; gone: number | null }>
/** A leader restart: the ledger's memory is gone, the store stays. */
const restart = () => { resetHostHeldForTesting(); noteHostJudged(SID, HOST); noteHostReportsLines(HOST, true) }
let stop: () => void = () => {}

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetJudgeOfForTesting()
  resetHostHeldForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  getDb()
  noteHostJudged(SID, HOST)
  noteHostReportsLines(HOST, true)
  stop = startHostHeldLines()
})
afterEach(() => { stop(); resetHostHeldForTesting(); closeDb() })

describe('which host facts take held rows: one rule for the transaction and the bus reader', () => {
  it('a line\'s start, a row that left the queue at a leaving step, a cancel; nothing else', () => {
    expect(goneIdsOf('session:user-line', { rowIds: ['a', 'b'] })).toEqual(['a', 'b'])
    expect(goneIdsOf('session:queue-left', { messageIds: ['a', 'b', 'c'], exits: { a: { step: 'removed' }, b: { step: 'parked' }, c: { step: 'written' } } })).toEqual(['a', 'c'])
    expect(goneIdsOf('session:queued-cancelled', { messageIds: ['a'] })).toEqual(['a'])
    expect(goneIdsOf('session:messages-delivered', { messageIds: ['a'] })).toEqual([])
    expect(goneIdsOf('session:result', { rowIds: ['a'] })).toEqual([])
    expect(goneIdsOf('session:user-line', null)).toEqual([])
  })
})

describe('the gone mark is written with the batch', () => {
  // Review M2 round 2, P5, on the real path: the fact's batch marks the row, then the bus says it.
  it('a started row put back, the leader restarts, the row is sent again: not held again', async () => {
    await applyHanded({ hostId: HOST, rows: [{ sid: SID, born: true, patch: born(SID), seq: 1 }], renames: [], cursor: { logId: 'L1', seq: 1 } })
    const q1 = row('How many loaves?')
    await noteHeldOnHost(SID, [q1])
    await applyHanded({ hostId: HOST, rows: [], renames: [], cursor: { logId: 'L1', seq: 2 }, heldGone: [{ sid: SID, ids: [q1.id], seq: 2 }] })
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    forgetHeldOnHost(SID, [q1.id])
    restart()
    await noteHeldOnHost(SID, [q1])
    expect(heldIds(turnEnd())).toEqual([])
    expect(heldIds()).toEqual([])
    await vi.waitFor(() => { expect(table()).toEqual([{ id: q1.id, gone: expect.any(Number) }]) })
  })

  // Review M2 round 2, P5 as the reviewer wrote it: the start said on the bus alone, the restart right after it.
  it('the ledger\'s own mark of a start is in the store before the next read, so a restart right after it reads the row gone', async () => {
    const q1 = row('loaves?')
    await noteHeldOnHost(SID, [q1])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    restart()
    await noteHeldOnHost(SID, [q1])
    expect(heldIds(turnEnd())).toEqual([])
  })

  it('a batch at or below the stored position, or of a session not this host\'s, marks nothing', async () => {
    await applyHanded({ hostId: HOST, rows: [{ sid: SID, born: true, patch: born(SID), seq: 1 }], renames: [], cursor: { logId: 'L1', seq: 3 } })
    const [q1, q2] = [row('a'), row('b')]
    await noteHeldOnHost(SID, [q1, q2])
    await applyHanded({ hostId: HOST, rows: [], renames: [], cursor: { logId: 'L1', seq: 3 }, heldGone: [{ sid: SID, ids: [q1.id], seq: 2 }] })
    await applyHanded({ hostId: 'rye-box', rows: [], renames: [], cursor: { logId: 'L9', seq: 1 }, heldGone: [{ sid: SID, ids: [q2.id], seq: 1 }] })
    expect(table().map((r) => r.gone)).toEqual([null, null])
  })

  it('the leader stops after the batch commit and before the bus reaches the ledger: after the restart the row is gone', async () => {
    const q1 = row('How many loaves?')
    await noteHeldOnHost(SID, [q1])
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'held-gone-'))
    const log = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
    let side: LeaderSide | null = null
    try {
      log.append(SID, 'row', { born: true, patch: born(SID) })
      log.append(SID, 'session:user-line', { sessionId: SID, uuid: 'u1', rowIds: [q1.id] })
      const channel = new HostChannel({ log, walnutId: 'w1', hostId: HOST, ownRows: async () => [] })
      const dial = async (): Promise<ChannelSocket> => {
        let onMsg: ((t: string) => void) | null = null
        let onClose: (() => void) | null = null
        const h = channel.attach({ send: (f) => setImmediate(() => onMsg?.(JSON.stringify(f))), close: () => setImmediate(() => onClose?.()) })
        return {
          send: (text) => setImmediate(() => { const f = JSON.parse(text); if (isChannelFrame(f)) h.onFrame(f) }),
          close: () => h.onClose(),
          onMessage: (fn) => { onMsg = fn },
          onClose: (fn) => { onClose = fn },
        }
      }
      side = createLeaderSide({
        walnutId: async () => 'w1', permit: () => ({ permitNumber: 0, epoch: 1 }), switchNow: async () => () => true,
        openStream: async () => { throw new Error('in memory') }, dial,
        applyBatch: applyHanded, loadCursor: async () => null,
        // The crash seam: the leader stops before it says anything, so the ledger's reader never hears the start.
        emit: () => {},
        noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {},
        ownerOf: () => HOST, backoffMs: () => 20, log: () => {},
      })
      await side.noteHost(HOST, { connected: true, judges: true })
      await vi.waitFor(async () => {
        expect(await getSessionByClaudeId(SID)).toBeTruthy()
        expect(table()[0]?.gone).toEqual(expect.any(Number))
      }, { timeout: 8000, interval: 10 })
    } finally {
      side?.stop()
      await log.close().catch(() => {})
      await fsp.rm(dir, { recursive: true, force: true })
    }
    // Before the restart the memory still holds it (the bus never said the start)...
    expect(heldIds()).toEqual([q1.id])
    restart()
    // ...after it, the row is gone, and handed again it is not kept.
    expect(heldIds()).toEqual([])
    await noteHeldOnHost(SID, [q1])
    expect(heldIds(turnEnd())).toEqual([])
  })
})

describe('gone marks stay bounded', () => {
  const put = (id: string, kept: number, gone: number | null) =>
    getDb()!.prepare('INSERT INTO session_host_held (id, sid, thread, at, kept, gone) VALUES (?, ?, ?, ?, ?, ?)').run(id, SID, OVEN, new Date(kept).toISOString(), kept, gone)

  it('a gone mark a day old leaves on the first read after a start; a fresh one stays and keeps its row unheld', async () => {
    const now = Date.now()
    put('qm-old-gone', now - 2 * HELD_KEEP_MS, now - HELD_KEEP_MS - 1000)
    put('qm-fresh-gone', now - 2 * HELD_KEEP_MS, now - 1000)
    restart()
    expect(heldIds()).toEqual([])
    await vi.waitFor(() => { expect(table().map((r) => r.id)).toEqual(['qm-fresh-gone']) })
    await noteHeldOnHost(SID, [{ id: 'qm-fresh-gone', message: row('x').message, enqueuedAt: new Date().toISOString() }])
    expect(heldIds()).toEqual([])
  })

  it('past the cap of 20,000 gone marks the oldest leave; held rows are never cut by it', async () => {
    const now = Date.now()
    getDb()!.transaction(() => {
      for (let i = 0; i < 20_005; i++) put(`qm-gone-${String(i).padStart(5, '0')}`, now - 5000, now - 30_000 + i)
      put('qm-held', now - 5000, null)
    })()
    restart()
    expect(heldIds()).toEqual(['qm-held'])
    await vi.waitFor(() => {
      const rows = table()
      expect(rows.length).toBe(20_001)
      expect(rows.some((r) => r.id === 'qm-gone-00004')).toBe(false)
      expect(rows.some((r) => r.id === 'qm-gone-00005')).toBe(true)
    })
  })
})

describe('the file across releases', () => {
  it('a file holding the column opens again unchanged, and the ledger\'s statements without it still run on it', async () => {
    const q1 = row('a')
    await noteHeldOnHost(SID, [q1])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    await vi.waitFor(() => { expect(table()[0]?.gone).toEqual(expect.any(Number)) })
    closeDb()
    getDb()
    expect(table()).toEqual([{ id: q1.id, gone: expect.any(Number) }])
    const cols = (getDb()!.pragma('table_info(session_host_held)') as Array<{ name: string }>).map((c) => c.name)
    expect(cols).toEqual(['id', 'sid', 'thread', 'at', 'kept', 'gone'])
    // An older ledger's own statements (no gone column named): its write and its read still work.
    getDb()!.prepare('INSERT INTO session_host_held (id, sid, thread, at, kept) VALUES (?, ?, ?, ?, ?)').run('qm-older', SID, OVEN, new Date().toISOString(), Date.now())
    expect((getDb()!.prepare('SELECT id, sid, thread, at, kept FROM session_host_held WHERE kept > ?').all(0) as unknown[]).length).toBe(2)
  })
})
