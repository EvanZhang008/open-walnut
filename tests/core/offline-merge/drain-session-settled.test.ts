/**
 * How a session a host started while this server was away is settled as it is adopted (offline-merge/adopted-state.ts),
 * through the real drain and the real stores; only the host is made up:
 *   - by its host's record, once everything the host kept is applied: what the session did to its own task is written
 *     at the time it did it, and a hand-back dated now would win over it;
 *   - at once also while the companion's journal of the absence is unread, its task then handed back no later than the
 *     phase it ends, and once more when that journal is read: what the session did to its task through the companion
 *     stands, whichever of the two journals comes first;
 *   - the sessions of one host side by side, at most SETTLE_AT_ONCE, and a host that did not answer once is not asked
 *     again in the same drain.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-session-settled'))

/** How many field writes fail before they land. */
const fails = vi.hoisted(() => ({ left: 0 }))
vi.mock('../../../src/core/offline-merge/apply-fields.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/offline-merge/apply-fields.js')>()
  return { ...real, applyFields: async (...a: Parameters<typeof real.applyFields>) => { if (fails.left > 0) { fails.left--; throw new Error('the database is busy') } return real.applyFields(...a) } }
})

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { getTask, updateTask } from '../../../src/core/task-manager.js'
import { SETTLE_AT_ONCE } from '../../../src/core/offline-merge/adopted-state.js'
import { getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
import { deriveUserStatus } from '../../../src/core/user-status.js'
import { COMPANION_HANDOVER_HOST } from '../../../src/core/companion-journal-drain.js'
import { _resetAdoptedStateForTesting, _settledAgainForTesting } from '../../../src/core/offline-merge/adopted-state.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _resetJournalsReadForTesting, journalWholeAt } from '../../../src/core/offline-merge/journals-read.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { setSnapshotModeForTests } from '../../../src/core/session-snapshot-gate.js'

const HOST = 'devbox'
const JOB = { kind: 'plugin-job', plugin: 'acme-worker', job: 'worker' }
let n = 0
const next = (width: number): string => (++n).toString(16).padStart(width, '0')
const sid = (): string => `abababab-5555-4555-8555-${next(12)}`
const minted = (): string => `mtaskrow${next(13)}`
const ago = (s: number): number => Date.now() - s * 1_000

const created = (taskId: string, at: number) => ({
  v: 2, seq: ++n, at, kind: 'task-create', opId: `op-row-${next(12)}`, rev: 1, actor: JOB, taskId, fields: { title: 'Count the beds' }, placement: { project: 'Garden' },
})
const started = (s: string, taskId: string, at: number) => ({
  v: 2, seq: ++n, at, kind: 'session', opId: `op-row-${next(12)}`, rev: 1, actor: JOB, sid: s, taskId, host: HOST, cwd: '/srv/garden',
  mode: 'auto', title: 'Count the beds', startedAt: at, firstMessage: 'Count the beds', run: 'task',
})
const moved = (taskId: string, from: string, to: string, at: number) => ({
  v: 2, seq: ++n, at, kind: 'task-fields', opId: `op-row-${next(12)}`, rev: 1, actor: JOB, op: 'task_update', taskId, fields: { phase: { base: from, value: to } },
})
/** The host's word of a session whose turn ended well and whose process is gone. */
const ended = { v: 900, cliState: 'dead', turnActive: false, pendingPermission: null, gatingBgCount: 0, teamActive: false, cronActive: false, lastResult: { isError: false, endOffset: 900 }, pid: null, exitCode: 0, streamEpoch: '1:2:3' }

function host(records: Array<Record<string, unknown>>, state: (s: string) => Promise<Record<string, unknown>> = async () => ({ ok: true, snapshot: ended }), hostKey = HOST) {
  const pending = [...records]
  const order: string[] = []
  return {
    pending, order,
    conn: {
      hostKey, journalV2: true,
      send: async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'offline.drain') return { ok: true, records: pending.slice(), now: Date.now() }
        if (cmd === 'offline.ack') { for (const s of (p?.seqs as number[]) ?? []) { const i = pending.findIndex((r) => r.seq === s); if (i !== -1) pending.splice(i, 1) } return { ok: true } }
        if (cmd !== 'getState') return { ok: true }
        order.push(`asked ${String(p?.sid)}`)
        return state(String(p?.sid))
      },
      rescue: async (ids: string[]) => { for (const id of ids) order.push(`looked at ${id}`) },
    },
  }
}

