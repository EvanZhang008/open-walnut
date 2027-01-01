/**
 * `starts_here` of task_start_check on a host's own server while the primary is away (start-ceiling.ts
 * awayStartCheck, start-core.ts noStartHere), held to what the same host then does: the check, the create
 * (write-port.ts taskCreate) and the start's own brake over the REAL offline host and journal.
 *
 *   - present exactly when a private, keyed task asked for now is made here and may start here at once;
 *   - every reason such a create is refused for makes the check a no, in the create's own words;
 *   - a full machine, or one that cannot be counted now, leaves `allowed` as online and promises nothing;
 *   - asked by a person, or while the leader answers: the ceiling alone, and nothing here is asked;
 *   - so do the caller's writes of this minute used up; the journal needs a place for the create and one for its session;
 *   - the check keeps nothing, starts nothing and counts as nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-start-here'))

import { JHOME, cleanupJournalDirs, journalHost, journalLines, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { createWritePort, type WriteActor } from '../../src/replica/write-port.js'
import { CREATE_LOCAL_CAP } from '../../src/replica/away-create-placement.js'
import { KEYED_CREATE_CAP } from '../../src/replica/away-create-fields.js'
import { linkWrite } from '../../src/replica/ws-writes.js'
import { awayStartCheck } from '../../src/replica/start-ceiling.js'
import { noStartHere, TASK_START_CAP } from '../../src/replica/start-core.js'

const JOB: WriteActor = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
const PHONE: WriteActor = { kind: 'device', deviceId: 'dev-garden-phone' }
const CAPS = [TASK_START_CAP, CREATE_LOCAL_CAP, KEYED_CREATE_CAP]
const DRAINS = [...new Set([...JOURNAL_V2_DRAINS, 'plugin-job-actor', 'task-create-keyed'])]
const without = (list: readonly string[], ...out: string[]) => list.filter((x) => !out.includes(x))

beforeEach(() => { vi.useRealTimers() })
afterEach(() => cleanupJournalDirs())

interface State { caps?: readonly string[] | null; drains?: string[] | null; live?: number | null; hostKey?: string | null; maxRecords?: number; spent?: true; silent?: boolean; answersHere?: boolean; actor?: WriteActor }

function rig(o: State) {
  const dir = journalTmpDir()
  const { host } = journalHost(dir, { now: Date.parse('2026-12-31T12:00:00Z') }, { drains: o.drains === undefined ? DRAINS : o.drains, ...(o.maxRecords !== undefined ? { maxRecords: o.maxRecords } : {}) })
  host.configure(jslice())
  // The job's writes of this minute, all used up.
  if (o.spent) for (let i = 0; i < 30; i++) host.handleFollower(JHOME, { op: 'task_create', args: { id: `mjsfill-${String(i).padStart(4, '0')}`, title: 'Rake' }, actor: JOB, base: {} } as never)
  const before = journalLines(dir).length
  const asked: string[] = []
  // As the process manager answers its follower (follower-entry-core.ts): a refusal is an answer, never a throw.
  const request = async (cmd: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    asked.push(cmd)
    if (o.silent) throw new Error('not connected')
    if (cmd === 'follower.sessions') return o.live === null ? { ok: false, error: 'unknown command' } : { ok: true, sessions: Array.from({ length: o.live ?? 1 }, (_, i) => ({ sid: `s${i}`, state: 'idle' })) }
    const r = cmd === 'follower.start' ? host.checkTaskStart(JHOME, String(params.sid), params.actor, false, params.unmade === true ? 2 : 1) : host.handleFollower(JHOME, params as never)
    if (cmd === 'follower.start') expect(params).toMatchObject({ run: 'task', check: true })
    return r.ok ? { ok: true, ...r.result } : { ok: false, error: r.error.message, errorKind: r.error.code, detail: r.error.detail }
  }
  const port = createWritePort({ task: async () => null, board: async () => null, noteWritten: () => {}, capabilities: () => (o.caps === undefined ? CAPS : o.caps) })
  const actor = o.actor ?? JOB
  const handler = awayStartCheck({
    actorOf: () => actor,
    startCaller: { sessionMode: async () => 'bypass', vouchedJob: () => ({ plugin: 'garden', job: 'worker', host: 'devbox' }) as never },
    answersHere: () => o.answersHere !== false,
    noStartHere: (a) => noStartHere({ port, hostKey: o.hostKey === undefined ? 'devbox' : o.hostKey, capabilities: () => (o.caps === undefined ? CAPS : o.caps), liveLimit: () => 2, request, log: () => {} }, a),
  })
  const check = () => new Promise<Record<string, unknown>>((resolve, reject) => {
    const res = { status() { return this }, json(b: Record<string, unknown>) { resolve(b); return this } } as unknown as Response
    handler({ method: 'POST', path: '/v1/tasks/start-check', body: { mode: 'bypass' }, headers: {}, socket: {} } as unknown as Request, res, (e?: unknown) => reject(e ?? new Error('passed on')))
  })
  const create = async () => await port.taskCreate(linkWrite({ request, linked: () => true, log: () => {} }), actor, {
    title: 'Water bed 1', project: 'Garden beds', local: true, pinned: false, idempotency_key: 'garden:bed-1',
  }) as unknown as { status: number; body: { error?: { message: string } } }
  return { host, check, create, asked, records: () => journalLines(dir).slice(before).map((l) => JSON.parse(l)).filter((r) => typeof r.seq === 'number') }
}

/** Each state this host can be in: whether the create is made there, and what the check says of the start. */
const STATES: Array<[string, State, { made: boolean; answer: 'starts' | 'no' | 'promises nothing' }]> = [
  ['nothing in the way', {}, { made: true, answer: 'starts' }],
  ['a process manager that starts no task', { caps: without(CAPS, TASK_START_CAP) }, { made: true, answer: 'no' }],
  ['a process manager that keeps no key', { caps: without(CAPS, KEYED_CREATE_CAP) }, { made: false, answer: 'no' }],
  ['a process manager not heard of yet', { caps: null }, { made: false, answer: 'no' }],
  ['a primary that takes no key', { drains: without(DRAINS, 'task-create-keyed') }, { made: false, answer: 'no' }],
  ['a primary that takes no create', { drains: without(DRAINS, 'task-create') }, { made: false, answer: 'no' }],
  ['a primary that takes nothing of a plugin job', { drains: without(DRAINS, 'plugin-job-actor') }, { made: false, answer: 'no' }],
  ['a primary that said nothing it takes', { drains: null }, { made: false, answer: 'no' }],
  ['a primary that takes no session of a task', { drains: without(DRAINS, 'task-start') }, { made: true, answer: 'no' }],
  ['a primary that takes no session', { drains: without(DRAINS, 'session') }, { made: true, answer: 'no' }],
  ['a full journal', { maxRecords: 0 }, { made: false, answer: 'no' }],
  ['one free place in the journal, which the create takes', { maxRecords: 1 }, { made: true, answer: 'no' }],
  ['two free places in the journal', { maxRecords: 2 }, { made: true, answer: 'starts' }],
  ['the caller\'s writes of this minute used up', { spent: true }, { made: false, answer: 'promises nothing' }],
  ['a process manager that does not answer', { silent: true }, { made: false, answer: 'no' }],
  ['a host with no name of its own', { hostKey: null }, { made: true, answer: 'no' }],
  ['a full machine', { live: 2 }, { made: true, answer: 'promises nothing' }],
  ['live sessions that cannot be counted', { live: null }, { made: true, answer: 'promises nothing' }],
]

