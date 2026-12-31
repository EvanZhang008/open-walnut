/**
 * A task that left its decision to another task, and that task asks him again: in other words, under
 * another id, at another place (src/core/decision-owner.ts, src/core/sessions/owner-answered.ts).
 *
 *   Allotment lead -> keeper: asks him
 *                  -> follower: "the same decision as keeper's" (same_as)
 *
 * Whether the keeper's other words are still the follower's decision, no code can tell. So the pointer
 * holds the decision it named and nothing else: once the keeper asks something else, the follower's own
 * ask is before him at once, its next status question says why, and his answer to those other words is
 * never told to it as its answer. The most this costs is that he is asked one thing twice.
 *
 * What's real: server, task store, threads store, inbox, the report route, the store of a turn-end
 * answer, the status sync, the pass of the re-check clock. Mocked: constants, the Claude CLI (no session
 * runs), the send into a session (kept, to read the notes).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-owner-asks-again-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
/** The next send into this session fails once. */
const failFor = { sid: '' }
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    if (sid === failFor.sid) { failFor.sid = ''; throw new Error('store busy') }
    sent.push({ sid, text })
    return { queued: true }
  }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { executeOp } from '../../src/ops/index.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { runStandingEnded } from '../../src/core/sessions/standing-asks.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { sendLetter } from '../../src/core/human-inbox/store.js'
import type { NewLetter } from '../../src/core/human-inbox/types.js'
import { ENGINE_SWITCHED_PREFIX } from '../../src/core/sessions/engine-switch-marker.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { askKey } from '../../src/core/same-ask.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { log } from '../../src/logging/index.js'

const PROJECT = 'Allotment'
const WHY = 'Only he can sign for the plots'
const FIRST = 'Renew the water permit for the north plot and the south plot, please.'
/** The same thing asked in other words: another decision id, since the words share too little. */
const AGAIN = 'Both beds stand dry until you sign: could you do that at the parish office today?'
const MINE = 'The seedlings cannot be watered before you renew the permit.'
/** Another decision, that has nothing to do with the permit. */
const OTHER = 'Shall the old shed roof be tarred before the frost?'

let base = ''
let n = 0
let lead = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

interface Worker { id: string; sid: string; title: string }
async function newSession(taskId: string, old?: string): Promise<string> {
  n += 1
  if (old) await updateSessionRecord(old, { archived: true, archive_reason: `${ENGINE_SWITCHED_PREFIX}test`, process_status: 'stopped' } as never)
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, taskId, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(taskId, { session_id: sid } as never, { source: 'test' })
  return sid
}
/** The tasks of the running test: finished after it, so no ask of one test meets the same words in the next. */
const made: string[] = []
async function worker(title: string, team: { project: string; parent?: string } = { project: PROJECT, parent: lead }): Promise<Worker> {
  const id = (await addTask({ title, project: team.project, ...(team.parent ? { parent_task_id: team.parent } : {}) } as never)).task.id
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  made.push(id)
  return { id, sid: await newSession(id), title }
}

