/**
 * Any task writes any thread, whoever holds it (2026-12-19, the user: "No just keep it simple every
 * task can change the thread status"), on a real server with only the CLI faked
 * (src/core/org/card-line-below.ts, reply-card-stop.ts, routes/org-threads-v1.ts thread_update).
 *
 * A task's reply holds card lines for threads of another task that is neither above nor below it:
 *   - a state line for an open thread there is written there, by the writer;
 *   - a line for a thread there that waits on his decision is refused, at the Stop check and at the
 *     turn's end, and the thread still waits on him;
 *   - a line for an id no node holds is `gone`, as before;
 * and the writer's thread_update closes that other task's thread as finished with close_why.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-line-any-holder'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself, so the server's runner takes no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { nodeClosesNow } from '../../src/core/org/thread-node-close.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { resetCarded } from '../../src/core/sessions/status-thread-carded.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import '../../src/ops/index.js'

const SID = '55555555-5555-6666-7777-0000000a11e1'
let base = ''
let taskId = ''
let otherId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

const OWN = 'th-a11e0001'
const PUMP = 'th-a11e0002'
const PADS = 'th-a11e0003'
const NOBODY = 'th-a11e00ff'

/** The writer's own thread, nothing of his unanswered on it. */
const own = (): OrgThread[] => [
  { id: OWN, title: 'Compost heap', titled: true, state: 'working', reply: 'Turning it weekly.', replyAt: ago(30), createdAt: ago(40), updatedAt: ago(30), by: 'task:x',
    messages: [{ id: 'tm-a11e0001', at: ago(40), text: 'How often should the heap be turned?', via: 'chat', answer: { text: 'Weekly in summer.', at: ago(30) } }] },
] as OrgThread[]

/** The other task's threads: one open, one waiting on his decision. */
const others = (): OrgThread[] => [
  { id: PUMP, title: 'Pond pump', titled: true, state: 'working', reply: 'Cleaning the filter.', replyAt: ago(20), createdAt: ago(50), updatedAt: ago(20), by: 'task:y',
    messages: [{ id: 'tm-a11e0002', at: ago(50), text: 'Is the pond pump running?', via: 'chat', answer: { text: 'Its filter is clogged: cleaning it.', at: ago(20) } }] },
  { id: PADS, title: 'Lily pads', titled: true, state: 'needs', ask: 'Thin the lily pads now or in spring?', reply: 'They cover most of the pond. I recommend now: the fish need light.',
    options: [{ id: 'o1', label: 'Now', recommended: true }, { id: 'o2', label: 'In spring' }], user_kind: 'user_own', user_kind_why: 'He tends the pond himself.',
    needsAt: ago(10), replyAt: ago(10), createdAt: ago(60), updatedAt: ago(10), by: 'task:y',
    messages: [{ id: 'tm-a11e0003', at: ago(60), text: 'Should the lily pads be thinned?', via: 'chat', answer: { text: 'Asking you below.', at: ago(10) } }] },
] as OrgThread[]

async function setFlags(): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_node_closes_finished: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(true); expect(nodeClosesNow()).toBe(true) }, { timeout: 5000 })
}

async function stop(tail: string): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', last_lines: tail }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}
const on = async (node: string, id: string) => (await readThreads(node)).threads.find((t) => t.id === id)!
const fresh = () => { resetCardNudges(); resetHeldCards(); resetCarded() }

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Garden VP', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Garden VP' })
  await updateSessionRecord(SID, { process_status: 'idle' })
  // Another project's task: neither above nor below the writer.
  otherId = (await addTask({ title: 'Pond VP', project: 'Pond' })).task.id
  await updateTaskRaw(otherId, { phase: 'IN_PROGRESS', org_role: 'lead' }, { source: 'test' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${taskId}.json`), JSON.stringify({ version: 1, taskId, threads: own() }))
  await fs.writeFile(path.join(dir, `${otherId}.json`), JSON.stringify({ version: 1, taskId: otherId, threads: others() }))
  await setFlags()
}, 30_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await settleStatusQuestion(SID, 10_000)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task writes a thread another, unrelated task holds', () => {
  const pumpLine = `<walnut-card thread="${PUMP}" state="answered" summary="The pump runs again: the filter was cleaned and the flow is back to full."/>`
  const padsLine = `<walnut-card thread="${PADS}" state="answered" summary="The pads were thinned."/>`
  const nobodyLine = `<walnut-card thread="${NOBODY}" state="working"/>`

  it('the Stop check holds back the line on his pending decision and the id no node holds, never the line on the open thread', async () => {
    fresh()
    const held = await stop(`x\n${pumpLine}\n${padsLine}\n${nobodyLine}\n<walnut-card thread="${OWN}" state="needs" ask="Turn it weekly?"/>`)
    expect(held.reason ?? '').toContain(`${PADS} waits on his decision, and a card line does not settle that`)
    expect(held.reason ?? '').toContain(`${NOBODY} is no thread Walnut holds`)
    expect(held.reason ?? '').not.toContain(PUMP)
  })

  it('at the turn\'s end the open thread is written there by the writer; the pending decision is refused and still waits; the unknown id is gone', async () => {
    fresh()
    const task = await getTask(taskId) as Task
    const done = await applyReplyCards({ task, sessionId: SID, reply: `The pump runs.\n\n${pumpLine}\n${padsLine}\n${nobodyLine}` })
    const pump = await on(otherId, PUMP)
    expect(pump).toMatchObject({ state: 'answered', reply: 'The pump runs again: the filter was cleaned and the flow is back to full.' })
    expect((await on(otherId, PADS)).state).toBe('needs')
    const why = Object.fromEntries(done.refused.map((r) => [r.thread, r.reason]))
    expect(why[PADS]).toMatch(/waits on his decision/)
    expect(why[NOBODY]).toMatch(/is no thread Walnut holds/)
    expect(why[PUMP]).toBeUndefined()
    // Nothing was written on the writer's own Threads for them.
    expect((await readThreads(taskId)).threads.map((t) => t.id)).toEqual([OWN])
  })

  it('the writer\'s thread_update closes that task\'s thread as finished, with close_why', async () => {
    const r = await executeOp('thread_update', { id: PUMP, close: 'acked', close_why: 'The pump runs again; nothing is left to decide.' }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect((await on(otherId, PUMP)).closed).toMatchObject({ how: 'acked', by: `task:${taskId}`, why: 'The pump runs again; nothing is left to decide.' })
    // His pending decision is not closed that way: the rule holds for every writer.
    const no = await executeOp('thread_update', { id: PADS, close: 'acked', close_why: 'Thinned.' }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(no.ok).toBe(false)
    expect((await on(otherId, PADS)).closed).toBeUndefined()
  })
})
