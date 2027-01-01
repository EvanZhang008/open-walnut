/**
 * What is said of the words of a start on the companion's own machine is so (src/core/leader/start-here.ts,
 * start-settle.ts, starts-owed.ts):
 *
 *   - typed while a session is up and its start is still in the book, they are in the book before any answer;
 *   - the primary began a session with them, or gave them, and left before it said so: the session's machine is asked, and
 *     they are not given again; where it does not say, they wait for the primary's word;
 *   - a Start that says nothing, of a task whose copy here may be behind, is kept as one with words is;
 *   - a task closed while its start was on its way: a session may have the words, and the task says that;
 *   - words typed during a Start that says nothing, which is then refused, are the start from then on;
 *   - a start past its time that the primary holds, and a new one in its place: the primary makes nothing of its copy.
 *
 * Real: the companion's server in this process (helpers/owing-companion.ts). On real processes:
 * tests/e2e/companion-start-words-once-e2e.test.ts. Every order of events: tests/e2e/companion-start-words-e2e.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-start-words-said', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { getTask } from '../../src/core/task-manager.js'
import { ownStarted } from '../../src/core/leader/own-started.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { _resetOwedPayingForTesting, payOwedStarts } from '../../src/core/leader/starts-owed-pay.js'
import { LATE_START_MS, startWordsId } from '../../src/core/leader/start-late.js'
import { ackCompanionJournal, companionJournalRecords, drainCompanionJournal } from '../../src/core/companion-journal.js'
import { setLeaderPresence } from '../../src/core/server-role.js'
import { startSessionId } from '../../src/replica/start-core.js'
import { emptyBook } from '../helpers/own-machine-pm.js'
import { KINDS, owingCompanion, type OwingCompanion } from '../helpers/owing-companion.js'
import { waitFor } from '../helpers/poll-wait.js'

let c: OwingCompanion
beforeAll(async () => { c = await owingCompanion('walnut-start-words-said') }, 180_000)
afterAll(async () => {
  await c.stop()
  if (env.caps === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.caps
  if (env.takeover === undefined) delete process.env.WALNUT_LEADER_TAKEOVER_MS
  else process.env.WALNUT_LEADER_TAKEOVER_MS = env.takeover
}, 60_000)
beforeEach(async () => { c.pm.reset(); setLeaderPresence(false, 'test'); await emptyBook(); if (!(await c.linked())) await c.link() })

const press = (id: string, message?: string, op: string = crypto.randomUUID()) => c.user('POST', `/api/v1/tasks/${id}/start`, message === undefined ? {} : { message }, { 'x-walnut-op-id': op })
const onTask = async (id: string): Promise<string> => { const t = await getTask(id); return `${t.description ?? ''}\n${t.note ?? ''}` }
const lastLines = async (id: string) => (await c.given(id)).map((w) => w.trim().split('\n').at(-1))
/** A start with words the primary took, made nothing of as far as this companion heard, and is away again. */
async function taken(words: string, later: string[] = []): Promise<{ id: string; op: string; ops: string[] }> {
  const id = await c.bed(), op = crypto.randomUUID()
  c.pm.start = 'failed'
  expect((await press(id, words, op)).status).toBe(504)
  for (const more of later) await press(id, more)
  c.restarted()
  await c.primaryReads()
  const debt = (await c.debtOf(id))!
  const ops = [op, ...(debt.then ?? []).map((x) => x.opId)]
  expect(debt.handed!.ops).toEqual(ops)
  return { id, op, ops }
}
/** Its clock may have looked while the primary was here, and looks again in half a minute: at once here. */
const primaryLeaves = () => { setLeaderPresence(false, 'test'); c.pm.start = 'ok'; _resetOwedPayingForTesting() }
const run = (taskId: string, sid: string) => c.pm.runs.set(sid, { sid, taskId, title: '', cwd: '', mode: 'default', startedAt: Date.now(), state: 'working' })
/** The clock that pays what is owed, as often as it would in `n` seconds. */
const looks = async (n: number) => { for (let i = 0; i < n; i++) await payOwedStarts() }

describe('a session is up, and its start is in the book still', () => {
  it('words typed then are in the book before the answer says that they are taken, and go in', async () => {
    const id = await c.bed()
    c.pm.start = 'lost'
    expect((await press(id, 'Water the row')).status).toBe(504)
    c.pm.start = 'ok'
    c.unlink(); await c.link()
    await ownStarted().now()
    expect(c.runsOf(id)).toHaveLength(1)
    const r = await press(id, 'Rake the path')
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { started: true, note: expect.stringContaining('What you typed now goes in after them') } })
    await waitFor(async () => (await c.given(id)).length === 2, 10_000, 'both to be in it')
    expect(await lastLines(id)).toEqual(['Water the row', 'Rake the path'])
    expect(await c.debtOf(id)).toBeUndefined()
  }, 60_000)
})

