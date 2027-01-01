/**
 * A card that got a new id is still the card a task pointed at (src/core/org/card-pointer.ts).
 *
 * What a holder does to a card that asks him, on invented garden data, and what the store keeps of it:
 *  - asked again on the card itself, in other words: the card keeps its `th-` id and gets another
 *    decision id. Nothing links the two decisions;
 *  - merged into another card of the same list that asks him too: the kept card's `was` names the old id;
 *  - closed, and a new card filed with other words: nothing links the two cards.
 *
 *   Allotment lead -> its cards ask him
 *                  -> follower: "the same decision as that card" (same_as th-...)
 *   Orchard keeper -> a card asks him the same; the follower was told to leave it there, and did
 *
 * Linked, a pointer to the old id is one to the new. Not linked, nobody but the follower can tell whether
 * it is still its decision: its own ask is his again at once, its next status question says why, and it
 * is never told that what he said to the other words was its answer.
 *
 * What's real: server, task store, threads store and its merge, the report route, the turn-end answer,
 * the status sync, the passes of the clock. Mocked: constants, the Claude CLI (no session runs), the
 * send into a session (kept, to read the notes).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { readUpTo } from '../helpers/numbered-threads.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-card-refiled-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, mergeThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { updateThread, type OrgThread, type ThreadPatch, type UpdateOpts } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { closeAction } from '../../src/core/org/organize/close.action.js'
import { executeOp } from '../../src/ops/index.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { runStandingEnded } from '../../src/core/sessions/standing-asks.js'
import { followPlaceOf } from '../helpers/standing-mark.js'
import { itsQuestion } from '../helpers/its-question.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { log } from '../../src/logging/index.js'

const PROJECT = 'Allotment'
const WHY = 'Only he can sign for the plots'
const FIRST = 'Renew the water permit for the north plot and the south plot, please.'
/** The same thing asked in other words: too few words in common to be known by them. */
const AGAIN = 'Both beds stand dry until you sign: could you do that at the parish office today?'
const MINE = 'The seedlings cannot be watered before you renew the permit.'
/** Another decision, that has nothing to do with the permit. */
const OTHER = 'Shall the old shed roof be tarred before the frost?'

let base = ''
let n = 0
let cards = 0
let lead = ''
let orchard = ''
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString()
const cardId = () => `th-90180${String(++cards).padStart(3, '0')}`
const pause = () => new Promise((r) => setTimeout(r, 10))

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

interface Worker { id: string; sid: string; title: string }
/** The tasks and the cards of the running test: finished and closed after it, so no ask of one test meets the next. */
const made: string[] = []
async function worker(title: string, team = { project: PROJECT, parent: lead }): Promise<Worker> {
  const id = (await addTask({ title, project: team.project, parent_task_id: team.parent } as never)).task.id
  n += 1
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', threads_on: true, session_id: sid } as never, { source: 'test' })
  made.push(id)
  return { id, sid, title }
}
/** The turn-end status answer of `t`, stored the way a real one is. */
async function turnEnd(t: Worker, ask: string, same?: string): Promise<void> {
  const answer = readStatusReport([
    'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, `FOR_USER_ASK_OWN: irreversible: ${WHY}`, 'FOR_USER_ASK_NEW:',
    ...(same ? [`FOR_USER_ASK_SAME: ${same}`] : []), 'FOR_USER_NOW: the beds are ready',
  ].join('\n'))!
  await pause()
  expect(await applyStatusAnswer(t.id, t.sid, answer, Date.now())).toBe(true)
  await settle()
}
const card = (owner: string, id: string, ask: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId: `ask-${id.slice(3)}`, needsAt: at(-1), createdAt: at(-2), updatedAt: at(-1), by: `task:${owner}`,
  reply: 'The shed is open until five.', replyAt: at(-1), reply_by: `task:${owner}`,
  opener: { text: 'The barrels have run dry.', at: at(-2), from: 'node', by: `task:${owner}` }, messages: [], ...over,
} as OrgThread)
const putCard = (owner: string, c: OrgThread) => writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))
const rowOf = async (owner: string, id: string) => (await readThreads(owner)).threads.find((t) => t.id === id)
async function closeCard(owner: string, id: string): Promise<void> {
  await putCard(owner, { ...(await rowOf(owner, id))!, state: 'answered', closed: { how: 'dropped', at: new Date().toISOString(), by: 'agent', told: true } } as OrgThread)
}
/** What the store's own update does to a card of the lead: a status line's write (`line`), or a thread_update's. */
const update = (id: string, patch: ThreadPatch, min: number, opts: UpdateOpts = {}) =>
  writeThreadsFor(lead, (cur) => ({ file: updateThread(cur, id, patch, `task:${lead}`, at(min), undefined, opts).file, out: null, changed: { kind: 'updated', threadId: id } }))
