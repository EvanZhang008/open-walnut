/**
 * The words of a start on the companion's own machine are never lost (src/core/leader/starts-owed.ts leaveBook,
 * start-settle.ts): they are in a session, still owed, or on the task with what became of the start.
 *
 *   - the primary took a start, made none and went away again: a new press is started here, with the older words first;
 *   - a task whose row is missing for a moment is not gone; a delete on record is;
 *   - a person's Start with other words while older ones are owed: both go in, in their order, in one session;
 *   - asked again under its id while the machine is not linked: it stays owed, and the answer says so;
 *   - a book that cannot be read for a moment is read again; of a broken one, what is whole is still owed;
 *   - a machine nobody can ask for two hours: the task says what is known, and a new press is not held up by it.
 *
 * And every order of events at random, a fixed few of them in the repo's run (START_WORDS_SEEDS=<n> or <from>-<to> for more).
 *
 * Real: the companion's server in this process (helpers/owing-companion.ts). On real processes, with a real restart and a
 * real primary: tests/e2e/companion-start-words-handover-e2e.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-start-words', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

/** Each time a press was named as part of a start (a restart after that answers it by that start): the book on the disk then. */
const named = vi.hoisted(() => [] as Array<{ op: string; sid: string | undefined; book: string }>)
vi.mock('../../src/core/offline-merge/ledger.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/offline-merge/ledger.js')>()
  const [{ readFileSync }, { WALNUT_HOME: home }] = await Promise.all([import('node:fs'), import('../../src/constants.js')])
  const book = (): string => { try { return readFileSync(path.join(home, 'cache', 'journal', 'starts-owed.json'), 'utf8') } catch { return '' } }
  return { ...real, noteOwnStart: (op: string, start: Parameters<typeof real.noteOwnStart>[1]) => { named.push({ op, sid: start?.sid, book: book() }); real.noteOwnStart(op, start) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { deleteTask, getTask, taskStoreForReplica } from '../../src/core/task-manager.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { oweStart } from '../../src/core/leader/starts-owed.js'
import { startAs } from '../../src/core/leader/start-here.js'
import { payOwedStarts } from '../../src/core/leader/starts-owed-pay.js'
import { listQueuedOps } from '../../src/core/task-queue.js'
import { LATE_START_MS, startWordsId } from '../../src/core/leader/start-late.js'
import { ackCompanionJournal, companionJournalRecords, drainCompanionJournal } from '../../src/core/companion-journal.js'
import { replicaPut, replicaSync } from '../../src/core/replication/task-replica-store.js'
import { setLeaderPresence } from '../../src/core/server-role.js'
import { startSessionId } from '../../src/replica/start-core.js'
import { emptyBook } from '../helpers/own-machine-pm.js'
import { KINDS, owingCompanion, type OwingCompanion } from '../helpers/owing-companion.js'
import { waitFor } from '../helpers/poll-wait.js'

let c: OwingCompanion
beforeAll(async () => { c = await owingCompanion('walnut-start-words') }, 180_000)
afterAll(async () => {
  await c.stop()
  if (env.caps === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.caps
  if (env.takeover === undefined) delete process.env.WALNUT_LEADER_TAKEOVER_MS
  else process.env.WALNUT_LEADER_TAKEOVER_MS = env.takeover
}, 60_000)
beforeEach(async () => { c.pm.reset(); setLeaderPresence(false, 'test'); await emptyBook() })

const press = (id: string, message?: string, op: string = crypto.randomUUID()) => c.user('POST', `/api/v1/tasks/${id}/start`, message === undefined ? {} : { message }, { 'x-walnut-op-id': op })
/** A task whose start broke off at the machine, and is owed. */
async function owes(message = 'Water the row', op?: string): Promise<string> {
  const id = await c.bed()
  c.pm.start = 'failed'
  expect((await press(id, message, op)).status).toBe(504)
  return id
}
const given = (id: string): Promise<string[]> => c.given(id)
const onTask = async (id: string): Promise<string> => { const t = await getTask(id); return `${t.description ?? ''}\n${t.note ?? ''}` }

describe('the primary took a start, made no session of it, and is away again', () => {
  async function taken(id: string): Promise<void> {
    c.restarted()
    expect((await c.primaryReads()).filter((r) => r.taskId === id)).toMatchObject([{ kind: 'start-asked', owed: true }])
    expect(companionJournalRecords().filter((r) => r.kind === 'start-asked' && r.taskId === id)).toEqual([])
    expect(await c.debtOf(id)).toMatchObject({ handed: { ops: [expect.any(String)] } })
    setLeaderPresence(false, 'test')
    c.pm.start = 'ok'
  }

  it('a press with new words starts it here: the older words first, then the new ones', async () => {
    const id = await owes()
    await taken(id)
    const r = await press(id, 'Water it again')
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { started: true, note: expect.stringContaining('went in first') } })
    expect(c.runsOf(id)).toHaveLength(1)
    await waitFor(async () => (await given(id)).length === 2, 10_000, 'both to be in it')
    expect((await given(id)).map((w) => w.trim().split('\n').at(-1))).toEqual(['Water the row', 'Water it again'])
    expect(await c.debtOf(id)).toBeUndefined()
    // The primary's copy of both is called off.
    expect(companionJournalRecords().filter((x) => x.kind === 'start-dropped' && x.taskId === id)).toMatchObject([{ ops: [expect.any(String)] }])
  }, 60_000)

  it('with nobody pressing, this companion makes it', async () => {
    const id = await owes()
    await taken(id)
    await waitFor(() => c.runsOf(id).length === 1, 20_000, 'it to be made')
    expect((await given(id))[0]).toContain('Water the row')
  }, 60_000)

  it('a start of a session kept for the primary, which took it: no press hears that it is kept any more', async () => {
    const id = await c.bed()
    const { keepStartForMac } = await import('../../src/core/leader/start-kept.js')
    expect(await keepStartForMac({ ref: id, body: { message: 'Coil the hose' }, callerSid: crypto.randomUUID(), callerHost: 'devbox' })).toMatchObject({ id })
    // While it is here, a person's words wait beside it, and say so.
    const waits = await press(id, 'Oil the shears')
    expect(waits, JSON.stringify(waits)).toMatchObject({ status: 202, body: { kept_for_mac: true, kept_why: expect.stringContaining('what you typed now goes in after it') } })
    expect(await c.debtOf(id)).toMatchObject({ body: { message: 'Oil the shears' } })
    expect((await c.primaryReads()).filter((r) => r.taskId === id).map((r) => (r.args as { message: string }).message)).toEqual(['Coil the hose', 'Oil the shears'])
  }, 60_000)
})

describe('a task that is not in the list', () => {
  /** The tasks the primary has: one with writes that still wait here is not in its list, and would keep the list from being whole. */
  async function primaryRows(): Promise<Array<{ id: string }>> {
    const waiting = new Set<unknown>([...(await listQueuedOps()).map((op) => op.id), ...companionJournalRecords().map((r) => r.taskId)])
    return (await taskStoreForReplica()).tasks.filter((t) => !waiting.has(t.id))
  }

  /** The primary took the task's create; then its list without `id` comes, from `asOf`, and the hold of a local write is over. */
  async function listWithout(id: string, asOf: number, removed = 1): Promise<void> {
    const real = Date.now
    const said: unknown[] = []
    await waitFor(async () => {
      // A read that does not take the start with it: that is the next one's.
      await drainCompanionJournal(KINDS.filter((k) => k !== 'start-owed'))
      await ackCompanionJournal(companionJournalRecords().filter((r) => r.taskId === id && r.kind === 'task-create').map((r) => r.seq), Date.now())
      const later = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
      try {
        const r = await replicaSync({ kind: 'tasks', entries: (await primaryRows()).filter((t) => t.id !== id).map((t) => ({ k: t.id, h: 'a'.repeat(12) })), asOf })
        said.push(r)
        return 'removed' in r && r.removed === removed
      } finally { later.mockRestore() }
    }, 10_000, 'the list to take the row away').catch((err: unknown) => { throw new Error(`${String(err)} ${JSON.stringify([said.at(-1), companionJournalRecords().filter((r) => r.taskId === id)])}`) })
  }

  /** The rows a list asked for, as its last batch. */
  async function putRows(rows: unknown[]): Promise<void> {
    const real = Date.now, later = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
    try { expect(await replicaPut({ kind: 'tasks', rows, last: true })).toMatchObject({ ok: true, held: 0 }) } finally { later.mockRestore() }
  }

  it('for a moment, by a list made before the primary took it: still owed, and made once the row is back', async () => {
    const id = await owes()
    c.restarted()
    const row = (await taskStoreForReplica()).tasks.find((t) => t.id === id)!
    setLeaderPresence(true, 'test')
    await listWithout(id, Date.now())
    expect(await getTask(id).catch(() => null)).toBeNull()
    expect((await c.primaryReads()).filter((r) => r.taskId === id)).toEqual([])
    await payOwedStarts()
    expect(await c.debtOf(id)).toMatchObject({ body: { message: 'Water the row' } })
    await putRows([row])
    expect((await getTask(id)).id).toBe(id)
    expect((await c.primaryReads()).filter((r) => r.taskId === id)).toHaveLength(1)
  }, 60_000)

  it('and a later list of the primary lacks it too: deleted there, and owed no more', async () => {
    const id = await owes()
    c.restarted()
    setLeaderPresence(true, 'test')
    await listWithout(id, Date.now())
    await c.primaryReads()
    expect(await c.debtOf(id)).toBeDefined()
    await listWithout(id, Date.now() + 5 * 60_000, 0)
    await putRows(await primaryRows())
    await c.primaryReads()
    expect(await c.debtOf(id)).toBeUndefined()
  }, 60_000)

  it('deleted here: owed no more at once', async () => {
    const id = await owes()
    const { task } = await deleteTask(id)
    bus.emit(EventNames.TASK_DELETED, { id, task }, ['web-ui'], { source: 'api' })
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
  }, 30_000)
})

describe('other words while older ones are owed', () => {
  it('both go into one session, in their order, and the answer says so', async () => {
    const id = await owes()
    c.restarted()
    c.pm.start = 'ok'
    const r = await press(id, 'Rake the path')
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { note: expect.stringContaining('What you typed now goes in after them') } })
    await waitFor(async () => (await given(id)).length === 2, 10_000, 'both to be in it')
    expect((await given(id)).map((w) => w.trim().split('\n').at(-1))).toEqual(['Water the row', 'Rake the path'])
    expect(c.runsOf(id)).toHaveLength(1)
  }, 60_000)

  it('the older start is on its way: the new words are kept, say so, and go in when its session is there', async () => {
    const id = await c.bed()
    c.pm.start = 'slow'
    void press(id, 'Water the row').catch(() => {})
    await waitFor(() => c.pm.starting.has(id), 20_000, 'the start to be under way')
    const r = await press(id, 'Rake the path')
    expect(r, JSON.stringify(r)).toMatchObject({ status: 504, body: { error: { code: 'start_unconfirmed', message: expect.stringContaining('What you typed now is kept and goes in after it') } } })
    const sid = c.pm.starting.get(id)!
    c.pm.starting.clear()
    c.pm.runs.set(sid, { sid, taskId: id, title: '', cwd: '', mode: 'default', startedAt: Date.now(), state: 'working' })
    c.restarted()
    await waitFor(async () => (await given(id)).includes('Rake the path'), 20_000, 'the new words to go in')
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
  }, 60_000)

  it('refused at once with nothing owed before: the task says so and keeps the words', async () => {
    const id = await c.bed()
    c.pm.start = 'full'
    expect((await press(id, 'Turn the compost')).status).toBe(503)
    expect(await c.debtOf(id)).toBeUndefined()
    const t = await getTask(id)
    expect(t.description).toBe('Turn the compost')
    expect(t.last_start).toMatchObject({ state: 'failed', error: expect.stringMatching(/^Did not start: .*live session limit.*Its words are the description of the task\.$/) })
    // A second one, where the description is taken: in the note, and both stay.
    expect((await press(id, 'Mend the fence')).status).toBe(503)
    expect(await onTask(id)).toMatch(/Turn the compost[\s\S]*never started[\s\S]*Mend the fence/)
  }, 60_000)

  it('refused because its machine takes none for now: the answer and the task say when the next can start, and nobody is told to press Start now', async () => {
    const id = await c.bed()
    c.pm.start = 'hour'
    const r = await press(id, 'Turn the compost')
    expect(r, JSON.stringify(r)).toMatchObject({ status: 429, body: { error: { code: 'throttled', message: expect.stringContaining('the next one can start at 14:20 UTC'), retryAfter: 42 * 60 } } })
    const t = await getTask(id)
    expect(t.last_start).toMatchObject({ state: 'failed', error: expect.stringMatching(/^Did not start: .*the next one can start at 14:20 UTC, in 42 min\. Its words are the description of the task\.$/) })
    expect(t.description).toBe('Turn the compost')
    // Its machine was told who pressed, which is what its limit goes by.
    expect(c.pm.asked.at(-1)).toMatchObject({ person: true })
  }, 60_000)

  it('refused because others start there at this moment: the task keeps the words, and says to press again in a minute', async () => {
    const id = await c.bed()
    c.pm.start = 'crowded'
    expect(await press(id, 'Turn the compost')).toMatchObject({ status: 429, body: { error: { retryAfter: 5 } } })
    expect((await getTask(id)).last_start).toMatchObject({ state: 'failed', error: 'Did not start: other sessions are starting on this host. Press Start again in a minute. Its words are the description of the task.' })
  }, 60_000)

  it('an agent over the hourly limit: its start is kept for the primary and told so once, never also said as not started', async () => {
    const id = await c.bed()
    c.pm.start = 'hour'
    const r = await startAs({ person: false, sid: 'aa0e8400-e29b-41d4-a716-446655440031', unproven: false }, { ref: id, body: { message: 'Turn the compost' }, opId: crypto.randomUUID() })
    expect(r, JSON.stringify(r)).toMatchObject({ status: 202, body: { started: false, kept_for_mac: true, kept_why: expect.stringContaining('the next one can start at 14:20 UTC') } })
    expect(c.pm.asked.at(-1)).not.toHaveProperty('person')
    expect((await getTask(id)).last_start?.state ?? 'none').not.toBe('failed')
    expect(companionJournalRecords().filter((x) => x.kind === 'start-asked' && x.taskId === id)).toHaveLength(1)
  }, 60_000)

  it('an agent\'s owed start that a person presses is that person\'s: its machine is told so, with the agent\'s words', async () => {
    const id = await c.bed(), sid = 'aa0e8400-e29b-41d4-a716-446655440032'
    c.pm.start = 'failed'
    expect((await startAs({ person: false, sid, unproven: false }, { ref: id, body: { message: 'Turn the compost' }, opId: crypto.randomUUID() }))?.status).toBe(504)
    expect(await c.debtOf(id)).toMatchObject({ by: { person: false, sid } })
    c.restarted()
    c.pm.start = 'ok'
    const r = await press(id)
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { started: true } })
    expect(c.pm.asked.at(-1)).toMatchObject({ person: true, actor: { kind: 'session', sid } })
    expect((await given(id))[0]).toContain('Turn the compost')
  }, 60_000)

  it('an agent\'s owed start that a person pressed and that did not come about: each later try of it is still that person\'s', async () => {
    const id = await c.bed(), sid = 'aa0e8400-e29b-41d4-a716-446655440033'
    c.pm.start = 'failed'
    expect((await startAs({ person: false, sid, unproven: false }, { ref: id, body: { message: 'Turn the compost' }, opId: crypto.randomUUID() }))?.status).toBe(504)
    c.restarted()
    await press(id)
    expect(c.pm.asked.at(-1)).toMatchObject({ person: true })
    expect(c.runsOf(id)).toHaveLength(0)
    // Paid by itself from what is on the disk, after a restart too.
    c.restarted()
    const asked = c.pm.asked.length
    c.pm.start = 'ok'
    await waitFor(() => c.runsOf(id).length === 1, 30_000, 'it to be made')
    expect(c.pm.asked.slice(asked)).toMatchObject([{ person: true, actor: { kind: 'session', sid } }])
    expect((await given(id))[0]).toContain('Turn the compost')
  }, 60_000)

  it('the task closed: its words stay on it', async () => {
    const id = await owes('Water the row')
    expect((await c.user('PATCH', `/api/v1/tasks/${id}`, { phase: 'COMPLETE' })).status).toBeLessThan(300)
    await waitFor(async () => !(await c.debtOf(id)), 10_000, 'nothing to be owed')
    expect(await onTask(id)).toMatch(/never started: the task was closed[\s\S]*Water the row/)
  }, 30_000)
})

