/**
 * Experiment ask_threads through a real server, on what a measurement on a copy of real data found
 * (2026-12-01; src/core/org/ask-threads.ts):
 *
 *   1. off after on reads as before it was ever on: a task that keeps Threads lists the same threads,
 *      none of them in needs that was not, its status question names none of Walnut's, its status is
 *      the same; on again, the same thread takes the ask (no second one);
 *   2. a report from before the phase's last move that still asks: on changes nothing in the task's
 *      status but the thread its item names (its item keeps its id, so a snooze of his still holds:
 *      2026-12-01 review), and a thread holds it under the report's decision;
 *   3. a standing ask whose place sits on a thread an agent closed: an ask thread takes it; one he
 *      closed himself, or his Acknowledge the node filed as Closed, keeps it (the place rule's own
 *      reason) and says so in the log.
 * Only the CLI is mocked (no session runs). Invented words (a bakery).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-threads-off-again-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { threadQuestionFor } from '../../src/core/sessions/status-thread-question.js'
import { log } from '../../src/logging/index.js'
import type { Task } from '../../src/core/types.js'

let base = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function api(p: string, method = 'GET', body?: unknown, sid?: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
async function setFlag(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow()).toBe(on), { timeout: 5000 })
}
async function derive(...ids: string[]): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set(ids))
  await settleUserStatusSync()
}
async function keeper(title: string, sid: string): Promise<string> {
  const id = (await addTask({ title, project: 'Bakery' })).task.id
  await createSessionRecord(sid, id, 'Bakery', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return id
}
async function writeThreads(id: string, threads: unknown[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ version: 1, taskId: id, threads }))
}
const answered = (id: string, title: string, min: number) => ({ id, title, titled: true, state: 'answered', reply: `${title}: done.`, createdAt: ago(min), updatedAt: ago(min - 1), messages: [{ id: `tm-${id.slice(3)}`, at: ago(min), text: `How are the ${title.toLowerCase()}?`, via: 'chat' }] })
const ask = (words: string) => ({ state: 'needs', ask: words, ask_more: 'The early batch frees the oven by eight. I recommend the early batch.', ask_kind: 'single', ask_options: reportAskOptions('Early batch', 'Late batch'), user_kind: 'user_own', user_kind_why: 'It is his own bakery' })
const askItem = (t: Task | null) => t?.user_status?.actions?.find((i) => i.kind === 'ask')
const listed = async (id: string) => ((await api(`/tasks/${id}/threads`)).body.threads as Array<{ id: string; state: string }>).map((t) => `${t.id}:${t.state}`).sort()

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('off after on reads as before it was ever on', () => {
  it('a keeper lists the same threads, its question names none of Walnut\'s, its status is the same; on again the same thread', async () => {
    await setFlag(false)
    const sid = 'ask-off-again-1'
    const id = await keeper('Rye loaves', sid)
    // Two subjects the task opened itself, neither taking the ask (no word of his to follow).
    const own = (tid: string, title: string, min: number) => ({ id: tid, title, titled: true, state: 'answered', reply: `${title}: done.`, createdAt: ago(min), updatedAt: ago(min - 1), messages: [], opener: { text: `${title} checked`, at: ago(min), from: 'node', by: `task:${id}` } })
    await writeThreads(id, [own('th-5a5a0001', 'Ovens', 60), own('th-5a5a0002', 'Flour', 50)])
    expect((await api(`/tasks/${id}/report`, 'PUT', ask('Bake the rye early or late?'), sid)).status).toBe(200)
    await derive(id)
    const before = { listed: await listed(id), status: (await getTask(id))!.user_status!, refs: [...(await threadQuestionFor((await getTask(id))!)).refs.values()].map((r) => r.id).sort() }

    await setFlag(true)
    await derive(id)
    await vi.waitFor(async () => expect((await readThreads(id)).threads.filter((t) => t.askThread)).toHaveLength(1), { timeout: 5000 })
    const opened = (await readThreads(id)).threads.find((t) => t.askThread)!.id
    // The place is written after the pass that derived the status; a later pass names it on the item.
    await vi.waitFor(async () => { await derive(id); expect(askItem(await getTask(id))?.threadId).toBe(opened) }, { timeout: 8000 })
    expect(await listed(id)).toContain(`${opened}:needs`)

    await setFlag(false)
    await derive(id)
    expect(await listed(id)).toEqual(before.listed)
    expect([...(await threadQuestionFor((await getTask(id))!)).refs.values()].map((r) => r.id).sort()).toEqual(before.refs)
    const { checkedAt: _a, ...now } = (await getTask(id))!.user_status!
    const { checkedAt: _b, ...was } = before.status
    expect(now).toEqual(was)
    expect((await api(`/tasks/${id}/threads/${opened}`)).status).toBe(404)

    await setFlag(true)
    await vi.waitFor(async () => { await derive(id); expect(askItem(await getTask(id))?.threadId).toBe(opened) }, { timeout: 8000 })
    expect((await readThreads(id)).threads.filter((t) => t.askThread).map((t) => t.id)).toEqual([opened])
  })
})

/** The status as stored, but for `checkedAt` and the thread its items name. */
function beyondThread(t: Task | null): unknown {
  const { checkedAt: _c, ...s } = structuredClone(t!.user_status!)
  return { ...s, ...(s.actions ? { actions: s.actions.map(({ threadId: _t, ...i }) => i) } : {}) }
}

