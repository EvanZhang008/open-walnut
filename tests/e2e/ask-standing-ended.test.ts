/**
 * A task told to leave its decision to another place is told again when that place stops asking it
 * (src/core/sessions/standing-asks.ts runStandingEnded, experiments asks_once_across_org and asks_standing_tell).
 *
 * A replay of 2026-12-22 on invented garden data: one task asked him to come and end a program,
 * took that back twenty minutes later, then asked another thing, while other tasks still pointed
 * him at the first ask.
 *
 *   Orchard lead -> Greenhouse heating task: its card asks him to stop the heating program
 *   Allotment lead -> tasks that ask the same through the real door, are refused (it waits on him
 *   on that card), and so follow that card
 *
 * Held here: the refused writer carries a mark naming the card; while the card asks the same
 * question (reworded too) nothing is sent; the card taken back, asking another decision, or
 * answered by him each bring ONE note, with what happened, and never a second.
 *
 * And the class guard, one case each (2026-12-23 review: twelve ways a place that had NOT ended read
 * as ended, so the follower was told "asked nowhere, ask it yourself"): a place whose session runs,
 * that he snoozed, that he asked a question back on, whose file could not be read, that moved to
 * another task, a new card or from a status to a card, that says the decision in other words, a
 * follower that asks it itself, and his answer followed at once by the card's next question.
 *
 * What's real: server, task store, threads store, the routes (the write check's refusal), the
 * switches, the pass. Mocked: constants, the Claude CLI (no session runs), the send into a session
 * (kept, to read the note). No fast model is needed: the asks repeat by their words.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-standing-ended-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
/** The standing pass's notes, alone: his words on a card go to its task's session on their own time and are not this file's. */
const sent: Array<{ sid: string; text: string }> = []
const passNote = (text: string) => text.includes('Walnut: the ask you left a decision to has ended') || text.includes('Walnut: one decision asked twice')
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { if (passNote(text)) sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, deleteTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { __resetStandingAsks, endedBody, endedHow, followed, runStandingAsks, runStandingEnded, standingBody, standingTellOn } from '../../src/core/sessions/standing-asks.js'
import { threadsJsonFile } from '../../src/core/org/threads-sync.js'
import { openAsksNow } from '../../src/core/ask-repeat.js'
import { askKey } from '../../src/core/same-ask.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { moveThreadTo } from '../../src/core/org/thread-follow.js'
import { executeOp } from '../../src/ops/index.js'

const STOP_ASK = 'Come to the greenhouse computer and press the key so the heating program can be stopped now?'
const STOP_REWORDED = 'Come to the greenhouse computer and press the key so the heating program can be stopped now, before the water tank is full?'
const RESTART_ASK = 'Restart the greenhouse computer once first, or report the heating program to its supplier today?'
const OPTIONS = [{ label: 'I am at the computer' }, { label: 'Not tonight' }]
const KIND = { user_kind: 'irreversible', user_kind_why: 'Stopping the heating tonight cannot be undone before the frost' }
const REPLY = 'The heating program fills the water tank. Stopping it needs a key press at the greenhouse computer, which only you can give. Once you pick, I stop the program and drain the tank; pick Not tonight and I leave it running and stop here.'

let base = ''
let n = 0
let orchardLead = ''
let allotmentLead = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

/** A task with a session of its own (idle: no turn runs), under `parent`. */
async function taskWithSession(title: string, project: string, parent: string): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project, parent_task_id: parent } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return { id, sid }
}

