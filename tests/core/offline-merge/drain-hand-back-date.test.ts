/**
 * The date of a hand-back at a turn's end heard after an absence (offline-merge/hand-back-date.ts), through the real
 * drain, the real stores and the real 30 s look at the sessions; only the machines are made up. While the companion's
 * journal of the absence is unread, a task is handed back no later than the phase that ends: what its session, or a
 * person, made of it through the companion stands, whichever way the end came in. Otherwise a hand-back is dated now.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { HOST, PERSON, ago, atWork, created, ended, host, minted, moved, sid, started } from '../../helpers/garden-journal.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-hand-back-date'))

/** The link the 30 s look finds to the sessions' host. */
const link = vi.hoisted(() => ({ conn: null as unknown }))
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>(), getPooledSnapshotConnection: () => link.conn,
}))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { applySessionPhase } from '../../../src/core/phase.js'
import { applySnapshot, captureSnapshotReadGuard, _resetSnapshotApplyForTests } from '../../../src/core/session-snapshot-apply.js'
import { SessionHealthMonitor } from '../../../src/core/session-health-monitor.js'
import { closeDb } from '../../../src/core/task-db.js'
import { COMPANION_HANDOVER_HOST } from '../../../src/core/companion-journal-drain.js'
import { _handedBackAgainForTesting, _resetHandBackDateForTesting } from '../../../src/core/offline-merge/hand-back-date.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _resetJournalsReadForTesting } from '../../../src/core/offline-merge/journals-read.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { setSnapshotModeForTests } from '../../../src/core/session-snapshot-gate.js'

let companion = true
/** How often anybody asked whether a companion is set up, and for its journal. */
const asked = { configured: 0, read: 0 }
const restarted = () => { _resetHandBackDateForTesting(); _resetJournalsReadForTesting(); _resetOfflineHandoverForTesting(); _resetSnapshotApplyForTests(); setSnapshotModeForTests('enforce') }
beforeEach(() => {
  companion = true; link.conn = null; asked.configured = asked.read = 0
  _setCompanionForTesting({ configured: async () => { asked.configured++; return companion }, read: async () => { asked.read++; return null } })
  restarted(); _resetHostClocksForTesting(); _setHandoverBackoffForTesting([1, 1])
})
afterAll(() => { _setCompanionForTesting(null); _setHandoverBackoffForTesting(null); setSnapshotModeForTests(null); closeDb() })

/** What the companion kept of the absence, read to its end. */
const companionRead = async (records: Array<Record<string, unknown>> = []) => {
  await runOfflineHandover(host(records, undefined, COMPANION_HANDOVER_HOST).conn as never)
  await _handedBackAgainForTesting()
}
const phaseOf = async (t: string) => (await getTask(t)).phase
const phaseDate = async (t: string) => Date.parse((await getTask(t)).field_at?.phase ?? '')

/** A session this server ran before it went away, at work on its task since `at`. */
async function ranBefore(at = ago(90)): Promise<{ s: string; t: string }> {
  const s = sid()
  const { task } = await addTask({ title: 'Water the beds', project: 'Garden' })
  await createSessionRecord(s, task.id, 'Garden', '/srv/garden', { host: HOST } as never)
  await updateSessionRecord(s, { process_status: 'running' } as never)
  await updateTaskRaw(task.id, { phase: 'IN_PROGRESS', session_ids: [s], session_id: s } as never, { fieldTimes: { at: new Date(at).toISOString() } })
  return { s, t: task.id }
}
/** The same session, started by its host in the absence and adopted while its turn still runs. */
async function adoptedAtWork(): Promise<{ s: string; t: string }> {
  const s = sid(), t = minted()
  await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))], async () => ({ ok: true, snapshot: atWork })).conn as never)
  expect(await phaseOf(t)).toBe('IN_PROGRESS')
  return { s, t }
}
/** The connection's look at a session once its host is back. */
const reconnectPull = async (s: string) => applySnapshot(s, ended as never, 'reconnect-pull', await captureSnapshotReadGuard(s))
/** The server's own handler of a turn's end. */
const turnEnds = (s: string, t: string) => applySessionPhase(t, 'session:result', 'server.ts:session-result', { sessionId: s })
/** The 30 s look at the sessions. */
async function thirtySecondLook(s: string): Promise<void> {
  link.conn = { ...host([]).conn, hasCapability: () => true }
  const row = (await getSessionByClaudeId(s))!
  await (new SessionHealthMonitor() as unknown as { checkSnapshotPull(rows: unknown[], ctx: undefined, pool: unknown[]): Promise<void> }).checkSnapshotPull([row], undefined, [row])
}