describe('a report from before the phase moved, still asking', () => {
  it('on changes nothing in its status but the thread its item names; a snoozed one stays snoozed', async () => {
    await setFlag(false)
    const made: Array<{ id: string; askId: string; snoozed: boolean }> = []
    for (const [n, snoozed] of [[2, false], [6, true]] as const) {
      const sid = `ask-off-again-${n}`
      const id = await keeper(`Sourdough ${n}`, sid)
      expect((await api(`/tasks/${id}/report`, 'PUT', ask(`Feed starter ${n} tonight or at dawn?`), sid)).status).toBe(200)
      const report = (await getTask(id))!.status_report!
      // The report is ten minutes old and the phase moved since (a wake that ran no turn): it still asks.
      await updateTaskRaw(id, { status_report: { ...report, at: ago(10), turn_ended_at: ago(10) }, phase: 'NEED_ACTION', phase_changed_at: ago(1) } as never, { source: 'test' })
      await derive(id)
      const item = askItem(await getTask(id))!
      expect(item.id).toMatch(/^ask:/)
      if (snoozed) {
        await updateTaskRaw(id, { action_snoozes: [{ id: item.id, until: new Date(Date.now() + 3_600_000).toISOString(), at: new Date().toISOString() }] } as never, { source: 'test' })
        await derive(id)
      }
      made.push({ id, askId: report.ask_id!, snoozed })
    }
    const off = new Map(await Promise.all(made.map(async (m) => [m.id, beyondThread(await getTask(m.id))] as const)))

    await setFlag(true)
    const [open, put] = made
    // The place is written after the pass that derived the status; a later pass names it on the item.
    await vi.waitFor(async () => { await derive(open.id); expect(askItem(await getTask(open.id))?.threadId).toBeTruthy() }, { timeout: 8000 })
    await derive(put.id)
    await derive(put.id)
    for (const m of made) expect(beyondThread(await getTask(m.id)), m.snoozed ? 'snoozed' : 'open').toEqual(off.get(m.id))
    const holder = (await readThreads(open.id)).threads.find((x) => x.reportAsk?.id === open.askId)
    expect(holder).toBeTruthy()
    expect(askItem(await getTask(open.id))!.threadId).toBe(holder!.id)
    await setFlag(false)
    for (const m of made) expect(beyondThread(await getTask((await derive(m.id), m.id))), 'off again').toEqual(off.get(m.id))
  })
})

describe('a standing ask whose place sits on a closed thread', () => {
  it('closed by an agent: an ask thread takes it; closed by him, or his Acknowledge filed as Closed: it keeps it, and the log says why', async () => {
    await setFlag(true)
    const info = vi.spyOn(log.task, 'info')
    for (const [n, by, reacted] of [[3, 'agent', false], [4, 'human', false], [5, 'agent', true]] as const) {
      const sid = `ask-off-again-${n}`
      const id = await keeper(`Baguettes ${n}`, sid)
      expect((await api(`/tasks/${id}/report`, 'PUT', ask(`Shape baguettes ${n} by hand or by machine?`), sid)).status).toBe(200)
      const askId = (await getTask(id))!.status_report!.ask_id!
      await writeThreads(id, [{ ...answered('th-5a5a000' + n, 'Crust', 40), state: 'pending', closed: { how: 'acked', at: ago(5), by, ...(reacted ? { reacted: true } : {}) }, reportAsk: { id: askId, at: ago(20) } }])
      await derive(id)
      const his = by === 'human' || reacted
      if (!his) await vi.waitFor(async () => { await derive(id); expect(askItem(await getTask(id))?.threadId).toBeTruthy() }, { timeout: 8000 })
      else {
        await derive(id)
        // The place is looked at behind the pass that derived the status, and the first look writes what the report says under its
        // question on the place (report-said.ts placedBefore, 2026-12-27): the reason is told after that write.
        await vi.waitFor(() => expect(info.mock.calls.some(([msg, data]) => msg === 'ask threads: an ask is not on a thread' && (data as { taskId?: string })?.taskId === id && (data as { why?: string }).why === 'closed_by_him')).toBe(true), { timeout: 8000 })
      }
      const threads = (await readThreads(id)).threads
      const holder = threads.find((x) => x.reportAsk?.id === askId)!
      if (!his) {
        expect(holder).toMatchObject({ askThread: { id: askId } })
        expect(holder.closed).toBeUndefined()
        expect(askItem(await getTask(id))?.threadId).toBe(holder.id)
      } else {
        expect(holder.id).toBe('th-5a5a000' + n)
        expect(threads.filter((x) => x.askThread)).toEqual([])
        expect(holder.closed).toMatchObject({ how: 'acked', by })
      }
    }
  })
})
