/**
 * Two cards on one matter in other words, on a real server (2026-11-29; src/core/org/thread-audit.ts,
 * thread-audit-meaning.ts, thread-audit-merge.ts, thread-dup-record.ts, route
 * GET /api/v1/tasks/:id/threads/duplicates, op thread_audit). A lead holds two answered cards whose
 * titles share no word (a barn roof leak, wet hay): only the proposal by meaning nominates them.
 *   - with threads_auto_merge on: the judge says SAME, the second read MERGE, and one pass makes them
 *     one thread that still reads answered; the lead hears it on its next message (no wake), and the
 *     route and the op list the pair: nominated by meaning, merged by Walnut;
 *   - with it on, a card split back out after the merge: never merged again, the record says why;
 *   - with it on and one card waiting on his answer: nothing merges, the lead is told with why;
 *   - with it off: nothing merges, the lead is told as before, and the route says told.
 * Mocked: constants and the model (the check's read seams); no CLI is started.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-dup-merge-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditJudgeOverride, setAuditReadOverride, THREAD_AUDIT_SOURCE } from '../../src/core/org/thread-audit.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let server: Server
let root = ''
interface Lead { id: string; sid: string }
let n = 0
async function newLead(): Promise<Lead> {
  const lead = (await addTask({ title: `Farm VP ${++n}`, project: `DupProj${n}`, source: 'local', org_role: 'lead' } as never)).task
  const sid = `dup-lead-${n}`
  // Idle between turns: the check's note may start a turn (thread-audit-tell.ts).
  await createSessionRecord(sid, lead.id, `DupProj${n}`, undefined, { initialProcessStatus: 'idle' })
  return { id: lead.id, sid }
}
async function api<T = Record<string, any>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${root}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const setThread = (taskId: string, id: string, patch: Partial<OrgThread>) =>
  writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...patch, messages: t.messages.map((m) => ({ ...m, answer: { text: 'Looked at it.', at: ago(5) } })) } : t)) }, out: undefined }))
const notes = async (lead: Lead) => (await getQueue(lead.sid)).filter((m) => m.source === THREAD_AUDIT_SOURCE || m.message.includes('outcome="threads-audit"'))
const setSwitches = async (autoMerge: boolean) =>
  expect((await api('PUT', '/api/config', { experimental: { threads_audit: true, threads_auto_merge: autoMerge } })).status).toBe(200)

/** Two answered cards on one matter whose titles share no word. */
async function twoCards(lead: Lead, extraB: Partial<OrgThread> = {}): Promise<[string, string]> {
  const a = (await fileThreadMessage(lead.id, { text: 'the north barn roof leaks after rain', via: 'chat', at: ago(120) })).thread.id
  const b = (await fileThreadMessage(lead.id, { text: 'water drips on the stored hay bales', via: 'chat', at: ago(60) })).thread.id
  expect(a).not.toBe(b)
  await setThread(lead.id, a, { title: 'North barn roof leak', titled: true, state: 'answered', reply: 'A roofer patches the north barn on Thursday; tarps cover it until then.' })
  await setThread(lead.id, b, { title: 'Wet hay bales in storage', titled: true, state: 'answered', reply: 'The wet bales come from the drip under the barn roof; they are moved to the dry shed.', ...extraB })
  return [a, b]
}

