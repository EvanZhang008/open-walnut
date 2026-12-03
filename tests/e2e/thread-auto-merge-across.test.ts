/**
 * Walnut's own merge of two cards on two nodes, on a real server (src/core/org/thread-audit-merge.ts,
 * experiments threads_auto_merge and threads_merge_lossless). 2026-12-03, real use: a new complaint
 * the user made at a lead, answered there with a hand-off, was merged by rule (nothing of his lost as
 * one card, so no second read) onto an older card of a task below that held a shipped change of
 * another part: two matters on one card, and his new complaint gone from the lead's Threads.
 * A lead holds that new card; a task below it holds the older answered one:
 *   - the second read says KEEP: nothing merges, though the merge would lose nothing, and the lead is
 *     told with the second read's reason;
 *   - it says MERGE: the lead's card goes to the task's card (a merge across nodes still happens);
 *   - it gives no answer: nothing merges, held as unread (the judge's SAME alone never merges across);
 *     the next pass asks it again, and its MERGE then merges;
 *   - after a merge across, a split of the moved message on the node holding it stands alone there
 *     (threads_layers on), while a split of that card's own message still hangs under it;
 *   - with threads_auto_merge off: no second read, nothing merges, the lead is told as before.
 * Mocked: constants and the model (the check's read seams); no CLI is started. Invented bakery data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-auto-merge-across-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditJudgeOverride, setAuditReadOverride, THREAD_AUDIT_SOURCE } from '../../src/core/org/thread-audit.js'
import { CARRY_NOTE } from '../../src/core/org/thread-audit-merge.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let server: Server
let root = ''
interface Node { id: string; sid: string }
let n = 0
async function api<T = Record<string, any>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${root}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const setSwitches = async (autoMerge: boolean) =>
  expect((await api('PUT', '/api/config', { experimental: { threads_audit: true, threads_auto_merge: autoMerge, threads_merge_lossless: true } })).status).toBe(200)
const open = async (taskId: string) => (await readThreads(taskId)).threads.filter((t) => !t.closed && !t.movedTo)
const notes = async (lead: Node) => (await getQueue(lead.sid)).filter((m) => m.source === THREAD_AUDIT_SOURCE || m.message.includes('outcome="threads-audit"'))

/** One card of his on `taskId`, answered: every message has its answer, so a merge of it loses nothing. */
async function card(taskId: string, text: string, msAgo: number, patch: Partial<OrgThread>, answer: string): Promise<string> {
  const id = (await fileThreadMessage(taskId, { text, via: 'chat', at: ago(msAgo) })).thread.id
  await writeThreadsFor(taskId, (cur) => ({
    file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, titled: true, state: 'answered' as const, ...patch, messages: t.messages.map((m) => ({ ...m, answer: { text: answer, at: ago(msAgo - 1) } })) } : t)) },
    out: undefined,
  }))
  return id
}

/** The incident's shape: his new complaint at the lead, handed to the task below; the task's older card on a neighbouring part, shipped. */
async function twoNodes(): Promise<{ lead: Node; task: string; fresh: string; older: string }> {
  const lead = (await addTask({ title: `Bakery VP ${++n}`, project: `AcrossProj${n}`, source: 'local', org_role: 'lead' } as never)).task
  const sid = `across-lead-${n}`
  await createSessionRecord(sid, lead.id, `AcrossProj${n}`, undefined, { initialProcessStatus: 'idle' })
  const task = (await addTask({ title: `Oven screen ${n}`, project: `AcrossProj${n}`, source: 'local', parent_task_id: lead.id } as never)).task
  await updateTaskRaw(task.id, { threads_on: true } as never)
  const older = await card(task.id, 'put the oven timer on the job list', 3 * 24 * 60,
    { title: 'Oven timer on the job list', reply: 'The oven timer shows on the job list now, live since Monday, with a recording.', replyAt: ago(2 * 24 * 60) }, 'Done, it is live.')
  // Names the task it was handed to: the check pairs it with that task's one open card.
  const fresh = await card(lead.id, 'the oven card still shows only a short line, show each answer in full', 10,
    { title: 'Oven card: show each answer in full', reply: 'Handed to the oven task: it changes the card to show each answer in full.', replyAt: ago(9), tasks: [task.id] }, 'I passed it to the oven task.')
  return { lead: { id: lead.id, sid }, task: task.id, fresh, older }
}

