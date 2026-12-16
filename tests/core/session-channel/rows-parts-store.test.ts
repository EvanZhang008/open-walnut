/**
 * A host's rows in parts on the leader's store: the leader's channel (channel.ts attachLeaderChannel)
 * with the real apply (leader-apply.ts, session-tracker applyHostChannelBatch) on a real store.
 *
 *   - parts and an end do what the one rows frame does: the rows written, a row the host names gone
 *     deleted, a live row it does not name marked stopped, the position at the end's upTo; and
 *     nothing of the end before it comes (the position, the deletes, the stopped marks);
 *   - a host the leader knew under another log (resume after -1): a send cut after a part keeps the
 *     stored position of the old log, so the next link asks for the rows again; a whole send of the
 *     new log deletes nothing on the host's word (the log was never known);
 *   - a refused end, then the facts after it: the link closes and the stored position never moves;
 *   - a part of an older send after a newer send's end is skipped;
 *   - the slices: a part's batch stops at its slice and says how many rows it took, writing no
 *     position; an end's batch stops at its slice with rows left and writes the position only in
 *     its last batch, every unnamed row settled once;
 *   - a link closed or replaced while its part or end is between batches (review M1): it starts no
 *     batch after, and the next link's applies start after its last one, so an older row never
 *     lands over a newer link's, and a row only the newer link named is never marked stopped; none
 *     after the leader side stops and the store closes;
 *   - a start handed out while an end is between batches is kept (review M2).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-rows-parts-store'))

import { _resetSessionTrackerForTesting, applyHostChannelBatch, getSessionByClaudeId, listSessions } from '../../../src/core/session-tracker.js'
import { applyHanded } from '../../helpers/handed-rows.js'
import { handStart } from '../../../src/core/session-channel/handed-sessions.js'
import { closeDb, loadChannelCursor } from '../../../src/core/session-db.js'
import { attachLeaderChannel, nextTurn, type ChannelFrame } from '../../../src/core/session-channel/channel.js'
import { updateSessionRecord } from '../../../src/core/session-tracker.js'
import { writingAsHost } from '../../../src/core/sessions/session-row-owner.js'
import { eventually } from '../../helpers/wall-clock-cures.js'
import { createLeaderApply } from '../../../src/core/session-channel/leader-apply.js'
import { _resetRowsSnapshotForTesting } from '../../../src/core/session-channel/rows-snapshot.js'
import type { LeaderSideDeps } from '../../../src/core/session-channel/leader-side.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import type { SessionRecord } from '../../../src/core/types.js'

const HOST = 'devbox'
const born = (sid: string, extra: Partial<SessionRecord> = {}): Record<string, unknown> => ({
  claudeSessionId: sid, taskId: '', project: 'p', process_status: 'idle', mode: 'default', host: HOST, judge: 'host',
  startedAt: '2026-12-10T00:00:00.000Z', lastActiveAt: '2026-12-10T00:00:00.000Z', messageCount: 3, title: 'From host',
  statusRevision: 1, statusUpdatedAt: '2026-12-10T00:00:00.000Z', ...extra,
})
const rowOf = (sid: string, extra: Partial<SessionRecord> = {}) => born(sid, extra) as unknown as SessionRecord

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetRowsSnapshotForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  // The host's rows here, under log L1 at 4: two idle, one running, one the host removed since.
  await applyHanded({ hostId: HOST, rows: [
    { sid: 'own-0', born: true, patch: born('own-0'), seq: 1 },
    { sid: 'own-1', born: true, patch: born('own-1'), seq: 2 },
    { sid: 'own-live', born: true, patch: born('own-live', { process_status: 'running', pid: 4242 }), seq: 3 },
    { sid: 'own-gone', born: true, patch: born('own-gone'), seq: 4 },
  ], renames: [], cursor: { logId: 'L1', seq: 4 } })
  await handStart(HOST, 'new-1', { taskId: '' })
  await listSessions()
})
afterEach(() => {
  closeDb()
  _resetSessionTrackerForTesting()
})

/**
 * The leader's channel of HOST with the real apply; `closed` gets the reasons it closed the link
 * with, `batches` counts its store batches. `o.after`: the link before it (leader-side.ts bind);
 * `o.applyBatch` wraps the store's; `o.inFlight`: the starts in flight.
 */
