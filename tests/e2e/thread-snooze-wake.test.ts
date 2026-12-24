/**
 * A thread a session puts aside for a short time wakes that session when the time comes, on a real
 * server (src/core/org/thread-snooze-wake.ts, 2026-12-24): through the session's own thread_update, a
 * session that stopped gets one turn, once; after an unsnooze through his own route it gets none; and the
 * card line that ends the same turn leaves the snooze standing. A test
 * server is ephemeral, so its timer never starts: the pass the timer calls is run by hand.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('thread-snooze-wake-e2e', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import { runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { SNOOZE_RETRY_MS } from '../../src/core/org/thread-snooze-times.js'
import { IN_TURN_MS } from '../../src/core/org/thread-snooze-wake.js'
import { snoozedNow } from '../../src/core/org/thread-view.js'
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
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_reply_said: true, threads_settle_seen_own: true } }) })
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
  for (const { sid } of [closes, leaves]) await updateSessionRecord(sid, { process_status: 'running' } as never)
  const at = Math.max(closes.until, leaves.until)
  expect(await runThreadRecheck(at)).toEqual([])
  const res = await fetch(`${root}/api/v1/tasks/${closes.lead}/threads/${closes.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'dropped' }) })
  expect(res.status).toBe(200)
  for (const { sid } of [closes, leaves]) await updateSessionRecord(sid, { process_status: 'stopped' } as never)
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
      expect(snoozedNow(await thread(), until - 1)).toBe(true)
      expect(await runThreadRecheck(until)).toContain(task)
      expect(await wakesOf(sid)).toHaveLength(1)
    }, 30_000)
  }
})
