/**
 * A turn's end heard before the journals of an absence are read (offline-merge/phase-under-turn-end.ts), through the
 * real drain, the real stores and the real 30 s look at the sessions; only the machines are made up. A hand-back is
 * dated when it is heard; what the session or a person made of the task before that end stands, whichever journal
 * comes first, over a restart and days later.
 */
import { describe, it, expect, vi, beforeEach, afterAll, afterEach } from 'vitest'
import { HOST, PERSON, ago, atWork, created, ended, host, minted, moved, sid, started } from '../../helpers/garden-journal.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-turn-end-phase'))

/** The link the 30 s look finds to the sessions' host. */
const link = vi.hoisted(() => ({ conn: null as unknown }))
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>(), getPooledSnapshotConnection: () => link.conn,
}))

/** A close runs as the route would leave the task; what its session shipped is not asked for. */
vi.mock('../../../src/ops/index.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../../../src/ops/index.js')>(), executeOp: async (_op: string, args: { id: string }) => { await (await import('../../../src/core/task-manager.js')).updateTask(args.id, { phase: 'COMPLETE' }); return { ok: true } } }))
vi.mock('../../../src/core/offline-merge/held-close-ships.js', async (importOriginal) => ({ ...await importOriginal<typeof import('../../../src/core/offline-merge/held-close-ships.js')>(), catchUpShips: async () => 0 }))

import { replayHeldClose } from '../../../src/core/offline-merge/held-close.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, getTask, updateTask, updateTaskRaw, updateTasksBulk } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { applySessionPhase } from '../../../src/core/phase.js'
import { applySnapshot, captureSnapshotReadGuard, _resetSnapshotApplyForTests } from '../../../src/core/session-snapshot-apply.js'
import { SessionHealthMonitor } from '../../../src/core/session-health-monitor.js'
import { syncTaskView } from '../../../src/core/private-tasks/sync-task-fields.js'
import { closeDb } from '../../../src/core/task-db.js'
import { COMPANION_HANDOVER_HOST } from '../../../src/core/companion-journal-drain.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _resetJournalsReadForTesting } from '../../../src/core/offline-merge/journals-read.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { setSnapshotModeForTests } from '../../../src/core/session-snapshot-gate.js'

let companion = true
/** How often anybody asked whether a companion is set up, and for its journal. */
const asked = { configured: 0, read: 0 }
/** Everything this server held in memory is gone; its stores are opened again. */
const restarted = () => { closeDb(); _resetJournalsReadForTesting(); _resetOfflineHandoverForTesting(); _resetSnapshotApplyForTests(); _resetHostClocksForTesting(); setSnapshotModeForTests('enforce') }
beforeEach(() => {
  companion = true; link.conn = null; asked.configured = asked.read = 0
  _setCompanionForTesting({ configured: async () => { asked.configured++; return companion }, read: async () => { asked.read++; return null } })
  restarted(); _setHandoverBackoffForTesting([1, 1])
})
afterEach(() => { vi.useRealTimers() })
afterAll(() => { _setCompanionForTesting(null); _setHandoverBackoffForTesting(null); setSnapshotModeForTests(null); closeDb() })

type Records = Array<Record<string, unknown>>
const companionRead = async (records: Records = []) => { await runOfflineHandover(host(records, undefined, COMPANION_HANDOVER_HOST).conn as never) }
const phaseOf = async (t: string) => (await getTask(t)).phase
const phaseDate = async (t: string) => Date.parse((await getTask(t)).field_at?.phase ?? '')

/** A session this server ran before it went away, at work on its task since 90 s ago. */
async function ranBefore(): Promise<{ s: string; t: string }> {
  const s = sid()
  const { task } = await addTask({ title: 'Water the beds', project: 'Garden' })
  await createSessionRecord(s, task.id, 'Garden', '/srv/garden', { host: HOST } as never)
  await updateSessionRecord(s, { process_status: 'running' } as never)
  await updateTaskRaw(task.id, { phase: 'IN_PROGRESS', session_ids: [s], session_id: s } as never, { fieldTimes: { at: new Date(ago(90)).toISOString() } })
  return { s, t: task.id }
}
/** The connection's look at a session once its host is back. */
const reconnectPull = async (s: string) => { await applySnapshot(s, ended as never, 'reconnect-pull', await captureSnapshotReadGuard(s)) }
/** The server's own handler of a turn's end; `endedAt`: when its host says it ended. */
const turnEnds = async (s: string, t: string, endedAt?: number) => { await applySessionPhase(t, 'session:result', 'server.ts:session-result', { sessionId: s, endedAt }) }