describe('a press with other words while the first start is owed, cut by a restart', () => {
  it('is named as part of that start only once its words are on the disk: before, asked again, it is a press of its own', async () => {
    const first = crypto.randomUUID(), op = crypto.randomUUID()
    const id = await owes('Water the row', first)
    c.pm.start = 'ok'
    named.length = 0
    expect((await press(id, 'Stake the peas', op)).status).toBe(200)
    const mine = named.filter((n) => n.op === op)
    expect(mine[0]).toMatchObject({ sid: startSessionId(op, id) })
    const asTheFirst = mine.filter((n) => n.sid === startSessionId(first, id))
    expect(asTheFirst.length).toBeGreaterThan(0)
    for (const n of asTheFirst) expect(n.book).toContain('Stake the peas')
    await waitFor(async () => (await given(id)).length === 2, 10_000, 'both to be in it')
  }, 60_000)
})

describe('asked again under its id, the machine not linked after a restart', () => {
  it('stays owed, says that it is looked at, and is made once the machine is there', async () => {
    const op = crypto.randomUUID(), id = await owes('Water the row', op)
    c.unlink()
    c.restarted()
    try {
      const { startAs } = await import('../../src/core/leader/start-here.js')
      const r = await startAs({ person: true, unproven: false }, { ref: id, body: { message: 'Water the row' }, opId: op })
      expect(r, JSON.stringify(r)).toMatchObject({ status: 503, body: { error: { code: 'start_not_known', message: expect.stringMatching(/Walnut is looking at it.*still waits, with its words/) } } })
      expect(await c.debtOf(id)).toMatchObject({ opId: op })
      expect((await c.debtOf(id))!.then).toBeUndefined()
      // And one nobody asked for before: kept as well, never lost to "try again".
      const other = await c.bed()
      const fresh = await startAs({ person: true, unproven: false }, { ref: other, body: { message: 'Stake the peas' }, opId: crypto.randomUUID() })
      expect(fresh!.body.error, JSON.stringify(fresh)).toMatchObject({ message: expect.stringContaining('Your start is kept') })
      c.pm.start = 'ok'
      await c.link()
      await waitFor(() => c.runsOf(id).length === 1 && c.runsOf(other).length === 1, 30_000, 'both to be made')
      expect(c.runsOf(id)[0]!.sid).toBe(startSessionId(op, id))
      expect((await given(other))[0]).toContain('Stake the peas')
    } finally { if (!c.runsOf(id).length) await c.link().catch(() => {}) }
  }, 90_000)
})

