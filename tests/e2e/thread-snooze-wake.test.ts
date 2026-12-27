/**
 * A thread a session puts aside for a short time wakes that session when the time comes, on a real
 * server (src/core/org/thread-snooze-wake.ts, 2026-12-24): through the session's own thread_update, a
 * session that stopped gets one turn, once; after an unsnooze through his own route it gets none; and the
 * card line that ends the same turn leaves the snooze standing. A test
 * server is ephemeral, so its timer never starts: the pass the timer calls is run by hand.
 */
import { afterAll, beforeAll, describe, expect, it, vi, onTestFinished } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('thread-snooze-wake-e2e', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { settleUserStatusSync, stopUserStatusSync } from '../../src/core/user-status-sync.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { SNOOZE_RETRY_MS, unsettle } from '../../src/core/org/thread-snooze-times.js'
import { sweepWaitUntil } from '../../src/core/task-wait-until.js'
import { IN_TURN_MS } from '../../src/core/org/thread-snooze-wake.js'
import { shownToHim, snoozedNow } from '../../src/core/org/thread-view.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { recordTold } from '../helpers/session-told.js'

let server: Server
let root: string
const told = recordTold()
const wakesOf = async (sid: string) => (await told.rowsTo(sid)).filter((r) => r.source === THREAD_RECHECK_SOURCE && r.message.includes('snooze-ended'))

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  // Card lines are read (the switches as Settings sets them).
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_settle_seen_own: true } }) })
  expect(res.status).toBe(200)
})
afterAll(async () => { told.stop(); _resetOrgEnabledForTesting(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** A lead with a stopped session and one thread it put aside for the shortest time a session may. */
async function putAside(n: number): Promise<{ lead: string; sid: string; id: string; until: number }> {
  const lead = (await addTask({ title: `Garden ${n}`, project: `Garden${n}`, source: 'local', org_role: 'lead' } as never)).task.id
  const sid = `snooze-lead-${n}`
  await createSessionRecord(sid, lead, `Garden${n}`)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  const id = (await fileThreadMessage(lead, { text: 'water the roses when the shop has the hose', via: 'chat', at: new Date().toISOString() })).thread.id
  const out = await executeOp('thread_update', { id, title: 'Roses', state: 'pending', snooze: new Date(Date.now() + 1_000).toISOString() }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid })
  if (!out.ok) throw new Error(out.message)
  const until = Date.parse((await readThreads(lead)).threads.find((t) => t.id === id)!.snoozed!.until)
  return { lead, sid, id, until }
}

it('a stopped session gets one turn when the time it set comes, once, and none before', async () => {
  const { lead, sid, id, until } = await putAside(1)
  expect(await runThreadRecheck(until - 1)).not.toContain(lead)
  expect(await wakesOf(sid)).toHaveLength(0)
  expect(await runThreadRecheck(until)).toContain(lead)
  const sent = await wakesOf(sid)
  expect(sent).toHaveLength(1)
  expect(sent[0].message).toContain(id)
  expect(sent[0].message).toContain('"snooze":"<until when>"')
  await runThreadRecheck(until + 60_000)
  expect(await wakesOf(sid)).toHaveLength(1)
})

it('after he takes the snooze off, nobody is woken', async () => {
  const { lead, sid, id, until } = await putAside(2)
  const res = await fetch(`${root}/api/v1/tasks/${lead}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snooze: '' }) })
  expect(res.status).toBe(200)
  await runThreadRecheck(until + 1_000)
  expect(await wakesOf(sid)).toHaveLength(0)
})

it('a session in a turn is not told; what that turn closes is over, and what it leaves is told once it is out', async () => {
  const [closes, leaves] = [await putAside(3), await putAside(4)]
  // `embedded`: a running row with no process of its own, so the server's check for dead processes leaves it running.
  for (const { sid } of [closes, leaves]) await updateSessionRecord(sid, { process_status: 'running', provider: 'embedded' } as never)
  const at = Math.max(closes.until, leaves.until)
  expect(await runThreadRecheck(at)).toEqual([])
  const res = await fetch(`${root}/api/v1/tasks/${closes.lead}/threads/${closes.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'dropped' }) })
  expect(res.status).toBe(200)
  for (const { sid } of [closes, leaves]) await updateSessionRecord(sid, { process_status: 'stopped', provider: undefined } as never)
  expect(await runThreadRecheck(at + IN_TURN_MS)).toEqual([leaves.lead])
  expect(await wakesOf(closes.sid)).toHaveLength(0)
  expect(await wakesOf(leaves.sid)).toHaveLength(1)
})