/** `count` sessions of one host, each of a task of its own. */
const many = (count: number) => Array.from({ length: count }, () => ({ s: sid(), t: minted() }))
const recordsOf = (rows: ReadonlyArray<{ s: string; t: string }>) => rows.flatMap(({ s, t }) => [created(t, ago(90)), started(s, t, ago(80))])

/** Whether a companion is set up. Its journal is read by a drain of its own, or not at all. */
let companion = false
beforeEach(() => { companion = false; _resetAdoptedStateForTesting(); _resetJournalsReadForTesting(); _setCompanionForTesting({ configured: async () => companion, read: async () => null }); _resetOfflineHandoverForTesting(); _resetHostClocksForTesting(); _setHandoverBackoffForTesting([1, 1]); setSnapshotModeForTests('enforce') })
afterAll(() => { _setCompanionForTesting(null); _setHandoverBackoffForTesting(null); setSnapshotModeForTests(null); closeDb() })

describe('a session that started and ended on its host while this server was away', () => {
  it('reads as a finished turn, before the connection looks at it', async () => {
    const s = sid(), t = minted()
    const h = host([created(t, ago(90)), started(s, t, ago(80))])
    await runOfflineHandover(h.conn as never)
    expect(await getTask(t)).toMatchObject({ phase: 'NEED_ACTION', session_id: s })
    expect(await getSessionByClaudeId(s)).toMatchObject({ process_status: 'stopped', status_changed_by: 'snapshot' })
    expect(h.order).toEqual([`asked ${s}`, `looked at ${s}`])
  })

  it.each(['WAITING', 'TODO'])('set its task to %s before its turn ended: the task reads so, not as one that needs the person', async (phase) => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80)), moved(t, 'IN_PROGRESS', phase, ago(40))]).conn as never)
    expect((await getTask(t)).phase).toBe(phase)
    expect((await getSessionByClaudeId(s))?.process_status).toBe('stopped')
  })

  it('the same where that write fails at first: the session is settled with the try that lands it', async () => {
    const s = sid(), t = minted()
    const h = host([created(t, ago(90)), started(s, t, ago(80)), moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    fails.left = 1
    await runOfflineHandover(h.conn as never)
    await vi.waitFor(() => expect(h.order).toEqual([`asked ${s}`, `looked at ${s}`]), 5_000)
    expect(h.pending).toEqual([])
    expect((await getTask(t)).phase).toBe('WAITING')
  })

  it('took its task up again after that, and ended: it reads as a finished turn', async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([
      created(t, ago(90)), started(s, t, ago(80)), moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30)),
    ]).conn as never)
    expect((await getTask(t)).phase).toBe('NEED_ACTION')
  })

  it('with others of its host: they are asked about side by side, a bounded number at once, and each is settled', async () => {
    const rows = many(SETTLE_AT_ONCE + 3)
    let now = 0, most = 0
    const waiting: Array<() => void> = []
    const h = host(recordsOf(rows), async () => {
      most = Math.max(most, ++now)
      // None is answered before as many are asked as may be: one after another, this would never end.
      if (most < SETTLE_AT_ONCE) await new Promise<void>((r) => waiting.push(r))
      for (const r of waiting.splice(0)) r()
      await new Promise((r) => setImmediate(r))
      now--
      return { ok: true, snapshot: ended }
    })
    await runOfflineHandover(h.conn as never)
    expect(most).toBe(SETTLE_AT_ONCE)
    for (const { t } of rows) expect((await getTask(t)).phase).toBe('NEED_ACTION')
  })

  it('on a host that does not answer: nobody waits for it once for each, and the connection looks at them all', async () => {
    const rows = many(SETTLE_AT_ONCE + 3)
    const h = host(recordsOf(rows), async () => { throw new Error('timed out') })
    await runOfflineHandover(h.conn as never)
    expect(h.order.filter((o) => o.startsWith('asked'))).toHaveLength(SETTLE_AT_ONCE)
    expect(h.order.filter((o) => o.startsWith('looked'))).toHaveLength(rows.length)
  })
})

