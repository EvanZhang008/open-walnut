/**
 * A card that asks the user and went through its door with no verdict is read again until it has
 * one, against a real server (src/core/org/card-owed.ts; 2026-12-04: a task's ask went through while
 * the model gave no answer in time, pointed at a button and a text it never showed, and stood for
 * three days while nothing read it again).
 *
 * At each door (a task's Needs you set by a call, a thread handed to him, a decision letter, a Board
 * choice) a card the model gave no answer for goes as before and is owed a read. The owed read says
 * MISSING: its writer's session is told once, in the door's words, how to rewrite that same ask; the
 * same words are not told again; a rewrite still missing is told again; WHOLE tells nothing. A
 * restart between the write and the read loses nothing (the pass finds the card from what is
 * stored). A card let through after its refusals in a row, one read whole at the door, a person's
 * own line and the experiment off are never read again.
 * Mocked: constants, the daemon's file reads and the model (the thread check's read seam `whole`);
 * no CLI is started. The data is invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-owed-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
process.env.WALNUT_THREAD_BUFFER_COUNT = '100000'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { getLetter } from '../../src/core/human-inbox/store.js'
import { getBoard } from '../../src/core/boards/board-store.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { cardWholeOn, clearWholeVerdicts, LET_THROUGH_AFTER } from '../../src/core/org/card-whole.js'
import { owedReadsSettled, owedSoonWaiting, readOwed, resetOwedReads, runOwedReads } from '../../src/core/org/card-owed.js'
import { log } from '../../src/logging/index.js'
import { auditNode } from '../../src/core/org/thread-audit.js'
import { cardFullOn } from '../../src/core/org/card-full-switch.js'

const QUESTIONS = '1. Which bed gets the new tulip bulbs?\n2. Water the seedlings by hand or by drip line?\n3. Keep the old compost bin or replace it?'
const BACKGROUND = 'The spring planting is ready to start: the beds are dug and the bulbs came on Monday.'
const POINTING = `${BACKGROUND} Answering one of the three questions is enough for me to go on.`
const WHOLE = `${BACKGROUND} Answering one of these three questions is enough for me to go on.\n${QUESTIONS}`
const KIND = { user_kind: 'user_own', user_kind_why: 'He asked to plan the garden beds himself' }
const SEPARATE = { separate_reason: 'Each card here is its own decision for him' }

const cardOf = (input: string): string => /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''
/** What the model's stand-in does now: no answer in time, or the verdict a reader would give. */
let mode: 'none' | 'judge' = 'none'
const reads: string[] = []
function model(): void {
  setAuditReadOverride('whole', async (input) => {
    const card = cardOf(input)
    reads.push(card)
    if (mode === 'none') throw new Error('the read timed out')
    return /three questions/i.test(card) && (card.match(/^\d\. .*\?$/gm) ?? []).length < 3 ? 'MISSING: the three questions' : 'WHOLE'
  })
}