it('a session that failed keeps its snooze and is told when it is back; one that is archived is no stopped one', async () => {
  const { lead, sid, id, until } = await putAside(5)
  const card = async () => JSON.stringify((await readThreads(lead)).threads.find((t) => t.id === id))
  await updateSessionRecord(sid, { process_status: 'error', errorMessage: 'the host went away' } as never)
  expect(await runThreadRecheck(until)).toEqual([])
  expect(await card()).not.toContain('The time this waited for has passed')
  await updateSessionRecord(sid, { process_status: 'stopped', errorMessage: undefined } as never)
  expect(await runThreadRecheck(until + SNOOZE_RETRY_MS)).toEqual([lead])
  expect(await wakesOf(sid)).toHaveLength(1)

  const gone = await putAside(6)
  await updateSessionRecord(gone.sid, { archived: true } as never)
  expect(await runThreadRecheck(gone.until)).toEqual([])
  const said = JSON.stringify((await readThreads(gone.lead)).threads.find((t) => t.id === gone.id))
  expect(said).toContain('Its task has no session')
  expect(said).not.toContain('You stopped its session')
})

type Before = (task: string, sid: string, id: string) => Promise<void>
const update = async (sid: string, args: Record<string, unknown>): Promise<void> => {
  const out = await executeOp('thread_update', args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid })
  if (!out.ok) throw new Error(out.message)
}
const answered: Before = (_task, sid, id) => update(sid, { id, title: 'Shed', state: 'answered', reply: 'The shed is sanded and ready for paint.' })
/** What stands on the thread when the turn that sets the snooze begins. */
const BEFORE: Array<[string, Before]> = [
  ['his message waits', async () => {}],
  ['his message is answered', answered],
  ['he thanked for the answer', async (task, sid, id) => { await answered(task, sid, id); await fileThreadMessage(task, { text: 'thanks!', via: 'thread', threadId: id, at: new Date().toISOString() }) }],
]
const CALLS: Array<[string, Record<string, unknown>]> = [['the snooze alone', {}], ['the snooze with a state and a reply', { state: 'pending', reply: 'The first coat is on.' }]]
const LINES = ['waiting', 'working', 'update'].flatMap((state) => ['The paint needs four hours to dry.\n\n', ''].map((words) => [state, words] as const))

describe('a snooze thread_update set in a turn stands after the card line that ends that turn', () => {
  let n = 10
  for (const [before, prepare] of BEFORE) for (const [call, more] of CALLS) for (const [state, words] of LINES) {
    it(`${before}; ${call}; state="${state}" ${words ? 'under words' : 'with no words'}`, async () => {
      const task = (await addTask({ title: `Shed ${++n}`, project: `Shed${n}`, source: 'local' } as never)).task.id
      await updateTaskRaw(task, { threads_on: true } as never)
      const sid = `shed-${n}`
      await createSessionRecord(sid, task, `Shed${n}`)
      await updateSessionRecord(sid, { process_status: 'stopped' } as never)
      const id = (await fileThreadMessage(task, { text: 'paint the shed when it is dry', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })).thread.id
      const thread = async () => (await readThreads(task)).threads.find((t) => t.id === id)!
      await prepare(task, sid, id)
      await update(sid, { id, title: 'Shed', snooze: '4h', ...more })
      const until = Date.parse((await thread()).snoozed!.until)
      // The turn ends later than the call.
      await new Promise((r) => setTimeout(r, 20))
      await applyReplyCards({ task: await getTask(task), sessionId: sid, reply: `${words}<walnut-card thread="${id}" state="${state}" summary="The first coat dries."/>`, endedAt: new Date().toISOString() } as never)
      // It stands: no news ended it. Read as his own, for a session's hides no words he has not read (thread-view.ts snoozedNow).
      const now = await thread()
      expect(snoozedNow({ ...now, snoozed: { ...now.snoozed!, by: 'human' } }, until - 1)).toBe(true)
      expect(await runThreadRecheck(until)).toContain(task)
      expect(await wakesOf(sid)).toHaveLength(1)
    }, 30_000)
  }
})
const experiments = async (experimental: Record<string, boolean>) => {
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(res.status).toBe(200)
}
/** The end of a turn of the task's session with these words. */
const turnEnds = async (task: string, sid: string, reply: string, endedAt = new Date().toISOString()) =>
  applyReplyCards({ task: await getTask(task), sessionId: sid, reply, endedAt } as never)
