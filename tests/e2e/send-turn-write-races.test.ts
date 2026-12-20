/**
 * A writer that comes in while the runner's stamped turn-end write waits for the store's write
 * lock (another process holds it when the turn ends) is not undone by the turn-end status commit.
 *
 * The turn-end status commit waits for the runner's write and decides on the row it left: when
 * the row holds its values it writes nothing, and when it must write it yields every field
 * another writer changed since that row. On trunk the commit's own write was queued right behind
 * the runner's, so a writer that came in meanwhile came after it and stood.
 *
 * Server, socket and recorders: tests/helpers/send-turn-writes.ts. The write counts of one send
 * and its turn: tests/e2e/send-turn-session-writes.test.ts.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import * as tracker from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'
import { EventNames } from '../../src/core/event-bus.js'
import { markSnapshotCovered, setSnapshotModeForTests } from '../../src/core/session-snapshot-gate.js'
import { settleBackgroundWork } from '../helpers/background-work.js'
import { holdWriteLock } from '../helpers/session-write-lock-holder.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import type { SessionRecord } from '../../src/core/types.js'
import {
  connectWs, gated, isInitCommit, isSendCommit, recordNeedActionEvents, recordRowWrites, recordStatusEvents, sendAndTurn, startedSession, useSendTurnServer, watchBus,
} from '../helpers/send-turn-writes.js'

useSendTurnServer(['send-writes-race', 'send-writes-race-mode', 'send-writes-next-turn', 'send-writes-race-error', 'send-writes-own-commits'])

describe('a write that comes in while the runner\'s turn-end write waits for the lock', () => {
  /**
   * The runner's stamped turn-end write waits for the store's write lock (another process holds
   * it when the turn ends); meanwhile `later` is written, and it lands right behind that write,
   * before the turn-end status commit decides (the handed-over write settles once it is in). On
   * trunk the commit's own write was queued right behind the runner's, so `later` came after it
   * and stood; the commit must not put its older values over `later`'s.
   */
  async function writeThatComesIn(taskId: string, later: Partial<SessionRecord>, opts: { enforce?: boolean; activity?: string; fails?: boolean } = {}): Promise<{ row: SessionRecord; needAction: Array<Record<string, unknown>> }> {
    setSnapshotModeForTests(opts.enforce ? 'enforce' : 'shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, taskId)
    if (opts.enforce) markSnapshotCovered(sessionId)
    // The store's whole snapshot is loaded, as on a running server (its lists read it).
    await tracker.listSessions()
    const needAction = recordNeedActionEvents(sessionId)

    let holder: { release: () => Promise<void> } | null = null
    let landed: Promise<unknown> | null = null
    watchBus(`test-later-${sessionId}`, EventNames.SESSION_RESULT, (d) => {
      if (d.sessionId !== sessionId || landed) return
      // After the result's handlers queued their writes (the runner's included).
      landed = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(async () => {
        const write = tracker.updateSessionRecord(sessionId, later)
        await holder!.release()
        return write
      })
    })
    const update = tracker.updateSessionRecord
    let sendCommit: Promise<unknown> | null = null
    let initCommit: Promise<unknown> | null = null
    vi.spyOn(tracker, 'updateSessionRecord').mockImplementation(((sid: string, patch: Record<string, unknown>) => {
      const done = update(sid, patch as never)
      if (sid === sessionId && isSendCommit({ patch })) sendCommit = done.catch(() => {})
      if (sid === sessionId && isInitCommit({ patch })) initCommit = done.catch(() => {})
      // The runner's stamped write settles once `later` is in, as a write queued right behind it does.
      return sid === sessionId && patch !== later && patch.status_changed_by === 'session-runner' && landed
        ? done.then((rec) => landed!.then(() => rec, () => rec))
        : done
    }) as never)
    // The init's status commit is a conditional write whose patch is a function of the row (it leaves
    // a row another writer ended since the init line: core/sessions/ended-since.ts). So is the
    // runner's stamped turn-end write (it writes no status over a row a person ended): it settles
    // once `later` is in, as the plain write above does.
    const updateConditionally = tracker.updateSessionRecordConditionally
    vi.spyOn(tracker, 'updateSessionRecordConditionally').mockImplementation(((sid: string, updates: unknown, ...rest: unknown[]) => {
      if (sid !== sessionId || typeof updates !== 'function') return (updateConditionally as (...a: unknown[]) => Promise<unknown>)(sid, updates, ...rest)
      let isInit = false
      let isRunner = false
      const done = (updateConditionally as (...a: unknown[]) => Promise<unknown>)(sid, (row: unknown) => {
        const patch = (updates as (r: unknown) => Record<string, unknown>)(row)
        isInit = isInitCommit({ fn: 'updateSessionRecordConditionally', patch, ofRow: true })
        isRunner = patch.status_changed_by === 'session-runner' && !!landed
        return patch
      }, ...rest)
      void done.then(() => { if (isInit) initCommit = done.catch(() => {}) }, () => {})
      return done.then((rec) => (isRunner ? landed!.then(() => rec, () => rec) : rec))
    }) as never)
    const { gate, message } = gated(taskId)
    await sendAndTurn(ws, sessionId, opts.fails ? `snapshot-error-turn:1500 until:${gate}` : message, {
      gate,
      ...(opts.fails ? { status: 'error' as const } : {}),
      beforeEnd: async () => {
        // Once the send's own status commit and the turn's init status commit landed (each writes
        // the session's status and activity of then). The race staged here is a writer that comes
        // after the runner's write was queued: with the session's own commits landed the runner's
        // write queues at once. Still queued, they and the runner's write land first, in their
        // order (the last test), and a staged activity must come after them to be the newest.
        await vi.waitFor(() => expect(sendCommit && initCommit).not.toBeNull(), { timeout: 10_000, interval: 5 })
        await sendCommit
        await initCommit
        if (opts.activity) await tracker.updateSessionRecord(sessionId, { activity: opts.activity })
        holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
      },
    })
    expect(landed).not.toBeNull()
    await landed
    await settleBackgroundWork()
    return { row: (await tracker.getSessionByClaudeId(sessionId))!, needAction }
  }

  it('a stop confirmed while the runner\'s turn-end write waits for the lock stands', async () => {
    const { row, needAction } = await writeThatComesIn('send-writes-race', {
      process_status: 'stopped', pid: undefined, status_reason: 'user_terminated', status_changed_by: 'user',
      last_status_change: new Date().toISOString(),
    })
    // The commit's values were already stored by the runner's write: it writes nothing, and
    // 'idle' is not put back over the stop.
    expect([row.process_status, row.status_reason, row.status_changed_by]).toEqual(['stopped', 'user_terminated', 'user'])
    expect(row.status_history?.slice(0, 2).map((t) => [t.process_status, t.reason])).toEqual([['stopped', 'user_terminated'], ['idle', 'turn_completed']])
    // Its event goes out after the stop landed, so it carries the stop, never an older idle:
    // whichever of the two events goes last, it shows the row as stored.
    expect(needAction.map((e) => [e.process_status, e.source])).toEqual([['stopped', 'session-tracker']])
  }, 60_000)

  it('the next turn\'s running that lands while the runner\'s turn-end write waits is not undone', async () => {
    const { row, needAction } = await writeThatComesIn('send-writes-next-turn', {
      process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner',
      last_status_change: new Date().toISOString(),
    })
    // On trunk the commit's no-op write went first and the next turn's running after it; the
    // commit puts no idle back over the running (no spurious running, idle, running in the history).
    expect([row.process_status, row.status_reason]).toEqual(['running', 'message_sent'])
    expect(row.status_history?.slice(0, 2).map((t) => [t.process_status, t.reason])).toEqual([['running', 'message_sent'], ['idle', 'turn_completed']])
    expect(needAction.map((e) => [e.process_status, e.source])).toEqual([['running', 'session-tracker']])
  }, 60_000)

  it('enforce mode: a status that lands while the runner\'s write of a failed turn waits keeps the text that write stored', async () => {
    // The runner's api_error write passes the gate with the first 1000 characters; the commit's
    // whole text was the gate's to strip. A stop that leaves the text lands meanwhile: the
    // commit, left without its status, must not write its 1500 characters over the 1000.
    const { row } = await writeThatComesIn('send-writes-race-error', {
      process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user',
      last_status_change: new Date().toISOString(),
    }, { enforce: true, fails: true })
    expect(row.process_status).toBe('stopped')
    expect(row.errorMessage).toMatch(/^Mock turn failed: x+$/)
    expect(row.errorMessage).toHaveLength(1000)
  }, 60_000)

  it('when the commit must write, a mode changed while the runner\'s write waited keeps its value', async () => {
    // Enforce mode, covered: the gate drops the runner's write, so the commit must clear the
    // turn's activity; the mode the stream changed meanwhile is newer than the commit's.
    const { row, needAction } = await writeThatComesIn('send-writes-race-mode', { mode: 'plan' }, { enforce: true, activity: 'plan complete' })
    // As on trunk (the commit's write, then the mode): the activity cleared, the mode kept.
    expect([row.activity ?? null, row.mode]).toEqual([null, 'plan'])
    // Its event carries the row its write left.
    expect(needAction.map((e) => [e.process_status, e.activity])).toEqual([[row.process_status, null]])
  }, 60_000)

  it('the turn\'s own status commits still waiting for the lock when it ends land before the runner\'s write', async () => {
    // The session's status commits run one after another (each enqueues its write once the one
    // before it landed), and the runner's turn-end write went straight to the lock: with the lock
    // held, an older mid-turn commit waiting behind another landed after the runner's idle, and
    // the turn-end commit, which yields every field changed since that write, kept it. The row
    // stayed 'running' with the turn's activity, and so did the last status event (review of
    // b2f690c30c..e7c86a79af, finding 1; trunk healed it by writing last, unconditionally).
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-own-commits')
    await tracker.listSessions()
    const events = recordStatusEvents(sessionId)
    const { writes } = recordRowWrites(sessionId)
    const live = sessionRunner.findSessionByClaudeId(sessionId) as unknown as { _activity?: string; emitStatusChanged(phase: string): void }

    let holder: { release: () => Promise<void> } | null = null
    let released: Promise<void> | null = null
    watchBus(`test-own-commits-${sessionId}`, EventNames.SESSION_RESULT, (d) => {
      if (d.sessionId !== sessionId || released) return
      // After the result's handlers queued their writes (the runner's included).
      released = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => holder!.release())
    })
    const { gate, message } = gated('own-commits')
    await sendAndTurn(ws, sessionId, message, {
      gate,
      beforeEnd: async () => {
        // Once the send's own status commit and the turn's init status commit landed: the init's
        // handler awaits writes before its commit, so held at the lock it would commit after the
        // turn's end with the state of then, a late write (trunk's too) that hides what this tests.
        await vi.waitFor(() => expect(writes.find(isSendCommit) && writes.find(isInitCommit)).toBeDefined(), { timeout: 10_000, interval: 5 })
        await writes.find(isSendCommit)!.done
        await writes.find(isInitCommit)!.done
        holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
        // Two of the turn's own status commits while another process holds the lock: the first
        // waits for it, the second (a plan's 'plan complete', claude-code-session.ts ExitPlanMode)
        // waits behind the first on the session's commit chain. Called on the session itself: the
        // stream lines that make such commits (a compaction, a plan, the turn's init) cannot be held
        // at the lock in a fixed order.
        live.emitStatusChanged('IN_PROGRESS')
        live._activity = 'plan complete'
        live.emitStatusChanged('IN_PROGRESS')
      },
    })
    expect(released).not.toBeNull()
    await released
    await settleBackgroundWork()

    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect([row.process_status, row.activity ?? null]).toEqual(['idle', null])
    // The last status event says what the row says.
    expect(events.at(-1)).toMatchObject({ phase: 'NEED_ACTION', process_status: 'idle', activity: null })
  }, 60_000)
})