/** The turn-end status answer of `t`, stored the way a real one is. */
async function turnEnd(t: { id: string; sid: string }, ask: string, o: { same?: string; askId?: string; more?: string } = {}): Promise<void> {
  const answer = readStatusReport([
    'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, `FOR_USER_ASK_OWN: irreversible: ${WHY}`, 'FOR_USER_ASK_NEW:',
    ...(o.askId ? [`FOR_USER_ASK_ID: ${o.askId}`] : []), ...(o.same ? [`FOR_USER_ASK_SAME: ${o.same}`] : []), 'FOR_USER_NOW: the beds are ready',
  ].join('\n'))!
  await new Promise((r) => setTimeout(r, 5))
  expect(await applyStatusAnswer(t.id, t.sid, answer, Date.now())).toBe(true)
  await settle()
}
/** A message he types in the chat puts down both times (claude-code-session.ts). */
const hisChat = (at: string) => ({ humanInputAt: at, chatInputAt: at })
/** The task asks him nothing in its report any more: it works on, or (`needs-you`) has something to read. It says why his question is over, or the question stands (open-ask-kept.ts); `why` null: he answered it. */
async function asksNothing(t: Worker, state = 'working', why: string | null = 'It is settled another way.'): Promise<void> {
  const answer = readStatusReport(`FOR_USER_STATE: ${state}\nFOR_USER_NOW: digging the next bed${why ? `\nFOR_USER_ASK_CLOSE_WHY: ${why}` : ''}`)!
  await new Promise((r) => setTimeout(r, 5))
  expect(await applyStatusAnswer(t.id, t.sid, answer, Date.now())).toBe(true)
  await settle()
}
const card = (owner: string, id: string, ask: string): OrgThread => ({
  id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId: `ask-${id.slice(3)}`, needsAt: ago(1), createdAt: ago(2), updatedAt: ago(1), by: `task:${owner}`,
  reply: 'The office is open until five.', replyAt: ago(1), reply_by: `task:${owner}`,
  opener: { text: 'The seed labels have run out.', at: ago(2), from: 'node', by: `task:${owner}` }, messages: [],
} as OrgThread)
const putCard = (owner: string, c: OrgThread) => writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  // A note is sent after the pass, not inside it.
  await new Promise((r) => setTimeout(r, 300))
}
const sentTo = (t: { sid: string }) => sent.filter((m) => m.sid === t.sid).map((m) => m.text)

/** Every task the sync put on his Needs you, in order (its own log line, ids only). */
const cameUp: string[] = []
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

/** A keeper that asks him, and a follower that left its decision to it. */
async function pair(name: string): Promise<{ keeper: Worker; follower: Worker; since: number }> {
  const keeper = await worker(`${name} permit`)
  await turnEnd(keeper, FIRST)
  const follower = await worker(`${name} seedlings`)
  await turnEnd(follower, MINE, { same: keeper.id })
  expect((await getTask(follower.id)).status_report?.decision_owner).toMatchObject({ taskId: keeper.id })
  await behind(follower, keeper.id, cameUp.length)
  return { keeper, follower, since: cameUp.length }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  // The sessions here have no process: a tick of the monitor marks them failed in the middle of a test.
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const info = log.task.info.bind(log.task)
  vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => {
    if (msg === 'user-status: now needs you') cameUp.push(String(data?.taskId))
    return info(msg, data)
  }) as never)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
  await setSwitches({ ask_threads: true, threads_reply_tag: true, asks_once_across_org: true })
  await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

afterEach(async () => {
  for (const id of made.splice(0)) await updateTaskRaw(id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
  await settle()
})
beforeEach(() => { sent.length = 0; failFor.sid = '' })

/** Every way the owner comes to ask him under another id, in other words or at another place, while the first ask is gone. */
const MOVES: Record<string, (keeper: Worker) => Promise<unknown>> = {
  'its report, in other words': (k) => turnEnd(k, AGAIN),
  'its report, the same words under a new id': (k) => turnEnd(k, FIRST, { askId: 'new' }),
  'its report, written by the session that replaced its own': async (k) => { k.sid = await newSession(k.id, k.sid); await turnEnd(k, AGAIN) },
  'a card of its own': async (k) => { await putCard(k.id, card(k.id, 'th-90170001', AGAIN)); await turnEnd(k, AGAIN); await asksNothing(k) },
  'a card of its own, while it works on': async (k) => { await putCard(k.id, card(k.id, 'th-90170002', AGAIN)); await asksNothing(k) },
  'a letter': async (k) => {
    await sendLetter({ subject: AGAIN, type: 'action_required', markdown: 'The office is open until five.', sender: { sessionId: k.sid, host: 'local', taskId: k.id, taskTitle: k.title }, actions: [{ id: 'yes', label: 'I will sign' }, { id: 'no', label: 'Not today' }] } as NewLetter)
    await asksNothing(k)
  },
  'a choice on its Board': async (k) => {
    const before = new Date().toISOString()
    await new Promise((r) => setTimeout(r, 5))
    await setBoardHtml(k.id, `<html><body><walnut-choice id="sign" title="${AGAIN}" options="now:Today,later:Tomorrow"></walnut-choice></body></html>`, { by: `task:${k.id}` })
    await updateTaskRaw(k.id, { status_report: { state: 'needs', at: before, rule: 2, now: 'the choice is on the Board' } } as never, { source: 'test' })
  },
}

const makePrivate = (t: Worker) => updateTaskRaw(t.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(5) } } as never, { source: 'test' })
/** A private keeper, and a follower of another project that left its decision to it: the one may not be told the other's words. */
async function strangers(name: string): Promise<{ keeper: Worker; follower: Worker }> {
  const two = await pair(name)
  await makePrivate(two.keeper)
  await updateTaskRaw(two.follower.id, { project: 'Hedges' } as never, { source: 'test' })
  await settle()
  return two
}
/** One tick of the re-check clock: the pass that tells an end, then what is sent again. */
const clock = async (times = 3) => { const told: string[] = []; for (let i = 0; i < times; i++) { told.push(...await runStandingEnded(), ...await runCardAnswers()); await settle() } return told }
const pointerOf = async (t: Worker) => (await getTask(t.id)).status_report?.decision_owner

