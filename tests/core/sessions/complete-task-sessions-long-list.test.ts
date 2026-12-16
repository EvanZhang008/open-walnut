/**
 * A completion pass over a long list of sessions (the start's pass over every COMPLETE task's
 * sessions) asks the store's snapshot which of them it could change, and reads only those
 * (session-tracker.ts completionCandidates). What it does to each kind of row is what a pass over
 * a short list does, which reads every row: the same count, the same stops, the same rows after.
 * A row the snapshot cannot vouch for is read as before: another connection wrote before the
 * pass (no snapshot to ask, and a process that is not a server does not load the store again for
 * it), or between the pass's choice of rows and its transaction (the version is compared again there).
 * A host replica asks no snapshot at all: a copy write there moves no version to compare.
 *
 * The cost it removes is held by tests/core/completed-task-sessions-boot-budget.test.ts.
 * Nothing is signalled: the stops go through a stand-in for owner-stop that only records.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

const { ownerStops, pass } = vi.hoisted(() => ({
  ownerStops: [] as string[],
  /** Runs when the pass asks for a host's link: after it chose its rows, before its transaction. */
  pass: { atHostLookup: null as null | (() => void) },
}))

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-complete-task-sessions-long-list'))
vi.mock('../../../src/core/sessions/owner-stop.js', () => ({
  ownerConnection: async () => { pass.atHostLookup?.(); return { connected: true } },
  stopThroughOwner: async (row: { claudeSessionId: string }) => { ownerStops.push(row.claudeSessionId); return 'stopped' },
  stopAcpThroughOwner: async () => 'stopped',
}))
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { markExpectedTeardown: () => () => {} },
}))
vi.mock('../../../src/web/terminal/dtach-lifecycle.js', () => ({ conditionalReap: async () => 'kept' }))

import {
  COMPLETION_SNAPSHOT_MIN, completeTaskSessions, createSessionRecord, getSessionByClaudeId, listSessions, updateSessionRecord,
  _resetSessionTrackerForTesting, _sessionStoreStatsForTesting,
} from '../../../src/core/session-tracker.js'
import { allowOwnRowWrites, applySessionCopy, closeDb, getDb, SESSION_DB_PATH, _asCopyWriterForTesting } from '../../../src/core/session-db.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import Database from '../../../src/lib/sqlite.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const SUB = 'complete-task-sessions-long-list-test'
/** A pid no process of this machine holds (above the kernel's largest); no stop path may signal it. */
const PID = 2 ** 22 + 23
let signals: Array<[number, unknown]>

async function freshStore(): Promise<void> {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  ownerStops.length = 0
  pass.atHostLookup = null
}

beforeEach(async () => {
  await freshStore()
  signals = []
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    signals.push([pid, sig])
    return true
  }) as typeof process.kill)
})

afterEach(() => {
  expect(signals, 'no stop path may signal a pid it read from a record').toEqual([])
  bus.unsubscribe(SUB)
  vi.restoreAllMocks()
  closeDb()
  _resetSessionTrackerForTesting()
})

/** Every kind of row a pass meets, by what it must do to it. */
const KINDS: Record<string, Parameters<typeof updateSessionRecord>[1]> = {
  // Left exactly as they are.
  'settled-stopped': { process_status: 'stopped' },
  'settled-error': { process_status: 'error' },
  // Its own task's turn-end wait holds it: left to that wait.
  'waits-turn-end': { process_status: 'running', pid: PID + 1, taskCompleteStop: { at: new Date().toISOString(), state: 'turn_end' } },
  // Stopped another way since: only its turn-end marker goes.
  'stopped-marker-left': { process_status: 'stopped', taskCompleteStop: { at: new Date().toISOString(), state: 'turn_end' } },
  // Stopped, counted, and its process stopped through its owner.
  'idle-with-pid': { process_status: 'idle', pid: PID + 2 },
  'running-with-pid': { process_status: 'running', pid: PID + 3 },
  'stopped-with-pid': { process_status: 'stopped', pid: PID + 4 },
  'error-with-pid': { process_status: 'error', pid: PID + 5 },
  // Stopped and counted; no process to stop.
  'idle-no-pid': { process_status: 'idle' },
}

