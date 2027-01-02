/**
 * A task this server made, which the cloud companion gave to a host while this server was away, and which that
 * host started (src/core/offline-merge/given-starts.ts, apply-session.ts). The grant is in the companion's
 * journal, the session in the host's, and nothing orders the two drains. Against the real task store, session
 * tracker, ledger and conflict log of a temp home:
 *   - either journal first: the session is the task's, once, and its process is never asked to end;
 *   - a session with no grant waits, and when no grant comes it is named in a letter and left running, also where the
 *     companion that gave it was replaced before its journal was read;
 *   - the task has its session here too: both stay, and the letter names the host;
 *   - a grant is open, over a restart too, until that host's journal was read after it, and as long as it is
 *     the companion hears that its copy of the task is behind.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-given-starts'))
const dials = vi.hoisted(() => [] as string[])
const off = vi.hoisted(() => new Set<string>())
vi.mock('../../../src/core/hosts/link.js', () => ({ link: async (host: string) => { dials.push(host); if (off.has(host)) throw Object.assign(new Error(`no machine ${host}`), { name: 'UnknownHostError' }); return { hasCapability: () => true, drainJournalSoon: () => {} } }, refusalOf: async (host: string) => (off.has(host) ? 'off' : null) }))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, getTask, linkSession } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, getSessionsForTask } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { conflictDir, readConflictLog, type ConflictEntry } from '../../../src/core/offline-merge/conflict-log.js'
import { __setOwnerConnectionForTesting } from '../../../src/core/sessions/owner-stop.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _resetJournalsReadForTesting, noteDrainEnded } from '../../../src/core/offline-merge/journals-read.js'
import { companionStartWait } from '../../../src/core/offline-merge/companion-start-wait.js'
import { _resetGivenStartsForTesting, givenToHost, openGrant, tasksGivenAway } from '../../../src/core/offline-merge/given-starts.js'

const HOST = 'devbox'
const COMPANION = 'companion'
let seqN = 31000
let n = 0
const op = (): string => `op-given-${(++n).toString(16).padStart(12, '0')}`
const sid = (): string => `cdcdcdcd-8888-4888-8888-${(++n).toString(16).padStart(12, '0')}`
const bed = async (title: string): Promise<string> => (await addTask({ title, project: 'Garden', description: 'Row 3 is dry' })).task.id
const grant = (taskId: string, host = HOST) => ({ v: 2, seq: ++seqN, at: Date.now() - 110_000, kind: 'start-given', opId: op(), rev: 1, taskId, host })
const run = (s: string, taskId: string) => ({
  v: 2, seq: ++seqN, at: Date.now() - 100_000, kind: 'session', opId: `${op()}-session`, rev: 1, actor: { kind: 'plugin-job', plugin: 'garden', job: 'worker' },
  sid: s, taskId, host: HOST, cwd: '/srv/garden', mode: 'default', title: 'Water bed', startedAt: Date.now() - 100_000, firstMessage: 'Row 3 is dry', run: 'task', primaryTask: true, given: true,
})
/** A journal that keeps a record until an ack reaches it. */
function journal(hostKey: string, records: Array<Record<string, unknown>>, journalId?: string) {
  const pending = [...records]
  return { pending, conn: {
    hostKey, journalV2: true, alive: () => false, rescue: async () => {},
    send: async (cmd: string, p?: Record<string, unknown>) => {
      if (cmd === 'offline.drain') return { ok: true, more: false, now: Date.now(), ...(hostKey === COMPANION ? { taskQueue: 0, ...(journalId ? { journalId } : {}) } : {}), records: pending.filter((r) => (p?.kinds as string[]).includes(String(r.kind)) && Number(r.seq) > Number(p?.after ?? 0)) }
      if (cmd === 'offline.ack') for (const s of (p?.seqs as number[]) ?? []) { const i = pending.findIndex((r) => r.seq === s); if (i !== -1) pending.splice(i, 1) }
      return { ok: true }
    },
  } }
}
const drain = (j: ReturnType<typeof journal>) => runOfflineHandover(j.conn as never)
const stops: unknown[] = []
/** The clock of this process moved on: what ends now is after what was noted before. */
const clockMoved = async () => { const at = Date.now(); await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(at), { interval: 1 }) }
function entriesOf(opId: string): ConflictEntry[] {
  let names: string[] = []
  try { names = fs.readdirSync(conflictDir()).filter((f) => f.endsWith('.json')) } catch { return [] }
  return names.flatMap((f) => (readConflictLog(f.slice(0, -5))?.entries ?? []).filter((e) => e.opId === opId))
}
/** This server restarts: what it read of each journal is forgotten, what the companion gave is not. */
const restart = () => { _resetGivenStartsForTesting(); _resetJournalsReadForTesting() }