describe('the primary gave the words, and left before it said so', () => {
  it('it began the session with them, under the id the start names: none of them goes in again', async () => {
    const { id, op } = await taken('Water the row')
    const sid = startSessionId(op, id)
    run(id, sid)
    c.pm.into.push({ sid, id: startWordsId(op, sid), text: 'Water the row' })
    primaryLeaves()
    await looks(3)
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
    expect(await c.given(id)).toEqual(['Water the row'])
  }, 60_000)

  it.each(['working', 'stopped'])('words after it: that machine has the one the primary gave, and gets the other (the session is %s)', async (state) => {
    const { id, op, ops } = await taken('Water the row', ['Rake the path', 'Oil the shears'])
    const sid = startSessionId(op, id)
    run(id, sid)
    c.pm.runs.get(sid)!.state = state
    c.pm.into.push({ sid, id: startWordsId(op, sid), text: 'Water the row' }, { sid, id: startWordsId(ops[1]!, sid), text: 'Rake the path' })
    primaryLeaves()
    await waitFor(async () => !(await c.debtOf(id)) && (await c.given(id)).length === 3, 20_000, 'the last of them to go in')
    await looks(3)
    expect(await lastLines(id)).toEqual(['Water the row', 'Rake the path', 'Oil the shears'])
  }, 60_000)

  it('a session of an engine that names its own, which the primary may have begun with them: they wait for its word', async () => {
    const { id, op } = await taken('Water the row')
    const sid = crypto.randomUUID()
    run(id, sid)
    primaryLeaves()
    const r = await press(id, 'Rake the path')
    expect(r.status, JSON.stringify(r)).toBe(409)
    await looks(3)
    await waitFor(async () => (await c.given(id)).length === 1, 10_000, 'the new words to go in')
    expect(await c.given(id)).toEqual(['Rake the path'])
    expect(await c.debtOf(id)).toMatchObject({ opId: op, body: { message: 'Water the row' } })
    // It is back, and says so.
    await c.primaryReads([{ taskId: id, opId: op, in: 'session' }])
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
    expect(await c.given(id)).toEqual(['Rake the path'])
  }, 60_000)

  it('that machine cannot be asked just now: they wait, and go in once it says that it has none of them', async () => {
    const { id, op } = await taken('Water the row', ['Rake the path'])
    const sid = startSessionId(op, id)
    run(id, sid)
    await ownStarted().now()
    primaryLeaves()
    const gate = await import('../../src/core/send-direct-gate.js')
    const silent = vi.spyOn(gate, 'deliveryMarkersOnHost').mockResolvedValue(null)
    try {
      await looks(3)
      expect(silent).toHaveBeenCalled()
      expect(await c.given(id)).toEqual([])
      expect(await c.debtOf(id)).toMatchObject({ done: true, then: [{ message: 'Rake the path' }] })
    } finally { silent.mockRestore() }
    await waitFor(async () => (await c.given(id)).length === 1, 20_000, 'it to go in')
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
  }, 60_000)
})