let base = ''
let n = 0
async function node(title: string, org_role?: 'lead'): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project: `Plot${n}`, source: 'local', ...(org_role ? { org_role } : {}) } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-eeee-4fff-8aaa-bbbbbbbbbbbb`
  await createSessionRecord(sid, id, `Plot${n}`, undefined, { initialProcessStatus: 'idle' })
  await updateTaskRaw(id, { session_id: sid } as never, { source: 'test' })
  return { id, sid }
}
async function call(method: string, url: string, body: unknown, callerSid?: string): Promise<{ status: number; text: string; json: any }> {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, body: JSON.stringify(body) })
  const text = await res.text()
  let json: any = {}
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, text, json }
}
/** The card check's notes in a session's queue. */
const notes = async (sid: string): Promise<string[]> => (await getQueue(sid)).filter((m) => m.message.includes('from="Walnut: card check"')).map((m) => m.message)
async function setWhole(on: boolean): Promise<void> {
  expect((await call('PUT', '/api/config', { experimental: { threads_card_whole: on } })).status).toBe(200)
  await vi.waitFor(async () => expect(await cardWholeOn()).toBe(on), { timeout: 5000 })
}
const ask = (more: string) => ({ state: 'needs', ask: 'Which part of the spring planting should I start with?', ask_more: more, ...KIND })

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await setWhole(true)
}, 60_000)
afterAll(async () => {
  setAuditReadOverride('whole', null)
  _resetOrgEnabledForTesting()
  resetOwedReads()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)
beforeEach(async () => { await owedReadsSettled(); resetOwedReads(); clearWholeVerdicts(); reads.length = 0; mode = 'none'; model() })

describe('a task\'s ask set by a call (task_report_set)', () => {
  it('unknown at the door, MISSING later: its session gets the note once; it rewrites; WHOLE then, and nothing more is told', async () => {
    const info = vi.spyOn(log.task, 'info')
    const t = await node('Spring planting')
    const put = await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(POINTING), t.sid)
    expect(put.status, put.text).toBe(200)
    // It went as before, unread, and is owed a read: no mark with it, a soon read armed, a row to count.
    expect((await getTask(t.id)).status_report?.state).toBe('needs')
    expect((await getTask(t.id)).status_report?.ask_read).toBeUndefined()
    expect(owedSoonWaiting()).toContain(`report:${t.id}`)
    expect(info.mock.calls.find((c) => c[0] === 'card whole: let through with no verdict')?.[1]).toMatchObject({ door: 'report', ref: t.id, why: 'timeout' })
    mode = 'judge'
    expect(await readOwed('report', t.id)).toBe('missing')
    const told = await notes(t.sid)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('the card refers to the three questions, which is not written on it')
    expect(told[0]).toContain('Write that content into ask_more, each item on its own line')
    expect(told[0]).toContain(`Rewrite this same ask with task_report_set on task ${t.id}`)
    expect(told[0]).toContain('do not open another ask')
    // His card is as it was.
    expect((await getTask(t.id)).status_report?.ask_more).toBe(POINTING)
    expect((await getTask(t.id)).status_report?.ask_read).toMatchObject({ verdict: 'missing', told: true })
    expect(info.mock.calls.find((c) => c[0] === 'card owed: read')?.[1]).toMatchObject({ door: 'report', verdict: 'missing', try: 1 })
    // The same words: no second call, no second note.
    const calls = reads.length
    expect(await readOwed('report', t.id)).toBe('kept')
    expect(await runOwedReads()).toBe(0)
    expect(reads).toHaveLength(calls)
    expect(await notes(t.sid)).toHaveLength(1)
    // The session rewrites it, still missing, the door again with no answer: told again for the new words.
    mode = 'none'
    expect((await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(`${POINTING} Thanks.`), t.sid)).status).toBe(200)
    mode = 'judge'
    expect(await readOwed('report', t.id)).toBe('missing')
    expect(await notes(t.sid)).toHaveLength(2)
    // Rewritten whole, the door with no answer: the owed read says WHOLE and nothing is told.
    mode = 'none'
    expect((await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(WHOLE), t.sid)).status).toBe(200)
    mode = 'judge'
    expect(await readOwed('report', t.id)).toBe('whole')
    expect((await getTask(t.id)).status_report?.ask_read).toMatchObject({ verdict: 'whole' })
    const after = reads.length
    expect(await runOwedReads()).toBe(0)
    expect(reads).toHaveLength(after)
    expect(await notes(t.sid)).toHaveLength(2)
    info.mockRestore()
  })

  it('a restart between the write and the read: the clock\'s pass finds the card from what is stored', async () => {
    const t = await node('Herb spiral')
    expect((await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(POINTING), t.sid)).status).toBe(200)
    // A restart forgets every soon read and verdict in memory.
    resetOwedReads()
    clearWholeVerdicts()
    expect(owedSoonWaiting()).toEqual([])
    mode = 'judge'
    await vi.waitFor(async () => expect((await getTask(t.id)).user_status).toMatchObject({ state: 'needs', source: 'session' }), { timeout: 10_000 })
    expect(await runOwedReads()).toBeGreaterThan(0)
    expect(await notes(t.sid)).toHaveLength(1)
  })

  it('an ask whose status does not read as the session\'s own (on a thread, a lead\'s): a restart, and the pass still reads it', async () => {
    const t = await node('Compost bays')
    expect((await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(POINTING), t.sid)).status).toBe(200)
    resetOwedReads()
    clearWholeVerdicts()
    mode = 'judge'
    // Its status shows the ask on a thread (user-status.ts taskThreadNeeds): the stored report is still the card.
    const tasks = (await (await import('../../src/core/task-manager.js')).listTasks()).map((x) => (x.id === t.id ? { ...x, user_status: { state: 'needs' as const, source: 'thread' as const, ask: 'Its thread waiting on you' } } : x))
    expect(await runOwedReads(Date.now(), { tasks })).toBeGreaterThan(0)
    expect(await notes(t.sid)).toHaveLength(1)
  })

  it('read whole at the door, or let through after its refusals in a row: kept, never read again', async () => {
    const whole = await node('Rose arch')
    mode = 'judge'
    const put = await call('PUT', `/api/v1/tasks/${whole.id}/report`, ask(WHOLE), whole.sid)
    expect(put.status).toBe(200)
    expect((await getTask(whole.id)).status_report?.ask_read).toMatchObject({ verdict: 'whole' })
    // The mark is Walnut's own bookkeeping: no v1 answer carries it (task_report_set's, the task's read).
    expect(put.json.task.status_report.ask).toBe('Which part of the spring planting should I start with?')
    expect(put.text).not.toContain('ask_read')
    const got = await call('GET', `/api/v1/tasks/${whole.id}`, undefined)
    expect(got.status).toBe(200)
    expect(got.json.task.status_report.state).toBe('needs')
    expect(got.text).not.toContain('ask_read')
    const insisted = await node('Pond edge')
    for (let i = 0; i < LET_THROUGH_AFTER; i++) expect((await call('PUT', `/api/v1/tasks/${insisted.id}/report`, ask(POINTING), insisted.sid)).status).toBe(409)
    expect((await call('PUT', `/api/v1/tasks/${insisted.id}/report`, ask(POINTING), insisted.sid)).status).toBe(200)
    expect((await getTask(insisted.id)).status_report?.ask_read).toMatchObject({ verdict: 'through' })
    expect(owedSoonWaiting()).toEqual([])
    clearWholeVerdicts()
    const calls = reads.length
    expect(await readOwed('report', whole.id)).toBe('kept')
    expect(await readOwed('report', insisted.id)).toBe('kept')
    expect(reads).toHaveLength(calls)
    expect(await notes(insisted.sid)).toEqual([])
  })

  it('a person\'s own line is never read', async () => {
    const t = await node('Bean poles')
    expect((await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(POINTING))).status).toBe(200)
    mode = 'judge'
    expect(await readOwed('report', t.id)).toBe('gone')
    expect(reads).toEqual([])
  })

  it('the experiment off: no read at the door, no mark, nothing owed, nothing read later', async () => {
    await setWhole(false)
    try {
      const t = await node('Fruit cage')
      expect((await call('PUT', `/api/v1/tasks/${t.id}/report`, ask(POINTING), t.sid)).status).toBe(200)
      expect((await getTask(t.id)).status_report).not.toHaveProperty('ask_read')
      expect(owedSoonWaiting()).toEqual([])
      mode = 'judge'
      expect(await readOwed('report', t.id)).toBe('off')
      expect(await runOwedReads()).toBe(0)
      expect(reads).toEqual([])
    } finally { await setWhole(true) }
  })
})

describe('the other doors', () => {
  it('a thread handed to him: its node is told once, with thread_update on that same card; a reword still missing is told again', async () => {
    const lead = await node('Garden lead', 'lead')
    const up = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Allotment planting order', text: 'The allotment plan', from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
    expect(up.status, up.text).toBe(201)
    const tid = up.json.thread.id as string
    expect(owedSoonWaiting()).toContain(`thread:${lead.id}/${tid}`)
    mode = 'judge'
    expect(await readOwed('thread', `${lead.id}/${tid}`)).toBe('missing')
    const told = await notes(lead.sid)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('Write that content into the summary (reply)')
    expect(told[0]).toContain(`thread_update {"id":"${tid}","reply":"..."}`)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)?.reply).toBe(POINTING)
    expect(await readOwed('thread', `${lead.id}/${tid}`)).toBe('kept')
    expect(await notes(lead.sid)).toHaveLength(1)
    // The read is Walnut's own: no thread read shows it.
    const got = await call('GET', `/api/v1/tasks/${lead.id}/threads`, undefined)
    expect(got.text).not.toContain('askRead')
    mode = 'none'
    expect((await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${POINTING} Thanks.` }, lead.sid)).status).toBe(200)
    mode = 'judge'
    expect(await readOwed('thread', `${lead.id}/${tid}`)).toBe('missing')
    expect(await notes(lead.sid)).toHaveLength(2)
  })

  it('a decision letter: its sender is told once, to replace that same letter', async () => {
    const t = await node('Orchard spring work')
    const letter = { type: 'action_required', subject: 'Which part of the orchard spring work comes first?', markdown: POINTING, actions: [{ id: 'first', label: 'Start with the first question' }, { id: 'later', label: 'Hold the planting a week' }], ...KIND }
    const sent = await call('POST', '/api/v1/human-inbox', letter, t.sid)
    expect(sent.status, sent.text).toBe(201)
    const id = sent.json.id as string
    expect((await getLetter(id))?.askRead).toBeUndefined()
    expect(owedSoonWaiting()).toContain(`letter:${id}`)
    mode = 'judge'
    expect(await readOwed('letter', id)).toBe('missing')
    const told = await notes(t.sid)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('Write that content into the letter\'s body')
    // Never a second letter (a new letter and a second buzz for one decision): send nothing new unless its question is wrong.
    expect(told[0]).toContain(`This letter (${id}) is sent and cannot be edited, and a reply on it buzzes him again: send nothing new for it, unless its question itself is wrong`)
    expect(told[0]).toContain('human_inbox_reply on that letter, never with a second letter')
    expect(told[0]).not.toContain('human_inbox_mark')
    expect((await getLetter(id))?.askRead).toMatchObject({ verdict: 'missing', told: true })
    expect(await readOwed('letter', id)).toBe('kept')
    expect(await notes(t.sid)).toHaveLength(1)
    // The mark is Walnut's own bookkeeping: no v1 answer carries it (the list, the letter, a state change).
    for (const path of ['/api/v1/human-inbox', `/api/v1/human-inbox/${id}`]) {
      const got = await call('GET', path, undefined)
      expect(got.status, path).toBe(200)
      expect(got.text, path).toContain(id)
      expect(got.text, path).not.toContain('askRead')
    }
    const pinned = await call('POST', `/api/v1/human-inbox/${id}/pin`, { pinned: true })
    expect(pinned.status, pinned.text).toBe(200)
    expect(pinned.text).not.toContain('askRead')
  })

  it('a decision letter\'s later read reads the face its door read: a preview longer than the row and the kind\'s lead', async () => {
    const t = await node('Greenhouse spring work')
    const text = `${BACKGROUND} ${'The greenhouse needs new glass on the south side before the seedlings go in. '.repeat(6)}`.trim()
    expect(text.length).toBeGreaterThan(300)
    const letter = { type: 'action_required', subject: 'Which greenhouse job comes first this spring?', text, markdown: POINTING, actions: [{ id: 'glass', label: 'Glass first' }, { id: 'seed', label: 'Seedlings first' }], ...KIND }
    const sent = await call('POST', '/api/v1/human-inbox', letter, t.sid)
    expect(sent.status, sent.text).toBe(201)
    const id = sent.json.id as string
    expect(reads).toHaveLength(1)
    const atDoor = reads[0]!
    // The body as stored leads with the kind's words; the card read leaves them out, at both reads.
    expect(atDoor).not.toContain('He asked to plan the garden beds himself')
    mode = 'judge'
    expect(await readOwed('letter', id)).toBe('missing')
    expect(reads).toHaveLength(2)
    expect(reads[1]).toBe(atDoor)
  })

  it('a Board choice: its Board\'s task is told once, with board_edit on that same choice', async () => {
    const t = await node('Pond spring work')
    const html = `<html><body><h1>Pond</h1><walnut-choice id="pick1" title="Answer one of the three questions so the pond work can start?" options="now:Start the pond work now,wait:Wait until late spring"></walnut-choice></body></html>`
    const put = await call('PUT', `/api/v1/tasks/${t.id}/board`, { html }, t.sid)
    expect(put.status, put.text).toBe(200)
    await vi.waitFor(() => expect(owedSoonWaiting()).toContain(`choice:${t.id}/pick1`))
    mode = 'judge'
    expect(await readOwed('choice', `${t.id}/pick1`)).toBe('missing')
    const told = await notes(t.sid)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('Write that content into the choice\'s title or its options')
    expect(told[0]).toContain('board_edit on its <walnut-choice id="pick1"> tag')
    expect((await getBoard(t.id))?.choice_read?.pick1).toMatchObject({ verdict: 'missing', told: true })
    expect(await readOwed('choice', `${t.id}/pick1`)).toBe('kept')
    expect(await notes(t.sid)).toHaveLength(1)
  })
})