beforeAll(() => {
  __setOwnerConnectionForTesting(async () => ({ connected: true, hasCapability: () => true, send: async (cmd, args) => { if (cmd === 'stop') stops.push(args.sid); return { ok: true, stopped: true } } }))
})
beforeEach(() => {
  _resetOfflineHandoverForTesting(); _resetHostClocksForTesting(); _resetJournalsReadForTesting()
  _setHandoverBackoffForTesting([1, 1])
  _setCompanionForTesting({ configured: async () => true, read: async () => undefined })
  dials.length = 0
})
afterAll(() => { _setCompanionForTesting(null); __setOwnerConnectionForTesting(null); _setHandoverBackoffForTesting(null); closeDb() })

describe('the session of a start the companion gave to a host', () => {
  it('the companion\'s journal first: the host is read for it, and the session is the task\'s, once', async () => {
    const id = await bed('Water bed 1'), s = sid(), rec = run(s, id)
    await drain(journal(COMPANION, [grant(id)]))
    expect(givenToHost(id, HOST)).toBe(true)
    await vi.waitFor(() => expect(dials).toContain(HOST))
    const host = journal(HOST, [rec])
    await drain(host)
    expect(host.pending).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: HOST })
    expect(await getTask(id)).toMatchObject({ exec_session_id: s, phase: 'IN_PROGRESS' })
    expect(await openGrant(id)).toBeNull()
    await drain(journal(HOST, [rec]))
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([s])
    expect([stops, entriesOf(rec.opId)]).toEqual([[], []])
  })

  it('the host\'s journal first: it waits for the grant, then is the task\'s', async () => {
    const id = await bed('Water bed 2'), s = sid(), host = journal(HOST, [run(s, id)])
    await drain(host)
    expect(host.pending).toHaveLength(1)
    expect(await getSessionByClaudeId(s)).toBeNull()
    expect(await companionStartWait((await getTask(id))!, 0), 'a start of it here waits for the grant').toBe('wait')
    await drain(journal(COMPANION, [grant(id)]))
    expect(await openGrant(id), 'its record waits there').toBe(HOST)
    _setHandoverBackoffForTesting([1, 1])
    await drain(host)
    expect(host.pending).toEqual([])
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([s])
    expect(stops).toEqual([])
  })

  it('no grant comes, or one that names another machine: a letter says so, and it is left running', async () => {
    for (const given of [[], ['newdev']]) {
      const id = await bed('Water bed 3'), s = sid(), rec = run(s, id), host = journal(HOST, [rec])
      // No free waits: what follows is the companion's word alone, never a count of tries.
      const tries = () => _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
      tries()
      await drain(host)
      if (given.length) await drain(journal(COMPANION, [grant(id, given[0])]))
      // The companion read to its end, after the record came.
      await drain(journal(COMPANION, []))
      for (let i = 0; i < 12 && host.pending.length; i++) await drain(host)
      expect(host.pending).toEqual([])
      const told = entriesOf(rec.opId).filter((e) => e.kind !== 'waiting')
      expect(told).toHaveLength(1)
      expect(JSON.stringify(told[0])).toContain(`its session ${s} on ${HOST} is left running`)
      expect(stops).toEqual([])
      expect(await getSessionsForTask(id)).toEqual([])
    }
  })

  it('the companion was replaced before its grant was read: once the new one was read to its end the wait is over, and a letter says so', async () => {
    await drain(journal(COMPANION, [], 'journal-of-the-first'))
    const id = await bed('Water bed 8'), s = sid(), rec = run(s, id), host = journal(HOST, [rec])
    const tries = () => _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
    tries()
    for (let i = 0; i < 6; i++) await drain(host)
    expect(host.pending, 'no companion answered since').toHaveLength(1)
    expect(await companionStartWait((await getTask(id))!, 0)).toBe('wait')
    await drain(journal(COMPANION, [], 'journal-of-the-second'))
    for (let i = 0; i < 6 && host.pending.length; i++) await drain(host)
    expect(host.pending).toEqual([])
    const told = entriesOf(rec.opId).filter((e) => e.kind !== 'waiting')
    expect(told).toHaveLength(1)
    expect(JSON.stringify(told[0])).toMatch(new RegExp(`set up anew.*its session ${s} on ${HOST} is left running|its session ${s} on ${HOST} is left running.*set up anew`))
    expect(stops).toEqual([])
    expect(await companionStartWait((await getTask(id))!, 0)).toBe('go')
  })

  it('started here too: both stay, the second on a task of its own, and the letter names the host', async () => {
    const id = await bed('Water bed 4'), here = sid(), s = sid(), rec = run(s, id)
    await createSessionRecord(here, id, 'Garden', '/srv/garden', { host: 'newdev', initialProcessStatus: 'running' })
    await linkSession(id, here)
    await drain(journal(COMPANION, [grant(id)]))
    const host = journal(HOST, [rec])
    await drain(host)
    expect([host.pending, stops]).toEqual([[], []])
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([here])
    const second = (await getSessionByClaudeId(s))!
    expect(second.taskId).not.toBe(id)
    expect((await getTask(second.taskId!)).description).toContain('started on devbox while')
    expect(entriesOf(rec.opId)).toEqual([expect.objectContaining({ kind: 'second-session', taskId: id, field: HOST })])
  })
})