const newTask = async (n: number) => {
  const task = (await addTask({ title: `Shed ${n}`, project: `Shed${n}`, source: 'local' } as never)).task.id
  await updateTaskRaw(task, { threads_on: true } as never)
  const sid = `until-task-${n}`
  await createSessionRecord(sid, task, `Shed${n}`)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  const id = (await fileThreadMessage(task, { text: 'paint the shed when it is dry', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })).thread.id
  return { task, sid, id, thread: async () => (await readThreads(task)).threads.find((t) => t.id === id)! }
}

it('a snoozed line with until puts the thread aside to then, and the session is woken then', async () => {
  const { task, sid, id, thread } = await newTask(1)
  const endedAt = new Date().toISOString()
  await turnEnds(task, sid, `The paint needs four hours to dry. I look at it again then.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" until="4h" latest="The first coat dries"/>`, endedAt)
  const until = Date.parse(endedAt) + 4 * 3_600_000
  expect((await thread()).snoozed).toMatchObject({ until: new Date(until).toISOString(), by: `task:${task}` })
  expect((await thread()).state).toBe('pending')
  expect(snoozedNow(await thread(), until - 1)).toBe(true)
  // A later snoozed line with no time leaves the first one standing.
  await turnEnds(task, sid, `Still drying.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" latest="Still drying"/>`)
  await runThreadRecheck(until - 1)
  expect(await wakesOf(sid)).toHaveLength(0)
  expect(await runThreadRecheck(until)).toContain(task)
  const sent = await wakesOf(sid)
  expect(sent).toHaveLength(1)
  expect(sent[0].message).toContain(id)
})

it('a snoozed line with no time, or one already passed, waits four hours; no time is said once, a wrong one each time', async () => {
  const { task, sid, id, thread } = await newTask(2)
  const line = (more: string) => `The paint dries.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing"${more} latest="The first coat dries"/>`
  const hours = async () => (Date.parse((await thread()).snoozed!.until) - Date.now()) / 3_600_000
  const first = await turnEnds(task, sid, line(''))
  expect((await thread()).state).toBe('pending')
  expect(await hours()).toBeCloseTo(4, 1)
  expect(first.notes).toContainEqual(expect.objectContaining({ thread: id, reason: expect.stringContaining('you are woken in at most 4 h') }))
  expect(first.refused).toEqual([])
  const until = (await thread()).snoozed!.until
  // The time it has stands, and nothing is said again.
  expect(await turnEnds(task, sid, line(''))).toMatchObject({ refused: [], notes: [] })
  expect((await thread()).snoozed!.until).toBe(until)
  const wrong = await turnEnds(task, sid, line(' until="2026-01-01T10:00:00Z"'))
  expect(await hours()).toBeCloseTo(4, 1)
  expect(wrong.refused).toContainEqual(expect.objectContaining({ thread: id, reason: expect.stringContaining('is not set') }))
})

it('the older word waiting is read the same, and thread_update with no time says when it wakes', async () => {
  const { task, sid, id, thread } = await newTask(3)
  await turnEnds(task, sid, `The paint dries.\n\n<walnut-card thread="${id}" state="waiting" until="2h" latest="The first coat dries"/>`)
  expect((await thread()).state).toBe('pending')
  expect((Date.parse((await thread()).snoozed!.until) - Date.now()) / 3_600_000).toBeCloseTo(2, 1)
  const other = await newTask(4)
  const out = await executeOp('thread_update', { id: other.id, title: 'Shed', state: 'snoozed' }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: other.sid })
  expect(out.ok).toBe(true)
  expect(JSON.stringify(out)).toContain('you are woken in at most 4 h')
  expect((await other.thread()).state).toBe('pending')
})