describe('a thread card and the thread check: one mark and one telling, whichever reads it first (2026-12-04 review)', () => {
  /** Every note the node got about the card: the card check's, the thread check's in its queue, and one riding its next message. */
  const told = async (sid: string, rode: boolean) => (await notes(sid)).length + (await getQueue(sid)).filter((m) => m.message.includes('Walnut: thread check')).length + (rode ? 1 : 0)
  for (const full of [false, true]) {
    for (const first of ['owed', 'check'] as const) {
      it(`threads_card_full ${full ? 'on' : 'off'}, ${first === 'owed' ? 'the owed read' : 'the thread check'} first: one note for the card, at most one call after the door's`, async () => {
        expect((await call('PUT', '/api/config', { experimental: { threads_card_whole: true, threads_audit: true, threads_card_full: full } })).status).toBe(200)
        await vi.waitFor(async () => expect(await cardFullOn()).toBe(full), { timeout: 5000 })
        try {
          const lead = await node('Garden lead', 'lead')
          const up = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Allotment planting order', text: 'The allotment plan', from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
          expect(up.status, up.text).toBe(201)
          const ref = `${lead.id}/${up.json.thread.id as string}`
          // The door's own read had no answer.
          expect(reads).toHaveLength(1)
          mode = 'judge'
          let rode = false
          if (first === 'owed') {
            expect(await readOwed('thread', ref)).toBe('missing')
            clearWholeVerdicts()
            const r = await auditNode(lead.id)
            expect(r.ran).toBe(true)
            rode = r.delivery === 'rode'
            expect(r.told.map((f) => f.kind)).not.toContain('offcard')
          } else {
            const r = await auditNode(lead.id)
            expect(r.told.map((f) => f.kind)).toContain('offcard')
            rode = r.delivery === 'rode'
            clearWholeVerdicts()
            expect(await readOwed('thread', ref)).toBe('kept')
            expect(await notes(lead.sid)).toEqual([])
          }
          expect(await told(lead.sid, rode)).toBe(1)
          expect(reads.length - 1).toBeLessThanOrEqual(1)
          // Neither reads or tells it again later.
          clearWholeVerdicts()
          expect(await readOwed('thread', ref)).toBe('kept')
          const again = await auditNode(lead.id)
          expect(again.told.map((f) => f.kind)).not.toContain('offcard')
          expect(reads.length - 1).toBeLessThanOrEqual(1)
        } finally {
          expect((await call('PUT', '/api/config', { experimental: { threads_card_whole: true, threads_audit: false, threads_card_full: false } })).status).toBe(200)
          await vi.waitFor(async () => expect(await cardFullOn()).toBe(false), { timeout: 5000 })
        }
      })
    }
  }
})