describe('a grant is open until that host was read', () => {
  it('after it came here, over a restart; a read before it, or one that broke off, says nothing', async () => {
    const id = await bed('Water bed 5')
    noteDrainEnded([HOST], false)
    await clockMoved()
    await drain(journal(COMPANION, [grant(id)]))
    expect(await openGrant(id)).toBe(HOST)
    restart()
    expect(await openGrant(id)).toBe(HOST)
    await clockMoved()
    noteDrainEnded([HOST], true)
    expect(await openGrant(id)).toBe(HOST)
    expect(await tasksGivenAway()).toContain(id)
    noteDrainEnded([HOST], false)
    expect(await openGrant(id)).toBeNull()
    restart()
    expect(await openGrant(id)).toBeNull()
    expect(await tasksGivenAway()).not.toContain(id)
  })

  it('the host switched off as the grant is read: nothing waits for it, and switched on again its session is the task\'s', async () => {
    const id = await bed('Water bed 7'), s = sid()
    off.add(HOST)
    try {
      await drain(journal(COMPANION, [grant(id)]))
      await vi.waitFor(async () => expect(await openGrant(id)).toBeNull())
      expect(await tasksGivenAway()).not.toContain(id)
      restart()
      expect(givenToHost(id, HOST), 'kept over a restart').toBe(true)
    } finally { off.delete(HOST) }
    const host = journal(HOST, [run(s, id)])
    await drain(host)
    expect(host.pending).toEqual([])
    expect(await getTask(id)).toMatchObject({ exec_session_id: s })
    expect(givenToHost(id, HOST)).toBe(false)
  })

  it('switched off, then on again: waited for from that moment, before its journal is read', async () => {
    const id = await bed('Water bed 9')
    off.add(HOST)
    try {
      await drain(journal(COMPANION, [grant(id)]))
      await vi.waitFor(async () => expect(await openGrant(id)).toBeNull())
    } finally { off.delete(HOST) }
    expect(await openGrant(id)).toBe(HOST)
    expect(await companionStartWait((await getTask(id))!, 0)).toBe('wait')
    await clockMoved()
    noteDrainEnded([HOST], false)
    expect(await openGrant(id)).toBeNull()

    // The same for one whose session was read there, its grant not yet.
    const other = await bed('Water bed 10'), host = journal(HOST, [run(sid(), other)])
    await drain(host)
    off.add(HOST)
    try { await vi.waitFor(async () => expect(await companionStartWait((await getTask(other))!, 0)).toBe('go')) } finally { off.delete(HOST) }
    expect(await companionStartWait((await getTask(other))!, 0)).toBe('wait')
  })

  it('a grant in a host\'s own journal is none', async () => {
    const id = await bed('Water bed 6'), rec = grant(id, 'newdev')
    await drain(journal(HOST, [rec]))
    expect(await openGrant(id)).toBeNull()
    expect(entriesOf(rec.opId)).toEqual([expect.objectContaining({ kind: 'refused' })])
  })
})