/** A card of `taskId` waiting on him for `ask`, with its decision id and choices. */
const needsCard = (taskId: string, id: string, askId: string, ask: string): OrgThread => ({
  id, title: 'Greenhouse heating fills the water tank', titled: true, ask, state: 'needs', askId,
  options: OPTIONS.map((o, i) => ({ id: `o${i + 1}`, label: o.label })), needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${taskId}`,
  reply: REPLY, replyAt: ago(30), reply_by: `task:${taskId}`,
  opener: { text: 'The water tank in the greenhouse is nearly full.', at: ago(31), from: 'node', by: `task:${taskId}` }, messages: [],
} as OrgThread)
/** The decision id the stored card shows, the one his press names (the store gives each decision its own). */
const shownId = async (taskId: string, id: string): Promise<string> => {
  const askId = (await readThreads(taskId)).threads.find((t) => t.id === id)?.askId
  expect(askId).toMatch(/^ask-/)
  return askId!
}
const putCard = (taskId: string, card: OrgThread) => writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== card.id), card] }, out: null }))
const changeCard = (taskId: string, id: string, over: Partial<OrgThread>) =>
  writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...over, updatedAt: new Date().toISOString() } as OrgThread : t)) }, out: null }))

/** Another team's task asks `ask` on a card of its own through the real door: refused, the decision waits on him on `cardId`. */
async function refusedWriter(title: string, ask: string, cardId: string): Promise<{ id: string; sid: string }> {
  const w = await taskWithSession(title, 'Allotment', allotmentLead)
  const opened = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: 'The seedlings need the heating tonight.', reply: 'Looking at the heating.', from: 'task', state: 'answered' }, w.sid)
  expect(opened.status, opened.text).toBe(201)
  const tid = (JSON.parse(opened.text) as { thread: { id: string } }).thread.id
  const r = await call('PATCH', `/api/v1/tasks/${w.id}/threads/${tid}`, { state: 'needs', ask, reply: REPLY, options: OPTIONS, ...KIND }, w.sid)
  expect(r.status, r.text).toBe(409)
  expect(r.text).toContain('same_ask')
  expect(r.text).toContain(cardId)
  return w
}
/** The thread_get a note names, run as written by the session `sid`: the note's own words are the call. */
async function runRead(note: string, sid: string): Promise<{ ok: boolean; text: string; id?: string }> {
  const named = /thread_get (\{.*?\})/.exec(note)
  expect(named, note).not.toBeNull()
  const got = await executeOp('thread_get', JSON.parse(named![1]!), { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: sid })
  return { ok: got.ok, text: JSON.stringify(got), id: (got as { result?: { thread?: { id?: string } } }).result?.thread?.id }
}
/** Any call that reads a place: its card, its task or that task's chat. */
const READS = /thread_get|task_get|task_history/
async function pass(): Promise<string[]> {
  sent.length = 0
  return runStandingEnded()
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  orchardLead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  allotmentLead = (await addTask({ title: 'Allotment lead', project: 'Allotment' })).task.id
  for (const id of [orchardLead, allotmentLead]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await setSwitches({ ask_threads: true, threads_pop_up: true, asks_once_across_org: true, asks_standing_tell: true })
  await vi.waitFor(async () => expect(askThreadsNow() && threadsPopUpNow() && await asksOnceOn() && await standingTellOn()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the ask a task was told to leave a decision to is taken back (the 2026-12-22 replay)', () => {
  let heating: { id: string; sid: string }
  let beds: { id: string; sid: string }

  beforeAll(async () => {
    heating = await taskWithSession('Greenhouse heating', 'Orchard', orchardLead)
    await putCard(heating.id, needsCard(heating.id, 'th-4ea70001', 'ak-heat0001', STOP_ASK))
    beds = await refusedWriter('Seedling beds', STOP_ASK, 'th-4ea70001')
  })

  it('the refused writer follows that card: one mark, naming the card and what it asked', async () => {
    const marks = (await getTask(beds.id)).standing_asks ?? []
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ node: heating.id, threadId: 'th-4ea70001', said: STOP_ASK })
    expect(marks[0]!.ended).toBeUndefined()
  })

  it('while the card asks it, in the same words or reworded with detail, nothing is sent', async () => {
    expect(await pass()).toEqual([])
    await changeCard(heating.id, 'th-4ea70001', { ask: STOP_REWORDED })
    expect(await pass()).toEqual([])
    expect(sent).toHaveLength(0)
  })

  it('the card is taken back: the follower is told once that it is off, and to correct what still points him at it', async () => {
    await changeCard(heating.id, 'th-4ea70001', { state: 'answered', reply: 'That advice is off: the tank drained by itself. Nothing to press.', options: undefined })
    // Telling off: nothing is sent and the mark stays open, so turning it on tells it then.
    await setSwitches({ asks_standing_tell: false })
    await vi.waitFor(async () => expect(await standingTellOn()).toBe(false), { timeout: 5000 })
    __resetStandingAsks()
    expect(await pass()).toEqual([])
    expect((await getTask(beds.id)).standing_asks?.[0]?.ended).toBeUndefined()
    await setSwitches({ asks_standing_tell: true })
    await vi.waitFor(async () => expect(await standingTellOn()).toBe(true), { timeout: 5000 })
    expect(await pass()).toEqual([beds.id])
    expect(sent.map((m) => m.sid)).toEqual([beds.sid])
    const note = sent[0]!.text
    expect(note).toContain('th-4ea70001')
    expect(note).toContain(STOP_ASK.slice(0, 60))
    expect(note).toContain('no longer waits on him there')
    expect(note).toContain('say plainly that it is off')
    expect((await getTask(beds.id)).standing_asks?.[0]?.ended).toBeTruthy()
    expect(await pass()).toEqual([])
  })

  it('the same task then asks another thing on a new card: a follower of the first card hears nothing more', async () => {
    await putCard(heating.id, needsCard(heating.id, 'th-4ea70002', 'ak-heat0002', RESTART_ASK))
    expect(await pass()).toEqual([])
  })
})

describe('the followed card says other words under the same decision id', () => {
  it('nothing is told: the id says it is one decision, however it is worded (another decision id is told: the pure cases)', async () => {
    const pump = await taskWithSession('Well pump', 'Orchard', orchardLead)
    // The task's own decision id on its card (ask-): kept through a rewording. A card's own stamp (ak-)
    // is a new one once the card asks in other words (thread-popup-rules.ts stampAskIds), and that is told.
    await putCard(pump.id, needsCard(pump.id, 'th-b0b00001', 'ask-pump0001', 'Switch the well pump off at the wall tonight so the valve can be changed?'))
    const w = await refusedWriter('Rain barrels', 'Switch the well pump off at the wall tonight so the valve can be changed?', 'th-b0b00001')
    expect((await getTask(w.id)).standing_asks?.[0]).toMatchObject({ decision: 'ask-pump0001' })
    await changeCard(pump.id, 'th-b0b00001', { ask: 'Is tonight fine for cutting the power to the pump at the wall, for the valve work?' })
    expect(await pass()).toEqual([])
    expect((await getTask(w.id)).standing_asks?.[0]?.ended).toBeUndefined()
  })
})

describe('he answers on the followed card', () => {
  it('the follower is told once, with his choice', async () => {
    const gate = await taskWithSession('Orchard gate', 'Orchard', orchardLead)
    await putCard(gate.id, needsCard(gate.id, 'th-9a7e0001', 'ak-gate0001', 'Leave the orchard gate open for the delivery on Thursday morning, or meet the driver yourself?'))
    const w = await refusedWriter('Compost delivery', 'Leave the orchard gate open for the delivery on Thursday morning, or meet the driver yourself?', 'th-9a7e0001')
    expect(await pass()).toEqual([])
    const pressed = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: 'Not tonight', thread: 'th-9a7e0001', ask_id: await shownId(gate.id, 'th-9a7e0001') })
    expect(pressed.status, pressed.text).toBeLessThan(300)
    expect((await readThreads(gate.id)).threads.find((t) => t.id === 'th-9a7e0001')!.state).not.toBe('needs')
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain('He answered it there')
    // The label is that card's own words: it says so, or its "I" reads as his (pressed-button.ts).
    expect(sent[0]!.text).toContain(' UTC: he pressed its button "Not tonight".')
    expect(sent[0]!.text).toContain('do not ask him again')
    expect(await pass()).toEqual([])
  })
})

const report = (id: string, sid: string, ask: string, more: Record<string, unknown> = {}) =>
  call('PUT', `/api/v1/tasks/${id}/report`, { state: 'needs', ask, ask_more: REPLY, ask_kind: 'single', ask_options: [{ label: 'I am at the computer (recommended)' , recommended: true, detail: 'It stops at once' }, { label: 'Not tonight', detail: 'It runs until morning' }], ...KIND, ...more }, sid)
const statusOfNow = async (id: string) => { await syncUserStatuses(new Set([id])).catch(() => {}); await settleUserStatusSync(); return (await getTask(id)).user_status }
/** `w` follows what `node` asks now, as the store reads it. */
async function follow(title: string, node: string, threadId = '', team = false): Promise<{ id: string; sid: string }> {
  const w = await (team ? taskWithSession(title, 'Orchard', orchardLead) : taskWithSession(title, 'Allotment', allotmentLead))
  const place = (await openAsksNow())!.open.find((a) => a.node === node && a.threadId === threadId)
  expect(place, 'the place is open before the probe').toBeTruthy()
  await followed(w.id, place!)
  return w
}

describe('a place that has not ended is never told as ended (the class guard)', () => {
  it('A1 a status place whose session runs a turn (a re-check note, any message) still asks', async () => {
    const k = await taskWithSession('Frost cover', 'Orchard', orchardLead)
    const r = await report(k.id, k.sid, 'Take the frost cover off the lemon trees by hand tonight, before the wind reaches the orchard?')
    expect(r.status, r.text).toBe(200)
    expect((await statusOfNow(k.id))?.state).toBe('needs')
    const w = await follow('Lemon trees', k.id)
    expect(await pass()).toEqual([])
    await updateSessionRecord(k.sid, { process_status: 'running', provider: 'sdk' } as never)
    await statusOfNow(k.id)
    expect((await getTask(k.id)).status_report?.state).toBe('needs')
    const told = await pass()
    await updateSessionRecord(k.sid, { process_status: 'idle' } as never)
    expect(told).toEqual([]); void w
  })
  it('A2 a status place he snoozed still holds the decision', async () => {
    const k = await taskWithSession('Bee hives', 'Orchard', orchardLead)
    expect((await report(k.id, k.sid, 'Move the bee hives behind the barn wall yourself, before the sprayer comes on Friday?')).status).toBe(200)
    expect((await statusOfNow(k.id))?.state).toBe('needs')
    await follow('Meadow strip', k.id)
    await updateTaskRaw(k.id, { start_date: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) } as never, { source: 'test' })
    const told = await pass()
    expect(told).toEqual([])
  })
  it('B he answers, then the same card asks its next question within the tick: the follower hears his answer', async () => {
    const k = await taskWithSession('North gate', 'Orchard', orchardLead)
    const ASK = 'Leave the north gate open for the gravel delivery on Monday morning, or meet the driver yourself?'
    await putCard(k.id, needsCard(k.id, 'th-9a7e0011', 'ak-gate0011', ASK))
    const w = await refusedWriter('Gravel paths', ASK, 'th-9a7e0011')
    const pressed = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: 'Not tonight', thread: 'th-9a7e0011', ask_id: await shownId(k.id, 'th-9a7e0011') })
    expect(pressed.status, pressed.text).toBeLessThan(300)
    await changeCard(k.id, 'th-9a7e0011', { state: 'needs', ask: 'Pay the supplier the second half of the gravel bill now, or once the paths are laid?', askId: 'ak-bill0012', needsAt: new Date(Date.now() + 5).toISOString(), options: needsCard(k.id, 'x', 'y', 'z').options })
    const told = await pass()
    expect(told).toEqual([w.id])
    expect(sent[0]!.text).not.toContain('no answer of his to it is recorded there')
  })
  it('C the card is moved to another task: the decision still waits on him there', async () => {
    const k = await taskWithSession('Well cover', 'Orchard', orchardLead)
    const to = await taskWithSession('Well repairs', 'Orchard', orchardLead)
    const ASK = 'Lift the iron cover off the old well together with the mason this Saturday, or let the mason bring a helper?'
    await putCard(k.id, needsCard(k.id, 'th-3e110001', 'ak-well0001', ASK))
    await refusedWriter('Water sampling', ASK, 'th-3e110001')
    await moveThreadTo({ from: await getTask(k.id), threadId: 'th-3e110001', to: to.id, by: 'agent' as never, why: 'its work moved' })
    const told = await pass()
    expect(told).toEqual([])
  })
  it('D the same task asks the same question on a new card (the old one closed): still asked', async () => {
    const k = await taskWithSession('Apple press', 'Orchard', orchardLead)
    const ASK = 'Sign for the apple press rental at the village hall counter on Thursday, or send your neighbour with a letter?'
    await putCard(k.id, needsCard(k.id, 'th-a9910001', 'ak-pres0001', ASK))
    await refusedWriter('Cider bottles', ASK, 'th-a9910001')
    await changeCard(k.id, 'th-a9910001', { state: 'answered', options: undefined, closed: { at: new Date().toISOString(), by: 'agent' } } as never)
    await putCard(k.id, needsCard(k.id, 'th-a9910002', 'ak-pres0001', ASK))
    const told = await pass()
    expect(told).toEqual([])
  })
  it('E a status ask then put on a card of the same task: still asked', async () => {
    const k = await taskWithSession('Pond liner', 'Orchard', orchardLead)
    const ASK = 'Choose the pond liner at the hardware store yourself this week, or have the thick black one delivered?'
    expect((await report(k.id, k.sid, ASK)).status).toBe(200)
    expect((await statusOfNow(k.id))?.state).toBe('needs')
    await follow('Pond plants', k.id)
    await putCard(k.id, needsCard(k.id, 'th-b0a10001', 'ak-pond0001', ASK))
    await updateTaskRaw(k.id, { status_report: { ...(await getTask(k.id)).status_report, state: 'working', ask: undefined } } as never, { source: 'test' })
    await statusOfNow(k.id)
    const told = await pass()
    expect(told).toEqual([])
  })
  it('F a writer that said its decision differs (same_ask_reason) is not told to act on his choice there', async () => {
    const k = await taskWithSession('Tool shed', 'Orchard', orchardLead)
    const ASK = 'Give the spare key of the tool shed to the new gardener on Friday, or keep it at the house?'
    await putCard(k.id, needsCard(k.id, 'th-5bed0001', 'ak-shed0001', ASK))
    const w = await refusedWriter('Lawn mower', ASK, 'th-5bed0001')
    const tid = (await readThreads(w.id)).threads[0]!.id
    const again = await call('PATCH', `/api/v1/tasks/${w.id}/threads/${tid}`, { state: 'needs', ask: ASK, reply: REPLY, options: OPTIONS, ...KIND, same_ask_reason: 'This is the key of the allotment shed, a different door from the orchard one' }, w.sid)
    expect(again.status).toBeLessThan(300)
    await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: 'Not tonight', thread: 'th-5bed0001', ask_id: await shownId(k.id, 'th-5bed0001') })
    const told = await pass()
    expect(told).toEqual([])
  })
  it('G he asks a question on the card in his own words: the decision is still his', async () => {
    const k = await taskWithSession('Hen house', 'Orchard', orchardLead)
    const ASK = 'Close the hen house door by hand every evening this week, or buy the automatic door now?'
    await putCard(k.id, needsCard(k.id, 'th-4e440001', 'ak-hens0001', ASK))
    await refusedWriter('Fox fence', ASK, 'th-4e440001')
    const q = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: 'How much does the automatic door cost?', thread: 'th-4e440001' })
    const told = await pass()
    expect(told).toEqual([])
  })
  it('H one failed read of the Threads file is no end', async () => {
    const k = await taskWithSession('Rose arch', 'Orchard', orchardLead)
    const ASK = 'Pick the rose arch from the two drawings yourself, or let the smith build the taller one next month?'
    await putCard(k.id, needsCard(k.id, 'th-705e0001', 'ak-rose0001', ASK))
    await refusedWriter('Climbing roses', ASK, 'th-705e0001')
    const store = await import('../../src/core/org/threads-store.js')
    let spy: { mockRestore(): void } | null = null
    try { const real = store.readThreads; spy = vi.spyOn(store, 'readThreads').mockImplementation((id: string) => (id === k.id ? Promise.reject(new Error('EMFILE')) : real(id))) } catch { return }
    const told = await pass(); spy?.mockRestore()
    expect(told).toEqual([])
  })
})

describe('endedHow, pure', () => {
  const at = new Date(Date.now() - 60_000).toISOString()
  const asking = (ask: string, ask_id?: string) => ({ task: { id: 'n1', phase: 'IN_PROGRESS', status_report: { state: 'needs', ask, at, ...(ask_id ? { ask_id } : {}) } } as never })
  it('I the same decision id in other words is the same place asking (placeKey says so)', () => {
    const m = { ask: '', with: 'n1:status:ak-1', at, node: 'n1', decision: 'ak-1', said: 'Restart the greenhouse computer tonight?' }
    expect(endedHow(m, asking('OK to reboot that machine now, while nobody is watering?', 'ak-1'), [])).toBeNull()
    // Another id in other words is no end yet: it may be the same decision said anew (2026-12-24), and the pass reads that first.
    expect(endedHow(m, asking('Order a second heater for the greenhouse?', 'ak-2'), [])).toEqual({ how: 'reasked', now: 'Order a second heater for the greenhouse?', id: 'ak-2' })
    expect(endedHow({ ...m, apart: 'other' }, asking('Order a second heater for the greenhouse?', 'ak-2'), [])).toMatchObject({ how: 'changed' })
  })
  it('J Chinese, the same decision reworded under one id', () => {
    const m = { ask: '', with: 'n1:status:ak-1', at, node: 'n1', decision: 'ak-1', said: '\u4eca\u665a\u8981\u4e0d\u8981\u91cd\u542f\u6e29\u5ba4\u7684\u7535\u8111\uff1f' }
    expect(endedHow(m, asking('\u6e29\u5ba4\u90a3\u53f0\u673a\u5668\u73b0\u5728\u53ef\u4ee5\u91cd\u65b0\u5f00\u673a\u5417\uff1f', 'ak-1'), [])).toBeNull()
  })
  it('K an unchanged question longer than the words a mark keeps, with a number in its tail: known by the key of the whole question', () => {
    const long = `Choose how the orchard water pipe is laid this spring: under the gravel path beside the barn, or around the pear trees along the stone wall, which takes longer yet spares the roots; the digger is booked, the neighbour agreed to lend a trailer, and the pipe itself is already stored in the shed next to the ladder, behind the wheelbarrow and the two rolls of fence wire that came last week. Either way the work starts at 7 on day 14?`
    expect(long.length).toBeGreaterThan(400)
    expect(endedHow({ ask: '', with: 'n1:status', at, node: 'n1', said: long.slice(0, 400), key: askKey(long) }, asking(long), [])).toBeNull()
  })
  it('his answer on a card is told as its button only when it was one (2026-12-24: a label\'s "I" read as his)', () => {
    const I_DO = 'Restart it tonight, I do it'
    const card = (text: string) => ({ task: { id: 'n1', phase: 'IN_PROGRESS' }, threads: [{
      id: 'th-0a0a0a0a', title: 'Restart', state: 'answered', messages: [{
        id: 'tm-0a0000000001', at: new Date().toISOString(), text, via: 'follow-up', answers: { ask_id: 'ak-1' },
        took: { ask: 'Restart the greenhouse computer tonight?', options: [{ id: 'o1', label: I_DO }, { id: 'o2', label: 'Leave it' }] },
      }],
    }] } as never)
    const m = { ask: '', with: 'n1:th-0a0a0a0a:ak-1', at, node: 'n1', threadId: 'th-0a0a0a0a', decision: 'ak-1', said: 'Restart the greenhouse computer tonight?' }
    const told = (text: string) => endedBody(m, endedHow(m, card(text), [])!, 'Greenhouse heating', true)
    expect(told(I_DO)).toContain(` UTC: he pressed its button "${I_DO}".`)
    for (const typed of ['I do it', `${I_DO}\nBefore noon`]) {
      expect(told(typed)).toContain(` UTC: "${typed.replace('\n', ' ')}".`)
      expect(told(typed)).not.toContain('pressed')
    }
    expect(endedBody(m, endedHow(m, card(I_DO), [])!, 'Greenhouse heating', false)).not.toContain('Restart it tonight')
  })
  it('another decision at the place, once it was read as one, is told with its words when they may be told, and without them when not', () => {
    const m = { ask: '', with: 'n1:status:ak-1', at, node: 'n1', decision: 'ak-1', said: 'Restart the greenhouse computer tonight?', apart: 'other' as const }
    const ended = endedHow(m, asking('Order a second heater for the greenhouse?', 'ak-2'), [])!
    expect(ended).toEqual({ how: 'changed', now: 'Order a second heater for the greenhouse?' })
    const told = endedBody(m, ended as never, 'Greenhouse heating', true)
    expect(told).toContain('asks him another decision now: "Order a second heater for the greenhouse?"')
    expect(told).toContain('say plainly that it is off')
    expect(endedBody(m, ended as never, 'Greenhouse heating', false)).not.toContain('second heater')
    // Nobody could read it: told as that, never as another decision or as off.
    const unread = endedBody({ ...m, apart: 'unread' }, ended as never, 'Greenhouse heating', true)
    expect(unread).toContain('could not be read whether that is still the decision you left to it: "Order a second heater for the greenhouse?"')
    expect(unread).toContain('task_get n1')
    expect(unread).not.toContain('another decision')
    expect(unread).not.toContain('it is off')
    expect(endedBody({ ...m, apart: 'unread' }, ended as never, 'Greenhouse heating', false)).not.toContain('second heater')
    // The same decision asked at another place by now: not over, nothing to tell, and the mark is left as it is.
    const there = { node: 'n2', threadId: 'th-0b0b0b0b', title: 't', ask: 'Restart the greenhouse computer tonight?', decision: 'open', certain: false, chose: '', open: true as const, at, tasks: ['n2'] }
    expect(endedHow(m, asking('Order a second heater for the greenhouse?', 'ak-2'), [there])).toBeNull()
    // The words of the place are told only when they may be: the first line too.
    expect(endedBody(m, { how: 'gone' }, 'Greenhouse heating', false)).not.toContain('Restart the greenhouse')
  })

  it('a card: nothing is known of a file that could not be read, nor of a list that came back empty; a card gone from a list that holds others is over', () => {
    const m = { ask: '', with: 'n1:th-0a0a0a0a', at, node: 'n1', threadId: 'th-0a0a0a0a', said: 'Restart the greenhouse computer tonight?' }
    expect(endedHow(m, { task: { id: 'n1' } as never }, [])).toBeNull()
    expect(endedHow(m, { task: { id: 'n1' } as never, threads: [] }, [])).toBeNull()
    expect(endedHow(m, { task: { id: 'n1' } as never, threads: [{ id: 'th-0c0c0c0c', messages: [] } as never] }, [])).toEqual({ how: 'gone' })
    expect(endedHow(m, { threads: [] }, [])).toEqual({ how: 'gone' })
  })
})

const closeCard = (node: string, id: string) => changeCard(node, id, { state: 'answered', options: undefined, closed: { at: new Date().toISOString(), by: 'agent' } } as never)
const marksOf = async (id: string) => (await getTask(id)).standing_asks ?? []

describe('what the review of 2026-12-23 found: the mark outlives the first note, copies no other place, and reads his typed words', () => {
  it('a task told by the standing pass keeps following: the clock that told it does not close its mark, and it is told when the place ends', async () => {
    const k = await taskWithSession('Roof tiles', 'Orchard', orchardLead)
    const w = await taskWithSession('Gutter work', 'Allotment', allotmentLead)
    const ASK = 'Climb onto the barn roof with the roofer on Tuesday, or let the roofer choose the broken tiles alone?'
    await putCard(k.id, needsCard(k.id, 'th-c0010001', 'ak-roof0001', ASK))
    await putCard(w.id, { ...needsCard(w.id, 'th-c0010002', 'ak-roof0002', ASK), needsAt: ago(10) } as OrgThread)
    // One tick of the clock: the pass, then the ended pass (needs-recheck.ts).
    sent.length = 0
    expect(await runStandingAsks()).toEqual([w.id])
    expect(await runStandingEnded()).toEqual([])
    expect((await marksOf(w.id)).map((m) => m.ended)).toEqual([undefined])
    // It gives way, then the place it was pointed at is closed.
    await closeCard(w.id, 'th-c0010002')
    await closeCard(k.id, 'th-c0010001')
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain('th-c0010001')
  })

  it('the same decision asked by a private task meanwhile: nothing of it reaches the mark or the note', async () => {
    const k = await taskWithSession('Plum trees', 'Orchard', orchardLead)
    const p = await taskWithSession('Family matter', 'Orchard', orchardLead)
    await updateTaskRaw(p.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(60) } } as never, { source: 'test' })
    const ASK = 'Cut the old plum trees behind the house this winter, or keep them for one more summer?'
    await putCard(k.id, needsCard(k.id, 'th-c0020001', 'ak-plum0001', ASK))
    const w = await refusedWriter('Firewood', ASK, 'th-c0020001')
    const before = await marksOf(w.id)
    await putCard(p.id, needsCard(p.id, 'th-c0020002', 'ak-plum0002', `${ASK.slice(0, -1)} because the old ladder broke?`))
    await closeCard(k.id, 'th-c0020001')
    await pass()
    // The mark is never pointed at another place: it reads as it was written.
    expect(await marksOf(w.id)).toEqual(before)
    await closeCard(p.id, 'th-c0020002')
    await pass()
    const all = JSON.stringify(await marksOf(w.id)) + sent.map((x) => x.text).join()
    expect(all).not.toContain('ladder')
    expect(all).not.toContain('Family matter')
    expect(all).not.toContain(p.id)
  })

  it('a card closed with no word of his: the call its end note names says why, run as written by the task that was told', async () => {
    const k = await taskWithSession('Rain barrel', 'Orchard', orchardLead)
    const ASK = 'Move the rain barrel to the north corner this month, or leave it beside the kitchen door?'
    await putCard(k.id, needsCard(k.id, 'th-c0060001', 'ak-barr0001', ASK))
    const w = await refusedWriter('Barrel stand', ASK, 'th-c0060001')
    await changeCard(k.id, 'th-c0060001', { state: 'answered', options: undefined, closed: { how: 'dropped', at: new Date().toISOString(), by: 'agent' } } as never)
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain(`It no longer waits on him there: that card was closed, and no answer of his is recorded there (thread_get {"id":"th-c0060001","task":"${k.id}"} says why).`)
    expect(await runRead(sent[0]!.text, w.sid)).toMatchObject({ ok: true, id: 'th-c0060001' })
  })

  it('the first note, on a card read as the same by meaning: its call too runs as written', async () => {
    const k = await taskWithSession('Bean poles', 'Orchard', orchardLead)
    const w = await taskWithSession('Pea netting', 'Allotment', allotmentLead)
    await putCard(k.id, needsCard(k.id, 'th-c0070001', 'ak-pole0001', 'Buy new bean poles at the market, or cut them from the hazel hedge?'))
    await putCard(w.id, needsCard(w.id, 'th-c0070002', 'ak-pole0002', 'May the hazel hedge give this year\'s supports?'))
    const { open } = (await openAsksNow())!
    const of = (id: string) => open.find((a) => a.threadId === id)!
    const note = standingBody(of('th-c0070002'), of('th-c0070001'), 'meaning', 'Bean poles')
    expect(note).toContain(`Read that card first (thread_get {"id":"th-c0070001","task":"${k.id}"}). `)
    expect(await runRead(note, w.sid)).toMatchObject({ ok: true, id: 'th-c0070001' })
    for (const [task, id] of [[w.id, 'th-c0070002'], [k.id, 'th-c0070001']] as const) await closeCard(task, id)
  })

  it('the card is gone from the list: no call is named, for none would find it', async () => {
    const k = await taskWithSession('Compost heap', 'Orchard', orchardLead)
    const ASK = 'Turn the compost heap now with the big fork, or wait until the worms have done their part?'
    await putCard(k.id, needsCard(k.id, 'th-c0080001', 'ak-comp0001', ASK))
    await putCard(k.id, { ...needsCard(k.id, 'th-c0080002', 'ak-comp0002', 'Which day suits the seed swap?'), state: 'answered' } as OrgThread)
    const w = await refusedWriter('Worm box', ASK, 'th-c0080001')
    await writeThreadsFor(k.id, (cur) => ({ file: { ...cur, threads: cur.threads.filter((t) => t.id !== 'th-c0080001') }, out: null }))
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain('It no longer waits on him there: that card is no longer there, and no answer of his is recorded there.\n')
    expect(sent[0]!.text).not.toMatch(READS)
  })

  for (const wrote of [false, true]) {
    it(`the card lists a private task by the time it ends${wrote ? ', and he wrote there' : ''}: the note names it by ids, with none of its words and the call that reads it`, async () => {
      const [card, askId] = wrote ? ['th-c0090001', 'ak-herb0001'] : ['th-c0090002', 'ak-herb0002']
      const k = await taskWithSession(wrote ? 'Herb spiral' : 'Herb box', 'Orchard', orchardLead)
      const p = await taskWithSession('Family matter', 'Orchard', orchardLead)
      await updateTaskRaw(p.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(60) } } as never, { source: 'test' })
      const ASK = wrote ? 'Lay the herb spiral with the old bricks, or order round stones from the quarry?' : 'Hang the herb box under the south window, or set it on the terrace wall for spring?'
      await putCard(k.id, needsCard(k.id, card!, askId!, ASK))
      const w = await refusedWriter(wrote ? 'Thyme cuttings' : 'Basil pots', ASK, card!)
      if (wrote) {
        const typed = await call('POST', `/api/v1/tasks/${k.id}/threads`, { text: 'The bricks are for the birthday.', thread: card })
        expect(typed.status, typed.text).toBeLessThan(300)
      }
      await changeCard(k.id, card!, { state: 'answered', options: undefined, title: 'Birthday surprise', reply: 'Settled.', tasks: [p.id] })
      expect(await pass()).toEqual([w.id])
      const note = sent[0]!.text
      expect(note).not.toMatch(/irthday|Herb|bricks|terrace/)
      expect(note).toContain(`on the card ${card} of the task ${k.id}, and to leave that decision to it.`)
      expect(note).toMatch(wrote ? /he wrote on that card at \d\d-\d\d \d\d:\d\d UTC, after you were told\. Read what he wrote first \(thread_get \{[^}]*\}\)\.\n/
        : /It no longer waits on him there: that card asks him nothing any more: its task settled it or put it aside, and no answer of his is recorded there \(thread_get \{[^}]*\} says why\)\.\n/)
      const read = await runRead(note, w.sid)
      expect(read).toMatchObject({ ok: true, id: card })
      expect(read.text).toContain(wrote ? 'The bricks are for the birthday.' : 'Settled.')
    })
  }

  it('a follower of the same project reads the end of a private task\'s card, which lists a private task, in the very words of a card with no mark at all', async () => {
    const told: string[] = []
    for (const [i, marked] of [true, false].entries()) {
      const card = `th-c00a000${i}`
      const [k, p] = [await taskWithSession('Berry nets', 'Orchard', orchardLead), await taskWithSession('Family matter', 'Orchard', orchardLead)]
      await putCard(k.id, needsCard(k.id, card, `ak-nets000${i}`, 'Hang the berry nets on new posts, or tie them to the old fence?'))
      const w = await follow('Raspberry canes', k.id, card, true)
      if (marked) for (const t of [k, p]) await updateTaskRaw(t.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(60) } } as never, { source: 'test' })
      await changeCard(k.id, card, { closed: { how: 'dropped', at: new Date().toISOString(), by: 'agent' }, state: 'answered', options: undefined, title: 'Birthday surprise', tasks: [p.id] } as never)
      expect(await pass()).toEqual([w.id])
      const note = sent[0]!.text
      expect(note).toContain(`you were told the user is asked "Hang the berry nets on new posts, or tie them to the old fence?" on the card ${card} of Berry nets (${k.id}), and to leave that decision to it.`)
      expect(await runRead(note, w.sid)).toMatchObject({ ok: true, id: card })
      told.push(note.replaceAll(k.id, 'KEEPER').replaceAll(card, 'CARD').replace(/\d\d-\d\d \d\d:\d\d/g, 'WHEN'))
    }
    expect(told[0]).toBe(told[1])
  })

  it('every end of a place whose words may not be told: the call that reads it, and none of its words', () => {
    const at = '2026-12-22T10:00:00.000Z'
    for (const where of [{ threadId: 'th-0a0a0a0a' }, {}]) {
      const m = { ask: '', with: 'n1', at, node: 'n1', said: 'Restart the greenhouse computer tonight?', ...where }
      const read = 'threadId' in where ? 'thread_get {"id":"th-0a0a0a0a","task":"n1"}' : 'task_get n1'
      const answers = 'task_get {"id":"n1","fields":["ask_answered","asks_answered"]}'
      const reads = 'threadId' in where ? read : answers
      const quiet = (over: object, ended: object) => endedBody({ ...m, ...over }, ended as never, 'Greenhouse heating', false)
      const answered = quiet({}, { how: 'answered', chose: 'Tonight', at })
      expect(answered).toContain(`\nHe answered it there at 12-22 10:00 UTC (${reads} reads it).\nAct on that choice, `)
      // The answer is on the task's own record: the card holds none of it.
      const onTask = quiet({}, { how: 'answered', chose: 'Tonight', at, record: true })
      expect(onTask).toContain(`\nHe answered it ${'threadId' in where ? 'on that task itself' : 'there'} at 12-22 10:00 UTC (${answers} reads it).\nAct on that choice, `)
      const byLead = quiet({}, { how: 'answered', chose: 'Tonight', at, by: 'Orchard lead' })
      expect(byLead).toContain(`\nAnother task answered it there in his place at 12-22 10:00 UTC (${reads} reads it).\n`)
      const chat = quiet({}, { how: 'spoke', at, chat: true })
      expect(chat).toContain("he wrote in that task's chat at 12-22 10:00 UTC, after you were told. Read what he wrote first (task_history n1).\n")
      const unread = quiet({ apart: 'unread' }, { how: 'changed', now: 'Order a second heater?' })
      expect(unread).toContain(`\nRead it there (${read}). If it still asks your decision, take your own ask off him and ask that task for his answer (task_send); else ask yours yourself. You are told this once.`)
      const gone = quiet({}, { how: 'gone' })
      expect(gone).toContain(`no answer of his is recorded there (${read} says why${'threadId' in where ? '' : "; he may have answered in that task's chat"}).\n`)
      expect(endedBody(m, { how: 'gone' }, 'Greenhouse heating', false, { how: 'gone' })).not.toMatch(READS)
      for (const note of [answered, onTask, byLead, chat, unread, gone, quiet({}, { how: 'changed', now: 'Order a second heater?' })]) expect(note).not.toMatch(/Tonight|heater|Greenhouse|Orchard lead/)
      // Its task is gone from the store: no call finds anything of it, and nothing is told as there to act on.
      for (const ended of [{ how: 'gone' }, { how: 'answered', chose: 'Tonight', at }, { how: 'spoke', at }]) {
        const deleted = endedBody(m, ended as never, undefined, false)
        expect(deleted).not.toMatch(READS)
        expect(deleted).not.toMatch(/Tonight|Act on|act on|Read /)
        expect(deleted).toContain(`It no longer waits on him there: that task is gone, and ${ended.how === 'gone' ? 'no answer of his is recorded there' : 'what he wrote there cannot be read'}.\n`)
        expect(deleted).toContain('If your work still needs that decision, ask it yourself')
      }
    }
  })

  it('the task whose own question it was is deleted: told so, with no call, for none would find it', async () => {
    const k = await taskWithSession('Water butt', 'Orchard', orchardLead)
    expect((await report(k.id, k.sid, 'Carry the water butt to the far bed yourself, or let the trailer bring it on Monday?')).status).toBe(200)
    expect((await statusOfNow(k.id))?.state).toBe('needs')
    const w = await follow('Far bed', k.id)
    // Its session is over: a task with a live one is not deleted.
    await updateSessionRecord(k.sid, { process_status: 'stopped' } as never)
    await deleteTask(k.id)
    expect(await pass()).toEqual([w.id])
    const note = sent[0]!.text
    expect(note).toContain('It no longer waits on him there: that task is gone, and no answer of his is recorded there.\n')
    expect(note).not.toMatch(READS)
    expect((await marksOf(w.id)).every((m) => !!m.ended && !m.how)).toBe(true)
  })

  it.each(['card', 'status'] as const)('asked on its %s, and answered in its status, by a task he let answer; then another question of it is answered: the call reads the first answer', async (where) => {
    const lone = where === 'status'
    const k = await taskWithSession(lone ? 'Moss lawn' : 'Pebble path', 'Orchard', orchardLead)
    const ASK = lone ? 'Rake the moss out of the lawn by hand on Saturday, or rent the scarifier from the hall?' : 'Lay the pebble path straight to the pond, or bend it around the quince tree?'
    const th = 'th-e0050001'
    let w: { id: string; sid: string }
    if (lone) {
      expect((await report(k.id, k.sid, ASK)).status).toBe(200)
      expect((await statusOfNow(k.id))?.state).toBe('needs')
      w = await follow('Lawn edge', k.id)
    } else {
      await putCard(k.id, needsCard(k.id, th, 'ak-path0001', ASK))
      w = await refusedWriter('Quince jam', ASK, th)
      await closeCard(k.id, th)
      expect((await report(k.id, k.sid, ASK, { same_ask_reason: 'asked in the status from now on' })).status).toBe(200)
      expect((await statusOfNow(k.id))?.state).toBe('needs')
    }
    await updateTaskRaw(k.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } } as never, { source: 'test' })
    const first = { key: askKey(ASK), ask: ASK, text: 'Leave it as it lies', by: orchardLead, byTitle: 'Orchard lead', at: new Date().toISOString() }
    const later = { key: askKey('Which seed?'), ask: 'Which seed?', text: 'Clover', by: 'human', byTitle: 'The user', at: new Date(Date.now() + 5).toISOString() }
    await updateTaskRaw(k.id, { ask_answered: later, asks_answered: [first, later], status_report: { ...(await getTask(k.id)).status_report, state: 'working', ask: undefined } } as never, { source: 'test' })
    await statusOfNow(k.id)
    expect(await pass()).toEqual([w.id])
    const note = sent.find((m) => m.sid === w.sid)!.text
    expect(note).toContain(`Another task answered it ${lone ? 'there' : 'on that task itself'} in his place at `)
    expect(note).not.toMatch(/Leave it as it lies|Clover|Orchard lead|moss|pebble/)
    expect(note).not.toContain('thread_get')
    const named = /task_get (\{.*?\})/.exec(note)
    expect(named, note).not.toBeNull()
    // As the told task reads it: an agent's answer, with what Walnut leaves out of one left out.
    const got = await executeOp('task_get', JSON.parse(named![1]!), { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: w.sid, forAgent: 'mcp' })
    expect(got.ok).toBe(true)
    expect(JSON.stringify(got)).toContain('Leave it as it lies')
    expect(note).toContain(`at ${first.at.slice(5, 16).replace('T', ' ')} UTC`)
    expect(JSON.stringify(got)).toContain(first.at)
  })

  it('a Threads file that cannot be read (the store answers an empty list) is no end', async () => {
    if (process.getuid?.() === 0) return
    const k = await taskWithSession('Ivy wall', 'Orchard', orchardLead)
    const ASK = 'Take the ivy off the south wall before the painter comes, or paint only the north wall this year?'
    await putCard(k.id, needsCard(k.id, 'th-c0040001', 'ak-ivyw0001', ASK))
    const w = await refusedWriter('Wall paint', ASK, 'th-c0040001')
    const f = threadsJsonFile(k.id)
    const later = new Date(Date.now() + 2000)
    await fs.utimes(f, later, later)
    await fs.chmod(f, 0o000)
    let told: string[] = []
    try { told = await pass() } finally { await fs.chmod(f, 0o600) }
    expect(told).toEqual([])
    expect((await marksOf(w.id))[0]?.ended).toBeUndefined()
  })

  it('he answers in his own typed words on the card, and its task settles it: the follower is told to read them, never that no answer is there', async () => {
    const k = await taskWithSession('Cold frame', 'Orchard', orchardLead)
    const ASK = 'Build the cold frame from the old windows yourself, or buy the finished one from the catalogue?'
    await putCard(k.id, needsCard(k.id, 'th-c0050001', 'ak-cold0001', ASK))
    const w = await refusedWriter('Lettuce', ASK, 'th-c0050001')
    const typed = await call('POST', `/api/v1/tasks/${k.id}/threads`, { text: 'Buy the finished one, I have no time for the windows.', thread: 'th-c0050001' })
    expect(typed.status, typed.text).toBeLessThan(300)
    await changeCard(k.id, 'th-c0050001', { state: 'answered', options: undefined, reply: 'Ordered the finished cold frame; it comes on Friday.' })
    expect(await pass()).toEqual([w.id])
    const note = sent[0]!.text
    expect(note).toContain('he wrote on that card')
    expect(note).toContain(`Read what he wrote first (thread_get {"id":"th-c0050001","task":"${k.id}"}).`)
    // The follower's own session runs that call as written, and reads his words there.
    const read = await runRead(note, w.sid)
    expect(read).toMatchObject({ ok: true, id: 'th-c0050001' })
    expect(read.text).toContain('Buy the finished one')
    expect(note).not.toContain('no answer of his')
    expect(note).not.toContain('ask it yourself')
    expect(await pass()).toEqual([])
  })
  /** `w` asks `ask` on its first card through the real door. */
  const asksItself = async (w: { id: string; sid: string }, ask: string) => {
    const tid = (await readThreads(w.id)).threads[0]!.id
    return call('PATCH', `/api/v1/tasks/${w.id}/threads/${tid}`, { state: 'needs', ask, reply: REPLY, options: OPTIONS, ...KIND }, w.sid)
  }

  it('the question went from the card to that task\'s status and he answered it there: told his choice, and asking it again is refused once', async () => {
    const k = await taskWithSession('Stone steps', 'Orchard', orchardLead)
    const ASK = 'Order the grey stone for the garden steps this week, or wait for the sale in February?'
    await putCard(k.id, needsCard(k.id, 'th-e0020001', 'ak-step0001', ASK))
    const w = await refusedWriter('Garden bench', ASK, 'th-e0020001')
    await closeCard(k.id, 'th-e0020001')
    const r = await report(k.id, k.sid, ASK, { same_ask_reason: 'asked in the status from now on' })
    expect(r.status, r.text).toBe(200)
    expect((await statusOfNow(k.id))?.state).toBe('needs')
    expect(await pass()).toEqual([])
    const a = { key: askKey(ASK), ask: ASK, text: 'Wait for the sale', by: 'human', byTitle: 'The user', at: new Date().toISOString() }
    await updateTaskRaw(k.id, { ask_answered: a, asks_answered: [a], status_report: { ...(await getTask(k.id)).status_report, state: 'working', ask: undefined } } as never, { source: 'test' })
    await statusOfNow(k.id)
    expect(await pass()).toEqual([w.id])
    // The note is the one sent to the follower: a choice pressed in an earlier test may still be on its way to another session.
    const note = sent.find((m) => m.sid === w.sid)!.text
    expect(note).toContain('Wait for the sale')
    expect(note).not.toContain('ask it yourself')
    const again = await asksItself(w, ASK)
    expect(again.status, again.text).toBe(409)
    expect(again.text).toContain('Wait for the sale')
    // Refused once: the same write again goes through.
    expect((await asksItself(w, ASK)).status).toBe(200)
  })

  it('he answers a status question in that task\'s chat and its report moves on: told to read the chat, never to ask him, and asking again is refused once', async () => {
    const k = await taskWithSession('Hive inspection', 'Orchard', orchardLead)
    const ASK = 'Walk the beehive inspector through the orchard yourself on Sunday, or leave the keys with the neighbour?'
    expect((await report(k.id, k.sid, ASK)).status).toBe(200)
    expect((await statusOfNow(k.id))?.state).toBe('needs')
    const w = await taskWithSession('Honey jars', 'Allotment', allotmentLead)
    const o = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'Honey jars', text: 'The jars wait for the inspection.', reply: 'Looking.', from: 'task', state: 'answered' }, w.sid)
    expect(o.status, o.text).toBe(201)
    expect((await asksItself(w, ASK)).status).toBe(409)
    await new Promise((r) => setTimeout(r, 20))
    const typed = new Date().toISOString()
    await updateSessionRecord(k.sid, { humanInputAt: typed, chatInputAt: typed } as never)
    expect((await call('PUT', `/api/v1/tasks/${k.id}/report`, { state: 'working', now: 'Leaving the keys with the neighbour as he said' }, k.sid)).status).toBe(200)
    await statusOfNow(k.id)
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain("in that task's chat")
    expect(sent[0]!.text).toContain(`task_history ${k.id}`)
    expect(sent[0]!.text).not.toContain('ask it yourself')
    expect(sent[0]!.text).not.toContain('no answer of his')
    const again = await asksItself(w, ASK)
    expect(again.status, again.text).toBe(409)
    expect(again.text).toContain(`task_history ${k.id}`)
    expect((await asksItself(w, ASK)).status).toBe(200)
  })

  it('he typed his answer on the card, and the follower asks it again: refused once, with a call that reads his words from the follower\'s own session', async () => {
    const k = await taskWithSession('Bean poles', 'Orchard', orchardLead)
    const ASK = 'Cut the bean poles from the hazel hedge this winter, or buy bamboo canes in the spring?'
    await putCard(k.id, needsCard(k.id, 'th-e0060001', 'ak-bean0001', ASK))
    const w = await refusedWriter('Bean rows', ASK, 'th-e0060001')
    const typed = await call('POST', `/api/v1/tasks/${k.id}/threads`, { text: 'Cut them from the hedge.', thread: 'th-e0060001' })
    expect(typed.status, typed.text).toBeLessThan(300)
    await changeCard(k.id, 'th-e0060001', { state: 'answered', options: undefined, reply: 'The hedge is cut on Monday.' })
    expect(await pass()).toEqual([w.id])
    const again = await asksItself(w, ASK)
    expect(again.status, again.text).toBe(409)
    const { message } = (JSON.parse(again.text) as { error: { message: string } }).error
    expect(message).toContain(`Read what he wrote first (thread_get {"id":"th-e0060001","task":"${k.id}"})`)
    const read = await runRead(message, w.sid)
    expect(read).toMatchObject({ ok: true, id: 'th-e0060001' })
    expect(read.text).toContain('Cut them from the hedge.')
  })

  it('the followed task became private since: neither its title of now nor its words are told', async () => {
    const k = await taskWithSession('Pear trees', 'Orchard', orchardLead)
    const ASK = 'Prune the pear trees before the frost with the tall ladder, or leave them until March?'
    await putCard(k.id, needsCard(k.id, 'th-e0040001', 'ak-pear0001', ASK))
    const w = await refusedWriter('Ladder loan', ASK, 'th-e0040001')
    await updateTaskRaw(k.id, { title: 'Winter seed order', sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } } as never, { source: 'test' })
    await closeCard(k.id, 'th-e0040001')
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).not.toContain('Winter seed')
    expect(sent[0]!.text).not.toContain('Prune the pear')
    expect(sent[0]!.text).toContain(k.id)
  })

  it('told by the pass, its own card still open, and he typed his answer at the other place: it is told to read it', async () => {
    const k = await taskWithSession('Barn door', 'Orchard', orchardLead)
    const w = await taskWithSession('Barn paint', 'Allotment', allotmentLead)
    const ASK = 'Hang the new barn door with the carpenter on Wednesday, or let the carpenter hang it alone next week?'
    await putCard(k.id, needsCard(k.id, 'th-e0030001', 'ak-barn0001', ASK))
    await putCard(w.id, { ...needsCard(w.id, 'th-e0030002', 'ak-barn0002', ASK), needsAt: ago(10) } as OrgThread)
    sent.length = 0
    expect(await runStandingAsks()).toEqual([w.id])
    expect(await runStandingEnded()).toEqual([])
    const typed = await call('POST', `/api/v1/tasks/${k.id}/threads`, { text: 'Let the carpenter hang it alone.', thread: 'th-e0030001' })
    expect(typed.status, typed.text).toBeLessThan(300)
    await changeCard(k.id, 'th-e0030001', { state: 'answered', options: undefined, reply: 'The carpenter hangs it next week.' })
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain('he wrote on that card')
  })
})