describe('a turn\'s end heard while the companion\'s journal of the absence is unread', () => {
  it('of a session that ran before, by the connection\'s look: the task it set to wait through the companion waits', async () => {
    const { s, t } = await ranBefore()
    await reconnectPull(s)
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it('of a session adopted at work, by the turn\'s own end: the same', async () => {
    const { s, t } = await adoptedAtWork()
    await turnEnds(s, t)
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it.each(['session:error', 'reconciler'] as const)('by %s: the same', async (trigger) => {
    const { s, t } = await ranBefore()
    await applySessionPhase(t, trigger, 'test', { sessionId: s, newPhase: 'NEED_ACTION' })
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it.each([['ran before', ranBefore, reconnectPull], ['was adopted at work', adoptedAtWork, async (s: string) => { await applySnapshot(s, ended as never, 'pull-30s') }]] as const)(
    'its task, set to wait and taken up again before that end, is handed back once the journal is read: a session that %s', async (_name, made, end) => {
      const { s, t } = await made()
      await end(s)
      await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30))])
      expect(await phaseOf(t)).toBe('NEED_ACTION')
    })

  it.each([['ran before', ranBefore], ['was adopted', adoptedAtWork]] as const)(
    'the same where this server restarts between the two: the 30 s look hands it back, for a session that %s', async (_name, made) => {
      const { s, t } = await made()
      await reconnectPull(s)
      restarted()
      await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30))])
      expect(await phaseOf(t)).toBe('IN_PROGRESS')
      await thirtySecondLook(s)
      expect(await phaseOf(t)).toBe('NEED_ACTION')
    })

  it('a person took the task up again through the companion after it: that is the last word, for the read and every later look', async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))]).conn as never)
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30), PERSON)])
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
    await thirtySecondLook(s)
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
  })

  it('the same where its session had taken it up before they did, and nothing of the phase changed', async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))]).conn as never)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(50)), moved(t, 'WAITING', 'IN_PROGRESS', ago(40)), moved(t, 'IN_PROGRESS', 'IN_PROGRESS', ago(30), PERSON)])
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
    await thirtySecondLook(s)
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
  })

  it('a turn a person asked for since the return: what the session did before that does not undo its end', async () => {
    const { s, t } = await ranBefore()
    await applySessionPhase(t, 'session:input', 'session.ts:handleSend', { sessionId: s, sendSource: 'ui', reopenTerminal: true })
    await turnEnds(s, t)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })
})

describe('a turn\'s end with nothing of an absence unread', () => {
  it('the companion\'s journal is read: dated now, and nobody asks for the companion', async () => {
    await companionRead()
    const before = Date.now()
    asked.configured = asked.read = 0
    for (const end of [reconnectPull, turnEnds]) {
      const { s, t } = await ranBefore()
      await end(s, t)
      expect(await phaseOf(t)).toBe('NEED_ACTION')
      expect(await phaseDate(t)).toBeGreaterThanOrEqual(before)
    }
    expect(asked).toEqual({ configured: 0, read: 0 })
  })

  it('no companion is set up: dated now, its journal asked for by nobody', async () => {
    companion = false
    const { s, t } = await ranBefore(), before = Date.now()
    await turnEnds(s, t)
    expect(await phaseDate(t)).toBeGreaterThanOrEqual(before)
    expect(asked).toEqual({ configured: 1, read: 0 })
  })

  it('an end that moves no phase asks nothing at all', async () => {
    const { s, t } = await ranBefore()
    await turnEnds(s, t)
    asked.configured = 0
    await turnEnds(s, t)
    expect(asked).toEqual({ configured: 0, read: 0 })
  })
})