describe('the check says what the create and its start then do', () => {
  it.each(STATES)('%s', async (_name, state, is) => {
    const r = rig(state)
    const said = await r.check()
    expect(r.records(), 'the check keeps nothing').toEqual([])
    const made = await r.create()
    expect(made.status, JSON.stringify(made)).toBe(is.made ? 201 : state.spent ? 429 : 503)
    if (is.answer === 'starts') expect(said).toEqual({ allowed: true, mode: 'bypass', caller: 'plugin-job', starts_here: true })
    if (is.answer === 'promises nothing') expect(said).toEqual({ allowed: true, mode: 'bypass', caller: 'plugin-job' })
    if (is.answer === 'no') {
      expect(said).toEqual({ allowed: false, mode: 'bypass', caller: 'plugin-job', reason: expect.any(String) })
      // One decision: the create's own refusal, in its own words (a silent host has none to give).
      if (!is.made && !state.silent && state.caps !== null) expect(said.reason).toBe(made.body.error!.message)
    }
  })
})

describe('a check counts as nothing', () => {
  it('a full journal asked ahead is no refused write on the health page; a create it refuses is one', async () => {
    const r = rig({ maxRecords: 0 })
    for (let i = 0; i < 3; i++) await r.check()
    expect(r.host.drain(JHOME, DRAINS).fill).toMatchObject({ refused: 0 })
    await r.create()
    expect(r.host.drain(JHOME, DRAINS).fill).toMatchObject({ refused: 1 })
  })

  it('none of the caller\'s writes of this minute is used up by asking', async () => {
    const r = rig({})
    for (let i = 0; i < 40; i++) await r.check()
    expect(await r.create()).toMatchObject({ status: 201 })
  })
})

describe('the ceiling alone', () => {
  it.each([['while the leader answers', { answersHere: false }], ['for a person, whose start is the leader\'s', { actor: PHONE }]] as Array<[string, State]>)('%s: no promise, and nothing of this host is asked', async (_name, state) => {
    const r = rig({ ...state, live: 2 })
    const said = await r.check()
    expect(said).toMatchObject({ allowed: true })
    expect(said).not.toHaveProperty('starts_here')
    expect(r.asked).toEqual([])
  })
})
