/**
 * How a session a host started while this server was away is settled as it is adopted (offline-merge/adopted-state.ts),
 * through the real drain and the real stores; only the host is made up:
 *   - by its host's record, once everything the host kept is applied: what the session did to its own task is written
 *     at the time it did it, and a hand-back dated now would win over it;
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
import { getTask } from '../../../src/core/task-manager.js'
import { SETTLE_AT_ONCE } from '../../../src/core/offline-merge/adopted-state.js'
import { getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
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

function host(records: Array<Record<string, unknown>>, state: (s: string) => Promise<Record<string, unknown>> = async () => ({ ok: true, snapshot: ended })) {
  const pending = [...records]
  const order: string[] = []
  return {
    pending, order,
    conn: {
      hostKey: HOST, journalV2: true,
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

beforeEach(() => { _resetOfflineHandoverForTesting(); _resetHostClocksForTesting(); _setHandoverBackoffForTesting([1, 1]); setSnapshotModeForTests('enforce') })
afterAll(() => { _setHandoverBackoffForTesting(null); setSnapshotModeForTests(null); closeDb() })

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

  /** `count` sessions of one host, each of a task of its own. */
  const many = (count: number) => Array.from({ length: count }, () => ({ s: sid(), t: minted() }))
  const recordsOf = (rows: ReadonlyArray<{ s: string; t: string }>) => rows.flatMap(({ s, t }) => [created(t, ago(90)), started(s, t, ago(80))])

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
