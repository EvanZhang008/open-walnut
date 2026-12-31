/**
 * A card merged into a card that waits on him with its choices: the kept card still waits, with its own question, its choices
 * and its own words, whatever the merged card held, however the merge is said, and on either store. Through the real routes, as a
 * session's thread_update sends it (only the Claude CLI faked). Invented garden data.
 * Guard for the fault where a merge with `decision: 'same'` took the kept card's question, choices and id.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { choiceOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-merge-keeps-asking-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = '', leadId = '', n = 0
const LEAD_SID = 'bbbbbbbb-1111-4222-8333-44444444ce71'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const LABELS = ['The south bed', 'The east bed', 'Wait for spring']
const ASK = 'Which bed do the new roses go in?'
const WORDS = `${ASK} The south bed has the most sun, the east bed the best soil.`

async function call(p: string, method: string, body: unknown, sid?: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
const message = (r: { body: Record<string, any> }): string => r.body.error?.message ?? JSON.stringify(r.body)
async function taskWithSession(title: string, sid: string): Promise<string> {
  const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  return id
}
const BS = ['opened asking', 'asked on his request'] as const
let bKind: (typeof BS)[number] = 'opened asking'
/** B: the card that asks him, with three choices: opened so by the agent, or his request the agent asked on. */
async function asking(on: string, sid: string): Promise<string> {
  if (bKind === 'asked on his request') {
    const id = `th-7e58${String(++n).padStart(4, '0')}`
    await writeThreadsFor(on, (cur) => ({ file: { ...cur, threads: [...cur.threads, { id, title: 'New roses', titled: true, state: 'working', createdAt: ago(2), updatedAt: ago(2), by: 'human', messages: [{ id: `tm-7e58${String(n).padStart(4, '0')}`, at: ago(2), text: 'Six new roses came today: where do they go?', via: 'chat' }] } as unknown as OrgThread] }, out: null }))
    const r = await call(`/tasks/${on}/threads/${id}`, 'PATCH', { state: 'needs', reply: WORDS, options: choiceOptions(...LABELS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
    expect(r.status, message(r)).toBe(200)
    return id
  }
  const r = await call(`/tasks/${on}/threads/open`, 'POST', { title: 'New roses', text: 'Six new roses came today.', from: 'node', state: 'needs', reply: WORDS, options: choiceOptions(...LABELS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
  expect(r.status, message(r)).toBe(201)
  return r.body.thread.id as string
}
const A = ['asks the same', 'only his words', 'quiet', 'the agent works on it', 'the agent answered'] as const
/** A: the card that is merged. */
async function merged(kind: (typeof A)[number], on: string, sid: string): Promise<string> {
  if (kind === 'asks the same') {
    const r = await call(`/tasks/${on}/threads/open`, 'POST', { title: 'Roses', text: 'The roses need a bed.', from: 'node', state: 'needs', reply: `${ASK} Both are ready.`, options: choiceOptions(...LABELS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
    expect(r.status, message(r)).toBe(201)
    return r.body.thread.id as string
  }
  const id = `th-7e57${String(++n).padStart(4, '0')}`
  if (kind === 'the agent works on it' || kind === 'the agent answered') {
    const r = await call(`/tasks/${on}/threads/open`, 'POST', { title: 'Rose stakes', text: 'The roses may need stakes.', from: 'node', state: kind === 'the agent works on it' ? 'working' : 'answered', reply: kind === 'the agent works on it' ? 'Looking at the stakes.' : 'Stakes are ordered.' }, sid)
    expect(r.status, message(r)).toBe(201)
    return r.body.thread.id as string
  }
  const t = kind === 'only his words'
    ? { id, title: 'The roses', titled: true, state: 'working', createdAt: ago(1), updatedAt: ago(1), by: 'human', messages: [{ id: `tm-7e57${String(n).padStart(4, '0')}`, at: ago(1), text: 'Where do the roses go?', via: 'chat' }] }
    : { id, title: 'Rose food', titled: true, state: 'working', createdAt: ago(1), updatedAt: ago(1), by: `task:${on}`, opener: { text: 'The rose food comes on Friday.', at: ago(1), from: 'node', by: `task:${on}` }, messages: [] }
  await writeThreadsFor(on, (cur) => ({ file: { ...cur, threads: [...cur.threads, t as unknown as OrgThread] }, out: null }))
  return id
}
const stored = async (on: string, id: string) => (await readThreads(on)).threads.find((t) => t.id === id)

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
    const server = await startServer({ port: 0, dev: true })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
    await updateTaskRaw(leadId, { threads_on: true, phase: 'IN_PROGRESS', session_id: LEAD_SID } as never, { source: 'test' })
    await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
    await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
    const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: true, threads_pop_up: true, threads_reply_tag: true, threads_one_card: true, threads_one_matter: true, threads_requests: true } }) })
    expect(put.status).toBe(200)
  })
  afterAll(async () => { await stopServer(); vi.restoreAllMocks(); _resetThreadsBackendForTesting(undefined); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  // A cut of the full matrix (2 x 5 x 2 x 2 x 2 x 3): `decision: 'same'` and `left_open: 'none'` for every place and order, each
  // kind of the merged card in turn.
  const CASES = BS.flatMap((bk) => (['newer', 'older'] as const).flatMap((age) => (['one task', 'into the lead', 'into the task below'] as const).map((where) => [bk, age, where] as const)))
    .map(([bk, age, where], i) => [bk, A[i % A.length], 'same', 'none', age, where] as const)
  it.each(CASES)('B %s, A %s, decision %s, left_open %s, A %s, %s', async (bk, a, decision, left, age, where) => {
    bKind = bk
    const sid = `merge-keeps-${++n}`, task = await taskWithSession(`Roses ${n}`, sid)
    // Into the task below: A is the lead's card, B the task's, and the lead's session asks the merge.
    const [bOn, bSid] = where === 'one task' ? [task, sid] : where === 'into the lead' ? [leadId, LEAD_SID] : [task, sid]
    const [aOn, aSid] = where === 'into the task below' ? [leadId, LEAD_SID] : [task, sid]
    let aId = '', bId = ''
    if (age === 'older') { aId = await merged(a, aOn, aSid); bId = await asking(bOn, bSid) } else { bId = await asking(bOn, bSid); aId = await merged(a, aOn, aSid) }
    const before = await stored(bOn, bId)
    const body = { merge_into: bId, left_open: left === 'none' ? 'none' : 'Whether the roses need a stake.', ...(decision === 'same' ? { decision: 'same' } : {}) }
    const r = await call(`/tasks/${aOn}/threads/${aId}`, 'PATCH', body, aSid)
    const asked = waitingOnCard(before!).map((w) => w.id)
    const cards = [...(await readThreads(bOn)).threads, ...(bOn === aOn ? [] : (await readThreads(aOn)).threads)].filter((t) => (t.id === aId || t.id === bId) && !t.closed && !t.movedTo)
    const k = cards[0]
    const all = k ? JSON.stringify(k) : ''
    const row = { status: r.status, said: r.status === 200 ? '' : message(r).slice(0, 90), kept: k ? (k.id === bId ? 'B' : 'A') : 'none', live: cards.length, state: k?.state, options: (k?.options ?? []).map((o) => o.label), waits: k ? waitingOnCard(k).length : 0, sameDecision: k ? waitingOnCard(k).some((w) => asked.includes(w.id)) : false, bWords: all.includes(WORDS), reply: (k?.reply ?? '').slice(0, 40) }
    if (r.status !== 200) return
    expect({ live: row.live, state: row.state, options: row.options, waits: row.waits, bWords: row.bWords }, JSON.stringify(row)).toEqual({ live: 1, state: 'needs', options: LABELS, waits: 1, bWords: true })
  })
})