describe('the book on the disk', () => {
  const file = () => path.join(WALNUT_HOME, 'cache', 'journal', 'starts-owed.json')
  const aside = async () => (await fs.readdir(path.dirname(file()))).filter((n) => n.startsWith('starts-owed.json.unread-'))

  it('cannot be read for a moment: nothing is started or written over it, and it is all there after', async () => {
    const id = await owes()
    const before = (await aside()).length
    const text = await fs.readFile(file(), 'utf8')
    await fs.chmod(file(), 0o000)
    c.restarted()
    c.pm.start = 'ok'
    try {
      const r = await press(await c.bed(), 'Rake')
      expect(r, JSON.stringify(r)).toMatchObject({ status: 503, body: { error: { message: expect.stringContaining('Nothing was started, and nothing was kept') } } })
      await payOwedStarts().catch(() => {})
      expect(c.runsOf(id)).toHaveLength(0)
    } finally { await fs.chmod(file(), 0o600) }
    expect(await fs.readFile(file(), 'utf8')).toBe(text)
    expect(await aside()).toHaveLength(before)
    await waitFor(() => c.runsOf(id).length === 1, 20_000, 'it to be read again and made')
  }, 60_000)

  it.each(['cut in the middle', 'of a newer version'])('%s: kept aside, and what is whole in it is still owed', async (how) => {
    const id = await owes()
    const whole = JSON.parse(await fs.readFile(file(), 'utf8')) as { starts: unknown[] }
    const text = how === 'cut in the middle' ? `{"v":1,"starts":[${JSON.stringify(whole.starts[0])},{"taskId":"far","body":{"message":"Water the far` : JSON.stringify({ v: 2, starts: [{ task: 'far' }, ...whole.starts] })
    for (const n of await aside()) await fs.rm(path.join(path.dirname(file()), n))
    await fs.writeFile(file(), text)
    c.restarted()
    expect(await c.debtOf(id)).toMatchObject({ body: { message: 'Water the row' } })
    expect(await fs.readFile(path.join(path.dirname(file()), (await aside())[0]!), 'utf8')).toBe(text)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toMatchObject({ v: 1, starts: [{ taskId: id }] })
  }, 60_000)
})