const reads = { judge: [] as string[], merge: [] as string[] }
let second = '1 KEEP: a new request about another part of the card'

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  setAuditJudgeOverride(async (input) => { reads.judge.push(input); return '1 SAME: one oven card' })
  setAuditReadOverride('propose', async () => 'NONE')
  setAuditReadOverride('merge', async (input) => { reads.merge.push(input); return second })
}, 60_000)
afterAll(async () => {
  setAuditJudgeOverride(null)
  setAuditReadOverride('propose', null)
  setAuditReadOverride('merge', null)
  _resetOrgEnabledForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('Walnut\'s merge across two nodes', () => {
  it('a merge that would lose nothing still asks the second read; its KEEP leaves both cards and tells the lead why', async () => {
    await setSwitches(true)
    second = '1 KEEP: a new request about another part of the card'
    const { lead, task, fresh, older } = await twoNodes()
    const before = reads.merge.length
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ran: true, merged: 0 })
    expect(reads.judge.at(-1)).toContain('Title: Oven timer on the job list')
    // Asked, and told the merge keeps both summaries.
    expect(reads.merge.length).toBe(before + 1)
    expect(reads.merge.at(-1)).toContain(CARRY_NOTE)
    expect((await open(lead.id)).map((t) => t.id)).toEqual([fresh])
    const kept = await open(task)
    expect(kept.map((t) => t.id)).toEqual([older])
    expect(kept[0].messages).toHaveLength(1)
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain(`"merge_into":"${older}"`)
    expect(sent[0].message).toContain('Walnut did not merge it itself: a second read said')
    // His record keeps the second read's whole reason.
    const row = (await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)).json.rows[0]
    expect(row).toMatchObject({ verdict: 'same', second: { verdict: 'keep', reason: 'a new request about another part of the card' }, outcome: { how: 'told', code: 'second_keep' } })
  })

  it('the second read\'s MERGE still merges across nodes: the lead\'s card goes into the task\'s; a split back out there stands alone', async () => {
    await setSwitches(true)
    second = '1 MERGE: one oven card, a follow-up'
    const { lead, task, fresh, older } = await twoNodes()
    const freshMsg = (await readThreads(lead.id)).threads.find((t) => t.id === fresh)!.messages[0]!.id
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 1 })
    expect(await open(lead.id)).toHaveLength(0)
    const [kept] = await open(task)
    expect(kept.id).toBe(older)
    expect(kept.was).toContain(fresh)
    expect(kept.messages).toHaveLength(2)
    // The moving card's summary is carried (threads_merge_lossless).
    expect(kept.reply).toContain('show each answer in full')
    expect(kept.reply).toContain('live since Monday')
    // The undo on the node holding it now: with threads_layers on, the split thread stands alone there.
    expect((await api('PUT', '/api/config', { experimental: { threads_layers: true } })).status).toBe(200)
    try {
      const own = kept.messages.find((m) => m.id !== freshMsg)!.id
      const undo = await api('POST', `/api/v1/tasks/${task}/threads/${older}/split`, { message: freshMsg, keep_open: true })
      expect(undo.status).toBe(201)
      expect(undo.json.thread.branchOf).toBeUndefined()
      expect((await open(task)).map((t) => t.id).sort()).toEqual([older, undo.json.thread.id].sort())
      expect(await open(lead.id)).toHaveLength(0)
      // That card's own message, split out, still hangs under it.
      await api('POST', `/api/v1/tasks/${task}/threads`, { text: 'and the timer font is small', thread: older })
      const plain = (await open(task)).find((t) => t.id === older)!.messages.find((m) => m.id !== own)!.id
      const under = await api('POST', `/api/v1/tasks/${task}/threads/${older}/split`, { message: plain, keep_open: true })
      expect(under.status).toBe(201)
      expect(under.json.thread.branchOf).toMatchObject({ id: older, via: 'split' })
    } finally {
      expect((await api('PUT', '/api/config', { experimental: { threads_layers: false } })).status).toBe(200)
    }
  })

  it('with no second read, the judge\'s SAME alone merges nothing across nodes; the next pass asks again and its MERGE merges', async () => {
    await setSwitches(true)
    second = ''
    const { lead, task, fresh, older } = await twoNodes()
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 0 })
    expect((await open(lead.id)).map((t) => t.id)).toEqual([fresh])
    expect((await open(task)).map((t) => t.id)).toEqual([older])
    const row = (await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)).json.rows[0]
    expect(row.outcome).toMatchObject({ how: 'told', code: 'second_unread' })
    second = '1 MERGE: one oven card, a follow-up'
    const before = reads.merge.length
    const again = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(again.json).toMatchObject({ ran: true, merged: 1 })
    expect(reads.merge.length).toBe(before + 1)
    expect(await open(lead.id)).toHaveLength(0)
    expect((await open(task))[0]!.was).toContain(fresh)
  })

  it('with threads_auto_merge off, nothing is read a second time and nothing merges: the lead is told as before', async () => {
    await setSwitches(false)
    const { lead, task, fresh, older } = await twoNodes()
    const before = reads.merge.length
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 0 })
    expect(reads.merge.length).toBe(before)
    expect((await open(lead.id)).map((t) => t.id)).toEqual([fresh])
    expect((await open(task)).map((t) => t.id)).toEqual([older])
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain(`"merge_into":"${older}"`)
    expect(sent[0].message).not.toContain('Walnut did not merge it itself')
  })
})