function leaderLink(o: { after?: { side: { idle(): Promise<void> } }; applyBatch?: typeof applyHostChannelBatch; inFlight?: Set<string> } = {}) {
  const closed: string[] = []
  const sent: ChannelFrame[] = []
  let batches = 0
  const deps = {
    applyBatch: (b: Parameters<typeof applyHostChannelBatch>[0]) => { batches++; return (o.applyBatch ?? applyHostChannelBatch)(b) },
    noteHostJudged: () => {},
    log: () => {},
    emit: () => {},
    // A copy at each read, as host-handover.ts hostStartsInFlight answers.
    ...(o.inFlight ? { startsInFlight: () => new Set(o.inFlight) } : {}),
  } as unknown as LeaderSideDeps
  const apply = createLeaderApply(deps, { askResync: () => {}, refuseRevoked: () => {}, isRevoked: () => false, taskOf: () => undefined })
  const side = attachLeaderChannel({ send: (f) => sent.push(f), close: (w) => closed.push(w ?? '') }, {
    walnutId: 'w1', hostId: HOST, permit: () => ({ permitNumber: 0, epoch: 1 }),
    loadCursor: async (h) => loadChannelCursor(h),
    apply: apply.applyRecs, applyRows: apply.applyRows, applyRowsPart: apply.applyRowsPart, applyRowsEnd: apply.applyRowsEnd,
    ...(o.after ? { after: o.after.side.idle() } : {}),
  })
  return { side, closed, sent, batches: () => batches }
}

/** Until `cond` holds (the test's own timeout bounds it). */
const until = (cond: () => boolean | Promise<boolean>): Promise<void> => eventually('the store to reach the state', cond, undefined, 1)

const part = (logId: string, rowsAt: number, k: number, rows: SessionRecord[], rid = 'r1'): ChannelFrame => ({ ch: 'sf', op: 'rows-part', rid, k, logId, rowsAt, rows })
const end = (logId: string, rowsAt: number, upTo: number, parts: number, count: number, gone: string[] = [], rid = 'r1'): ChannelFrame => ({ ch: 'sf', op: 'rows-end', rid, parts, count, upTo, rowsAt, logId, gone })