/** He answers on a card, by the decision it asks. The status sync of `settle` runs a minute ahead, so his words are later still. */
const answers = (owner: string, id: string, text: string, askId: string, min = 2) =>
  replyOnThread({ viewer: owner, node: owner, threadId: id, text, askId, by: 'human', at: at(min) })

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  // A note is sent after the pass, not inside it.
  await new Promise((r) => setTimeout(r, 300))
}
const sentTo = (t: Worker) => sent.filter((m) => m.sid === t.sid).map((m) => m.text)
/** The card the one call of `text` reads, run as it is written by the session of `t`. */
async function runRead(text: string, t: Worker): Promise<OrgThread> {
  const calls = [...text.matchAll(/thread_get (\{.*?\})/g)].map((m) => m[1]!)
  expect(calls, text).toHaveLength(1)
  const got = await executeOp('thread_get', JSON.parse(calls[0]!), { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: t.sid })
  expect(got.ok, JSON.stringify(got)).toBe(true)
  return (got.result as { thread: OrgThread }).thread
}
const pointerOf = async (t: Worker) => (await getTask(t.id)).status_report?.decision_owner
/** One tick of the re-check clock, whole: the ends of followed places, and the notes of cards. The tasks told. */
const tick = async () => { const told = [...await runStandingEnded(), ...await runCardAnswers()]; await settle(); return told }

/** Every task the sync put on his Needs you, in order (its own log line, ids only). */
const cameUp: string[] = []
/** The reason logged each time a `same_as` named no place. */
const unbound: string[] = []
/** It waits on `owner`: nothing of its own on him, no button, and it was not on him for a moment either. */
async function behind(t: Worker, owner: string, since = 0): Promise<void> {
  const s = (await getTask(t.id)).user_status
  expect(s).toMatchObject({ state: 'waiting', sameAsk: { id: owner } })
  expect(s?.ask).toBeUndefined()
  expect((s?.actions ?? []).filter((a) => a.kind === 'ask')).toEqual([])
  expect(cameUp.slice(since)).not.toContain(t.id)
}
async function onHim(t: Worker, ask = MINE): Promise<void> {
  expect((await getTask(t.id)).user_status).toMatchObject({ state: 'needs', ask })
  expect((await getTask(t.id)).user_status?.sameAsk).toBeUndefined()
}

/** A card of the lead that asks him, and a follower that left its decision to that card. */
async function pair(name: string): Promise<{ th: string; follower: Worker; since: number }> {
  const th = cardId()
  await putCard(lead, card(lead, th, FIRST))
  await settle()
  const follower = await worker(`${name} seedlings`)
  await turnEnd(follower, MINE, th)
  expect(await pointerOf(follower)).toMatchObject({ taskId: lead, thread: th })
  const since = cameUp.length
  await behind(follower, lead, since)
  return { th, follower, since }
}
/** A task under the private mark. */
async function privateTask(title = 'Surprise bed'): Promise<Worker> {
  const t = await worker(title)
  await updateTaskRaw(t.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: at(-60) } } as never, { source: 'test' })
  return t
}
/** It is of another project than the lead from here on: a card that lists a private task may not be told it. */
const toAnotherProject = (t: Worker) => updateTaskRaw(t.id, { project: 'Hedges' } as never, { source: 'test' })
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  // The sessions here have no process: a tick of the monitor marks them failed in the middle of a test.
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const info = log.task.info.bind(log.task)
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => {
    if (msg === 'user-status: now needs you') cameUp.push(String(data?.taskId))
    if (msg === 'same_as named no place to leave the decision to') unbound.push(String(data?.reason))
    return info(msg, data)
  }) as never)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
  orchard = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  await updateTaskRaw(orchard, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  expect((await call('PUT', '/api/config', { experimental: { ask_threads: true, threads_reply_tag: true, asks_once_across_org: true } })).status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => { sent.length = 0; unbound.length = 0 })
afterEach(async () => {
  for (const id of made.splice(0)) await updateTaskRaw(id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
  await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [] }, out: null, changed: { kind: 'updated' } }))
  await settle()
})

/** Every way a lead files the card again with nothing in the store to link the two. `now`: the card that asks it then, and its decision id. */
const REFILED: Record<string, (th: string) => Promise<{ th: string; askId: string }>> = {
  'on the card itself, in other words under a new decision id': async (th) => {
    const askId = `ask-${th.slice(3)}9`
    await putCard(lead, card(lead, th, AGAIN, { askId, needsAt: at(0) }))
    return { th, askId }
  },
  'as a new card, the old one closed first': async (th) => {
    const next = cardId()
    await closeCard(lead, th)
    await pause()
    await putCard(lead, card(lead, next, AGAIN, { needsAt: at(0), createdAt: at(0) }))
    return { th: next, askId: `ask-${next.slice(3)}` }
  },
  'as a new card, the old one closed after it in the same turn': async (th) => {
    const next = cardId()
    await putCard(lead, card(lead, next, AGAIN, { needsAt: at(0), createdAt: at(0) }))
    await pause()
    await closeCard(lead, th)
    return { th: next, askId: `ask-${next.slice(3)}` }
  },
}