/** Each way a turn's end is heard while the companion's journal is unread: the task, handed back. */
const ENDS: Record<string, () => Promise<{ s: string; t: string }>> = {
  'adopted after its end': async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))]).conn as never)
    return { s, t }
  },
  'adopted at work, by its turn\'s own end': async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))], async () => ({ ok: true, snapshot: atWork })).conn as never)
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
    await turnEnds(s, t)
    return { s, t }
  },
  'that ran before, by the connection\'s look': async () => { const r = await ranBefore(); await reconnectPull(r.s); return r },
  'that ran before, by its turn\'s own end': async () => { const r = await ranBefore(); await turnEnds(r.s, r.t); return r },
  'that ran before, by an error': async () => { const r = await ranBefore(); await applySessionPhase(r.t, 'session:error', 'test', { sessionId: r.s }); return r },
}
const handedBack = async (how: string) => { const r = await ENDS[how]!(); expect(await phaseOf(r.t)).toBe('NEED_ACTION'); return r }

/** The 30 s look at the sessions. */
async function thirtySecondLook(s: string): Promise<void> {
  link.conn = { ...host([]).conn, hasCapability: () => true }
  const row = (await getSessionByClaudeId(s))!
  await (new SessionHealthMonitor() as unknown as { checkSnapshotPull(rows: unknown[], ctx: undefined, pool: unknown[]): Promise<void> }).checkSnapshotPull([row], undefined, [row])
}

describe.each(Object.keys(ENDS))('the turn\'s end is heard first, of a session %s', (how) => {
  it.each(['WAITING', 'TODO', 'COMPLETE'])('its task, set to %s through the companion before that, reads so', async (phase) => {
    const { t } = await handedBack(how)
    await companionRead([moved(t, 'IN_PROGRESS', phase, ago(40))])
    expect(await phaseOf(t)).toBe(phase)
  })

  it('its task, set to wait and taken up again before that, is the person\'s', async () => {
    const { t } = await handedBack(how)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await getTask(t)).toMatchObject({ phase: 'WAITING', unread: false })
    await companionRead([moved(t, 'WAITING', 'IN_PROGRESS', ago(30))])
    expect(await getTask(t)).toMatchObject({ phase: 'NEED_ACTION', unread: true })
  })
})

