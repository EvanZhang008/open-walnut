/**
 * A card that asks the user carries what it refers to, against a real server (src/core/org/card-whole.ts;
 * 2026-11-30: a card waiting on him said, in effect, "answering one of the three questions is
 * enough", and the questions stood only in the thread's opener, which his card does not show).
 *
 * Each door a card that asks him comes through writes it as given and says once, on the write's own
 * answer (`to_fix`), what the card leaves unsaid and where it goes: a thread opened waiting on him
 * (thread_create), one moved to needs (thread_update), a task's Needs you set by a call
 * (task_report_set), a decision letter, a new Board choice. No answer from the model tells nothing.
 * Only the card's author is read: Walnut filing a letter onto a card waiting on him asks no model.
 * With the experiment threads_card_whole off, nothing is read. A decision line: one read, at the
 * turn's end, the card written, and what it leaves unsaid told to the session once.
 * Mocked: constants, the daemon's file reads and the model (the read seam `whole`);
 * no CLI is started. The data is invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { timersRanOut } from '../helpers/wall-clock-cures.js'
import { refusedNotWritten } from '../helpers/refused-not-written.js'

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
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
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
const SEPARATE = { separate_reason: 'Each card here is its own decision for him', options: [{ label: 'Start with the first question' }, { label: 'Hold the planting a week' }] }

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
  // Idle between turns.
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
/** A write that went as given, its answer saying what the card leaves unsaid and where that goes. */
function toldGap(r: { status: number; text: string; json: any }, into: RegExp): void {
  expect(r.status, r.text).toBeLessThan(300)
  expect(String(r.json.to_fix ?? ''), r.text).toContain('it leaves unsaid: the three questions.')
  expect(String(r.json.to_fix)).toMatch(into)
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

  it('opened waiting on him: the card that points at its opener opens as given, told once what it leaves unsaid; a whole one is told nothing', async () => {
    const open = { title: 'Spring planting order', text: `A planting reminder arrived with three questions:\n${QUESTIONS}`, from: 'task', reply: POINTING, ...KIND, ...SEPARATE }
    const thin = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, open, lead.sid)
    toldGap(thin, /Write that in .*reply/)
    // The model read the card he would see: its summary, never the opener that holds the questions.
    expect(reads).toHaveLength(1)
    expect(reads[0]).toContain('Title: Spring planting order')
    expect(reads[0]).toContain('one of the three questions')
    expect(reads[0]).not.toContain('tulip bulbs')
    const tid = thin.json.thread.id as string
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)).toMatchObject({ state: 'needs', reply: POINTING })
    // Reworded, right or not: written, and nothing is asked or told a second time so soon.
    const again = await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { reply: `${POINTING} The beds are dry.` }, lead.sid)
    expect(again.status, again.text).toBe(200)
    expect(again.text).not.toContain('leaves unsaid')
    expect(reads).toHaveLength(1)
    await drop(lead.id, tid)
    const whole = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { ...open, reply: WHOLE }, lead.sid)
    expect(whole.status, whole.text).toBe(201)
    expect(whole.text).not.toContain('leaves unsaid')
    await drop(lead.id, whole.json.thread.id)
  })

  it('moved to needs: the same', async () => {
    const card = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Seedling care', text: `Three questions on the seedlings came in:\n${QUESTIONS}`, reply: `Three questions on the seedlings came in:\n${QUESTIONS}`, from: 'task', state: 'answered' }, lead.sid)
    expect(card.status, card.text).toBe(201)
    const tid = card.json.thread.id as string
    toldGap(await call('PATCH', `/api/v1/tasks/${lead.id}/threads/${tid}`, { state: 'needs', reply: POINTING, ...KIND, ...SEPARATE }, lead.sid), /Write that in .*reply/)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === tid)?.state).toBe('needs')
    await drop(lead.id, tid)
  })

  it('a card with no buttons is refused, before any model is asked', async () => {
    const { options: _none, ...noButtons } = SEPARATE
    const r = await call('POST', `/api/v1/tasks/${lead.id}/threads/open`, { title: 'Path gravel', text: 'The path needs gravel.', from: 'task', reply: WHOLE, ...KIND, ...noButtons }, lead.sid)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('needs_options')
    expect(reads).toHaveLength(0)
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
      const ok = await call('PUT', `/api/v1/tasks/${t.id}/report`, { state: 'needs', ask: 'Which part of the rose bed work should I start with?', ask_kind: 'single', ask_options: reportAskOptions('Start with the first question', 'Hold the roses a week'), ask_more: POINTING, ...KIND }, t.sid)
      expect(ok.status, ok.text).toBe(200)
      expect(reads).toHaveLength(0)
      await drop(lead.id, opened.json.thread.id)
    } finally { await setWhole(true) }
  })
})