describe('a Start that says nothing', () => {
  it('of a task the copy of which may be behind: kept, as one with words is', async () => {
    const id = await c.bed()
    await drainCompanionJournal(KINDS.filter((k) => k !== 'start-owed'))
    await ackCompanionJournal(companionJournalRecords().filter((r) => r.taskId === id).map((r) => r.seq), Date.now())
    const behind = vi.spyOn((await getBackupLeader())!, 'tasksBehind').mockReturnValue('many' as never)
    try {
      const r = await press(id)
      expect(r, JSON.stringify(r)).toMatchObject({ status: 503, body: { error: { message: expect.stringMatching(/Nothing was started yet\. Your start is kept, and Walnut makes it by itself/) } } })
      expect(JSON.stringify(r.body)).not.toMatch(/Press Start again once/)
      expect(await c.debtOf(id)).toMatchObject({ body: {}, by: { person: true } })
      // Words typed now are the start: there is nothing for them to go in after.
      const words = await press(id, 'Water the row')
      expect(words.body.error, JSON.stringify(words)).toMatchObject({ message: expect.stringContaining('Your start is kept') })
      expect(await c.debtOf(id)).toMatchObject({ body: { message: 'Water the row' } })
      expect((await c.debtOf(id))!.then).toBeUndefined()
    } finally { behind.mockRestore() }
  }, 60_000)

  it('of a task whose older start is past its time: that one is kept again, and asked for by itself', async () => {
    const id = await c.bed()
    await drainCompanionJournal(KINDS.filter((k) => k !== 'start-owed'))
    await ackCompanionJournal(companionJournalRecords().filter((r) => r.taskId === id).map((r) => r.seq), Date.now())
    const behind = vi.spyOn((await getBackupLeader())!, 'tasksBehind').mockReturnValue('many' as never)
    expect(JSON.stringify((await press(id, 'Water the row')).body)).toContain('Your start is kept')
    const real = Date.now, later = vi.spyOn(Date, 'now').mockImplementation(() => real() + LATE_START_MS + 60_000)
    _resetOwedPayingForTesting()
    try {
      await waitFor(async () => { await payOwedStarts(); return (await c.debtOf(id))?.late === true }, 20_000, 'its time to be over')
      const r = await press(id)
      expect(JSON.stringify(r.body)).toContain('Walnut makes it by itself as soon as it can')
      expect(await c.debtOf(id)).toMatchObject({ body: { message: 'Water the row' } })
      expect((await c.debtOf(id))!.late).toBeUndefined()
      behind.mockClear(); _resetOwedPayingForTesting()
      await waitFor(async () => { await payOwedStarts(); return behind.mock.calls.length > 0 }, 10_000, 'it to be asked for again with no press')
    } finally { behind.mockRestore(); later.mockRestore() }
  }, 60_000)

  it('refused while new words were typed: they are started here, by themselves', async () => {
    const id = await c.bed('Weed the bean row')
    // That machine is full: it holds its answer to the first ask until the words are typed, and says so to the next at once.
    c.pm.start = 'full'
    const registry = await import('../../src/web/ws/bridge-registry.js'), real = registry.bridgeRequest
    let answer: () => void = () => {}
    const typed = new Promise<void>((r) => { answer = r })
    let held = false
    const hold = vi.spyOn(registry, 'bridgeRequest').mockImplementation(async (host, cmd, params, ms) => {
      const r = await real(host, cmd, params as never, ms)
      if (cmd === 'leader.start' && !held) { held = true; await typed }
      return r
    })
    try {
      const first = press(id)
      await waitFor(() => held, 20_000, 'the empty start to be under way')
      const words = await press(id, 'Rake the path')
      expect(words, JSON.stringify(words)).toMatchObject({ status: 504, body: { error: { message: expect.stringContaining('What you typed now is kept and goes in after it') } } })
      answer()
      expect((await first).status).toBe(503)
      expect(await c.debtOf(id), 'the words are the start now').toMatchObject({ body: { message: 'Rake the path' }, by: { person: true } })
      c.pm.start = 'ok'
      await waitFor(() => c.runsOf(id).length === 1, 15_000, 'the words to be started')
    } finally { answer(); hold.mockRestore() }
    expect(await lastLines(id)).toEqual(['Rake the path'])
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
  }, 60_000)
})

describe('a task closed while its start was on its way', () => {
  const close = async (id: string) => {
    expect((await c.user('PATCH', `/api/v1/tasks/${id}`, { phase: 'COMPLETE' })).status).toBeLessThan(300)
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
  }

  it('it went out: the task says that a session may have the words, and that the later ones never went', async () => {
    const id = await c.bed()
    c.pm.start = 'slow'
    void press(id, 'Water the row').catch(() => {})
    await waitFor(() => c.pm.starting.has(id), 20_000, 'the start to be under way')
    await press(id, 'Rake the path')
    await close(id)
    const [first, later] = (await onTask(id)).split('A start of this task asked for earlier ').slice(1)
    expect(first).toMatch(/^may have started: the task was closed while its start was on its way, so a session may have these words[\s\S]*Water the row/)
    expect(later).toMatch(/^never started: the task was closed before its start was made[\s\S]*Rake the path/)
    c.pm.starting.clear()
  }, 60_000)

  it('the primary had it: the same', async () => {
    const { id } = await taken('Water the row')
    primaryLeaves()
    c.pm.start = 'failed'
    await close(id)
    expect(await onTask(id)).toMatch(/may have started: the task was closed while[\s\S]*Water the row/)
    expect(await onTask(id)).not.toContain('never started')
  }, 60_000)

  it('its session is there: nothing is said of it', async () => {
    const id = await c.bed()
    c.pm.start = 'lost'
    await press(id, 'Water the row')
    c.pm.start = 'ok'
    c.unlink(); await c.link()
    await ownStarted().now()
    await close(id)
    expect(await onTask(id)).not.toMatch(/never started|may have started/)
    expect(await lastLines(id)).toEqual(['Water the row'])
  }, 60_000)
})

describe('a start past its time that the primary holds', () => {
  it('the person starts the task again with other words: the primary makes nothing of its copy of the old one', async () => {
    const { id, op } = await taken('Water the row')
    primaryLeaves()
    c.pm.start = 'failed'
    const real = Date.now, later = vi.spyOn(Date, 'now').mockImplementation(() => real() + LATE_START_MS + 60_000)
    try {
      await waitFor(async () => { await payOwedStarts(); return (await c.debtOf(id))?.late === true }, 20_000, 'its time to be over')
      c.pm.start = 'ok'
      const r = await press(id, 'Water it today')
      expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { started: true } })
      expect(companionJournalRecords().filter((x) => x.taskId === id && x.kind === 'start-dropped')).toMatchObject([{ ops: [op] }])
    } finally { later.mockRestore() }
    expect(await lastLines(id)).toEqual(['Water it today'])
    expect(await onTask(id)).toContain('Water the row')
  }, 60_000)
})