it.each([['with a time', ' until="2h"', 2], ['with none', '', 4]] as const)('a snoozed line that has something for him, %s: his to read first, then put aside, and the session is woken', async (_name, more, hours) => {
  // News beside work is a message of its own he reads (threads_requests), as on his page.
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false }))
  const { task, sid, id, thread } = await newTask(hours + 10)
  await turnEnds(task, sid, `The first coat is on, in the green you chose. The second waits until it is dry.\n\n<walnut-card thread="${id}" state="snoozed" needs="you"${more} latest="The first coat dries"/>`)
  const t = await thread()
  expect(t.state).toBe('pending')
  const until = Date.parse(t.snoozed!.until)
  expect((until - Date.now()) / 3_600_000).toBeCloseTo(hours, 1)
  expect(snoozedNow(t)).toBe(false)
  // His Acknowledge, as the page sends it.
  await patchThread(task, id, { ack_answers: [{ id: t.messages[0].id, at: t.messages[0].answer!.at }] }, 'human')
  expect(snoozedNow(await thread())).toBe(true)
  expect(await runThreadRecheck(until)).toContain(task)
  expect(await wakesOf(sid)).toHaveLength(1)
})

it('a wip line after a snoozed one ends the wait: nobody is woken for it', async () => {
  const { task, sid, id, thread } = await newTask(20)
  await turnEnds(task, sid, `The paint dries.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" latest="The first coat dries"/>`)
  const until = Date.parse((await thread()).snoozed!.until)
  await turnEnds(task, sid, `It dried early, so I paint the second coat now.\n\n<walnut-card thread="${id}" state="wip" latest="The second coat goes on"/>`)
  expect(await thread()).toMatchObject({ state: 'working' })
  expect((await thread()).snoozed).toBeUndefined()
  await runThreadRecheck(until)
  expect(await wakesOf(sid)).toHaveLength(0)
})