const reads = { propose: [] as string[], judge: [] as string[], merge: [] as string[] }

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  setAuditReadOverride('propose', async (input) => { reads.propose.push(input); return 'GROUP 1, 2: one roof leak wets the hay' })
  setAuditJudgeOverride(async (input) => { reads.judge.push(input); return '1 SAME: one roof leak, told twice' })
  setAuditReadOverride('merge', async (input) => { reads.merge.push(input); return '1 MERGE: one leak, nothing lost as one card' })
}, 60_000)
afterAll(async () => {
  setAuditJudgeOverride(null)
  setAuditReadOverride('propose', null)
  setAuditReadOverride('merge', null)
  _resetOrgEnabledForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('two cards on one matter in other words', () => {
  it('with threads_auto_merge on, one pass makes them one card, and the lead hears it on its next message', async () => {
    await setSwitches(true)
    const lead = await newLead()
    const [a, b] = await twoCards(lead)
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ran: true, merged: 1, calls: 3 })
    // Nominated only by meaning: the proposal read both cards, never his messages.
    expect(reads.propose.at(-1)).toContain('Title: North barn roof leak')
    expect(reads.propose.at(-1)).not.toContain('leaks after rain')
    expect(reads.judge.at(-1)).toContain('Title: Wet hay bales in storage')
    const open = (await readThreads(lead.id)).threads.filter((t) => !t.closed && !t.movedTo)
    expect(open).toHaveLength(1)
    const [kept] = open
    const gone = kept.id === a ? b : a
    expect(kept.was).toContain(gone)
    // Every message had its answer: the card still reads answered, in his sight.
    expect(kept.state).toBe('answered')
    expect(kept.messages).toHaveLength(2)
    // Told on its next message, never a wake.
    expect(await notes(lead)).toHaveLength(0)
    const line = ridingLine(lead.sid, `thread-auto-merge:${gone}`)
    expect(line).toContain(`Walnut merged thread ${gone}`)
    expect(line).toContain(`into ${kept.id}`)
    expect(line).toContain('one roof leak, told twice; second read: one leak, nothing lost as one card')
    expect(line).toMatch(new RegExp(`thread_split \\{"id":"${kept.id}","message":"tm-`))

    const dup = await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)
    expect(dup.status).toBe(200)
    expect(dup.json).toMatchObject({ task_id: lead.id, on: true, auto_merge: true })
    expect(dup.json.rows).toHaveLength(1)
    const row = dup.json.rows[0]
    expect(row).toMatchObject({ nominatedBy: 'meaning', verdict: 'same', reason: 'one roof leak, told twice', second: { verdict: 'merge' }, outcome: { how: 'merged', by: 'walnut', into: kept.id } })
    const now = Object.fromEntries(row.cards.map((c: { id: string; now: string; into?: { id: string } }) => [c.id, [c.now, c.into?.id]]))
    expect(now[kept.id]).toEqual(['open', undefined])
    expect(now[gone]).toEqual(['merged', kept.id])
    expect(row.cards.map((c: { title: string }) => c.title).sort()).toEqual(['North barn roof leak', 'Wet hay bales in storage'])

    const op = await executeOp('thread_audit', { task: lead.id, duplicates: true }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
    expect(op.ok, JSON.stringify(op)).toBe(true)
    expect(JSON.stringify(op)).toContain('1 pair(s) judged one matter: 1 merged by Walnut, 0 by the node, 0 told, 0 left')
    expect((await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates?days=31`)).status).toBe(400)
  })

  // Review 2026-11-29: a card split back out has a new id the verdicts do not know, so the next pass
  // judged the pair the same again and merged it back, in a loop.
  it('a card split back out after Walnut merged it is never merged again: they stay two, and the record says why', async () => {
    await setSwitches(true)
    const lead = await newLead()
    await twoCards(lead)
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 1 })
    const [kept] = (await readThreads(lead.id)).threads.filter((t) => !t.closed && !t.movedTo)
    const gone = kept.was![0]
    const moved = new RegExp(`thread_split \\{"id":"${kept.id}","message":"(tm-[^"]+)"`).exec(ridingLine(lead.sid, `thread-auto-merge:${gone}`) ?? '')?.[1]
    expect(moved).toBeTruthy()
    const split = await executeOp('thread_split', { id: kept.id, message: moved, title: 'Wet hay bales in storage' }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
    expect(split.ok, JSON.stringify(split)).toBe(true)
    const two = (await readThreads(lead.id)).threads.filter((t) => !t.closed && !t.movedTo)
    expect(two).toHaveLength(2)
    const back = two.find((t) => t.id !== kept.id)!
    expect(back.splitOut).toBeTruthy()

    const merges = reads.merge.length
    for (let pass = 0; pass < 2; pass++) {
      const again = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
      expect(again.json).toMatchObject({ ran: true, merged: 0 })
      expect((await readThreads(lead.id)).threads.filter((t) => !t.closed && !t.movedTo).map((t) => t.id).sort()).toEqual([kept.id, back.id].sort())
    }
    // Held before the second read: no merge read was asked for the pair.
    expect(reads.merge.length).toBe(merges)
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain('Walnut did not merge it itself: a card was split off as its own matter, so Walnut never puts it back')
    const rows = (await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)).json.rows as Array<{ cards: Array<{ id: string }>; outcome: Record<string, unknown> }>
    const row = rows.find((x) => x.cards.some((c) => c.id === back.id))!
    expect(row.outcome).toMatchObject({ how: 'told', code: 'split_out', why: 'a card was split off as its own matter (by you, the agent or a check), so Walnut never puts it back' })
  })

  it('with it on, a card that waits on his answer is not merged: the lead is told, with why', async () => {
    await setSwitches(true)
    const lead = await newLead()
    const before = reads.merge.length
    const [a, b] = await twoCards(lead, { state: 'needs', options: [{ id: 'o1', label: 'Patch' }, { id: 'o2', label: 'Replace' }] as OrgThread['options'] })
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 0, delivery: 'woke' })
    expect(reads.merge.length).toBe(before)
    expect((await readThreads(lead.id)).threads.filter((t) => !t.closed).map((t) => t.id).sort()).toEqual([a, b].sort())
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain('Walnut did not merge it itself: a card waits on the user\'s answer')
    const row = (await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)).json.rows[0]
    expect(row.outcome).toMatchObject({ how: 'told', code: 'needs', why: 'a card waits on your answer' })
  })

  it('with it on, a card he sees is not put under one out of his sight: the lead is told, with why', async () => {
    await setSwitches(true)
    const lead = await newLead()
    const before = reads.merge.length
    const [a, b] = await twoCards(lead)
    // The older card stays (repeatFinding); here it is one the node judged no news, so it is not on his view,
    // while the newer one holds a result he has not reacted to.
    await setThread(lead.id, a, { state: 'pending' })
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 0, delivery: 'woke' })
    expect(reads.merge.length).toBe(before)
    const open = (await readThreads(lead.id)).threads.filter((t) => !t.closed)
    expect(open.map((t) => t.id).sort()).toEqual([a, b].sort())
    expect(open.find((t) => t.id === b)?.state).toBe('answered')
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain('Walnut did not merge it itself: a card the user sees would go under one out of his sight')
    const row = (await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)).json.rows[0]
    expect(row.outcome).toMatchObject({ how: 'told', code: 'seen_into_unseen', why: 'a card you see would go under one that is out of your sight' })
  })

  it('with it off, nothing merges and the lead is told as before', async () => {
    await setSwitches(false)
    const lead = await newLead()
    const before = reads.merge.length
    const [a, b] = await twoCards(lead)
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 0, delivery: 'woke', calls: 2 })
    expect(reads.merge.length).toBe(before)
    expect((await readThreads(lead.id)).threads.filter((t) => !t.closed).map((t) => t.id).sort()).toEqual([a, b].sort())
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain('- repeat: ')
    expect(sent[0].message).not.toContain('Walnut did not merge it itself')
    const dup = await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)
    expect(dup.json).toMatchObject({ auto_merge: false })
    expect(dup.json.rows[0]).toMatchObject({ nominatedBy: 'meaning', outcome: { how: 'told' } })
    expect(dup.json.rows[0].outcome.code).toBeUndefined()
    expect(dup.json.rows[0].cards.map((c: { now: string }) => c.now)).toEqual(['open', 'open'])
  })
})