describe('the same session, where the companion led and its journal is read apart from the host\'s', () => {
  /** What the companion kept, read to its end; `cut`: its link goes after the records. */
  const companionRead = async (records: Array<Record<string, unknown>> = [], cut = false) => {
    const c = host(records, undefined, COMPANION_HANDOVER_HOST)
    if (cut) c.conn.send = async () => { throw new Error('the companion went away') }
    await runOfflineHandover(c.conn as never).catch((err: unknown) => { if (!cut) throw err })
    await _settledAgainForTesting()
  }
  const phaseOf = async (t: string) => (await getTask(t)).phase
  const reads = async (s: string, t: string) => {
    const task = await getTask(t), row = await getSessionByClaudeId(s)
    return deriveUserStatus({ phase: task.phase, status: task.status, hasSession: true, processStatus: row?.process_status } as never, Date.now())
  }
  beforeEach(() => { companion = true })

  it.each(['WAITING', 'TODO'])('the host\'s is read first: the task its session set to %s reads so once the companion\'s is read too', async (phase) => {
    const s = sid(), t = minted()
    const h = host([created(t, ago(90)), started(s, t, ago(80))])
    await runOfflineHandover(h.conn as never)
    await companionRead([moved(t, 'IN_PROGRESS', phase, ago(40))])
    expect(h.order.filter((o) => o.startsWith('asked'))).toHaveLength(2)
    expect(await phaseOf(t)).toBe(phase)
    expect((await getSessionByClaudeId(s))?.process_status).toBe('stopped')
  })

  it('the host\'s is read first, and the task was taken up again after its wait: it reads as a finished turn', async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))]).conn as never)
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30))])
    expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('the companion\'s is read first: as it is with one journal', async () => {
    const s = sid(), t = minted()
    await companionRead([created(t, ago(90)), moved(t, 'TODO', 'WAITING', ago(40))])
    const h = host([started(s, t, ago(80))])
    await runOfflineHandover(h.conn as never)
    expect(await phaseOf(t)).toBe('WAITING')
    // Nothing of it is left to be settled again.
    await companionRead()
    expect(h.order).toEqual([`asked ${s}`, `looked at ${s}`])
  })

  it('the companion cannot be reached: the task reads as a finished turn at once, and its own phase still stands when that journal comes', async () => {
    const s = sid(), t = minted()
    await companionRead([], true)
    const h = host([created(t, ago(90)), started(s, t, ago(80))])
    await runOfflineHandover(h.conn as never)
    expect(journalWholeAt(COMPANION_HANDOVER_HOST)).toBe(0)
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    expect(await reads(s, t)).not.toMatchObject({ kind: 'stuck' })
    // A read that broke off settles nothing again.
    await companionRead([], true)
    expect(h.order).toEqual([`asked ${s}`, `looked at ${s}`])
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it('the primary restarts between the two: the task is handed back already, and its own phase still stands', async () => {
    const s = sid(), t = minted()
    await runOfflineHandover(host([created(t, ago(90)), started(s, t, ago(80))]).conn as never)
    _resetAdoptedStateForTesting(); _resetJournalsReadForTesting(); _resetOfflineHandoverForTesting()
    expect(await phaseOf(t)).toBe('NEED_ACTION')
    await companionRead([moved(t, 'IN_PROGRESS', 'WAITING', ago(40))])
    expect(await phaseOf(t)).toBe('WAITING')
  })

  it('a person took the task up again here before the companion was read: their choice stands', async () => {
    const s = sid(), t = minted()
    const h = host([created(t, ago(90)), started(s, t, ago(80))])
    await runOfflineHandover(h.conn as never)
    await updateTask(t, { phase: 'IN_PROGRESS' })
    await companionRead()
    expect(h.order.filter((o) => o.startsWith('asked'))).toHaveLength(2)
    expect(await phaseOf(t)).toBe('IN_PROGRESS')
  })

  it('the host does not answer as the companion is read: each of its sessions is asked about with the next read', async () => {
    const rows = many(SETTLE_AT_ONCE + 3)
    let silent = false
    const h = host(recordsOf(rows), async () => { if (silent) throw new Error('timed out'); return { ok: true, snapshot: ended } })
    await runOfflineHandover(h.conn as never)
    silent = true
    await companionRead(rows.flatMap(({ t }) => [moved(t, 'IN_PROGRESS', 'WAITING', ago(40)), moved(t, 'WAITING', 'IN_PROGRESS', ago(30))]))
    silent = false
    await companionRead()
    for (const { t } of rows) expect(await phaseOf(t)).toBe('NEED_ACTION')
  })

  it('no companion is set up: settled at once, dated now, and never again', async () => {
    companion = false
    const s = sid(), t = minted(), before = new Date().toISOString()
    const h = host([created(t, ago(90)), started(s, t, ago(80))])
    await runOfflineHandover(h.conn as never)
    const task = await getTask(t)
    expect(task.phase).toBe('NEED_ACTION')
    expect(task.field_at!.phase! >= before).toBe(true)
    await companionRead()
    expect(h.order).toEqual([`asked ${s}`, `looked at ${s}`])
  })
})