describe('a time nobody chose', () => {
  const HOUR = 3_600_000
  const aside = (id: string, more = '') => `The paint dries.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing"${more} latest="The first coat dries"/>`
  /** Through his own route, as a park of a real task is written. */
  const put = async (task: string, fields: Record<string, unknown>) => {
    const res = await fetch(`${root}/api/v1/tasks/${task}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) })
    expect(res.status, await res.clone().text()).toBe(200)
  }

  it('on a parked task takes the clock it comes back by and wakes nobody; the park stays, and its clock wakes it once', async () => {
    const { task, sid, id, thread } = await newTask(40)
    await put(task, { phase: 'WAITING', wait_until: '48h' })
    const clock = (await getTask(task)).wait_until!
    await turnEnds(task, sid, aside(id))
    await runThreadRecheck()
    expect((await thread()).snoozed).toMatchObject({ until: new Date(clock).toISOString(), clock: true, byDefault: 1 })
    for (const h of [4, 12, 24, 47]) await runThreadRecheck(Date.now() + h * HOUR)
    expect(await wakesOf(sid)).toHaveLength(0)
    expect(await getTask(task)).toMatchObject({ phase: 'WAITING', wait_until: clock })
    const before = (await told.rowsTo(sid)).length
    await sweepWaitUntil(Date.parse(clock))
    await runThreadRecheck(Date.parse(clock) + 1)
    // Within the reply clock of that wake no reminder follows it.
    await runThreadRecheck(Date.parse(clock) + HOUR / 3)
    const rows = (await told.rowsTo(sid)).slice(before)
    expect(rows.map((r) => r.source)).toEqual(['wait-until'])
    expect(await wakesOf(sid)).toHaveLength(0)
    // The session said nothing of the thread: it waits on, and by the clock again once the task is parked again.
    expect((await thread()).snoozed).toMatchObject({ byDefault: 2 })
    expect((await thread()).snoozed?.ended ?? (await thread()).snoozed?.clock).toBeUndefined()
    await updateSessionRecord(sid, { process_status: 'stopped' } as never)
    await put(task, { phase: 'IN_PROGRESS' })
    await put(task, { phase: 'WAITING', wait_until: '72h' })
    unsettle(task, 0)
    await runThreadRecheck()
    expect((await thread()).snoozed).toMatchObject({ until: new Date((await getTask(task)).wait_until!).toISOString(), clock: true })
  })

  it('has its own length again when the park ends early', async () => {
    const { task, sid, id, thread } = await newTask(41)
    await put(task, { phase: 'WAITING', wait_until: '48h' })
    await turnEnds(task, sid, aside(id))
    await runThreadRecheck()
    expect((await thread()).snoozed?.clock).toBe(true)
    await put(task, { phase: 'IN_PROGRESS' })
    // On an ephemeral server no task event is heard: a write on the thread has it looked at again.
    unsettle(task, 0)
    await runThreadRecheck()
    const s = (await thread()).snoozed!
    expect(s.clock).toBeUndefined()
    expect((Date.parse(s.until) - Date.now()) / HOUR).toBeCloseTo(4, 1)
  })

  it.each([
    ['its task is complete', async (task: string, _sid: string) => { await updateTaskRaw(task, { phase: 'COMPLETE' } as never) }],
    ['he stopped its session', async (_task: string, sid: string) => { await updateSessionRecord(sid, { process_status: 'stopped', status_changed_by: 'user', status_reason: 'user_stopped' } as never) }],
  ])('ends in silence when %s: no message to him, no session started; a time the session chose says so as before', async (what, end) => {
    const n = what.includes('complete') ? 42 : 44
    const quiet = await newTask(n), chose = await newTask(n + 1)
    await turnEnds(quiet.task, quiet.sid, aside(quiet.id))
    await turnEnds(chose.task, chose.sid, aside(chose.id, ' until="4h"'))
    for (const x of [quiet, chose]) await end(x.task, x.sid)
    const was = await quiet.thread()
    await runThreadRecheck(Date.now() + 5 * HOUR)
    const now = await quiet.thread()
    expect(now.snoozed?.ended).toBeTruthy()
    expect({ ...now, snoozed: undefined }).toEqual({ ...was, snoozed: undefined })
    expect(await wakesOf(quiet.sid)).toHaveLength(0)
    expect((await chose.thread()).state).toBe('answered')
    expect(await wakesOf(chose.sid)).toHaveLength(0)
  })

  it('is one for all threads of the session: written at different times, they wake it once, with one note', async () => {
    const { task, sid, id, thread } = await newTask(46)
    const more = await Promise.all(['the fence', 'the gate'].map(async (x) => (await fileThreadMessage(task, { text: `paint ${x} when it is dry`, via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })).thread.id))
    for (const t of [id, ...more]) { await turnEnds(task, sid, aside(t)); await new Promise((r) => setTimeout(r, 30)) }
    await runThreadRecheck()
    const until = Date.parse((await thread()).snoozed!.until)
    expect(new Set((await readThreads(task)).threads.map((t) => t.snoozed?.until)).size).toBe(1)
    await runThreadRecheck(until - 1)
    expect(await wakesOf(sid)).toHaveLength(0)
    await runThreadRecheck(until)
    await runThreadRecheck(until + HOUR)
    const sent = await wakesOf(sid)
    expect(sent).toHaveLength(1)
    for (const t of [id, ...more]) expect(sent[0].message).toContain(t)
  })

  it('is longer after a wake that brought nothing new, and the first length again once there are words for him', async () => {
    const { task, sid, id, thread } = await newTask(47)
    const hours = async () => { const s = (await thread()).snoozed!; return Math.round((Date.parse(s.until) - Date.parse(s.at)) / HOUR) }
    await turnEnds(task, sid, aside(id))
    const got = [await hours()]
    for (const latest of ['Still drying', 'Drying still']) {
      await runThreadRecheck(Date.parse((await thread()).snoozed!.until))
      await updateSessionRecord(sid, { process_status: 'stopped' } as never)
      await turnEnds(task, sid, `Not dry yet.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" latest="${latest}"/>`)
      got.push(await hours())
    }
    expect(got).toEqual([4, 12, 24])
    expect((await wakesOf(sid))[0].message).toContain('in at most 12 h')
    await turnEnds(task, sid, `The first coat is on, in the green you chose.\n\n<walnut-card thread="${id}" state="snoozed" needs="you" latest="The first coat is on"/>`)
    expect(await hours()).toBe(4)
  })
})

it('a snooze he set stands: a line with a time, one with none, and a session\'s thread_update leave it', async () => {
  const { task, sid, id, thread } = await newTask(50)
  await patchThread(task, id, { snooze: '3d' }, 'human')
  const his = (await thread()).snoozed
  const first = await turnEnds(task, sid, `The paint dries.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" until="4h" latest="The first coat dries"/>`)
  expect((await thread()).snoozed).toEqual(his)
  expect(first.refused).toContainEqual(expect.objectContaining({ thread: id, reason: expect.stringContaining('He put this thread aside himself') }))
  await turnEnds(task, sid, `Still.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" latest="Still drying"/>`)
  const out = await executeOp('thread_update', { id, title: 'Shed', snooze: '4h' }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid })
  expect(JSON.stringify(out)).toContain('He put this thread aside himself')
  expect((await thread()).snoozed).toEqual(his)
})