describe('a machine nobody can ask', () => {
  it('after two hours the task says what is known, and a new press is not held up by the old one', async () => {
    const id = await c.bed()
    await oweStart({ taskId: id, opId: crypto.randomUUID(), body: { message: 'Water the row' }, by: { person: true, unproven: false }, at: Date.now() - LATE_START_MS - 60_000, sentAt: Date.now() - LATE_START_MS - 60_000 })
    c.unlink()
    c.restarted()
    try {
      await waitFor(async () => (await getTask(id)).last_start?.state === 'failed', 30_000, 'the task to say so')
      expect((await getTask(id)).last_start!.error).toMatch(/^May have started: .*could not be read since.*Press Start to start it all the same\. Its words are the description of the task\.$/)
      expect(await onTask(id)).toContain('Water the row')
    } finally { c.pm.start = 'ok'; await c.link() }
    const r = await press(id, 'Water it today')
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { started: true } })
    expect((await given(id))[0]).toContain('Water it today')
  }, 90_000)
})

/** A small generator of its own, so a seed names its order of events for good. */
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
/** The fixed ones of the repo's run; START_WORDS_SEEDS=200 walks 1 to 200, START_WORDS_SEEDS=2001-2100 those. */
const [from, to] = (process.env.START_WORDS_SEEDS ?? '').split('-').map(Number)
const SEEDS = process.env.START_WORDS_SEEDS ? Array.from({ length: to ? to - from! + 1 : from! }, (_, i) => i + (to ? from! : 1)) : [3, 17, 42, 58, 91, 133, 1205, 1206, 1296]