describe('a turn\'s end heard before the companion\'s journal is read', () => {
  const how = 'that ran before, by the connection\'s look'

  it('over a restart of this server, and the journal read in two parts with another one between them', async () => {
    const { s, t } = await handedBack(how)
    restarted()
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
    restarted()
    await companionRead([moved(t, 'WAITING', 'IN_PROGRESS', ago(30))])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    await thirtySecondLook(s)
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('with the journal read days later', async () => {
    const { t } = await handedBack(how), other = await handedBack(how)
    const records = [moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30)), moved(other.t, 'IN_PROGRESS', 'WAITING', ago(40))]
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 86_400_000 })
    restarted()
    await companionRead(records)
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    expect(await phaseOf(other.t)).toBe('WAITING')
  })

  it('a phase made before the one that ended loses', async () => {
    const { t } = await handedBack(how)
    await companionRead([moved(t, 'TODO', 'WAITING', ago(200)), moved(t, 'NEED_ACTION', 'WAITING', ago(150))])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('a phase older than one already taken loses to it', async () => {
    const { t } = await handedBack(how)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'IN_PROGRESS', 'TODO', ago(50))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it('a person took the task up again through the companion, and the turn ended after that: it is theirs again', async () => {
    const { t } = await handedBack(how)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
    await companionRead([moved(t, 'WAITING', 'IN_PROGRESS', ago(30), PERSON)])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('a person set it to work here since: their choice stands over everything older', async () => {
    const { t } = await handedBack(how)
    await updateTask(t, { phase: 'IN_PROGRESS' })
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
    await companionRead([moved(t, 'WAITING', 'TODO', ago(30))])
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
  })

  it.each([['a person', PERSON], ['its session', undefined]])('%s completed it through the companion before that: it stays complete', async (_who, by) => {
    const { t } = await handedBack(how)
    await companionRead([moved(t, 'IN_PROGRESS', 'COMPLETE', ago(40), by)])
    expect(await getTask(t)).toMatchObject({ phase: 'COMPLETE', status: 'done' })
  })

  it('a close its host held for its session before that: complete, and the person\'s again where the task was taken up after it', async () => {
    const { s, t } = await handedBack(how)
    const close = { seq: 9_001, at: ago(40), kind: 'op', op: 'task_complete', args: { id: t }, callerSid: s, closes: t, held: true, opId: 'held-garden-0001' }
    await replayHeldClose(close as never, { host: HOST, offset: 0, ctx: {}, result: { skipped: 0, replayed: 0 }, unapplied: [] } as never)
    expect(await phaseOf(t)).toBe('COMPLETE')
    expect(await phaseDate(t)).toBe(close.at)
    await companionRead([moved(t, 'COMPLETE', 'IN_PROGRESS', ago(30))])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('a turn a person asked for since the return: what the session did before that does not undo its end', async () => {
    const { s, t } = await ranBefore()
    await applySessionPhase(t, 'session:input', 'session.ts:handleSend', { sessionId: s, sendSource: 'ui', reopenTerminal: true })
    await turnEnds(s, t)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('a phase made after the end its host dates wins, and so does the next one', async () => {
    const { s, t } = await ranBefore()
    await turnEnds(s, t, ago(30))
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(20))])
    expect(await phaseOf(t)).toBe('WAITING')
    expect((await getTask(t)).turn_end).toBeUndefined()
    await companionRead([moved(t, 'WAITING', 'IN_PROGRESS', ago(10), PERSON)])
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
  })

  it('a phase made after it that is the one the row shows is dated as made: the next one wins', async () => {
    const { s, t } = await ranBefore()
    await turnEnds(s, t, ago(30))
    await companionRead([moved(t, 'IN_PROGRESS', 'NEED_ACTION', ago(20)), moved(t, 'IN_PROGRESS', 'WAITING', ago(10))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it('a wait says when it ends, as it does online', async () => {
    const { t } = await handedBack(how)
    const until = new Date(Date.now() + 3_600_000).toISOString()
    const wait = moved(t, 'IN_PROGRESS', 'WAITING', ago(40))
    await companionRead([{ ...wait, fields: { ...wait.fields, wait_until: { base: null, value: until } } }])
    expect(await getTask(t)).toMatchObject({ phase: 'WAITING', wait_until: until, unread: false })
  })
})

describe('what a row keeps of a turn\'s end', () => {
  it.each([
    ['a person\'s or a session\'s update', async (t: string) => { await updateTask(t, { phase: 'IN_PROGRESS' }) }],
    ['a raw write', async (t: string) => { await updateTaskRaw(t, { phase: 'IN_PROGRESS' }) }],
    ['a write of many rows', async (t: string) => { await updateTasksBulk([{ id: t, patch: { phase: 'IN_PROGRESS' } }]) }],
    ['a new turn', async (t: string, s: string) => { await applySessionPhase(t, 'session:input', 'test', { sessionId: s, sendSource: 'ui' }) }],
  ] as Array<[string, (t: string, s: string) => Promise<void>]>)('goes with the phase\'s next move here: %s', async (_name, move) => {
    const { s, t } = await ranBefore()
    await turnEnds(s, t)
    expect((await getTask(t)).turn_end).toBeDefined()
    await updateTask(t, { title: 'Water the far beds' })
    expect((await getTask(t)).turn_end).toBeDefined()
    await move(t, s)
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
    expect((await getTask(t)).turn_end).toBeUndefined()
  })

  it('does not go to an outside service', async () => {
    const { s, t } = await ranBefore()
    await turnEnds(s, t)
    expect(syncTaskView(await getTask(t))).not.toHaveProperty('turn_end')
  })
})

describe('a turn\'s end on an ordinary day', () => {
  it.each([['no companion is set up', false], ['a companion is set up that never answers', true]])('%s: dated now, and nobody asks for the companion', async (_name, set) => {
    companion = set
    for (const end of [reconnectPull, turnEnds] as Array<(s: string, t: string) => Promise<void>>) {
      const { s, t } = await ranBefore()
      const began = await phaseDate(t), before = Date.now()
      await end(s, t)
      const task = await getTask(t)
      expect(task).toMatchObject({ phase: 'NEED_ACTION', status: 'in_progress', unread: true })
      expect(await phaseDate(t)).toBeGreaterThanOrEqual(before)
      expect(Date.parse(task.phase_changed_at!)).toBeGreaterThanOrEqual(before)
      expect(Date.parse(task.turn_end!.at)).toBeGreaterThanOrEqual(before)
      expect(Date.parse(task.turn_end!.under)).toBe(began)
    }
    expect(asked).toEqual({ configured: 0, read: 0 })
  })
})