it('a snooze he set stands on another task\'s thread too, whatever line names it', async () => {
  const { task, id, thread } = await newTask(51)
  const writer = await newTask(52)
  await patchThread(task, id, { snooze: '3d' }, 'human')
  const his = (await thread()).snoozed
  const first = await turnEnds(writer.task, writer.sid, `The shed paint dries too.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" until="4h" latest="The shed dries"/>`)
  expect(first.refused).toContainEqual(expect.objectContaining({ thread: id, reason: expect.stringContaining('He put this thread aside himself') }))
  await turnEnds(writer.task, writer.sid, `Still drying.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" latest="The shed dries still"/>`)
  expect(await thread()).toMatchObject({ latest: 'The shed dries still', snoozed: his })
})

it('a snoozed line on a card with an answer he has not read: it waits with a time, and he still sees the answer until he reads it', async () => {
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false }))
  const { task, sid, id, thread } = await newTask(53)
  await turnEnds(task, sid, `The first coat is on, in the green you chose.\n\n<walnut-card thread="${id}" state="done" latest="The first coat is on"/>`)
  expect((await thread()).state).toBe('answered')
  await new Promise((r) => setTimeout(r, 20))
  await turnEnds(task, sid, `The second coat waits until it is dry.\n\n<walnut-card thread="${id}" state="snoozed" needs="nothing" latest="The first coat dries"/>`)
  const t = await thread()
  expect(t).toMatchObject({ state: 'pending', snoozed: { by: `task:${task}`, byDefault: 1 } })
  expect(snoozedNow(t)).toBe(false)
  await patchThread(task, id, { known: 'all' }, 'human')
  expect(snoozedNow(await thread())).toBe(true)
})

it('when his snooze ends the card is his to read again, once: its newest reply is unread; with nothing on it, the session is woken and nothing is added', async () => {
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true, threads_conversation_status: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false, threads_conversation_status: false }))
  const { task, sid, id, thread } = await newTask(54)
  const inSight = async () => shownToHim(await thread(), undefined, Date.now() + 4 * 86_400_000)
  await turnEnds(task, sid, `The first coat is on, in the green you chose.\n\n<walnut-card thread="${id}" state="snoozed" needs="you" latest="The first coat is on"/>`)
  await patchThread(task, id, { known: 'all' }, 'human')
  expect(await inSight()).toBe(false)
  await patchThread(task, id, { snooze: '3d' }, 'human')
  const until = Date.parse((await thread()).snoozed!.until), messages = (await thread()).messages.length
  await runThreadRecheck(until - 1)
  expect(await inSight()).toBe(false)
  expect(await runThreadRecheck(until)).toContain(task)
  expect(await inSight()).toBe(true)
  expect((await thread()).messages).toHaveLength(messages)
  expect((await wakesOf(sid))[0].message).toContain('It is in front of him again')
  // He reads it: his again no more, whatever steps come.
  await patchThread(task, id, { known: 'all' }, 'human')
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await runThreadRecheck(until + 60_000)
  expect(await inSight()).toBe(false)
  const bare = await newTask(55)
  await patchThread(bare.task, bare.id, { snooze: '3d' }, 'human')
  const end = Date.parse((await bare.thread()).snoozed!.until)
  expect(await runThreadRecheck(end)).toContain(bare.task)
  expect((await bare.thread()).messages).toHaveLength(1)
  expect(await wakesOf(bare.sid)).toHaveLength(1)
})

