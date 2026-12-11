/**
 * A card that asks the user carries what it refers to, against a real server (src/core/org/card-whole.ts;
 * 2026-11-30: a card waiting on him said, in effect, "answering one of the three questions is
 * enough", and the questions stood only in the thread's opener, which his card does not show).
 *
 * Each door a card that asks him comes through refuses the card that points at content it does not
 * carry (409 `not_on_card`, nothing written) and takes the whole one: a thread opened waiting on him
 * (thread_create), one moved to needs and one reworded while it waits (thread_update), a task's
 * Needs you set by a call (task_report_set), a decision letter, a new Board choice. No answer from
 * the model lets the card go. A card already up that points elsewhere is told to its node by the
 * thread check once, with the call that rewrites it. Only the card's author is read: Walnut filing a
 * letter onto a card waiting on him asks no model. With the experiment threads_card_whole off,
 * nothing is read. A decision line read when the turn ends: one read for the Stop check and the
 * turn's end together, at most one card, and a refusal that came after the Stop check gave up is
 * named in the turn end's refused list and told to the session once.
 * Mocked: constants, the daemon's file reads and the model (the thread check's read seam `whole`);
 * no CLI is started. The data is invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { timersRanOut } from '../helpers/wall-clock-cures.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-whole-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Passes here run by hand: the buffer of new threads must not start one of its own.
process.env.WALNUT_THREAD_BUFFER_COUNT = '100000'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditReadOverride, THREAD_AUDIT_SOURCE } from '../../src/core/org/thread-audit.js'
import { clearWholeVerdicts, cardWholeOn } from '../../src/core/org/card-whole.js'
import { resetOwedReads } from '../../src/core/org/card-owed.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { withAnswerBy } from '../../src/lib/answer-by.js'
import type { Task } from '../../src/core/types.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import '../../src/ops/index.js'

const QUESTIONS = '1. Which bed gets the new tulip bulbs?\n2. Water the seedlings by hand or by drip line?\n3. Keep the old compost bin or replace it?'
const BACKGROUND = 'The spring planting is ready to start: the beds are dug and the bulbs came on Monday.'
const POINTING = `${BACKGROUND} Answering one of the three questions is enough for me to go on; I recommend starting with the first.`
const WHOLE = `${BACKGROUND} Answering one of these three questions is enough for me to go on; I recommend starting with the first.\n${QUESTIONS}`
const KIND = { user_kind: 'user_own', user_kind_why: 'He asked to plan the garden beds himself' }
const SEPARATE = { separate_reason: 'Each card here is its own decision for him' }

/** The model's stand-in: MISSING when the card names the three questions and does not write them out. */
const reads: string[] = []
const cardOf = (input: string): string => /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''
function judge(): void {
  setAuditReadOverride('whole', async (input) => {
    reads.push(cardOf(input))
    const card = cardOf(input)
    return /three questions/i.test(card) && (card.match(/^\d\. .*\?$/gm) ?? []).length < 3 ? 'MISSING: the three questions' : 'WHOLE'
  })
}

let base = ''
let n = 0
async function node(title: string, org_role?: 'lead'): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project: `Garden${n}`, source: 'local', ...(org_role ? { org_role } : {}) } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  // Idle between turns: the check's note may start a turn (thread-audit-tell.ts).
  await createSessionRecord(sid, id, `Garden${n}`, undefined, { initialProcessStatus: 'idle' })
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
/** A refusal of this check: its code and the words naming what is missing and where it goes. */
function refusedNotWhole(r: { status: number; text: string; json: any }, into: RegExp): void {
  expect(r.status, r.text).toBe(409)
  expect(r.json.error?.code ?? r.json.code, r.text).toBe('not_on_card')
  const message = String(r.json.error?.message ?? r.json.error ?? r.json.message ?? '')
  expect(message).toContain('the card refers to the three questions, which is not written on it')
  expect(message).toContain('the opener, your chat and other cards are not on it')
  expect(message).toMatch(into)
}
const drop = async (lead: string, tid: string) => expect((await call('PATCH', `/api/v1/tasks/${lead}/threads/${tid}`, { close: 'dropped' })).status).toBe(200)
/** The experiment threads_card_whole, set as Settings sets it. */
async function setWhole(on: boolean): Promise<void> {
  expect((await call('PUT', '/api/config', { experimental: { threads_card_whole: on } })).status).toBe(200)
  await vi.waitFor(async () => expect(await cardWholeOn()).toBe(on), { timeout: 5000 })
}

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
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)
// A card written while the model gave no answer is owed a read a minute later (card-owed.ts): not one of another test's.
beforeEach(() => { clearWholeVerdicts(); resetOwedReads(); reads.length = 0; judge() })

