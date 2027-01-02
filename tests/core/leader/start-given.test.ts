/**
 * The cloud companion gives the first start of a task the primary made to one machine while the primary is away
 * (src/core/leader/start-given.ts), against the real task store and the companion's real journal. What it asks
 * of its machines (what they started, whether it leads them) is a stand-in here.
 *   - two hosts at one moment, and the companion's own machine after one: one yes;
 *   - the same host again: yes, with no second record; a restart keeps it;
 *   - no record, no yes; the record holds the task's id and the host's name alone;
 *   - once the primary read the journal, none until it was away for the whole takeover window since;
 *   - a task the primary made or changed after the last beat heard of it: none, on either clock; one only changed here: yes;
 *   - everything the primary must decide, and every task kept private, is refused with words.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => ({ ...createMockConstants('walnut-start-given'), CLOUD_MODE: true }))
const h = vi.hoisted(() => ({
  gives: true, starts: true, quietMs: 120_000, since: 0, leads: ['devbox', 'newdev'], behind: [] as string[] | 'many' | null, whole: true,
  rows: [] as unknown[], at: { state: 'none' } as { state: string; sid?: string }, seen: undefined as unknown, made: false, restartingUntil: null as number | null,
  /** When the last beat was heard, here; and how far this box's clock is ahead of the primary's. */
  saidAt: Infinity as number | null, ahead: 0, writtenHere: false,
  /** What happens elsewhere while the last question is out. */
  meanwhile: (): void => {}, slowly: (): Promise<unknown> => Promise.resolve(),
}))
vi.mock('../../../src/core/replica-takeover.js', async (orig) => ({ ...(await orig<object>()), leaderExperimentOn: async (id: string) => (id === 'hosts_start_while_away' ? h.gives : h.starts) }))
vi.mock('../../../src/core/leader/backup-leader.js', async (orig) => ({ ...(await orig<object>()), getBackupLeader: async () => ({
  tasksBehind: () => h.behind, lastBeatAt: () => h.saidAt, leadFor: (host: string) => (h.leads.includes(host) ? { walnutId: 'w', epoch: 2 } : null),
  status: () => ({ leading: h.leads.map((host) => ({ host, epoch: 2, since: h.since })), setAside: [], primaryLastSeenAt: Date.now() - h.quietMs, takeoverMs: 60_000, restartingUntil: h.restartingUntil }),
}) }))
vi.mock('../../../src/core/replication/task-replica-store.js', async (orig) => ({ ...(await orig<object>()), taskReplicaHoldsRow: async () => h.whole && !h.writtenHere, taskCopyAheadMs: async () => h.ahead }))
vi.mock('../../../src/core/companion-sessions.js', async (orig) => ({ ...(await orig<object>()), companionTaskSessionRows: async () => h.rows }))
vi.mock('../../../src/core/leader/host-started.js', async (orig) => ({ ...(await orig<object>()), hostStarted: () => ({ now: async () => {}, seen: () => h.seen }) }))
vi.mock('../../../src/core/leader/starts-mark.js', async (orig) => ({ ...(await orig<object>()), startsMade: async () => h.made }))
vi.mock('../../../src/core/leader/own-started.js', async (orig) => ({ ...(await orig<object>()), taskStarted: async () => { h.meanwhile(); await h.slowly(); return h.at } }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetCompanionJournalForTesting, companionJournalDir, companionJournalRecords, companionJournalTaskIds, drainCompanionJournal } from '../../../src/core/companion-journal.js'
import { putCompanionBases, wholeBaseRow, writtenBaseRow } from '../../../src/core/companion-bases.js'
import { addTask, getTask, setProjectMetadata, updateTaskRaw } from '../../../src/core/task-manager.js'
import { markStart } from '../../../src/core/leader/own-started.js'
import { journalStartAsked } from '../../../src/core/leader/start-kept.js'
import { giveStart, givenTo } from '../../../src/core/leader/start-given.js'

const KINDS = ['task-fields', 'task-create', 'start-asked', 'task-start-primary', 'start-given']
function primaryDrains(kinds: string[]): void {
  fs.mkdirSync(companionJournalDir(), { recursive: true })
  fs.writeFileSync(path.join(companionJournalDir(), 'drains.json'), JSON.stringify({ v: 1, kinds, at: Date.now() }))
  _resetCompanionJournalForTesting()
}
/** A task the primary made, placed on devbox by its project. */
async function bed(over: Record<string, unknown> = {}, project = 'Garden'): Promise<string> {
  await setProjectMetadata('Garden', { default_host: 'devbox', default_cwd: '/srv/garden' })
  const id = (await addTask({ title: 'Water bed 1', project } as never)).task.id
  if (Object.keys(over).length) await updateTaskRaw(id, over as never, { source: 'test' })
  return id
}
const records = () => companionJournalRecords().filter((r) => r.kind === 'start-given')

beforeEach(() => {
  _resetCompanionJournalForTesting()
  fs.rmSync(companionJournalDir(), { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  Object.assign(h, { gives: true, starts: true, quietMs: 120_000, since: Date.now() - 60_000, leads: ['devbox', 'newdev'], behind: [], whole: true, rows: [], at: { state: 'none' }, seen: undefined, made: false, restartingUntil: null, saidAt: Infinity, ahead: 0, writtenHere: false, meanwhile: () => {}, slowly: () => Promise.resolve() })
  primaryDrains(KINDS)
})
afterAll(() => { _resetCompanionJournalForTesting(); fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

describe('the companion gives a start to one machine', () => {
  it('yes, once it is written down: the task\'s id and the host\'s name alone; the same host hears yes again, and after a restart', async () => {
    const id = await bed()
    expect(await giveStart('devbox', id)).toEqual({ given: true })
    expect(records()).toEqual([{ v: 2, seq: expect.any(Number), opId: expect.any(String), rev: 1, at: expect.any(Number), kind: 'start-given', taskId: id, host: 'devbox' }])
    expect(await giveStart('devbox', id)).toEqual({ given: true })
    _resetCompanionJournalForTesting()
    expect(givenTo(id)).toBe('devbox')
    expect(await giveStart('devbox', id)).toEqual({ given: true })
    expect(records()).toHaveLength(1)
    // It writes no field of the task, so it holds neither its row nor its queued writes.
    expect(companionJournalTaskIds().has(id)).toBe(false)
  })

  it('two machines at one moment: one yes. A task moved meanwhile goes to no second one', async () => {
    const id = await bed()
    const both = [giveStart('devbox', id), giveStart('devbox', id)]
    expect(await Promise.all(both)).toEqual([{ given: true }, { given: true }])
    expect(records()).toHaveLength(1)
    await updateTaskRaw(id, { cwd: '/srv/beds', cwd_place: { host: 'newdev', cwd: '/srv/beds' } } as never, { source: 'test' })
    expect(await giveStart('newdev', id)).toMatchObject({ given: false, why: 'given_to_host', message: expect.stringContaining('given to devbox') })

    // The place reads differently to each of two that ask together: the record decides.
    const other = await bed({ cwd: '/srv/beds', cwd_place: { host: 'newdev', cwd: '/srv/beds' } })
    const first = giveStart('newdev', other)
    await updateTaskRaw(other, { cwd_place: { host: 'devbox', cwd: '/srv/beds' } } as never, { source: 'test' })
    const answers = await Promise.all([first, giveStart('devbox', other)])
    expect(answers.filter((a) => a.given)).toHaveLength(1)
    expect(records().filter((r) => r.taskId === other)).toHaveLength(1)
  })

  it('no record, no yes', async () => {
    const id = await bed()
    const spy = vi.spyOn(fs, 'writeSync').mockImplementation(() => { throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }) })
    try { expect(await giveStart('devbox', id)).toMatchObject({ given: false, why: 'start_not_given', message: expect.stringContaining('could not write') }) } finally { spy.mockRestore() }
    expect(records()).toEqual([])
  })

  it('once the primary read this journal, none until it was away for the whole takeover window since, whatever lead the companion kept', async () => {
    const id = await bed(), t0 = Date.now(), at = vi.spyOn(Date, 'now')
    try {
      at.mockReturnValue(t0)
      // It reached the companion alone, by its journal's door: the lead of devbox is the old one all along.
      await drainCompanionJournal(KINDS)
      for (const sec of [0, 30, 59]) {
        at.mockReturnValue(t0 + sec * 1_000)
        expect(await giveStart('devbox', id), `${sec} s after`).toMatchObject({ given: false, why: 'start_not_given', message: expect.stringContaining('read what was done') })
      }
      // A lead taken anew says nothing of it: the primary read a moment ago.
      h.since = t0 + 59_000
      expect(await giveStart('devbox', id)).toMatchObject({ given: false })
      h.since = t0 - 60_000
      at.mockReturnValue(t0 + 60_000)
      expect(await giveStart('devbox', id)).toEqual({ given: true })
      // It reads in the middle of the last question: nothing is given after that read.
      const other = await bed()
      h.meanwhile = () => { h.meanwhile = () => {}; void drainCompanionJournal(KINDS) }
      expect(await giveStart('devbox', other)).toMatchObject({ given: false })
      expect(records().some((r) => r.taskId === other)).toBe(false)
    } finally { at.mockRestore() }
  })

  it('made or changed on the primary after the last beat heard of it: no, for it may have started it; changed here alone: yes', async () => {
    const id = await bed(), t = Date.now(), MIN = 60_000
    const row = (createdAt: number, changedAt: number) => updateTaskRaw(id, { created_at: new Date(createdAt).toISOString(), updated_at: new Date(changedAt).toISOString() } as never, { source: 'test' })
    const no = async (what: string) => { expect(await giveStart('devbox', id), what).toMatchObject({ given: false, why: 'copy_behind', message: expect.stringContaining('your Mac') }); expect(records()).toEqual([]) }
    // The bridge went two minutes ago; the copy of a task came by the other door since.
    h.saidAt = t - 2 * MIN
    await row(t - MIN, t - MIN); await no('made since')
    await row(t - 60 * MIN, t - MIN); await no('changed since')
    await row(t - 60 * MIN, t - 2 * MIN - 1_000); await no('changed as that beat was on its way')
    h.saidAt = null; await no('no beat known')
    // Its copy comes while the machines are asked.
    h.saidAt = t - 2 * MIN
    await row(t - 60 * MIN, t - 30 * MIN)
    let came: Promise<unknown> | undefined
    h.meanwhile = () => { h.meanwhile = () => {}; came = row(t - 60 * MIN, t - MIN) }
    h.slowly = () => came ?? Promise.resolve()
    await no('changed while it was judged')
    // The primary's clock is five minutes behind this one: what it made a minute ago says six.
    h.saidAt = t - 2 * MIN; h.ahead = 5 * MIN
    await row(t - 6 * MIN, t - 6 * MIN); await no('made since, by a clock that is behind')
    // Three minutes ahead: made five minutes ago, it says two.
    h.ahead = -3 * MIN
    await row(t - 2 * MIN, t - 2 * MIN)
    expect(await giveStart('devbox', id), 'made before, by a clock that is ahead').toEqual({ given: true })

    // A phone changed it here while the primary was away: the primary's own version is the old one.
    h.ahead = 0; h.writtenHere = true
    const other = await bed()
    const old = { ...(await getTask(other)), updated_at: new Date(t - 30 * MIN).toISOString() }
    putCompanionBases([{ id: other, row: writtenBaseRow({ note: 'Row 3' }, ['note'], wholeBaseRow({ description: '', summary: '' }, old.updated_at)) }])
    await updateTaskRaw(other, { created_at: new Date(t - 60 * MIN).toISOString(), updated_at: new Date(t).toISOString(), note: 'Row 3' } as never, { source: 'test' })
    expect(await giveStart('devbox', other)).toEqual({ given: true })
    // Its version is not known: no.
    putCompanionBases([{ id: other, row: writtenBaseRow({ note: 'Row 3' }, ['description', 'note', 'summary'], undefined) }])
    await updateTaskRaw(other, { note: 'Row 3' } as never, { source: 'test' })
    fs.rmSync(path.join(companionJournalDir()), { recursive: true, force: true })
    primaryDrains(KINDS)
    await no('a version nobody dated')
  })

  it('a start of it elsewhere, known or on its way, a moment ago too: no', async () => {
    const id = await bed()
    const no = async (why: string) => { expect(await giveStart('devbox', id)).toMatchObject({ given: false, why }); expect(records()).toEqual([]) }
    h.rows = [{ claudeSessionId: 's' }]; await no('task_has_session'); h.rows = []
    h.seen = { claudeSessionId: 's' }; await no('task_has_session'); h.seen = undefined
    for (const state of ['session', 'may_have_started', 'not_known']) { h.at = { state, sid: 's' }; await no(state === 'session' ? 'task_has_session' : 'start_on_its_way') }
    h.at = { state: 'unreached' }; h.made = true; await no('start_on_its_way')
    h.made = false
    expect(await giveStart('devbox', id)).toEqual({ given: true })

    const second = await bed()
    let mark: ReturnType<typeof markStart> | undefined
    h.at = { state: 'none' }
    h.meanwhile = () => { mark = markStart(second) }
    expect(await giveStart('devbox', second)).toMatchObject({ given: false, why: 'start_on_its_way' })
    mark!.drop(); h.meanwhile = () => {}
    const kept = await bed()
    expect(await journalStartAsked({ taskId: kept, args: { message: 'go' }, sid: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a' })).toMatchObject({ ok: true })
    expect(await giveStart('devbox', kept)).toMatchObject({ given: false, why: 'start_on_its_way' })
  })

  it('not its lead, the primary heard a moment ago or about to be back, another machine\'s task, the switches, an older primary', async () => {
    const id = await bed()
    const cases: Array<[Partial<typeof h>, string, string?]> = [
      [{ leads: ['newdev'] }, 'start_not_given'], [{ quietMs: 5_000 }, 'start_not_given'], [{ restartingUntil: Date.now() + 60_000 }, 'start_not_given'],
      [{}, 'task_runs_elsewhere', 'newdev'], [{}, 'task_made_on_mac', '__cloudbox__'], [{ gives: false }, 'task_made_on_mac'], [{ starts: false }, 'task_made_on_mac'],
      [{ behind: [id] }, 'copy_behind'], [{ behind: 'many' }, 'copy_behind'], [{ behind: null }, 'copy_behind'], [{ whole: false }, 'copy_behind'],
    ]
    for (const [over, why, host] of cases) {
      const was = { ...h }
      Object.assign(h, over)
      const a = await giveStart(host ?? 'devbox', id)
      expect(a, JSON.stringify([over, host])).toMatchObject({ given: false, why })
      expect((a as { message: string }).message.length).toBeGreaterThan(20)
      Object.assign(h, was)
    }
    expect(await giveStart('devbox', 'mtasknone-0001')).toMatchObject({ given: false, why: 'copy_behind' })
    primaryDrains(KINDS.filter((k) => k !== 'start-given'))
    expect(await giveStart('devbox', id)).toMatchObject({ given: false, why: 'mac_too_old' })
    expect(records()).toEqual([])
  })

  it('what only the primary decides, and what is kept private: never given, each with its words', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ phase: 'COMPLETE', status: 'done' }, 'task_done'], [{ session_ids: ['s'] }, 'task_has_session'],
      [{ start_queue: { at: new Date().toISOString(), parent_id: '', caller_sid: '', host: 'devbox', params: { message: 'go' } } }, 'start_queued'],
      [{ last_start: { state: 'starting', at: new Date().toISOString() } }, 'start_queued'], [{ org_role: 'lead' }, 'lead_needs_mac'],
      [{ workspace: { kind: 'worktree' } }, 'workspace_needs_mac'], [{ pod: { state: 'ready' } }, 'workspace_needs_mac'],
      [{ sync_hold: { at: new Date().toISOString(), by: 'user' } }, 'task_kept_private'],
    ]
    for (const [over, why] of cases) {
      const a = await giveStart('devbox', await bed(over))
      expect(a, why).toMatchObject({ given: false, why })
      expect((a as { message: string }).message).toMatch(/your Mac/i)
    }
    expect(records()).toEqual([])
  })
})