describe('a lead files its card again, and nothing links the new one to the old', () => {
  for (const [how, refile] of Object.entries(REFILED)) {
    it(`${how}: its own ask is his at once, and it is told why at its next status question; naming that card, his answer there reaches it once`, async () => {
      const { th, follower } = await pair('Refiled')
      const now = await refile(th)
      await settle()
      expect(await rowOf(lead, now.th)).toMatchObject({ state: 'needs', ask: AGAIN, askId: now.askId })
      expect((await rowOf(lead, now.th))!.was ?? []).toEqual([])
      await onHim(follower)
      expect(await tick()).toEqual([])
      expect(sentTo(follower)).toEqual([])
      // The question names the old place and why it holds no more, and lists what the lead asks now.
      const question = await sameAskQuestionFor(follower.id)
      expect(question).toContain('your own ask is before him again')
      expect(question).toContain(now.th)
      expect(question).toContain(AGAIN)
      await turnEnd(follower, MINE, now.th)
      expect(await pointerOf(follower)).toMatchObject({ taskId: lead, thread: now.th, decisionId: now.askId })
      await behind(follower, lead, cameUp.length)
      await answers(lead, now.th, 'Filled this morning', now.askId)
      await settle()
      await tick()
      await tick()
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain(`He replied to your question ${await itsQuestion(follower.id)} on card ${now.th}`)
      expect(sentTo(follower)[0]).toContain('Filled this morning')
    })

    it(`${how}: he answers it there, and the follower is never told that this was its answer`, async () => {
      const { th, follower } = await pair('Unjudged')
      const now = await refile(th)
      await settle()
      await answers(lead, now.th, 'Yes, do it', now.askId)
      await settle()
      await tick()
      await onHim(follower)
      expect(sentTo(follower).join('\n')).not.toMatch(/Yes, do it|your decision was answered|do not ask/)
    })
  }

  it('he asked back on the card and the follower was told, then the card asks in other words: one note that it went on to another question', async () => {
    const { th, follower } = await pair('Asked back')
    await fileThreadMessage(lead, { text: 'What does it cost?', images: [], via: 'follow-up', threadId: th, at: new Date().toISOString(), key: `typed-${th}` })
    await settle()
    await vi.waitFor(() => expect(sentTo(follower)).toHaveLength(1), { timeout: 5000 })
    await vi.waitFor(async () => expect((await getTask(follower.id)).card_follows).toHaveLength(1), { timeout: 5000 })
    await putCard(lead, { ...(await rowOf(lead, th))!, state: 'needs', ask: AGAIN, askId: `ask-${th.slice(3)}9`, needsAt: at(0) } as OrgThread)
    await settle()
    await tick()
    await tick()
    expect(sentTo(follower)).toHaveLength(2)
    expect(sentTo(follower)[1]).toContain('went on to another question')
    await onHim(follower)
  })

  for (const [how, closes] of [['the card stays open', false], ['the card is closed after it', true]] as const) {
    it(`he asked back and the follower was told, then he answers the card\'s other words before it heard of them (${how}): the note says so, and never that he wrote nothing to its decision`, async () => {
      const { th, follower } = await pair('Told, then unjudged')
      await fileThreadMessage(lead, { text: 'What does it cost?', images: [], via: 'follow-up', threadId: th, at: new Date().toISOString(), key: `typed-${th}` })
      await settle()
      await vi.waitFor(() => expect(sentTo(follower)).toHaveLength(1), { timeout: 5000 })
      await vi.waitFor(async () => expect((await getTask(follower.id)).card_follows).toHaveLength(1), { timeout: 5000 })
      const askId = `ask-${th.slice(3)}9`
      // In a turn it is not told yet: he has answered by then.
      await updateSessionRecord(follower.sid, { process_status: 'running' } as never)
      await putCard(lead, { ...(await rowOf(lead, th))!, state: 'needs', ask: AGAIN, askId, needsAt: at(0) } as OrgThread)
      await settle()
      await answers(lead, th, 'Filled this morning', askId)
      if (closes) {
        await settle()
        await closeCard(lead, th)
      }
      await updateSessionRecord(follower.sid, { process_status: 'idle' } as never)
      await settle()
      await tick()
      await tick()
      await onHim(follower)
      expect(sentTo(follower)).toHaveLength(2)
      const note = sentTo(follower)[1]!
      expect(note).not.toContain('He wrote nothing there')
      expect(note).not.toMatch(/Filled this morning|your decision was answered/)
      expect(note).toContain(closes ? 'was closed.\nIt had asked him in other words, he replied there after you were told, and nobody read whether that was to your decision.'
        : 'has asked him in other words since.\nHe replied there after you were told, and nobody read whether that was to your decision.')
      expect(note).toContain(`Read it first (thread_get {"id":"${th}","task":"${lead}"}). If that decides yours`)
      expect((await pointerOf(follower))?.decisionId).not.toBe(askId)
    })
  }

  for (const [what, listsPrivate, hides] of [
    ['lists a task under the private mark, the follower of another project', true, true],
    ['lists a task under the private mark, the follower of the lead\'s own', true, false],
    ['lists another task it may be told of', false, false],
  ] as const) {
    it(`the card asks another matter in the end and ${what}, he answers that and it closes: the note has the call that reads it, and the call works${hides ? ', with no title and no word of it' : ''}`, async () => {
      const { th, follower } = await pair('Told, then another matter')
      await fileThreadMessage(lead, { text: 'What does it cost?', images: [], via: 'follow-up', threadId: th, at: new Date().toISOString(), key: `typed-${th}` })
      await settle()
      await vi.waitFor(() => expect(sentTo(follower)).toHaveLength(1), { timeout: 5000 })
      await vi.waitFor(async () => expect((await getTask(follower.id)).card_follows).toHaveLength(1), { timeout: 5000 })
      const listed = await (listsPrivate ? privateTask() : worker('Surprise bed'))
      if (hides) await toAnotherProject(follower)
      const askId = `ask-${th.slice(3)}9`
      // In a turn it is not told yet: by then the card is closed.
      await updateSessionRecord(follower.sid, { process_status: 'running' } as never)
      await putCard(lead, { ...(await rowOf(lead, th))!, state: 'needs', title: 'Surprise bed plan', ask: AGAIN, askId, needsAt: at(0), tasks: [listed.id] } as OrgThread)
      await answers(lead, th, 'Filled this morning', askId)
      await settle()
      await closeCard(lead, th)
      await updateSessionRecord(follower.sid, { process_status: 'idle' } as never)
      await settle()
      await tick()
      expect(sentTo(follower)).toHaveLength(2)
      const note = sentTo(follower)[1]!
      expect(note).not.toMatch(/Filled this morning|What does it cost/)
      expect(note).not.toContain(AGAIN)
      const read = /thread_get (\{.*?\})/.exec(note)
      if (hides) expect(note).not.toMatch(/Surprise bed|Allotment VP/)
      expect(note).toContain([
        `The card ${th} ${hides ? `of the task ${lead}` : `"Surprise bed plan" of "${PROJECT} VP" (${lead})`}, which you said asks your decision, was closed.`,
        'It had asked him in other words, he replied there after you were told, and nobody read whether that was to your decision.',
        '',
      ].join('\n'))
      expect(note).toContain(`Read it first (thread_get {"id":"${th}","task":"${lead}"}). If that decides yours`)
      const got = await executeOp('thread_get', JSON.parse(read![1]!), { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: follower.sid })
      expect(got).toMatchObject({ ok: true, result: { thread: { id: th } } })
      expect(JSON.stringify(got)).toContain('Filled this morning')
    })
  }

  it('the card ended and only other matters are open: its own ask is his at once', async () => {
    await putCard(lead, card(lead, cardId(), 'Who feeds the hens on Sunday?', { needsAt: at(-90), createdAt: at(-90) }))
    const { th, follower } = await pair('Ended')
    await closeCard(lead, th)
    await settle()
    await onHim(follower)
    expect(await sameAskQuestionFor(follower.id)).toContain(`card ${th}`)
  })

  it('a card of the lead filed long after the pointed one ended is another matter: the ask that is his by then stays', async () => {
    const { th, follower } = await pair('Later')
    await closeCard(lead, th)
    await putCard(lead, { ...(await rowOf(lead, th))!, closed: { how: 'dropped', at: at(-180), by: 'agent', told: true } } as OrgThread)
    await settle()
    await onHim(follower)
    await putCard(lead, card(lead, cardId(), OTHER, { needsAt: at(0), createdAt: at(0) }))
    await settle()
    await onHim(follower)
    expect(sentTo(follower)).toEqual([])
  })

  for (const closes of [true, false]) {
    it(`settled days ago, its question his since; the card is ${closes ? 'closed' : 'touched'} today and another matter filed: the question stays his and nobody is told`, async () => {
      const { th, follower } = await pair('Settled long ago')
      const days = 3 * 24 * 60
      await putCard(lead, { ...(await rowOf(lead, th))!, state: 'answered', reply: 'Dropped.', needsAt: at(-days - 60), createdAt: at(-days - 60), replyAt: at(-days), updatedAt: at(-days) } as OrgThread)
      await settle()
      await onHim(follower)
      if (closes) await closeCard(lead, th)
      else await putCard(lead, { ...(await rowOf(lead, th))!, title: 'Water barrel, dropped', updatedAt: at(0) } as OrgThread)
      const since = cameUp.length
      await putCard(lead, card(lead, cardId(), OTHER, { needsAt: at(0), createdAt: at(0) }))
      await settle()
      await onHim(follower)
      expect(await tick()).toEqual([])
      expect(sentTo(follower)).toEqual([])
      expect(cameUp.slice(since)).not.toContain(follower.id)
    })
  }

  for (const [how, patch] of [['by the close alone', {}], ['by a close that names the state it has', { state: 'answered' }]] as Array<[string, ThreadPatch]>) {
    it(`settled days ago by a status line with no words, closed today ${how}, and another matter filed: the question stays his and nobody is told`, async () => {
      const { th, follower } = await pair('Settled by its line')
      const days = 3 * 24 * 60
      await putCard(lead, { ...(await rowOf(lead, th))!, needsAt: at(-days - 60), createdAt: at(-days - 60), replyAt: at(-days - 60), updatedAt: at(-days - 60) } as OrgThread)
      await update(th, { state: 'answered' }, -days, { line: true })
      await settle()
      await onHim(follower)
      await update(th, { close: 'dropped', close_why: 'Done long ago', ...patch }, 0)
      expect(await rowOf(lead, th)).toMatchObject({ state: 'answered', closed: { how: 'dropped' } })
      const since = cameUp.length
      await pause()
      await putCard(lead, card(lead, cardId(), OTHER, { needsAt: at(0), createdAt: at(0) }))
      await settle()
      await onHim(follower)
      expect(await tick()).toEqual([])
      expect(sentTo(follower)).toEqual([])
      expect(cameUp.slice(since)).not.toContain(follower.id)
    })
  }

  it('settled days ago by a status line with no words, closed today when Organize asked, and another matter filed: the question stays his and nobody is told', async () => {
    const { th, follower } = await pair('Settled by its line, then organized')
    const days = 3 * 24 * 60
    const { reply: _r, replyAt: _a, reply_by: _b, description: _d, ...bare } = (await rowOf(lead, th))!
    // Organize closes only a card he has read all of, by each message's own status: here its opening words, filed anew as of
    // then and read by his reaction. The stored first post would not do: whether its reply was kept beside it or as one with it
    // (thread-one-body.ts) hangs on the millisecond `card` was written in, a minute to the dot after its `updatedAt`.
    const old = at(-days - 60)
    await putCard(lead, { ...bare, opener: { text: 'The barrels have run dry.', at: old, from: 'node', by: `task:${lead}` }, needsAt: old, createdAt: old, updatedAt: old } as OrgThread)
    await writeThreadsFor(lead, (cur) => ({ file: readUpTo(cur, { [th]: at(-days - 30) }), out: null, changed: { kind: 'updated', threadId: th } }))
    await update(th, { state: 'answered' }, -days, { line: true })
    await settle()
    await onHim(follower)
    // Organize asks the lead about that card alone, and the lead closes it as it was asked to.
    expect(closeAction.cards(await readThreads(lead), { now: Date.now() } as never).map((t) => t.id)).toEqual([th])
    await update(th, { close: 'acked' }, 0)
    expect(await rowOf(lead, th)).toMatchObject({ state: 'answered', closed: { how: 'acked' } })
    const since = cameUp.length
    await pause()
    await putCard(lead, card(lead, cardId(), OTHER, { needsAt: at(0), createdAt: at(0) }))
    await settle()
    await onHim(follower)
    expect(await tick()).toEqual([])
    expect(sentTo(follower)).toEqual([])
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

  it('one that waits on a task whose own pointer names the card: that task asks him itself, and it waits on that', async () => {
    const { th, follower: middle } = await pair('Middle')
    const last = await worker('Nets')
    await turnEnd(last, 'The nets go up only once the beds are wet.', middle.id)
    await closeCard(lead, th)
    await pause()
    const next = cardId()
    await putCard(lead, card(lead, next, AGAIN, { needsAt: at(0), createdAt: at(0) }))
    await settle()
    await onHim(middle)
    await turnEnd(middle, MINE, next)
    await behind(middle, lead, cameUp.length)
    expect(sentTo(last)).toEqual([])
  })
})

/**
 * The card `th` of `owner` merged into another one, by the store's own merge. A card that waits on him goes only
 * into one that does too, as one decision (thread-merge-way.ts): by the id both have, in words of its own.
 */
async function merged(th: string, kept: Partial<OrgThread> = {}, owner = lead): Promise<string> {
  const into = cardId()
  await putCard(owner, card(owner, into, AGAIN, { askId: `ask-${th.slice(3)}`, title: 'Kept card about permits', needsAt: at(-5), createdAt: at(-6), ...kept }))
  await mergeThread(owner, th, into, `task:${owner}`, { sameDecision: true })
  const row = await rowOf(owner, into)
  expect(row!.was).toContain(th)
  expect(row!.wasBy![th]).toMatchObject({ by: `task:${owner}` })
  await pause()
  return into
}

describe('the card was merged into another card of the lead', () => {
  it('named by its old id after the merge: the pointer is one to the card that has it now', async () => {
    const th = cardId()
    await putCard(lead, card(lead, th, FIRST))
    const into = await merged(th)
    expect(await rowOf(lead, into)).toMatchObject({ state: 'needs', askId: `ask-${th.slice(3)}` })
    const follower = await worker('Named late')
    await turnEnd(follower, MINE, th)
    expect(unbound).toEqual([])
    expect(await pointerOf(follower)).toMatchObject({ taskId: lead, thread: into })
    await behind(follower, lead, cameUp.length)
  })

  it('merged while it asks: the follower stays off him with nothing told, and his answer on the kept card reaches it once', async () => {
    const { th, follower, since } = await pair('Linked')
    const into = await merged(th)
    await settle()
    for (let i = 0; i < 4; i++) expect(await tick()).toEqual([])
    await behind(follower, lead, since)
    expect((await getTask(follower.id)).user_status?.sameAsk?.unread).toBeUndefined()
    expect(sentTo(follower)).toEqual([])
    // Its turn ends naming the old id, or the new one: the same pointer still.
    const before = await pointerOf(follower)
    for (const id of [th, into]) {
      await turnEnd(follower, MINE, id)
      expect(await pointerOf(follower)).toEqual(before)
    }
    await answers(lead, into, 'Filled this morning', `ask-${th.slice(3)}`)
    await settle()
    await tick()
    await tick()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain(`He replied to your question ${await itsQuestion(follower.id)} on card ${into}`)
    expect(sentTo(follower)[0]).toContain('Filled this morning')
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

  it('he typed his answer there and named no decision: it reaches the follower all the same', async () => {
    const { th, follower, since } = await pair('Typed')
    const into = await merged(th)
    await settle()
    await fileThreadMessage(lead, { text: 'Signed, go ahead', images: [], via: 'follow-up', threadId: into, at: new Date().toISOString(), key: `typed-${into}` })
    await settle()
    await tick()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('Signed, go ahead')
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

  for (const renamed of [false, true]) {
    it(`he asked back there and the follower was told, then the card was merged${renamed ? ' and named again' : ''}: his words on the kept card reach it once, with no pass`, async () => {
      const { th, follower } = await pair('Later words')
      await fileThreadMessage(lead, { text: 'What does it cost?', images: [], via: 'follow-up', threadId: th, at: new Date().toISOString(), key: `typed-${th}` })
      await settle()
      await vi.waitFor(() => expect(sentTo(follower)).toHaveLength(1), { timeout: 5000 })
      await vi.waitFor(async () => expect((await getTask(follower.id)).card_follows).toHaveLength(1), { timeout: 5000 })
      await putCard(lead, { ...(await rowOf(lead, th))!, state: 'needs', needsAt: at(0) } as OrgThread)
      const into = await merged(th)
      await settle()
      if (renamed) {
        // Written since the merge, and still the decision the pointer keeps.
        await putCard(lead, { ...(await rowOf(lead, into))!, title: 'Water barrel, both beds', updatedAt: at(0) } as OrgThread)
        await turnEnd(follower, MINE, th)
        expect(await pointerOf(follower)).toMatchObject({ taskId: lead, thread: into })
        expect((await pointerOf(follower))!.told_at).toBeUndefined()
      }
      await answers(lead, into, 'Filled this morning', `ask-${th.slice(3)}`)
      await settle()
      await vi.waitFor(() => expect(sentTo(follower)).toHaveLength(2), { timeout: 5000 })
      expect(sentTo(follower)[1]).toContain('Filled this morning')
      await tick()
      await tick()
      expect(sentTo(follower)).toHaveLength(2)
      expect((await getTask(follower.id)).card_follows).toHaveLength(1)
    })
  }

  it('merged twice: the pointer to the first id is one to the last card', async () => {
    const { th, follower, since } = await pair('Twice')
    const second = await merged(th)
    const third = await merged(second, { askId: `ask-${th.slice(3)}`, needsAt: at(-7), createdAt: at(-8) })
    await settle()
    await behind(follower, lead, since)
    await answers(lead, third, 'Filled this morning', `ask-${th.slice(3)}`)
    await settle()
    await tick()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain(`He replied to your question ${await itsQuestion(follower.id)} on card ${third}`)
  })

  it('the kept card asks it in words of its own, under its own id: nobody can tell, so its own ask is his again', async () => {
    const { th, follower } = await pair('Own words')
    await merged(th, { askId: 'ask-90189001' })
    await settle()
    await onHim(follower)
    expect(await tick()).toEqual([])
    expect(sentTo(follower)).toEqual([])
  })

  /** The barrel card, settled by its lead, then merged into a card that asks him another decision. */
  async function settledInto(th: string): Promise<string> {
    await putCard(lead, { ...(await rowOf(lead, th))!, state: 'answered', reply: 'The timer refilled it.' } as OrgThread)
    const roof = cardId()
    await putCard(lead, card(lead, roof, OTHER, { needsAt: at(-5), createdAt: at(-6) }))
    await mergeThread(lead, th, roof, `task:${lead}`)
    expect(await rowOf(lead, roof)).toMatchObject({ state: 'needs', ask: OTHER })
    expect((await rowOf(lead, roof))!.was).toContain(th)
    await pause()
    return roof
  }
  /** He answers the other question there: no note says that this was the follower's answer. */
  async function neverItsAnswer(t: Worker, th: string): Promise<void> {
    await answers(lead, th, 'No, leave the roof', (await rowOf(lead, th))!.askId!)
    await settle()
    await tick()
    await tick()
    expect(sentTo(t).join('\n')).not.toMatch(/leave the roof|your decision was answered/)
    await onHim(t)
  }

  it('settled, then merged into a card that asks something else: its old id, named for the first time, is no pointer to that', async () => {
    const th = cardId()
    await putCard(lead, card(lead, th, FIRST))
    const roof = await settledInto(th)
    const follower = await worker('Settled first')
    await turnEnd(follower, MINE, th)
    expect(await pointerOf(follower)).toBeUndefined()
    expect(unbound).toEqual(['card_ended'])
    await onHim(follower)
    await neverItsAnswer(follower, roof)
  })

  it('settled and merged so while the follower points at it: its own ask is his, and the old id named again is no pointer to what that card asks', async () => {
    const { th, follower } = await pair('Settled later')
    const roof = await settledInto(th)
    await settle()
    await onHim(follower)
    await turnEnd(follower, MINE, th)
    expect(await pointerOf(follower)).toBeUndefined()
    expect(unbound).toEqual(['card_ended'])
    await neverItsAnswer(follower, roof)
  })

  for (const [how, over] of [
    ['put before him again', () => ({ needsAt: at(0) })],
    ['in words of another decision while it waits', () => ({ updatedAt: at(0) })],
  ] as Array<[string, () => Partial<OrgThread>]>) {
    it(`merged as one decision, and the kept card asks something else later (${how}): the old id is no pointer to that`, async () => {
      const th = cardId()
      await putCard(lead, card(lead, th, FIRST))
      const into = await merged(th)
      await putCard(lead, { ...(await rowOf(lead, into))!, ask: OTHER, askId: 'ask-90187777', ...over() } as OrgThread)
      const follower = await worker('Kept asks anew')
      await turnEnd(follower, MINE, th)
      expect(await pointerOf(follower)).toBeUndefined()
      expect(unbound).toEqual(['card_ended'])
      await onHim(follower)
      await neverItsAnswer(follower, into)
    })
  }

  /** A follower reports the ask with `same`, and what it is told. */
  const report = async (t: Worker, same: string) => {
    const r = await call('PUT', `/api/v1/tasks/${t.id}/report`, { state: 'needs', ask: MINE, same_as: same, user_kind: 'irreversible', user_kind_why: WHY, ask_more: 'The seed trays are full. I recommend renewing it this week; waiting means a dry bed.' }, t.sid)
    return { status: r.status, said: r.status === 200 ? '' : (JSON.parse(r.text) as { error: { message: string } }).error.message }
  }
  const ENDED = (th: string) => `Card ${th} of "${PROJECT} VP" is closed or no longer asks him: it is no pointer.`
  const ASK_OWN = 'Ask what is still open in your own words, without same_as.'

  it('merged under another decision id, and the kept card reworded since: the old id is refused, naming the card it went into, and that id is a pointer', async () => {
    const th = cardId()
    await putCard(lead, card(lead, th, FIRST))
    const into = await merged(th, { askId: 'ask-90189002' })
    await update(into, { reply: 'The office is open until six on Fridays, by the way.' }, 0)
    const follower = await worker('Names the old id')
    const refused = await report(follower, th)
    expect(refused).toEqual({
      status: 409,
      said: `${ENDED(th)} It was merged into ${into}, which asks him now: read it (thread_get {"id":"${into}","task":"${lead}"}), and if that is your decision, pass its id as same_as. Else ask what is still open in your own words, without same_as.`,
    })
    expect(unbound).toEqual(['card_ended'])
    expect(await pointerOf(follower)).toBeUndefined()
    // The call the line names, made as it is written by the task that was refused: it answers, with that card.
    expect(await runRead(refused.said, follower)).toMatchObject({ id: into, ask: AGAIN })
    expect((await fetch(`${base}/api/v1/tasks/${lead}/threads/${into}`, { headers: { 'x-walnut-caller-sid': follower.sid } })).status).toBe(200)
    expect((await report(follower, into)).status).toBe(200)
    expect(await pointerOf(follower)).toMatchObject({ taskId: lead, thread: into })
  })

  it('the refused card was never merged, or the card it went into asks him nothing: the refusal names no other card', async () => {
    const [closed, th] = [cardId(), cardId()]
    await putCard(lead, card(lead, closed, FIRST))
    await closeCard(lead, closed)
    await putCard(lead, card(lead, th, FIRST))
    const into = await merged(th, { askId: 'ask-90189003' })
    await update(into, { state: 'answered', reply: 'The timer refilled it by itself.' }, 0)
    const follower = await worker('Names an ended card')
    for (const id of [closed, th]) expect(await report(follower, id)).toEqual({ status: 409, said: `${ENDED(id)} ${ASK_OWN}` })
  })

  it('the card it went into lists a task under the private mark: the refusal names it by its id with the call that reads it, to whoever asks, and a private lead by its id alone to a task of another project', async () => {
    const hidden = await privateTask()
    const th = cardId()
    await putCard(lead, card(lead, th, FIRST))
    const into = await merged(th, { askId: 'ask-90189004', tasks: [hidden.id] })
    await update(into, { reply: 'The office is open until six on Fridays, by the way.' }, 0)
    const [team, stranger] = [await worker('Names a private one'), await worker('Names it from another project')]
    await toAnotherProject(stranger)
    const INTO = `It was merged into ${into}, which asks him now: read it (thread_get {"id":"${into}","task":"${lead}"}), and if that is your decision, pass its id as same_as. Else ask`
    for (const t of [team, stranger]) {
      const { status, said } = await report(t, th)
      expect({ status, said }).toEqual({ status: 409, said: expect.stringContaining(`${ENDED(th)} ${INTO}`) })
      expect(await runRead(said, t)).toMatchObject({ id: into, ask: AGAIN })
    }
    const was = (await getTask(lead)).sync_hold
    await updateTaskRaw(lead, { sync_hold: { target: 'local', state: 'private', by: 'user', at: at(-60) } } as never, { source: 'test' })
    try {
      expect((await report(team, th)).said).toContain(ENDED(th))
      const { said } = await report(stranger, th)
      expect(said).toContain(`Card ${th} of the task ${lead} is closed or no longer asks him: it is no pointer. ${INTO}`)
      expect(said).not.toContain(`${PROJECT} VP`)
      // And that id is a pointer for it all the same.
      expect((await report(stranger, into)).status).toBe(200)
      expect(await pointerOf(stranger)).toMatchObject({ taskId: lead, thread: into })
    } finally { await updateTaskRaw(lead, { sync_hold: was ?? null } as never, { source: 'test' }) }
  })

  it('merged twice, settled in between: the first id is no pointer to what the last card asks', async () => {
    const th = cardId()
    await putCard(lead, card(lead, th, FIRST))
    const second = await merged(th)
    const roof = await settledInto(second)
    expect((await rowOf(lead, roof))!.was).toEqual(expect.arrayContaining([th, second]))
    const follower = await worker('Settled between')
    await turnEnd(follower, MINE, th)
    expect(await pointerOf(follower)).toBeUndefined()
    await onHim(follower)
  })

  it('the kept card asks him nothing: the pointer ends as before, and the old id names no open card', async () => {
    const { th, follower } = await pair('Settled')
    const into = await merged(th)
    await putCard(lead, { ...(await rowOf(lead, into))!, state: 'answered', reply: 'The timer refilled it by itself.' } as OrgThread)
    await settle()
    await onHim(follower)
    await turnEnd(follower, MINE, th)
    await onHim(follower)
    expect(unbound).toEqual(['card_ended'])
  })
})

/** A keeper of the Orchard whose card asks him, and a follower that was told to leave its decision there, and did. */
async function marked(): Promise<{ keeper: Worker; follower: Worker; th: string; since: number }> {
  const th = cardId()
  const keeper = await worker('Seed labels', { project: 'Orchard', parent: orchard })
  await putCard(keeper.id, card(keeper.id, th, FIRST))
  await settle()
  const follower = await worker('Watering')
  await turnEnd(follower, FIRST)
  await followPlaceOf(follower.id, keeper.id, th, `${follower.id}:status`)
  await turnEnd(follower, FIRST, keeper.id)
  expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, standing: expect.any(String) })
  sent.length = 0
  const since = cameUp.length
  await behind(follower, keeper.id, since)
  return { keeper, follower, th, since }
}

describe('a place of another team that a task follows', () => {
  /** The old card closed and a new one filed, as a holder does that files the same card again. */
  async function refiled(name: 'before' | 'after') {
    const m = await marked()
    const next = cardId()
    const put = () => putCard(m.keeper.id, card(m.keeper.id, next, AGAIN, { needsAt: at(0), createdAt: at(0) }))
    if (name === 'after') { await put(); await pause() }
    await closeCard(m.keeper.id, m.th)
    if (name === 'before') { await pause(); await put() }
    await settle()
    return { ...m, next }
  }

  for (const order of ['before', 'after'] as const) {
    it(`a new card in other words, the old one closed ${order} it: told once that the old one was closed, and its own ask is his`, async () => {
      const { follower } = await refiled(order)
      expect(await tick()).toEqual([follower.id])
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain('It no longer waits on him there: that card was closed')
      await onHim(follower, FIRST)
      expect(await tick()).toEqual([])
    })
  }

  it('merged into another card of that task, which asks the same decision: nothing changed, so nothing is told', async () => {
    const { keeper, follower, th, since } = await marked()
    await merged(th, {}, keeper.id)
    await settle()
    for (let i = 0; i < 4; i++) expect(await tick()).toEqual([])
    expect(sentTo(follower)).toEqual([])
    await behind(follower, keeper.id, since)
  })
})