describe('a host\'s rows in parts on the leader\'s store', () => {
  it('parts and an end do what the one frame does, and nothing of the end comes before it', async () => {
    const l = leaderLink()
    l.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 900 })
    await l.side.idle()
    l.side.onFrame(part('L1', 900, 0, [rowOf('own-0', { messageCount: 7 }), rowOf('own-1')]))
    l.side.onFrame(part('L1', 900, 1, [rowOf('new-1')]))
    await l.side.idle()
    expect((await getSessionByClaudeId('own-0'))?.messageCount).toBe(7)
    expect((await getSessionByClaudeId('new-1'))?.claudeSessionId).toBe('new-1')
    // Before the end: the position, the deletes and the stopped marks wait.
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 4 })
    expect((await getSessionByClaudeId('own-live'))?.process_status).toBe('running')
    expect(await getSessionByClaudeId('own-gone')).toBeTruthy()
    l.side.onFrame(end('L1', 900, 399, 2, 3, ['own-gone']))
    await l.side.idle()
    expect(l.closed).toEqual([])
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 399 })
    expect(await getSessionByClaudeId('own-gone')).toBeNull()
    expect(await getSessionByClaudeId('own-live')).toMatchObject({ process_status: 'stopped', status_reason: 'orphan_no_pid' })
    expect((await getSessionByClaudeId('own-1'))?.process_status).toBe('idle')
  })

  it('a host under a log the leader never knew: a send cut after a part keeps the old position; a whole one deletes nothing on the host\'s word', async () => {
    const first = leaderLink()
    first.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L2', floor: 1, head: 50 })
    await first.side.idle()
    expect(first.sent[0]).toMatchObject({ op: 'resume', after: -1 })
    first.side.onFrame(part('L2', 50, 0, [rowOf('own-0'), rowOf('own-1')]))
    await first.side.idle()
    first.side.onClose()
    // The old log's position stands: the next link is again a host of an unknown log, its rows first.
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 4 })
    const second = leaderLink()
    second.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L2', floor: 1, head: 50 })
    await second.side.idle()
    expect(second.sent[0]).toMatchObject({ op: 'resume', after: -1 })
    second.side.onFrame(part('L2', 50, 0, [rowOf('own-0'), rowOf('own-1')], 'r2'))
    second.side.onFrame(end('L2', 50, 50, 1, 2, ['own-gone'], 'r2'))
    await second.side.idle()
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L2', seq: 50 })
    // Named gone under a log the leader never knew: kept (rows-snapshot.ts), not deleted.
    expect(await getSessionByClaudeId('own-gone')).toBeTruthy()
    expect((await getSessionByClaudeId('own-live'))?.process_status).toBe('stopped')
  })

  it('a refused end, then the facts after it: the link is closed and the stored position never moves', async () => {
    const l = leaderLink()
    l.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 900 })
    await l.side.idle()
    l.side.onFrame(part('L1', 900, 0, [rowOf('own-0')]))
    // A part lost on the way (a host fault): the end names two.
    l.side.onFrame(end('L1', 900, 399, 2, 2, ['own-gone']))
    l.side.onFrame({ ch: 'sf', op: 'facts', replay: true, recs: [400, 401].map((seq) => ({ seq, sid: 'own-0', name: 'row', data: { patch: { messageCount: seq } }, at: Date.now() })) })
    await l.side.idle()
    expect(l.closed).toEqual(['rows_end_mismatch'])
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 4 })
    expect((await getSessionByClaudeId('own-0'))?.messageCount).toBe(3)
    expect(await getSessionByClaudeId('own-gone')).toBeTruthy()
    expect((await getSessionByClaudeId('own-live'))?.process_status).toBe('running')
  })

  it('a part of an older send after a newer send\'s end is skipped', async () => {
    const newer = leaderLink()
    newer.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 900 })
    await newer.side.idle()
    newer.side.onFrame(part('L1', 900, 0, [rowOf('own-0', { messageCount: 9 })]))
    newer.side.onFrame(end('L1', 900, 399, 1, 1))
    await newer.side.idle()
    // A part of a link the newer one replaced, its rows as of 800.
    const older = leaderLink()
    older.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 800 })
    await older.side.idle()
    older.side.onFrame(part('L1', 800, 0, [rowOf('own-0', { messageCount: 8 })], 'r0'))
    await older.side.idle()
    expect((await getSessionByClaudeId('own-0'))?.messageCount).toBe(9)
  })
})

describe('the slices of a part and an end', () => {
  it('a part\'s batch stops at its slice, says how many rows it took, and writes no position', async () => {
    const rows = ['own-0', 'own-1', 'new-1'].map((sid) => ({ sid, born: true, patch: born(sid, { messageCount: 11 }) }))
    const r = await applyHostChannelBatch({ hostId: HOST, rows, renames: [], cursor: { logId: 'L1', seq: 900 }, part: { at: 900, sliceMs: 0 } })
    expect(r.taken).toBe(1)
    expect(r.written).toEqual(['own-0'])
    expect((await getSessionByClaudeId('own-1'))?.messageCount).toBe(3)
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 4 })
  })

  it('an end\'s batches settle each unnamed row once, and only the last one writes the position', async () => {
    for (let i = 0; i < 5; i++) await applyHanded({ hostId: HOST, rows: [{ sid: `live-${i}`, born: true, patch: born(`live-${i}`, { process_status: 'running', pid: 100 + i }), seq: 5 + i }], renames: [], cursor: { logId: 'L1', seq: 5 + i } })
    const named = new Set(['own-0', 'own-1'])
    const orphaned: string[] = []
    const removed: string[] = []
    let batches = 0
    let ids: string[] | undefined
    for (;;) {
      const r = await applyHostChannelBatch({ hostId: HOST, rows: [], renames: [], cursor: { logId: 'L1', seq: 399 }, snapshot: { at: 900, gone: ['own-gone'], named, ...(ids ? { ids } : {}), sliceMs: 0 } })
      batches++
      expect(r.settled).toBe(1)
      orphaned.push(...(r.orphaned ?? []))
      removed.push(...r.removed)
      if (!r.more) break
      ids = r.rest
      expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 9 })
    }
    // own-live, own-gone and the five live rows: one a batch.
    expect(batches).toBe(7)
    expect(removed).toEqual(['own-gone'])
    expect(orphaned.sort()).toEqual(['live-0', 'live-1', 'live-2', 'live-3', 'live-4', 'own-live'])
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 399 })
  })
})