/** The store with every kind of row and `padding` settled ones, completed in one pass; what the pass did. */
async function completed(padding: number) {
  await freshStore()
  const pad = Array.from({ length: padding }, (_, n) => `pad-${n}`)
  for (const [n, sid] of pad.entries()) {
    await createSessionRecord(sid, `task-${sid}`, 'proj')
    await updateSessionRecord(sid, { process_status: n % 3 ? 'stopped' : 'error' })
  }
  for (const [sid, patch] of Object.entries(KINDS)) {
    await createSessionRecord(sid, `task-${sid}`, 'proj')
    await updateSessionRecord(sid, patch)
  }
  const before = new Map(await Promise.all(Object.keys(KINDS).map(async (sid) => [sid, await getSessionByClaudeId(sid)] as const)))
  const announced: string[] = []
  bus.subscribe(SUB, (event) => {
    const d = event.data as { sessionId?: string; process_status?: string }
    announced.push(`${d.sessionId}:${d.process_status}`)
  }, { global: true, interest: [EventNames.SESSION_STATUS_CHANGED] })
  // The kinds spread among the padding, and an id no row has.
  const kinds = Object.keys(KINDS)
  const ids = [...pad.slice(0, Math.ceil(padding / 2)), ...kinds, 'no-such-session', ...pad.slice(Math.ceil(padding / 2))]
  const count = await completeTaskSessions(ids, { gentle: true })
  bus.unsubscribe(SUB)
  const rows: Record<string, unknown> = {}
  for (const sid of kinds) {
    const row = await getSessionByClaudeId(sid)
    rows[sid] = {
      process_status: row?.process_status, pid: row?.pid ?? null, status_reason: row?.status_reason ?? null,
      marker: row?.taskCompleteStop?.state ?? null,
      // A row the pass leaves is the row it was, to the last field.
      untouched: JSON.stringify(row) === JSON.stringify(before.get(sid)),
    }
  }
  return { count, stops: [...ownerStops].sort(), announced: announced.sort(), rows }
}

describe('completeTaskSessions over a long list', () => {
  it('does to each kind of row what a pass over a short list does', async () => {
    const short = await completed(0)
    // The short pass, row by row: the rule itself, so both are not wrong the same way.
    expect(short.count).toBe(5)
    expect(short.stops).toEqual(['error-with-pid', 'idle-with-pid', 'running-with-pid', 'stopped-with-pid'])
    expect(short.announced).toEqual(['error-with-pid:stopped', 'idle-no-pid:stopped', 'idle-with-pid:stopped', 'running-with-pid:stopped', 'stopped-with-pid:stopped'])
    expect(short.rows).toMatchObject({
      'settled-stopped': { process_status: 'stopped', untouched: true },
      'settled-error': { process_status: 'error', untouched: true },
      'waits-turn-end': { process_status: 'running', pid: PID + 1, marker: 'turn_end', untouched: true },
      'stopped-marker-left': { process_status: 'stopped', marker: null, untouched: false },
      'idle-with-pid': { process_status: 'stopped', pid: null, status_reason: 'expected_teardown' },
      'running-with-pid': { process_status: 'stopped', pid: null, status_reason: 'expected_teardown' },
      'stopped-with-pid': { process_status: 'stopped', pid: null, status_reason: 'expected_teardown' },
      'error-with-pid': { process_status: 'stopped', pid: null, status_reason: 'expected_teardown' },
      'idle-no-pid': { process_status: 'stopped', pid: null, status_reason: 'expected_teardown' },
    })
    const long = await completed(COMPLETION_SNAPSHOT_MIN + 10)
    expect(long).toEqual(short)
  })

  it('reads no row when the snapshot shows every session settled', async () => {
    const ids = Array.from({ length: COMPLETION_SNAPSHOT_MIN + 10 }, (_, n) => `settled-${n}`)
    for (const sid of ids) {
      await createSessionRecord(sid, `task-${sid}`, 'proj')
      await updateSessionRecord(sid, { process_status: 'stopped' })
    }
    // The store's snapshot is loaded, as in a running server (a pass that finds none loads it first).
    await listSessions()
    const db = getDb()!
    const prepared: string[] = []
    const prepare = db.prepare.bind(db)
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { prepared.push(sql); return prepare(sql) }) as typeof db.prepare)
    expect(await completeTaskSessions(ids, { gentle: true })).toBe(0)
    expect(prepared.filter((sql) => /\bFROM sessions\b/.test(sql)), 'reads of session rows').toEqual([])
    expect(ownerStops).toEqual([])
  })

  /** A store of settled sessions, its snapshot loaded, and a second connection to it (another process). */
  async function settledStore(): Promise<{ ids: string[]; other: InstanceType<typeof Database> }> {
    const ids = Array.from({ length: COMPLETION_SNAPSHOT_MIN + 10 }, (_, n) => `settled-${n}`)
    for (const sid of ids) {
      await createSessionRecord(sid, `task-${sid}`, 'proj')
      await updateSessionRecord(sid, { process_status: 'stopped' })
    }
    await listSessions()
    return { ids, other: new Database(SESSION_DB_PATH) }
  }
  const MAKE_LIVE = 'UPDATE sessions SET process_status = ?, pid = ? WHERE claude_session_id = ?'

  it('reads every row by key when another connection wrote before the pass, with no load of the whole store', async () => {
    const { ids, other } = await settledStore()
    // Another process (a CLI command, a second server) writes the store: this one's snapshot is behind.
    try {
      other.prepare(MAKE_LIVE).run('idle', PID + 9, 'settled-7')
    } finally {
      other.close()
    }
    // This process is no server (a CLI command): a whole-store load here runs on its one thread.
    const scansBefore = _sessionStoreStatsForTesting().fullScans
    expect(await completeTaskSessions(ids, { gentle: true })).toBe(1)
    expect(_sessionStoreStatsForTesting().fullScans - scansBefore, 'whole-store loads made by the pass').toBe(0)
    expect(ownerStops).toEqual(['settled-7'])
    expect(await getSessionByClaudeId('settled-7')).toMatchObject({ process_status: 'stopped', status_reason: 'expected_teardown' })
  })

  it('stops a session another connection made live after the pass chose its rows, while it waited for the write lock', async () => {
    const { ids, other } = await settledStore()
    // One live session, so the pass has a row to read and reaches its transaction.
    await createSessionRecord('live-1', 'task-live-1', 'proj')
    await updateSessionRecord('live-1', { process_status: 'idle', pid: PID + 8 })
    await listSessions()
    try {
      // The other connection holds the write lock, its change not committed: the snapshot still
      // describes the store, and shows settled-7 settled.
      other.exec('BEGIN IMMEDIATE')
      other.prepare(MAKE_LIVE).run('idle', PID + 9, 'settled-7')
      // It commits the moment the pass first finds the lock taken: after the pass chose its rows,
      // before its transaction begins.
      const db = getDb()!
      const exec = db.exec.bind(db)
      let refused = 0
      vi.spyOn(db, 'exec').mockImplementation(((sql: string) => {
        try {
          return exec(sql)
        } catch (err) {
          if (sql === 'BEGIN IMMEDIATE' && refused++ === 0) other.exec('COMMIT')
          throw err
        }
      }) as typeof db.exec)
      expect(await completeTaskSessions([...ids, 'live-1'], { gentle: true })).toBe(2)
      expect(refused, 'tries of the pass that found the write lock taken').toBeGreaterThan(0)
    } finally {
      other.close()
    }
    expect([...ownerStops].sort()).toEqual(['live-1', 'settled-7'])
    expect(await getSessionByClaudeId('settled-7')).toMatchObject({ process_status: 'stopped', status_reason: 'expected_teardown' })
    expect((await getSessionByClaudeId('settled-7'))?.pid).toBeUndefined()
  })
})