describe('every order of a press, a restart, the primary, the link, a stop and a delete', () => {
  it.each(SEEDS)('seed %i: one session of the task, and every word typed is in it once, still owed, or on the task', async (seed) => {
    const next = rng(seed), pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!
    const id = await c.bed(`Bed ${seed}`)
    const story: string[] = []
    /** Each word typed and taken: an answer that names the task's session and takes nothing is the person's to follow. */
    const typed = new Map<string, string>()
    // A start whose answer was lost ended the link, here or in the seed before: it is asked, never assumed.
    if (!(await c.linked())) await c.link()
    let primaryHere = false, deleted = false, last: { words: string; op: string } | null = null
    /** The primary of this test: what it took, and what it says of it at its next read. */
    const primary = { book: new Map<string, { words: string }>(), told: [] as Array<{ taskId: string; opId: string; in: string }> }
    const primaryReads = async () => {
      const records = await c.primaryReads(primary.told.splice(0))
      for (const r of records.filter((x) => x.taskId === id)) {
        if (r.kind === 'start-asked') primary.book.set(String(r.opId), { words: String((r.args as { message?: unknown }).message ?? '') })
        else if (Array.isArray(r.ops)) for (const op of r.ops as string[]) primary.book.delete(op)
        else primary.book.clear()
      }
    }
    const typedHere = async (words: string, op: string) => {
      const r = await press(id, words, op)
      const code = r.body?.error?.code
      story.push(`  ${r.status} ${code ?? (r.body?.started ? 'started' : '')}`)
      if (r.status < 400 || (code !== 'session_exists' && code !== 'not_found' && r.status !== 404)) typed.set(words, op)
    }
    const events: Record<string, () => Promise<void>> = {
      press: async () => { if (primaryHere || deleted) return; last = { words: `row-${seed}-${typed.size + 1}-${Math.floor(next() * 1e6)}`, op: crypto.randomUUID() }; await typedHere(last.words, last.op) },
      pressAgain: async () => { if (!primaryHere && !deleted && last) await typedHere(last.words, last.op) },
      pressEmpty: async () => { if (!primaryHere && !deleted) await press(id) },
      machine: async () => { c.pm.start = pick(['ok', 'ok', 'failed', 'full', 'lost', 'broke'] as const) },
      restart: async () => { c.restarted({ notReachedMs: pick([0, 60_000]) }) },
      primaryBack: async () => { if (primaryHere) return; primaryHere = true; await primaryReads() },
      primaryAway: async () => { primaryHere = false; setLeaderPresence(false, 'test') },
      primaryRuns: async () => {
        if (!primaryHere || deleted) return
        for (const [op, s] of [...primary.book]) {
          const there = c.runsOf(id)[0]
          // Under the id the start names, as the primary does (asked-starts.ts sidOf); an engine that names its own sessions has one of its own.
          const sid = there?.sid ?? (seed % 5 === 4 ? crypto.randomUUID() : startSessionId(op, id)), its = startWordsId(op, sid)
          if (!there) c.pm.runs.set(sid, { sid, taskId: id, title: '', cwd: '', mode: 'default', startedAt: Date.now(), state: 'working' })
          // And it asks that machine for the id before it sends words there. What a session of an engine began with has none.
          if (sid !== startSessionId(op, id) || !there) { if (!c.pm.into.some((w) => w.sid === sid && w.id === its)) c.pm.into.push({ sid, id: there || seed % 5 !== 4 ? its : '', text: s.words }) }
          primary.book.delete(op)
          primary.told.push({ taskId: id, opId: op, in: 'session' })
        }
        if (next() < 0.7) await primaryReads()
      },
      unlink: async () => { c.unlink() },
      link: async () => { if (!(await c.linked())) await c.link() },
      stop: async () => { for (const r of c.runsOf(id)) r.state = 'stopped' },
      pays: async () => { await payOwedStarts() },
      delete: async () => { if (deleted || next() < 0.7) return; deleted = true; const { task } = await deleteTask(id); bus.emit(EventNames.TASK_DELETED, { id, task }, ['web-ui'], { source: 'api' }) },
    }
    const wrong: string[] = []
    /** Said of every moment, not of the end alone. */
    const look = async (when: string) => {
      const runs = c.runsOf(id)
      if (runs.length > 1) wrong.push(`${when}: ${runs.length} sessions`)
      if (deleted) return
      const debt = await c.debtOf(id), went = await given(id)
      for (const words of typed.keys()) if (went.filter((w) => w.includes(words)).length > 1) wrong.push(`${when}: ${words} is in the session twice`)
      const places = [...went, String(debt?.body.message ?? ''), ...(debt?.then ?? []).map((w) => w.message), await onTask(id)]
      for (const words of typed.keys()) if (!places.some((p) => p.includes(words))) wrong.push(`${when}: ${words} is nowhere`)
    }
    for (let i = 0; i < 14; i++) {
      const name = pick(['press', 'press', 'press', 'pressAgain', 'pressEmpty', 'machine', 'machine', 'restart', 'primaryBack', 'primaryAway', 'primaryAway', 'primaryRuns', 'unlink', 'link', 'link', 'stop', 'pays', 'delete'])
      story.push(name)
      await events[name]!()
      await look(`${i} ${name}`)
    }
    // Everything is well again: what is owed is made, and nothing is made twice.
    c.pm.start = 'ok'
    primaryHere = false
    setLeaderPresence(false, 'test')
    await events.link!()
    c.restarted()
    if (!deleted) await waitFor(async () => !(await c.debtOf(id)) || (await c.debtOf(id))!.late === true || c.runsOf(id).length > 0, 20_000, `what is owed to be made: ${story.join(' ')}`)
    await look('the end')
    expect(wrong, `${story.join('\n')}\n${JSON.stringify({ debt: await c.debtOf(id), runs: c.runsOf(id).map((r) => r.sid), given: await given(id) })}`).toEqual([])
  }, 180_000)
})