/** His answer to `ask` recorded on the task, which then works on. */
async function answered(keeper: Worker, ask: string): Promise<void> {
  const a = { key: askKey(ask), ask, text: 'Signed this morning', by: 'human', byTitle: 'The user', at: new Date(Date.now() + 120_000).toISOString() }
  await updateTaskRaw(keeper.id, { ask_answered: a, asks_answered: [a] } as never, { source: 'test' })
  await asksNothing(keeper)
}
const closeCard = async (k: Worker, id: string) => {
  const open = (await readThreads(k.id)).threads.find((t) => t.id === id)!
  await putCard(k.id, { ...open, state: 'answered', closed: { how: 'acked', at: new Date().toISOString(), by: `task:${k.id}` } } as OrgThread)
  await settle()
}
/** He writes in the owner's chat while it asks the pointed one: after the fold on it, and before the pass that finds its next ask (settle runs a minute ahead). */
const wroteFirst = (k: Worker) => updateSessionRecord(k.sid, hisChat(new Date(Date.now() + 60_000).toISOString()) as never)

describe('the owner asks under another id, elsewhere or in other words', () => {
  for (const [where, move] of Object.entries(MOVES)) {
    it(`${where}: the follower's own ask is his at once, with no note, and its next status question says why`, async () => {
      const { keeper, follower } = await pair(where.slice(0, 24))
      await move(keeper)
      await settle()
      await onHim(follower)
      expect(await clock()).toEqual([])
      expect(sentTo(follower)).toEqual([])
      const question = await sameAskQuestionFor(follower.id)
      expect(question).toContain('You had left this decision to')
      expect(question).toContain('so your own ask is before him again: keep it only if you still need it.')
    })
  }

  // What the owner says of its card's question is of that one alone: the first, unanswered and with no word that it is over, still waits on him.
  it('a card of its own, with no word on the first: both are asked, and the follower stays behind the first', async () => {
    const { keeper, follower, since } = await pair('Both')
    await putCard(keeper.id, card(keeper.id, 'th-90170009', AGAIN))
    await turnEnd(keeper, AGAIN)
    expect((await getTask(keeper.id)).status_report).toMatchObject({ state: 'needs', ask: FIRST })
    expect((await readThreads(keeper.id)).threads.find((t) => t.id === 'th-90170009')).toMatchObject({ state: 'needs', ask: AGAIN })
    await behind(follower, keeper.id, since)
  })

  it('naming that task again puts it back behind its new ask, and his answer there reaches it once', async () => {
    const { keeper, follower } = await pair('Again')
    await turnEnd(keeper, AGAIN)
    await onHim(follower)
    await turnEnd(follower, MINE, { same: keeper.id })
    expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, askKey: askKey(AGAIN) })
    await behind(follower, keeper.id, cameUp.length)
    await answered(keeper, AGAIN)
    await clock()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('The user answered it for the user: "Signed this morning".')
  })

  for (const [how, end] of Object.entries({
    'his answer recorded on it': (k: Worker) => answered(k, OTHER),
    'his words in its chat': async (k: Worker) => { await updateSessionRecord(k.sid, hisChat(new Date(Date.now() + 120_000).toISOString()) as never); await asksNothing(k, 'working', null) },
    'taken back without a word of his': (k: Worker) => asksNothing(k),
    'complete without a word of his': async (k: Worker) => { await updateTaskRaw(k.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' }); await settle() },
  })) {
    it(`the other question ends (${how}): the follower is never told that this answered it`, async () => {
      const { keeper, follower } = await pair('Other ends')
      await turnEnd(keeper, OTHER)
      await end(keeper)
      await clock()
      await onHim(follower)
      expect(sentTo(follower)).toEqual([])
    })
  }

  it('its own ask, his again before its next turn, is on his Needs you with its buttons', async () => {
    const keeper = await worker('Buttons permit')
    await turnEnd(keeper, FIRST)
    const follower = await worker('Buttons seedlings')
    const r = await call('PUT', `/api/v1/tasks/${follower.id}/report`, {
      state: 'needs', ask: MINE, same_as: keeper.id, ask_more: 'They stand in the frame. I water them as soon as you have picked; without it they dry out by Sunday.', user_kind: 'irreversible', user_kind_why: WHY,
      ask_kind: 'single', ask_options: [{ label: 'Renew it today', recommended: true, detail: 'They are watered tonight' }, { label: 'Give the seedlings away', detail: 'The frame stays empty' }],
    }, follower.sid)
    expect(r.status, r.text).toBe(200)
    await settle()
    await behind(follower, keeper.id, cameUp.length)
    await turnEnd(keeper, AGAIN)
    await onHim(follower)
    const items = ((await getTask(follower.id)).user_status?.actions ?? []).filter((a) => a.kind === 'ask')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ summary: MINE, options: [{ label: 'Renew it today' }, { label: 'Give the seedlings away' }] })
  })

  it('back to the first question after his words to the other one: a decision asked anew, and those words are no answer to it', async () => {
    const { keeper, follower } = await pair('Back')
    await turnEnd(keeper, OTHER)
    await wroteFirst(keeper)
    await turnEnd(keeper, FIRST)
    await onHim(follower)
    await asksNothing(keeper)
    await onHim(follower)
    expect(sentTo(follower)).toEqual([])
  })
})