describe('a link closed or replaced while its rows apply (review M1, M2)', () => {
  const xs = Array.from({ length: 60 }, (_, i) => `x-${i}`)
  /** The older link's store batches, each 20 turns of the loop later: it is still between batches when the newer link comes. */
  const slow = async (b: Parameters<typeof applyHostChannelBatch>[0]) => { for (let i = 0; i < 20; i++) await nextTurn(); return applyHostChannelBatch(b) }
  beforeEach(async () => { for (const sid of [...xs, 'started-1']) await handStart(HOST, sid, { taskId: '' }) })

  it('a part between batches: the old link writes no row after it went, and every row is the newer link\'s', async () => {
    const a = leaderLink({ applyBatch: slow })
    a.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 800 })
    await a.side.idle()
    a.side.onFrame(part('L1', 800, 0, xs.map((sid) => rowOf(sid, { messageCount: 8 }))))
    await until(async () => (await getSessionByClaudeId('x-0')) !== null)
    // Replaced (leader-side.ts adopt: the old link's channel closes, the new one binds after it).
    a.side.onClose()
    const b = leaderLink({ after: a })
    b.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 900 })
    // The host's rows come after the newer link's resume.
    await until(() => b.sent.some((f) => f.op === 'resume'))
    // The newer link's rows, the last first: an old batch after it would land over them.
    b.side.onFrame(part('L1', 900, 0, [...xs].reverse().map((sid) => rowOf(sid, { messageCount: 9 })), 'r2'))
    await b.side.idle()
    await a.side.idle()
    const counts = await Promise.all(xs.map(async (sid) => (await getSessionByClaudeId(sid))?.messageCount))
    expect(counts).toEqual(xs.map(() => 9))
  })

  it('an end between batches: the old link marks no row stopped after it went, so a session only the newer link named stays running', async () => {
    await applyHanded({ hostId: HOST, rows: Array.from({ length: 40 }, (_, i) => ({ sid: `live-${i}`, born: true, patch: born(`live-${i}`, { process_status: 'running', pid: 100 + i }), seq: 5 + i })), renames: [], cursor: { logId: 'L1', seq: 44 } })
    const a = leaderLink({ applyBatch: slow })
    a.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 800 })
    await a.side.idle()
    // A send of no rows (the host lost them): every row of it here is unnamed, settled a few a batch.
    a.side.onFrame(end('L1', 800, 399, 0, 0))
    await until(() => a.batches() >= 1)
    a.side.onClose()
    const b = leaderLink({ after: a })
    b.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 900 })
    // The host's rows come after the newer link's resume.
    await until(() => b.sent.some((f) => f.op === 'resume'))
    // The host started started-1 after the older link's rows were taken: only the newer link names it.
    b.side.onFrame(part('L1', 900, 0, [rowOf('started-1', { process_status: 'running', pid: 5151 })], 'r2'))
    await b.side.idle()
    await a.side.idle()
    expect(await getSessionByClaudeId('started-1')).toMatchObject({ process_status: 'running', pid: 5151 })
    // The older link stopped part way: some of its unnamed rows are left as they were.
    const left = await Promise.all(Array.from({ length: 40 }, async (_, i) => (await getSessionByClaudeId(`live-${i}`))?.process_status))
    expect(left.filter((st) => st === 'running').length).toBeGreaterThan(0)
  })

  it('no batch starts after the leader side stops and the store closes', async () => {
    const a = leaderLink({ applyBatch: slow })
    a.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 800 })
    await a.side.idle()
    a.side.onFrame(part('L1', 800, 0, xs.map((sid) => rowOf(sid, { messageCount: 8 }))))
    await until(async () => (await getSessionByClaudeId('x-0')) !== null)
    // leader-side.ts stop closes each link's channel; the server closes the store after.
    a.side.onClose()
    const at = a.batches()
    closeDb()
    // Its chain ends: the batch under way when it closed ends as it began, and none starts after it.
    await a.side.idle()
    expect(a.batches() - at).toBe(0)
    expect((await getSessionByClaudeId('x-59'))).toBeNull()
  })

  it('a start handed out while an end is between batches is kept, not marked stopped (M2)', async () => {
    await applyHanded({ hostId: HOST, rows: Array.from({ length: 6 }, (_, i) => ({ sid: `live-${i}`, born: true, patch: born(`live-${i}`, { process_status: 'running', pid: 100 + i }), seq: 5 + i })), renames: [], cursor: { logId: 'L1', seq: 10 } })
    const inFlight = new Set<string>()
    let calls = 0
    const l = leaderLink({
      inFlight,
      applyBatch: async (b) => {
        const r = await applyHostChannelBatch(b)
        // After the end's first batch: the leader hands a start to the host and seeds its row.
        if (b.snapshot && ++calls === 1) {
          inFlight.add('started-1')
          await applyHanded({ hostId: HOST, rows: [{ sid: 'started-1', born: true, patch: born('started-1', { process_status: 'running', pid: 777 }) }], renames: [], cursor: { logId: 'L1', seq: 10 } })
        }
        return r
      },
    })
    l.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 800 })
    await l.side.idle()
    l.side.onFrame(end('L1', 800, 399, 0, 0))
    await l.side.idle()
    expect(calls).toBeGreaterThan(1)
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 399 })
    expect((await getSessionByClaudeId('started-1'))).toMatchObject({ process_status: 'running', pid: 777 })
    expect((await getSessionByClaudeId('live-5'))?.process_status).toBe('stopped')
  })
  /** Live rows of HOST, a part of whose end runs a batch at a time; `between` runs after the end's first batch, given its `rest`. */
  async function endWith(between: (rest: readonly string[]) => Promise<void>, inFlight = new Set<string>()) {
    await applyHanded({ hostId: HOST, rows: Array.from({ length: 8 }, (_, i) => ({ sid: `live-${i}`, born: true, patch: born(`live-${i}`, { process_status: 'running', pid: 100 + i }), seq: 5 + i })), renames: [], cursor: { logId: 'L1', seq: 12 } })
    let calls = 0
    const l = leaderLink({
      inFlight,
      applyBatch: async (b) => {
        const r = await applyHostChannelBatch(b)
        if (b.snapshot && ++calls === 1) await between(r.rest ?? [])
        return r
      },
    })
    l.side.onFrame({ ch: 'sf', op: 'hello', walnutId: 'w1', hostId: HOST, logId: 'L1', floor: 400, head: 800 })
    await l.side.idle()
    l.side.onFrame(end('L1', 800, 399, 0, 0))
    await l.side.idle()
    expect(calls).toBeGreaterThan(1)
    expect(loadChannelCursor(HOST)).toEqual({ logId: 'L1', seq: 399 })
  }
  /** A live row the end's first batch left for a later one. */
  const laterLive = (rest: readonly string[]): string => rest.filter((id) => id.startsWith('live-')).at(-1)!

  it('a resume handed out between batches, of a row the end already listed, is kept (M2: the starts in flight read by each batch)', async () => {
    const inFlight = new Set<string>()
    let resumed = ''
    await endWith(async (rest) => { resumed = laterLive(rest); inFlight.add(resumed) }, inFlight)
    expect(resumed).not.toBe('')
    expect(await getSessionByClaudeId(resumed)).toMatchObject({ process_status: 'running' })
  })

  it('a row the end listed that moved to another host between batches is not touched (review round 2, N1)', async () => {
    let moved = ''
    await endWith(async (rest) => {
      moved = laterLive(rest)
      // Resumed on another host: its row is that host's now (host-handover.ts handStartToHost).
      await writingAsHost(() => updateSessionRecord(moved, { host: 'otherbox' }))
    })
    expect(moved).not.toBe('')
    expect(await getSessionByClaudeId(moved)).toMatchObject({ host: 'otherbox', process_status: 'running' })
  })
})