/**
 * A host replica's snapshot is judged by its apply connection, and the copy writes on that same
 * connection outside the tracker's sections (a start's claim of an own row, a row given back).
 * Such a write moves no version: a pass that chose its rows by the snapshot would not learn of it
 * in its transaction. So a long pass there asks no snapshot and reads every row, as a short one does.
 */
describe('completeTaskSessions over a long list, on a host replica', () => {
  const KEY = 'devbox'
  const ROLE_ENV = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']
  let envBefore: Record<string, string | undefined>
  const own = { host: KEY, judge: 'host' } as never

  beforeEach(() => {
    envBefore = Object.fromEntries(ROLE_ENV.map((k) => [k, process.env[k]]))
    for (const k of ROLE_ENV) delete process.env[k]
    _resetServerRoleForTesting()
    // The store's file is made first: a host replica's shared handle only reads it.
    applySessionCopy({ rows: [] })
    closeDb()
    _resetSessionTrackerForTesting()
    process.env.WALNUT_ROLE = 'replica'
    process.env.WALNUT_HOST_KEY = KEY
    _resetServerRoleForTesting()
    allowOwnRowWrites(KEY)
  })

  afterEach(() => {
    allowOwnRowWrites(null)
    closeDb()
    _resetSessionTrackerForTesting()
    for (const k of ROLE_ENV) {
      if (envBefore[k] === undefined) delete process.env[k]
      else process.env[k] = envBefore[k]
    }
    _resetServerRoleForTesting()
  })

  it('stops an own session a copy write made live after the snapshot showed it settled', async () => {
    const ids = Array.from({ length: COMPLETION_SNAPSHOT_MIN + 10 }, (_, n) => `settled-${n}`)
    for (const sid of ids) {
      await createSessionRecord(sid, `task-${sid}`, 'proj', '/tmp', own)
      await updateSessionRecord(sid, { process_status: 'stopped' })
    }
    // One live session of this host: the pass asks for its host's link before its transaction.
    await createSessionRecord('live-1', 'task-live-1', 'proj', '/tmp', own)
    await updateSessionRecord('live-1', { process_status: 'idle', pid: PID + 8 })
    // The snapshot is loaded and current, and shows settled-7 settled.
    await listSessions()
    expect((await getSessionByClaudeId('settled-7'))?.process_status).toBe('stopped')
    let copyWrites = 0
    pass.atHostLookup = () => {
      if (copyWrites++ > 0) return
      // The copy's writer on the apply connection, in no section of the tracker.
      _asCopyWriterForTesting((handle) => { handle.prepare('UPDATE sessions SET process_status = ?, pid = ? WHERE claude_session_id = ?').run('idle', PID + 9, 'settled-7') })
    }
    expect(await completeTaskSessions([...ids, 'live-1'], { gentle: true })).toBe(2)
    expect(copyWrites, 'copy writes made while the pass looked up its hosts').toBeGreaterThan(0)
    expect([...ownerStops].sort()).toEqual(['live-1', 'settled-7'])
    expect(await getSessionByClaudeId('settled-7')).toMatchObject({ process_status: 'stopped', status_reason: 'expected_teardown' })
    expect((await getSessionByClaudeId('settled-7'))?.pid).toBeUndefined()
  })
})