describe('a thread card told by one reader is told per version, never twice for one (2026-12-04 review round 2)', () => {
  const checkNotes = async (sid: string) => (await getQueue(sid)).filter((m) => m.message.includes('Walnut: thread check')).length
  const on = async () => { expect((await call('PUT', '/api/config', { experimental: { threads_card_whole: true, threads_audit: true } })).status).toBe(200) }
  const off = async () => { expect((await call('PUT', '/api/config', { experimental: { threads_card_whole: true, threads_audit: false } })).status).toBe(200) }
  const open = async (title: string) => {
    const lead = await node(title, 'lead')
    const up = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Shed roof order', text: 'The shed plan', from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
    expect(up.status, up.text).toBe(201)
    return { lead, tid: up.json.thread.id as string }
  }

  it('R4: told by the thread check, then rewritten and still missing: the new words are told (once), the told words are not told again', async () => {
    await on()
    try {
      const { lead, tid } = await open('Shed lead')
      const ref = `${lead.id}/${tid}`
      await owedReadsSettled(); resetOwedReads()
      mode = 'judge'
      const now = Date.now()
      const r1 = await auditNode(lead.id, { now })
      expect(r1.told.map((f) => f.key)).toContain(`offcard:${tid}`)
      // The same words, already told by the check: the owed read tells nothing.
      clearWholeVerdicts()
      expect(await readOwed('thread', ref)).toBe('kept')
      expect(await notes(lead.sid)).toEqual([])
      const told1 = await checkNotes(lead.sid)
      // Rewritten, still missing, the door with no answer.
      mode = 'none'
      expect((await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${POINTING} Thanks for waiting.` }, lead.sid)).status).toBe(200)
      await owedReadsSettled(); resetOwedReads()
      mode = 'judge'
      clearWholeVerdicts()
      // The check finds the new words missing but tells nothing within its 14 days: the owed read tells them.
      const r2 = await auditNode(lead.id, { now: now + 60_000 })
      expect(r2.told.map((f) => f.key)).not.toContain(`offcard:${tid}`)
      expect(await readOwed('thread', ref)).toBe('kept')
      expect(await notes(lead.sid)).toHaveLength(1)
      expect(await checkNotes(lead.sid)).toBe(told1)
      // Told once: neither reads or tells those words again.
      expect(await readOwed('thread', ref)).toBe('kept')
      expect(await notes(lead.sid)).toHaveLength(1)
    } finally { await off() }
  })

  it('the owed read tells while the thread check\'s pass makes its call: the pass tells nothing for that card', async () => {
    await on()
    try {
      const { lead, tid } = await open('Pergola lead')
      const ref = `${lead.id}/${tid}`
      await owedReadsSettled(); resetOwedReads()
      clearWholeVerdicts()
      // The check's call is held while the owed read runs (its own background call answers at once) and tells.
      let inner = false
      setAuditReadOverride('whole', async (input) => {
        reads.push(cardOf(input))
        if (!inner) { inner = true; expect(await readOwed('thread', ref)).toBe('missing') }
        return 'MISSING: the three questions'
      })
      const r = await auditNode(lead.id)
      expect(inner).toBe(true)
      expect(r.told.map((f) => f.key)).not.toContain(`offcard:${tid}`)
      expect(await notes(lead.sid)).toHaveLength(1)
      expect(await checkNotes(lead.sid)).toBe(0)
    } finally { model(); await off() }
  })

  it('a different version told by the owed read: the thread check still tells the words it read', async () => {
    await on()
    try {
      const { lead, tid } = await open('Trellis lead')
      const ref = `${lead.id}/${tid}`
      await owedReadsSettled(); resetOwedReads()
      mode = 'judge'
      expect(await readOwed('thread', ref)).toBe('missing')
      expect(await notes(lead.sid)).toHaveLength(1)
      mode = 'none'
      expect((await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${POINTING} Thanks for waiting.` }, lead.sid)).status).toBe(200)
      await owedReadsSettled(); resetOwedReads()
      mode = 'judge'
      clearWholeVerdicts()
      const r = await auditNode(lead.id)
      expect(r.told.map((f) => f.key)).toContain(`offcard:${tid}`)
    } finally { await off() }
  })
})