it('his Undo of his Snooze puts back what stood before it, a reply he had read stays read; an Unsnooze brings it back unread', async () => {
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true, threads_conversation_status: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false, threads_conversation_status: false }))
  const { task, sid, id, thread } = await newTask(58)
  const his = async (body: Record<string, unknown>) => {
    const res = await fetch(`${root}/api/v1/tasks/${task}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(res.status).toBe(200)
  }
  const replies = async () => (await thread()).messages.map((m) => (m as { replies?: unknown }).replies)
  await turnEnds(task, sid, `The first coat is on, in the green you chose.\n\n<walnut-card thread="${id}" state="snoozed" until="2d" needs="you" latest="The first coat is on"/>`)
  await patchThread(task, id, { known: 'all' }, 'human')
  const was = (await thread()).snoozed, read = await replies()
  expect(was).toMatchObject({ by: `task:${task}` })
  // Over a snooze of the session's: that one runs again, still the session's. The time the page sends is not asked.
  await his({ snooze: '5d' })
  expect((await thread()).snoozed).toMatchObject({ by: 'human' })
  const his5 = (await thread()).snoozed!.until
  await his({ snooze: was!.until, snooze_undo: his5 })
  const put = await thread()
  expect(put.snoozed).toEqual(was)
  // The same Undo once more (a retry): nothing changes, his own earlier snooze under a later one neither.
  await his({ snooze: was!.until, snooze_undo: his5 })
  expect(await thread()).toEqual(put)
  await his({ snooze: '5d' })
  const first = (await thread()).snoozed!.until
  await his({ snooze: '9d' })
  const later = (await thread()).snoozed!.until
  for (let i = 0; i < 2; i++) await his({ snooze: first, snooze_undo: later })
  expect((await thread()).snoozed).toMatchObject({ by: 'human', until: first })
  expect(await replies()).toEqual(read)
  // Over none: none again.
  await his({ snooze: '' })
  await patchThread(task, id, { known: 'all' }, 'human')
  const readAgain = await replies()
  await his({ snooze: '5d' })
  await his({ snooze: '', snooze_undo: (await thread()).snoozed!.until })
  expect(await replies()).toEqual(readAgain)
  expect((await thread()).snoozed).toBeUndefined()
  expect(shownToHim(await thread())).toBe(false)
  // The same card, his Unsnooze.
  await his({ snooze: '5d' })
  await his({ snooze: '' })
  expect(shownToHim(await thread())).toBe(true)
})

it('his Unsnooze brings the card to him, never back to Snoozed; with no reply on it, it is its session\'s to answer', async () => {
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true, threads_conversation_status: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false, threads_conversation_status: false }))
  const unsnooze = async (task: string, id: string) => {
    const res = await fetch(`${root}/api/v1/tasks/${task}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snooze: '' }) })
    expect(res.status).toBe(200)
    await runThreadRecheck()
  }
  const { task, sid, id, thread } = await newTask(56)
  await turnEnds(task, sid, `The first coat is on, in the green you chose.\n\n<walnut-card thread="${id}" state="snoozed" needs="you" latest="The first coat is on"/>`)
  await patchThread(task, id, { known: 'all' }, 'human')
  expect(snoozedNow(await thread())).toBe(true)
  await unsnooze(task, id)
  expect(shownToHim(await thread())).toBe(true)
  expect(snoozedNow(await thread())).toBe(false)
  // Read again, it waits again, with a time.
  await patchThread(task, id, { known: 'all' }, 'human')
  await runThreadRecheck()
  expect(snoozedNow(await thread())).toBe(true)
  const bare = await newTask(57)
  await patchThread(bare.task, bare.id, { state: 'pending', snooze: '3d' }, 'human')
  await unsnooze(bare.task, bare.id)
  expect(await bare.thread()).toMatchObject({ state: 'working' })
  expect((await bare.thread()).snoozed).toBeUndefined()
})