describe('he answered the decision it named', () => {
  it('the follower is told once, though its session is stopped and the first send failed', async () => {
    const { keeper, follower, since } = await pair('Answered')
    await updateSessionRecord(follower.sid, { process_status: 'stopped' } as never)
    failFor.sid = follower.sid
    await answered(keeper, FIRST)
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, answered: true } })
    expect(sentTo(follower)).toEqual([])
    // That send failed: the clock sends it, once.
    expect(await runCardAnswers()).toEqual([follower.id])
    expect(await runCardAnswers()).toEqual([])
    await settle()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('The user answered it for the user: "Signed this morning".')
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

  it('that note did not go, and the owner asks its next decision: his answer is told, and the question never comes back to him', async () => {
    const { keeper, follower, since } = await pair('Next decision')
    failFor.sid = follower.sid
    await answered(keeper, FIRST)
    expect(sentTo(follower)).toEqual([])
    await turnEnd(keeper, OTHER)
    await clock()
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { answered: true } })
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('The user answered it for the user: "Signed this morning".')
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

  for (const [how, ask] of [['asks it back in other words', AGAIN], ['asks another decision', OTHER]] as const) {
    it(`he only wrote in the owner's chat, and the owner then ${how}: nothing says he answered, and the follower asks him itself`, async () => {
      const { keeper, follower } = await pair('Wrote there')
      await wroteFirst(keeper)
      await turnEnd(keeper, ask)
      await clock()
      await onHim(follower)
      expect(sentTo(follower)).toEqual([])
    })
  }
})