describe('a task\'s Needs you, a decision letter, a Board choice', () => {
  it('a Needs you set by a call: set as given, told what its detail leaves unsaid; written out, told nothing', async () => {
    const t = await node('Greenhouse spring work')
    const ask = { state: 'needs', ask: 'Which part of the greenhouse spring work should I start with?', ask_kind: 'single', ask_options: reportAskOptions('Start with the first question', 'Hold the planting a week'), ...KIND }
    toldGap(await call('PUT', `/api/v1/tasks/${t.id}/report`, { ...ask, ask_more: POINTING }, t.sid), /ask_more/)
    expect((await getTask(t.id)).status_report?.state).toBe('needs')
    expect(reads[0]).toContain('Title: Greenhouse spring work')
    const ok = await call('PUT', `/api/v1/tasks/${t.id}/report`, { ...ask, ask_more: WHOLE }, t.sid)
    expect(ok.status, ok.text).toBe(200)
    expect(ok.text).not.toContain('leaves unsaid')
  })

  it('a decision letter: sent as given, told what its body leaves unsaid; written out, told nothing', async () => {
    const t = await node('Orchard spring work')
    const letter = { type: 'action_required', subject: 'Which part of the orchard spring work comes first?', actions: [{ id: 'first', label: 'Start with the first question (recommended)' }, { id: 'later', label: 'Hold the planting a week' }], ...KIND }
    toldGap(await call('POST', '/api/v1/human-inbox', { ...letter, markdown: POINTING }, t.sid), /leaves unsaid/)
    const other = await node('Vineyard spring work')
    const sent = await call('POST', '/api/v1/human-inbox', { ...letter, subject: 'Which part of the vineyard spring work comes first?', markdown: WHOLE }, other.sid)
    expect(sent.status, sent.text).toBe(201)
    expect(sent.text).not.toContain('leaves unsaid')
  })

  it('a new Board choice: added as given, told what its title leaves unsaid', async () => {
    const t = await node('Pond spring work')
    const html = (title: string) => `<html><body><h1>Pond</h1><walnut-choice id="pick1" title="${title}" options="now:Start the pond work now,wait:Wait until late spring"></walnut-choice></body></html>`
    const added = await call('PUT', `/api/v1/tasks/${t.id}/board`, { html: html('Answer one of the three questions so the pond work can start?') }, t.sid)
    toldGap(added, /pick1/)
  })
})

describe('a decision line when the turn ends', () => {
  const LINE_KIND = 'kind="user_own" why="He asked to plan the garden beds himself"'
  let vp: { id: string; sid: string }
  let reads0 = 0
  beforeAll(async () => {
    vp = await node('Kitchen garden lead', 'lead')
    await updateTaskRaw(vp.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
    expect((await call('PUT', '/api/config', { experimental: { threads_kept_by_walnut: true, threads_reply_tag: true } })).status).toBe(200)
    await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(true) }, { timeout: 5000 })
  })
  async function turn(title: string, answer: string) {
    resetHeldCards(); resetCardNudges()
    const up = await call('POST', `/api/v1/tasks/${vp.id}/threads/open`, { title, text: `${title}: three questions came in.`, reply: `${title}: three questions came in.`, from: 'task', state: 'answered' }, vp.sid)
    expect(up.status, up.text).toBe(201)
    const tid = up.json.thread.id as string
    // Its summary off again (an answered card opens with one): the decision line below has no earlier result to keep under it.
    const off = await call('PATCH', `/api/v1/tasks/${vp.id}/threads/${tid}`, { state: 'working', reply: '' }, vp.sid)
    expect(off.status, off.text).toBe(200)
    const line = `<walnut-card thread="${tid}" state="needs" ask="Which part of the ${title.toLowerCase()} should I start with?" summary="${POINTING}" options="Start with the first question; Hold the planting a week" ${LINE_KIND}/>`
    setAuditReadOverride('whole', async (input) => { reads.push(cardOf(input)); return answer })
    reads0 = reads.length
    // The Stop hook's call, as the hook makes it: it reads no card.
    const stop = await executeOp('open_items', { hook: 'stop', last_lines: `x\n${line}` }, { apiBase: `${base}/api/v1`, callerSid: vp.sid, origin: LOCAL_ORIGIN })
    expect(stop.ok, JSON.stringify(stop)).toBe(true)
    expect(reads.length - reads0).toBe(0)
    const end = await applyReplyCards({ task: await getTask(vp.id) as Task, sessionId: vp.sid, reply: `Three questions came in.\n\n${line}` })
    const threads = (await readThreads(vp.id)).threads
    return { tid, end, threads, calls: reads.length - reads0 }
  }

  it('thin: one read, the card written, what it leaves unsaid told to the session once', async () => {
    const r = await turn('Herb spiral planting', 'MISSING: the three questions')
    expect(r.calls).toBe(1)
    expect(r.threads.filter((t) => t.state === 'needs' && !t.closed).map((t) => t.id)).toEqual([r.tid])
    expect(r.end.applied).toContain(r.tid)
    // Told through the turn end's own path (reply-card-told.ts tellRefusals): the riding line.
    expect(ridingLine(vp.sid, `card-line:${r.tid}:thin`)).toContain('it leaves unsaid: the three questions.')
    await drop(vp.id, r.tid)
  }, 40_000)

  it('whole: one read, the card written once, nothing told', async () => {
    const r = await turn('Berry patch planting', 'WHOLE')
    expect(r.calls).toBe(1)
    const asked = r.threads.filter((t) => t.state === 'needs' && !t.closed)
    expect(asked.map((t) => t.id)).toEqual([r.tid])
    expect(refusedNotWritten(r.end.refused)).toEqual([])
    expect(r.end.applied).toContain(r.tid)
    await drop(vp.id, r.tid)
  }, 40_000)
})