it('a wip nobody works on is told to its session once, with why; again only when he wrote', async () => {
  // The statuses are written by hand here: the status pass must not write over them.
  await settleUserStatusSync(); stopUserStatusSync()
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true, threads_conversation_status: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false, threads_conversation_status: false }))
  const { task, sid, id } = await newTask(60)
  const wip = () => turnEnds(task, sid, `I look at the paint first, then I start on the door.\n\n<walnut-card thread="${id}" state="wip" needs="nothing" latest="Looking at the paint"/>`)
  /** Its session is between turns; what a pass `min` minutes later tells it. */
  const notes = async () => (await told.rowsTo(sid)).filter((r) => r.source === THREAD_RECHECK_SOURCE && !r.message.includes('snooze-ended'))
  const toldAt = async (min: number) => {
    await updateSessionRecord(sid, { process_status: 'stopped' } as never)
    // No CLI takes the notes here: one still in the queue would keep the task at work.
    await updateTaskRaw(task, { user_status: { state: 'waiting', at: new Date().toISOString(), lines: [] } } as never)
    const before = (await notes()).length
    await runThreadRecheck(Date.now() + min * 60_000)
    return (await notes()).slice(before).map((m) => m.message)
  }
  await wip()
  // Right after the turn Walnut may still ask it where the thread stands.
  expect(await toldAt(0)).toEqual([])
  const first = await toldAt(2)
  expect(first).toHaveLength(1)
  expect(first[0]).toContain(`- ${id} "`)
  expect(first[0]).toContain('worked on by nobody now')
  expect(first[0]).toContain('"state":"snoozed"')
  // Unchanged, and wip said once more by the session itself: not told again, by the overdue reminder neither.
  await wip()
  for (const min of [3, 60, 24 * 60]) expect(await toldAt(min), `${min} min`).toEqual([])
  // Snoozed it waits, with a time. Wip again is the session's own word too: what it writes about a note asks for no other.
  await turnEnds(task, sid, `The paint is wet.\n\n<walnut-card thread="${id}" state="snoozed" until="2h" latest="The paint is wet"/>`)
  expect(await toldAt(10)).toEqual([])
  await wip()
  expect(await toldAt(12)).toEqual([])
  // While its own task or one below it works, nobody is told.
  await fileThreadMessage(task, { text: 'and the door too', via: 'thread', threadId: id, at: new Date().toISOString() })
  await wip()
  const below = (await addTask({ title: 'Shed door', project: 'Shed60', source: 'local', parent_task_id: task } as never)).task.id
  await updateTaskRaw(below, { phase: 'IN_PROGRESS', status: 'in_progress', user_status: { state: 'working', at: new Date().toISOString(), lines: [] } } as never)
  expect(await toldAt(14)).toEqual([])
  await updateTaskRaw(below, { phase: 'COMPLETE', status: 'done' } as never)
  expect(await toldAt(16)).toHaveLength(1)
}, 60_000)

it('a wip is worked on while its task, or one below it, asks him but has something of its own going on', async () => {
  // The statuses are written by hand here: the status pass must not write over them.
  await settleUserStatusSync(); stopUserStatusSync()
  await experiments({ threads_requests: true, threads_card_boxes: true, threads_holding_ack: true, threads_conversation_status: true })
  onTestFinished(() => experiments({ threads_card_boxes: false, threads_holding_ack: false, threads_conversation_status: false }))
  const ask = { id: 'status:needs', kind: 'ask', state: 'needs', what: 'Which colour?' }
  const own = { id: 'outliving:background', kind: 'own', state: 'working', what: 'a background command or subagent it started' }
  let n = 61
  for (const where of ['itself', 'a subtask'] as const) for (const goes of ['background work', 'own trigger', 'outside trigger'] as const) {
    const { task, sid, id } = await newTask(++n)
    await turnEnds(task, sid, `I look at the paint first, then I start on the door.\n\n<walnut-card thread="${id}" state="wip" needs="nothing" latest="Looking at the paint"/>`)
    const worker = where === 'itself' ? task : (await addTask({ title: 'Shed door', project: `Shed${n}`, source: 'local', parent_task_id: task } as never)).task.id
    const asks = async (lines: unknown[]) => {
      await updateSessionRecord(sid, { process_status: 'stopped' } as never)
      for (const t of new Set([task, worker])) await updateTaskRaw(t, { user_status: { state: 'needs', ask: 'Which colour?', at: new Date().toISOString(), ...(t === worker && lines.length > 1 ? { lines } : {}) } } as never)
    }
    const told = async () => runThreadRecheck(Date.now() + 5 * 60_000)
    let trigger: string | undefined
    if (goes !== 'background work') {
      const out = await executeOp('trigger_create', { name: 'Shed watch', description: 'Watches the shed.', run: 'echo \'{"fire":false}\'', every: '1h', prompt: 'Look at the shed.', session: worker, ...(goes === 'own trigger' ? { watches: 'own' } : {}) }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid })
      if (!out.ok) throw new Error(out.message)
      trigger = (out.result as { id: string }).id
    }
    await asks(goes === 'background work' ? [ask, own] : [ask])
    expect(await told(), `${goes} of ${where}`).not.toContain(task)
    if (trigger) await executeOp('trigger_delete', { id: trigger }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid })
    await asks([ask])
    expect(await told(), `${goes} of ${where}, over`).toContain(task)
    await asks([ask])
    expect(await told(), `${goes} of ${where}, told`).not.toContain(task)
  }
}, 120_000)