describe('a thread handed to him', () => {
  let lead: { id: string; sid: string }
  beforeAll(async () => { lead = await node('Garden lead', 'lead') })

  it('opened waiting on him: the card that points at its opener is refused, nothing written; the whole one opens', async () => {
    const open = { title: 'Spring planting order', text: `A planting reminder arrived with three questions:\n${QUESTIONS}`, from: 'task', reply: POINTING, ...KIND, ...SEPARATE }
    const refused = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, open, lead.sid)
    refusedNotWhole(refused, /into the summary \(reply\), each item on its own line/)
    // The model read the card he would see: its summary, never the opener that holds the questions.
    expect(reads).toHaveLength(1)
    expect(reads[0]).toContain('Title: Spring planting order')
    expect(reads[0]).toContain('one of the three questions')
    expect(reads[0]).not.toContain('tulip bulbs')
    expect((await readThreads(lead.id)).threads.filter((t) => !t.closed)).toHaveLength(0)
    const opened = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { ...open, reply: WHOLE }, lead.sid)
    expect(opened.status, opened.text).toBe(201)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === opened.json.thread.id)?.state).toBe('needs')
    await drop(lead.id, opened.json.thread.id)
  })

  it('moved to needs, and reworded while it waits: the same', async () => {
    const card = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Seedling care', text: `Three questions on the seedlings came in:\n${QUESTIONS}`, reply: `Three questions on the seedlings came in:\n${QUESTIONS}`, from: 'task', state: 'answered' }, lead.sid)
    expect(card.status, card.text).toBe(201)
    const tid = card.json.thread.id as string
    refusedNotWhole(await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { state: 'needs', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid), /into the summary \(reply\)/)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)?.state).toBe('answered')
    const moved = await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { state: 'needs', reply: WHOLE, ...KIND, ...SEPARATE }, lead.sid)
    expect(moved.status, moved.text).toBe(200)
    // Reworded while it waits on him, its questions taken off: refused, the card as it was.
    refusedNotWhole(await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: POINTING }, lead.sid), /into the summary \(reply\)/)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)?.reply).toBe(WHOLE)
    const reworded = await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${WHOLE}\nThe drip line parts are in the shed.` }, lead.sid)
    expect(reworded.status, reworded.text).toBe(200)
    await drop(lead.id, tid)
  })

  // 2026-11-30, real use: a lead's right card was refused seven times in a row. It reworded the card
  // after each refusal, as the refusal told it to, so a count kept per wording never reached two,
  // and the decision did not reach the user. A card is refused at most twice in a row, reworded or not.
  it('a model that refuses a right card every time: reworded after each refusal, its third hand-in is written; a thread being opened too', async () => {
    setAuditReadOverride('whole', async (input) => { reads.push(cardOf(input)); return `MISSING: the page it names, try ${reads.length}` })
    const message = (r: { json: any }) => String(r.json.error?.message ?? r.json.error ?? r.json.message ?? '')
    const words = (what: string, i: number) => `${BACKGROUND} ${what} I recommend yes: the bulbs are ready. Wording ${i}.`
    const card = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'North bed tulips', text: 'A note on the north bed arrived.', reply: 'A note on the north bed arrived.', from: 'task', state: 'answered' }, lead.sid)
    expect(card.status, card.text).toBe(201)
    const tid = card.json.thread.id as string
    const hand = (i: number) => call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { state: 'needs', reply: words('Should the tulips go in the north bed this week?', i), ...KIND, ...SEPARATE }, lead.sid)
    const first = await hand(1)
    expect(first.status, first.text).toBe(409)
    expect(message(first)).toContain('This is refusal 1 of 2 for this card: after refusal 2 its next hand-in goes as written, reworded or not.')
    const second = await hand(2)
    expect(second.status, second.text).toBe(409)
    expect(message(second)).toContain('This is refusal 2 of 2 for this card: its next hand-in goes as written, reworded or not.')
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)?.state).toBe('answered')
    const third = await hand(3)
    expect(third.status, third.text).toBe(200)
    const written = (await readThreads(lead.id)).threads.find((t) => t.id === tid)
    expect(written?.state).toBe('needs')
    expect(written?.reply).toContain('Wording 3.')
    // Two reads, none for the hand-in that went as written.
    expect(reads).toHaveLength(2)
    await drop(lead.id, tid)
    // A thread being opened has a new id at every try: its refusals count in a row all the same.
    clearWholeVerdicts()
    reads.length = 0
    const open = (i: number) => call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Old compost bin', text: 'A note on the compost bin arrived.', from: 'task', reply: words('Should the old compost bin be replaced this spring?', i), ...KIND, ...SEPARATE }, lead.sid)
    expect((await open(1)).status).toBe(409)
    expect((await open(2)).status).toBe(409)
    expect((await readThreads(lead.id)).threads.filter((t) => !t.closed)).toHaveLength(0)
    const opened = await open(3)
    expect(opened.status, opened.text).toBe(201)
    expect(reads).toHaveLength(2)
    await drop(lead.id, opened.json.thread.id)
  })

  // 2026-11-30, real use: a summary a word rule refuses in no time was refused only after the model
  // reads, which took the call past its caller's wait; the words that tripped it were a quoted draft's.
  it('a summary the word rules refuse is refused before any model is asked; a draft it quotes is not the card\'s own words', async () => {
    const open = { title: 'Note for the helper', text: `A note for the helper is drafted, with three questions:\n${QUESTIONS}`, from: 'task', ...KIND, ...SEPARATE }
    const sent = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { ...open, reply: `${WHOLE}\nThe step to approve is in thread "Garden: approve the note for the helper".` }, lead.sid)
    expect(sent.status, sent.text).toBe(422)
    expect(sent.text).toContain('sends him to another card')
    expect(reads).toHaveLength(0)
    const quoted = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { ...open, reply: `${WHOLE}\nThe note reads: "ping the helper already on the task".` }, lead.sid)
    expect(quoted.status, quoted.text).toBe(201)
    const tid = quoted.json.thread.id as string
    // The same on a card that waits on him, reworded: the rule first, no read; the quoted draft passes.
    reads.length = 0
    const moved = await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${WHOLE}\nThe choices are in thread "Garden: approve the note for the helper".` }, lead.sid)
    expect(moved.status, moved.text).toBe(422)
    expect(reads).toHaveLength(0)
    const reworded = await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${WHOLE}\nThe note now reads: "thank the helper already on the task".` }, lead.sid)
    expect(reworded.status, reworded.text).toBe(200)
    await drop(lead.id, tid)
  })

  it('no answer from the model (it fails, or none is set up): the card goes as before', async () => {
    setAuditReadOverride('whole', async () => { throw new Error('model down') })
    const failed = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Hedge trimming day', text: 'The hedge needs a trim', from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
    expect(failed.status, failed.text).toBe(201)
    await drop(lead.id, failed.json.thread.id)
    setAuditReadOverride('whole', null)
    const none = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Lawn mowing day', text: 'The lawn needs a mow', from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
    expect(none.status, none.text).toBe(201)
    await drop(lead.id, none.json.thread.id)
  })

  // 2026-11-30: three thread_create calls in a row were given up by their caller at 10 s while the
  // reads they waited on ran to their own caps. The read lets go before its caller does.
  it('a model that answers slowly never outlasts the caller: the call answers before its deadline, the card written', async () => {
    let asked = 0
    setAuditReadOverride('whole', () => { asked += 1; return new Promise<string>(() => {}) })
    // The read never answers: only a deadline can let the write go. The timer that let it go is the
    // longest that ran out, armed for at most what the caller left (a busy machine only shortens
    // that), never the read's own longer cap.
    const callerWaitsMs = 4_000
    const { outcome, ranOut } = await timersRanOut(() => withAnswerBy(Date.now() + callerWaitsMs, () => executeOp('thread_create', { task: lead.id, title: 'Pond cleaning day', text: 'The pond needs a clean', from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, { apiBase: `${base}/api/v1`, callerSid: lead.sid, origin: LOCAL_ORIGIN })))
    if (outcome.status === 'rejected') throw outcome.reason
    const out = outcome.value
    expect(ranOut, 'a deadline let the write go').not.toEqual([])
    expect(Math.max(...ranOut), `timers that ran out: ${ranOut.join(', ')}`).toBeLessThanOrEqual(callerWaitsMs)
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(asked).toBe(1)
    const card = (await readThreads(lead.id)).threads.find((t) => t.title === 'Pond cleaning day' && !t.closed)
    expect(card?.state).toBe('needs')
    await drop(lead.id, card!.id)
  }, 15_000)
})

describe('who is read, and the switch', () => {
  it('Walnut filing a letter onto a card waiting on him asks no model: only the card\'s author is read', async () => {
    const lead = await node('Herb garden lead', 'lead')
    const up = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Herb bed order', text: 'Which herb bed comes first?', from: 'task', reply: WHOLE, ...KIND, ...SEPARATE }, lead.sid)
    expect(up.status, up.text).toBe(201)
    const tid = up.json.thread.id as string
    reads.length = 0
    // An update that points at the questions, sent as a letter: Walnut files it as the card's summary.
    const sent = await call('POST', '/api/v1/human-inbox', { type: 'info', subject: 'Herb bed order', markdown: POINTING, thread: tid }, lead.sid)
    expect(sent.status, sent.text).toBeLessThan(300)
    const after = (await readThreads(lead.id)).threads.find((t) => t.id === tid)!
    expect(after.reply).toContain('one of the three questions')
    expect(after.state).toBe('needs')
    expect(reads).toHaveLength(0)
    await drop(lead.id, tid)
  })

  it('the experiment off: every door takes the card as before, and no model is asked', async () => {
    const lead = await node('Rose garden lead', 'lead')
    await setWhole(false)
    try {
      const opened = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Rose pruning order', text: `Three questions on the roses:\n${QUESTIONS}`, from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
      expect(opened.status, opened.text).toBe(201)
      const t = await node('Rose bed spring work')
      const ok = await call('PUT', `/api/v1/tasks/${t.id}/report`, { state: 'needs', ask: 'Which part of the rose bed work should I start with?', ask_more: POINTING, ...KIND }, t.sid)
      expect(ok.status, ok.text).toBe(200)
      expect(reads).toHaveLength(0)
      await drop(lead.id, opened.json.thread.id)
    } finally { await setWhole(true) }
  })
})

describe('a task\'s Needs you, a decision letter, a Board choice', () => {
  it('a Needs you set by a call: refused while its detail points at the questions; written out, it goes', async () => {
    const t = await node('Greenhouse spring work')
    const ask = { state: 'needs', ask: 'Which part of the greenhouse spring work should I start with?', ...KIND }
    refusedNotWhole(await call('PUT', `/api/v1/tasks/${t.id}/report`, { ...ask, ask_more: POINTING }, t.sid), /into ask_more/)
    expect((await getTask(t.id)).status_report?.state).not.toBe('needs')
    expect(reads[0]).toContain('Title: Greenhouse spring work')
    const ok = await call('PUT', `/api/v1/tasks/${t.id}/report`, { ...ask, ask_more: WHOLE }, t.sid)
    expect(ok.status, ok.text).toBe(200)
    expect((await getTask(t.id)).status_report?.state).toBe('needs')
  })

  it('a decision letter: refused while its body points at the questions; written out, it is sent', async () => {
    const t = await node('Orchard spring work')
    const letter = { type: 'action_required', subject: 'Which part of the orchard spring work comes first?', actions: [{ id: 'first', label: 'Start with the first question (recommended)' }, { id: 'later', label: 'Hold the planting a week' }], ...KIND }
    refusedNotWhole(await call('POST', '/api/v1/human-inbox', { ...letter, markdown: POINTING }, t.sid), /into the letter's body/)
    const sent = await call('POST', '/api/v1/human-inbox', { ...letter, markdown: WHOLE }, t.sid)
    expect(sent.status, sent.text).toBe(201)
  })

  it('a new Board choice: refused while its title points at the questions; one that says what it asks is added', async () => {
    const t = await node('Pond spring work')
    const html = (title: string) => `<html><body><h1>Pond</h1><walnut-choice id="pick1" title="${title}" options="now:Start the pond work now,wait:Wait until late spring"></walnut-choice></body></html>`
    const refused = await call('PUT', `/api/v1/tasks/${t.id}/board`, { html: html('Answer one of the three questions so the pond work can start?') }, t.sid)
    refusedNotWhole(refused, /Choice "pick1": Not added: .*into the choice's title or its options/)
    const added = await call('PUT', `/api/v1/tasks/${t.id}/board`, { html: html('Start the pond liner work this week, or wait until late spring?') }, t.sid)
    expect(added.status, added.text).toBe(200)
  })
})

describe('a card already up that points elsewhere', () => {
  it('is told to its node by the thread check once, with the call that rewrites it', async () => {
    const lead = await node('Allotment lead', 'lead')
    // Written while the model gave no answer: it went up as before.
    setAuditReadOverride('whole', async () => { throw new Error('model down') })
    const up = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Allotment planting order', text: `Three questions on the allotment:\n${QUESTIONS}`, from: 'task', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid)
    expect(up.status, up.text).toBe(201)
    const tid = up.json.thread.id as string
    judge()
    expect((await call('PUT', '/api/config', { experimental: { threads_audit: true } })).status).toBe(200)
    const first = await call('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(first.status, first.text).toBe(200)
    expect(first.json).toMatchObject({ ran: true, delivery: 'woke', found: { offcard: 1 } })
    expect(first.json.told.map((f: { kind: string }) => f.kind)).toEqual(['offcard'])
    const notes = (await getQueue(lead.sid)).filter((m) => m.source === THREAD_AUDIT_SOURCE || m.message.includes('outcome="threads-audit"'))
    expect(notes).toHaveLength(1)
    expect(notes[0]!.message).toContain(`- offcard: ${tid} "Allotment planting order": it refers to the three questions, which his card does not show`)
    expect(notes[0]!.message).toContain(`thread_update {"id":"${tid}","reply":"..."}`)
    // The check changed nothing on the card.
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)?.reply).toBe(POINTING)
    // The next pass: the verdict is kept by the card's signature, and it is not told again.
    clearWholeVerdicts()
    const calls = reads.length
    const second = await call('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(second.json).toMatchObject({ ran: true, told: [], found: { offcard: 1 } })
    expect(reads).toHaveLength(calls)
    expect((await getQueue(lead.sid)).filter((m) => m.source === THREAD_AUDIT_SOURCE || m.message.includes('outcome="threads-audit"'))).toHaveLength(1)
  })
})

describe('a decision line when the turn ends, with a slow model', () => {
  const LINE_KIND = 'kind="user_own" why="He asked to plan the garden beds himself"'
  let vp: { id: string; sid: string }
  let reads0 = 0
  beforeAll(async () => {
    vp = await node('Kitchen garden lead', 'lead')
    await updateTaskRaw(vp.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
    expect((await call('PUT', '/api/config', { experimental: { threads_kept_by_walnut: true, threads_reply_tag: true } })).status).toBe(200)
    await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(true) }, { timeout: 5000 })
  })
  /** The model answers `answer` after four seconds: after the Stop check gave up (three seconds). */
  function slow(answer: string): void {
    setAuditReadOverride('whole', async (input) => {
      reads.push(cardOf(input))
      await new Promise((r) => setTimeout(r, 4000))
      return answer
    })
  }
  async function turn(title: string, answer: string) {
    resetHeldCards(); resetCardNudges()
    const up = await call('POST', `/api/v1/tasks/${vp.id}/threads/open`, { title, text: `${title}: three questions came in.`, reply: `${title}: three questions came in.`, from: 'task', state: 'answered' }, vp.sid)
    expect(up.status, up.text).toBe(201)
    const tid = up.json.thread.id as string
    // Its summary off again (an answered card opens with one): the decision line below has no earlier result to keep under it.
    const off = await call('PATCH', `/api/v1/tasks/${vp.id}/threads/${tid}`, { state: 'working', reply: '' }, vp.sid)
    expect(off.status, off.text).toBe(200)
    const line = `<walnut-card thread="${tid}" state="needs" ask="Which part of the ${title.toLowerCase()} should I start with?" summary="${POINTING}" options="Start with the first question; Hold the planting a week" ${LINE_KIND}/>`
    slow(answer)
    reads0 = reads.length
    // The Stop hook's call, as the hook makes it; it answers once its three seconds ran out.
    const stop = await executeOp('open_items', { hook: 'stop', last_lines: `x\n${line}` }, { apiBase: `${base}/api/v1`, callerSid: vp.sid, origin: LOCAL_ORIGIN })
    expect(stop.ok, JSON.stringify(stop)).toBe(true)
    expect(reads.length - reads0).toBe(1)
    // The turn ends with the same reply right away, while the check's read is still under way.
    const end = await applyReplyCards({ task: await getTask(vp.id) as Task, sessionId: vp.sid, reply: `Three questions came in.\n\n${line}` })
    const threads = (await readThreads(vp.id)).threads
    return { tid, end, threads, calls: reads.length - reads0 }
  }

  it('refused after the Stop check gave up: one read, no card, the refusal named in the turn end\'s refused list', async () => {
    const r = await turn('Herb spiral planting', 'MISSING: the three questions')
    expect(r.calls).toBe(1)
    expect(r.threads.filter((t) => t.state === 'needs' && !t.closed)).toHaveLength(0)
    expect(r.end.refused).toEqual([{ thread: r.tid, reason: expect.stringContaining('the card refers to the three questions, which is not written on it') }])
    expect(r.end.applied).not.toContain(r.tid)
    // Told to the session once, through the turn end's own path (reply-card-told.ts tellRefusals): the riding line.
    const told = ridingLine(vp.sid, `card-line:${r.tid}:needs`)
    expect(told).toContain(`On the card lines of your last reply: the decision on ${r.tid} was not put to him.`)
    expect(told).toContain('the card refers to the three questions, which is not written on it')
  }, 40_000)

  it('read whole after the Stop check gave up: one read, the card written once', async () => {
    const r = await turn('Berry patch planting', 'WHOLE')
    expect(r.calls).toBe(1)
    const asked = r.threads.filter((t) => t.state === 'needs' && !t.closed)
    expect(asked.map((t) => t.id)).toEqual([r.tid])
    expect(r.end.refused).toEqual([])
    expect(r.end.applied).toContain(r.tid)
    await drop(vp.id, r.tid)
  }, 40_000)
})