describe('a task that may not be told the words of the other', () => {
  /** The one task_get of `text`, run as it is written by the session of `t`. */
  async function reads(text: string, t: Worker): Promise<string> {
    const [, json, id] = /task_get (?:(\{.*?\})|([0-9a-z-]+))/.exec(text)!
    const got = await executeOp('task_get', json ? JSON.parse(json) : { id }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: t.sid, forAgent: 'mcp' })
    expect(got.ok, JSON.stringify(got)).toBe(true)
    return JSON.stringify(got)
  }

  it('answered at a task it may not be told of: by its id, with the call that reads the answer, and no word of either', async () => {
    const { keeper, follower } = await strangers('Unseen')
    await answered(keeper, FIRST)
    await clock()
    expect(sentTo(follower)).toHaveLength(1)
    const [note] = sentTo(follower)
    expect(note).toContain(`Your ask of the user ("${MINE}") was the same as the one of the task ${keeper.id}, beside you in your team, and it was answered there.`)
    expect(note).toContain(`The user answered it there: read the answer (task_get {"id":"${keeper.id}","fields":["ask_answered","asks_answered"]}).`)
    for (const w of [keeper.title, FIRST, 'Signed this morning']) expect(note).not.toContain(w)
    expect(await reads(note!, follower)).toContain('Signed this morning')
  })

  it('it asks nothing any more, and may not be told of: why its own ask is back says so by its id, with the call that reads it', async () => {
    const { keeper, follower } = await strangers('Unseen end')
    await asksNothing(keeper)
    await onHim(follower)
    const question = await sameAskQuestionFor(follower.id)
    const why = question.split('\n').find((l) => l.startsWith('You had left this decision to')) ?? ''
    // The keeper keeps its threads from it: its id alone, no call that would read none of its ask, nor what it asks now.
    expect(why).toBe(`You had left this decision to task ${keeper.id}, which keeps its threads private: whether it still asks him that is not known here, so your own ask is before him again: keep it only if you still need it.`)
    expect(why).not.toContain('task_get')
  })
})

describe('chains and older records', () => {
  it('back from a card to its report in other words: a pointer that named the card holds no more', async () => {
    const keeper = await worker('Card permit')
    await putCard(keeper.id, card(keeper.id, 'th-90170003', FIRST))
    await asksNothing(keeper, 'needs-you')
    const follower = await worker('Card seedlings')
    await turnEnd(follower, MINE, { same: 'th-90170003' })
    expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, thread: 'th-90170003' })
    await turnEnd(keeper, AGAIN)
    await closeCard(keeper, 'th-90170003')
    await onHim(follower)
    expect(await sameAskQuestionFor(follower.id)).toContain('your own ask is before him again')
  })

  it('a chain: the one in between asks him in other words, so the last one asks him itself', async () => {
    const { keeper: middle, follower: last } = await pair('Chain')
    const root = await worker('Chain root')
    await turnEnd(root, 'Sign the seed list for every bed?')
    await turnEnd(middle, AGAIN, { same: root.id })
    await behind(middle, root.id, cameUp.length)
    await onHim(last)
  })

  it('a pointer an older Walnut stored, with no id and no time, reads and holds the ask it named', async () => {
    const { keeper, follower, since } = await pair('Older')
    const r = (await getTask(follower.id)).status_report!
    await updateTaskRaw(follower.id, { status_report: { ...r, decision_owner: { taskId: keeper.id, askKey: askKey(FIRST) } } } as never, { source: 'test' })
    await settle()
    await behind(follower, keeper.id, since)
    await turnEnd(keeper, AGAIN)
    await onHim(follower)
  })

  for (const [apart, says] of [['other', 'asks him another decision now'], ['unread', 'asks him in other words now, and it could not be read'], ['ended', 'asked him something else since']] as const) {
    it(`a pointer an older Walnut marked "${apart}" still reads: its own ask is his, and its status question says why`, async () => {
      const { keeper, follower } = await pair('Marked')
      const r = (await getTask(follower.id)).status_report!
      await turnEnd(keeper, AGAIN)
      await updateTaskRaw(follower.id, { status_report: { ...r, decision_owner: { ...r.decision_owner, apart } } } as never, { source: 'test' })
      await settle()
      await onHim(follower)
      expect(await sameAskQuestionFor(follower.id)).toContain(says)
    })
  }
})
