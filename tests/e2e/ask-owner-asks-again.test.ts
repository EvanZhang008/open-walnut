/**
 * A task that left its decision to another task stays behind it while that task still asks him
 * (src/core/decision-owner.ts, src/core/sessions/owner-reask.ts).
 *
 * The incident of 2026-12-24, on invented garden data: one task asked him to renew the water permit of
 * two plots. Two others, stopped by the same thing, named it as the place that asks. Hours later the
 * first task ended another turn, asking the same in other words and once on a card of its own, and
 * within a second all three asked him.
 *
 *   Allotment lead -> keeper: asks him
 *                  -> follower: "the same decision as keeper's" (same_as)
 *
 * And the same for a place of another team, which the standing pass told a task to leave its decision to
 * (`task.standing_asks`, standing-asks.ts, standing-reask.ts): its card filed again with another
 * question and another id was told as ended within a minute, while it still asked him that decision.
 *
 *   Orchard lead -> keeper: asks him on a card, or in its status
 *   Allotment lead -> follower: asked the same, was told by the pass, and gave way to that place
 *
 * What's real: server, task store, threads store, inbox, the report route, the store of a turn-end
 * answer, the status sync, the pass of the re-check clock. Mocked: constants, the Claude CLI (no session
 * runs), the send into a session (kept, to read the notes), and the fast model (its verdict is set).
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
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { executeOp } from '../../src/ops/index.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { asksOnceOn, openAsksNow } from '../../src/core/ask-repeat.js'
import { meaningCheckOn, setMeaningJudgeOverride } from '../../src/core/same-ask-meaning.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { __resetStandingAsks, runStandingAsks, runStandingEnded, standingTellOn } from '../../src/core/sessions/standing-asks.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { sendLetter } from '../../src/core/human-inbox/store.js'
import type { NewLetter } from '../../src/core/human-inbox/types.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { ENGINE_SWITCHED_PREFIX } from '../../src/core/sessions/engine-switch-marker.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { askKey } from '../../src/core/same-ask.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { log } from '../../src/logging/index.js'

/** Modules and names of this change, by a path the build does not follow, so the file still loads on a tree without them. */
const added = <T>(p: string): Promise<Partial<T>> => (import(/* @vite-ignore */ p) as Promise<T>).catch(() => ({}))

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
let orchard = ''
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
  opener: { text: 'The permits have run out.', at: ago(2), from: 'node', by: `task:${owner}` }, messages: [],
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
  expect((await openAsksNow())!.open.filter((a) => a.node === t.id)).toEqual([])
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
  orchard = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  await updateTaskRaw(orchard, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await setSwitches({ ask_threads: true, threads_reply_tag: true, asks_once_across_org: true, asks_standing_tell: true, asks_same_by_meaning: true })
  await vi.waitFor(async () => expect(replyTagNow() && await asksOnceOn() && await standingTellOn() && await meaningCheckOn()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  setMeaningJudgeOverride(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

afterEach(async () => {
  for (const id of made.splice(0)) await updateTaskRaw(id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
  await settle()
})
beforeEach(async () => { sent.length = 0; failFor.sid = ''; __resetStandingAsks(); (await added<{ __resetOwnerReask(): void }>('../../src/core/sessions/owner-reask.js')).__resetOwnerReask?.(); setMeaningJudgeOverride(async () => 'NONE') })

/** The place an ask waits on him: the source of a status that shows it, or another task the owner points at. */
type Place = 'session' | 'thread' | 'letter' | 'choice' | 'another task'
/**
 * Every way the ask of the owner gets another id or another place while it still asks him. `now`: the
 * task the follower waits on then, when that is not the keeper. A place with no row fails below.
 */
const MOVES: Record<string, { place: Place; move: (keeper: Worker) => Promise<{ now?: string } | void> }> = {
  'its report, in other words': { place: 'session', move: (k) => turnEnd(k, AGAIN) },
  'its report, the same words under a new id': { place: 'session', move: (k) => turnEnd(k, FIRST, { askId: 'new' }) },
  'its report, written by the session that replaced its own': { place: 'session', move: async (k) => { k.sid = await newSession(k.id, k.sid); await turnEnd(k, AGAIN) } },
  'a card of its own': { place: 'thread', move: async (k) => { await putCard(k.id, card(k.id, 'th-90170001', AGAIN)); await turnEnd(k, AGAIN) } },
  'a card of its own, while it works on': { place: 'thread', move: async (k) => { await putCard(k.id, card(k.id, 'th-90170002', AGAIN)); await asksNothing(k) } },
  'a letter': { place: 'letter', move: async (k) => {
    await sendLetter({ subject: AGAIN, type: 'action_required', markdown: 'The office is open until five.', sender: { sessionId: k.sid, host: 'local', taskId: k.id, taskTitle: k.title }, actions: [{ id: 'yes', label: 'I will sign' }, { id: 'no', label: 'Not today' }] } as NewLetter)
    await asksNothing(k)
  } },
  'a choice on its Board': { place: 'choice', move: async (k) => {
    const before = new Date().toISOString()
    await new Promise((r) => setTimeout(r, 5))
    await setBoardHtml(k.id, `<html><body><walnut-choice id="sign" title="${AGAIN}" options="now:Today,later:Tomorrow"></walnut-choice></body></html>`, { by: `task:${k.id}` })
    await updateTaskRaw(k.id, { status_report: { state: 'needs', at: before, rule: 2, now: 'the choice is on the Board' } } as never, { source: 'test' })
  } },
  'another task it points at itself': { place: 'another task', move: async (k) => {
    const root = await worker(`Root of ${k.title}`)
    await turnEnd(root, 'Sign the parish form for every bed?')
    await turnEnd(k, AGAIN, { same: root.id })
    return { now: root.id }
  } },
}

describe('the owner asks the same again, elsewhere or in other words', () => {
  it('every place an ask can be shown has a row here', async () => {
    const { DECISION_SOURCES } = await added<{ DECISION_SOURCES: Record<string, boolean> }>('../../src/core/decision-owner.js')
    const shown = Object.entries(DECISION_SOURCES ?? {}).filter(([, asks]) => asks).map(([source]) => source)
    expect([...new Set(Object.values(MOVES).map((m) => m.place))].sort()).toEqual([...shown, 'another task'].sort())
  })

  for (const [where, { place, move }] of Object.entries(MOVES)) {
    it(`${where}: the follower stays behind it, with nothing of its own on him`, async () => {
      const { keeper, follower, since } = await pair(where.slice(0, 24))
      const { now } = (await move(keeper)) ?? {}
      await settle()
      const k = (await getTask(keeper.id)).user_status
      if (now) expect(k).toMatchObject({ state: 'waiting', sameAsk: { id: now } })
      else if (k?.state === 'needs') expect(k.source).toBe(place)
      // On a card its status does not name while it works on.
      else expect((await openAsksNow())!.open.some((a) => a.node === keeper.id && a.threadId), JSON.stringify(k)).toBe(true)
      await behind(follower, now ?? keeper.id, since)
      expect(sentTo(follower)).toEqual([])
    })
  }

  it('back from a card to its report: a pointer that named the card stays behind the task', async () => {
    const keeper = await worker('Card permit')
    await putCard(keeper.id, card(keeper.id, 'th-90170003', FIRST))
    await asksNothing(keeper, 'needs-you')
    expect((await getTask(keeper.id)).user_status).toMatchObject({ state: 'needs', source: 'thread' })
    const follower = await worker('Card seedlings')
    await turnEnd(follower, MINE, { same: 'th-90170003' })
    expect((await getTask(follower.id)).status_report?.decision_owner).toMatchObject({ taskId: keeper.id, thread: 'th-90170003' })
    const since = cameUp.length
    await turnEnd(keeper, AGAIN)
    await putCard(keeper.id, { ...card(keeper.id, 'th-90170003', FIRST), state: 'answered', closed: { how: 'acked', at: new Date().toISOString(), by: `task:${keeper.id}` } } as OrgThread)
    await settle()
    await behind(follower, keeper.id, since)
    expect(await sameAskQuestionFor(follower.id)).not.toContain('your own ask is before him again')
  })

  it('with the pass that reads it off, nothing is hidden on an ask nobody will read: as before', async () => {
    await setSwitches({ asks_standing_tell: false })
    try {
      const { keeper, follower } = await pair('Off')
      await turnEnd(keeper, AGAIN)
      await onHim(follower)
      expect(await sameAskQuestionFor(follower.id)).toContain('asks him in other words, or something else, now, so your own ask is before him again')
    } finally {
      await setSwitches({ asks_standing_tell: true })
      await vi.waitFor(async () => expect(await standingTellOn()).toBe(true), { timeout: 5000 })
    }
  })
})

/** A pair whose keeper asked again in other words, and the pointer as it was. */
async function moved(name: string) {
  const p = await pair(name)
  await turnEnd(p.keeper, AGAIN)
  await behind(p.follower, p.keeper.id, p.since)
  return { ...p, pointer: (await getTask(p.follower.id)).status_report!.decision_owner! }
}
/** A private keeper, and a follower of another project that left its decision to it: the one may not be told the other's words. */
async function strangers(name: string): Promise<{ keeper: Worker; follower: Worker }> {
  const two = await pair(name)
  await makePrivate(two.keeper)
  await updateTaskRaw(two.follower.id, { project: 'Hedges' } as never, { source: 'test' })
  await settle()
  return two
}
const pass = async () => { const told = await runStandingAsks(); await settle(); return told }
/** One tick of the re-check clock: the pass that reads, then the one that tells an end (needs-recheck.ts). */
const tick = async () => { const told = [...await runStandingAsks(), ...await runStandingEnded()]; await settle(); return told }
const pointerOf = async (t: Worker) => (await getTask(t.id)).status_report?.decision_owner

/** A pair whose follower wrote its ask itself in an earlier turn; `later`: a turn of its ends that names no place, so that write is carried over. */
async function carried(name: string) {
  const keeper = await worker(`${name} permit`)
  await turnEnd(keeper, FIRST)
  const follower = await worker(`${name} seedlings`)
  const r = await call('PUT', `/api/v1/tasks/${follower.id}/report`, { state: 'needs', ask: MINE, same_as: keeper.id, ask_more: 'They stand in the frame. I water them as soon as the permit is there; without it they dry out by Sunday.', user_kind: 'irreversible', user_kind_why: WHY }, follower.sid)
  expect(r.status, r.text).toBe(200)
  await settle()
  const later = async () => {
    const wrote = (await getTask(follower.id)).status_report!
    await updateTaskRaw(follower.id, { status_report: { ...wrote, at: ago(10), turn_ended_at: ago(10), own_write_at: ago(10) } } as never, { source: 'test' })
    await updateSessionRecord(follower.sid, { turnEnds: { prev: ago(9), last: new Date().toISOString() } } as never)
    await turnEnd(follower, MINE)
  }
  return { keeper, follower, pointer: await pointerOf(follower), later }
}

describe('whether it is still the same decision is read by the pass', () => {
  it('the same: the pointer names the ask of now, once, and nobody is told', async () => {
    const { keeper, follower, since, pointer } = await moved('Same')
    const inputs: string[] = []
    setMeaningJudgeOverride(async (input) => { inputs.push(input); return 'SAME: 1' })
    expect(await pass()).toEqual([])
    // Not one word in common, and read all the same: its session named that task.
    expect(inputs.some((x) => x.includes(MINE) && x.includes(AGAIN))).toBe(true)
    const next = await pointerOf(follower)
    expect(next).toMatchObject({ taskId: keeper.id, decisionId: (await getTask(keeper.id)).status_report!.ask_id, askKey: askKey(AGAIN) })
    expect(next!.decisionId).not.toBe(pointer.decisionId)
    expect(next!.thread).toBeUndefined()
    inputs.length = 0
    expect(await pass()).toEqual([])
    expect(inputs).toEqual([])
    expect(await pointerOf(follower)).toEqual(next)
    await behind(follower, keeper.id, since)
    expect(sentTo(follower)).toEqual([])
  })

  for (const hidden of ['keeper', 'follower'] as const) {
    it(`two tasks of one project and the ${hidden} private: read all the same, and the pointer follows`, async () => {
      const { keeper, follower, since } = await pair(`Private ${hidden}`)
      await makePrivate(hidden === 'keeper' ? keeper : follower)
      await turnEnd(keeper, AGAIN)
      setMeaningJudgeOverride(async () => 'SAME: 1')
      for (let i = 0; i < 4; i++) expect(await pass()).toEqual([])
      const ref = await pointerOf(follower)
      expect(ref).toMatchObject({ taskId: keeper.id, askKey: askKey(AGAIN) })
      expect(ref!.apart).toBeUndefined()
      await behind(follower, keeper.id, since)
      expect(sentTo(follower)).toEqual([])
    })
  }

  it('one that may not be told the other\'s words is not read against them: no verdict', async () => {
    const { keeper, follower } = await strangers('Unread strangers')
    await turnEnd(keeper, AGAIN)
    const inputs: string[] = []
    setMeaningJudgeOverride(async (input) => { inputs.push(input); return 'SAME: 1' })
    for (let i = 0; i < 2; i++) expect(await pass()).toEqual([])
    expect(await pass()).toEqual([follower.id])
    expect(inputs.filter((x) => x.includes(AGAIN))).toEqual([])
    expect(await pointerOf(follower)).toMatchObject({ apart: 'unread' })
    for (const words of [keeper.title, AGAIN]) expect(sentTo(follower)[0]).not.toContain(words)
  })

  it('of two asks of the owner, the pointer names the one that was read as the same', async () => {
    const { keeper, follower, since } = await pair('Two')
    await turnEnd(keeper, OTHER)
    await putCard(keeper.id, card(keeper.id, 'th-90170004', AGAIN))
    await settle()
    setMeaningJudgeOverride(async (input) => { const line = input.split('\n').find((x) => x.includes(AGAIN) && /^\d+\. /.test(x)); return line ? `SAME: ${line.split('.')[0]}` : 'NONE' })
    expect(await pass()).toEqual([])
    expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, decisionId: 'ask-90170004' })
    await behind(follower, keeper.id, since)
  })

  it('another decision: its own ask is his again and it is told once; naming the task again puts it back', async () => {
    const { keeper, follower } = await moved('Other')
    expect(await pass()).toEqual([follower.id])
    await onHim(follower)
    const notes = sentTo(follower)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(`You left your decision to "${keeper.title}" (${keeper.id}). It asks him another decision now: "${AGAIN}".`)
    expect(notes[0]).toContain(`If that task does ask your decision, report needs with same_as ${keeper.id} once more; else keep yours only if you still need it.`)
    expect(await pass()).toEqual([])
    // The owner says it in yet other words: its own ask stays his, with no second note.
    await turnEnd(keeper, 'Who signs for water when the parish clerk is on leave next week?')
    expect(await pass()).toEqual([])
    await onHim(follower)
    expect(sentTo(follower)).toHaveLength(1)
    // Its turn ends with its own ask, naming nobody: still his, and nothing is said about the old pointer.
    await turnEnd(follower, MINE)
    await onHim(follower)
    expect(await pointerOf(follower)).toBeUndefined()
    await turnEnd(follower, MINE, { same: keeper.id })
    await behind(follower, keeper.id, cameUp.length)
    expect(sentTo(follower)).toHaveLength(1)
  })

  it('its own ask, his again before its next turn, is on his Needs you with its buttons, though it gets no card of its own', async () => {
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
    expect(await pass()).toEqual([follower.id])
    await onHim(follower)
    const items = ((await getTask(follower.id)).user_status?.actions ?? []).filter((a) => a.kind === 'ask')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ summary: MINE, options: [{ label: 'Renew it today' }, { label: 'Give the seedlings away' }] })
    expect((await openAsksNow())!.open.filter((a) => a.node === follower.id)).toHaveLength(1)
  })

  it('more changed asks than the calls of a pass: one that was not read yet is no try of it', async () => {
    const { keeper, follower } = await pair('Queue')
    const waiting = [follower]
    for (const ask of ['Shall the bean poles stay up over winter?', 'Which leeks go to the kitchen first?', 'Do the onions hang in the barn or the loft?', 'Who takes the turnip seed home?']) {
      const f = await worker(ask.slice(0, 20))
      await turnEnd(f, ask, { same: keeper.id })
      waiting.push(f)
    }
    await turnEnd(keeper, AGAIN)
    setMeaningJudgeOverride(async () => { throw new Error('no model') })
    for (let i = 0; i < 4; i++) await pass()
    const apart = await Promise.all(waiting.map(async (f) => !!(await pointerOf(f))?.apart))
    // Three of them had their three tries by now; the other two had one at most.
    expect(apart.filter(Boolean)).toHaveLength(3)
  }, 120_000)

  it('no verdict: it stays behind for three passes, then asks him itself and is told that nobody could say', async () => {
    const { keeper, follower, since } = await moved('Unread')
    setMeaningJudgeOverride(async () => { throw new Error('no model') })
    for (let i = 0; i < 2; i++) {
      expect(await pass()).toEqual([])
      await behind(follower, keeper.id, since)
    }
    expect(await pass()).toEqual([follower.id])
    await onHim(follower)
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain(`It asks him in other words now, and it could not be read whether that is still yours: "${AGAIN}".`)
    expect(await pass()).toEqual([])
  })

  it('a note that did not go is sent by the next pass, once; its own ask is his meanwhile', async () => {
    const { follower } = await moved('Lost note')
    failFor.sid = follower.sid
    expect(await pass()).toEqual([])
    await onHim(follower)
    expect(await pointerOf(follower)).toMatchObject({ apart: 'other' })
    expect((await pointerOf(follower))!.told_at).toBeUndefined()
    // Until then its next turn's status question says why.
    expect(await sameAskQuestionFor(follower.id)).toContain('asks him another decision now, so your own ask is before him again')
    expect(await pass()).toEqual([follower.id])
    expect(await pass()).toEqual([])
    expect(sentTo(follower)).toHaveLength(1)
  })

  it('a note of no verdict that did not go says the same when it is sent again: nobody could say, never another decision', async () => {
    const { follower } = await moved('Lost unread')
    setMeaningJudgeOverride(async () => { throw new Error('no model') })
    for (let i = 0; i < 2; i++) expect(await pass()).toEqual([])
    failFor.sid = follower.sid
    expect(await pass()).toEqual([])
    await onHim(follower)
    expect(await pointerOf(follower)).toMatchObject({ apart: 'unread' })
    const why = 'and it could not be read whether that is still yours'
    const line = await sameAskQuestionFor(follower.id)
    expect(line).toContain(why)
    expect(line).not.toContain('another decision now')
    expect(await pass()).toEqual([follower.id])
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain(why)
    expect(sentTo(follower)[0]).not.toContain('another decision now')
  })

  it('the owner runs one long turn while its new question stands: it is read all the same', async () => {
    const { keeper, follower } = await pair('Long turn')
    await turnEnd(keeper, OTHER)
    await updateSessionRecord(keeper.sid, { process_status: 'running' } as never)
    await settle()
    expect((await getTask(keeper.id)).user_status).toMatchObject({ state: 'working' })
    await behind(follower, keeper.id, cameUp.length)
    expect(await pass()).toEqual([follower.id])
    await onHim(follower)
  })

  it('in the middle of its turn it is told nothing, and its pointer stays as it is', async () => {
    const { follower, pointer } = await moved('In a turn')
    await updateSessionRecord(follower.sid, { process_status: 'running' } as never)
    expect(await pass()).toEqual([])
    expect(await pointerOf(follower)).toEqual(pointer)
    await updateSessionRecord(follower.sid, { process_status: 'idle' } as never)
    expect(await pass()).toEqual([follower.id])
  })

  it('its own ask carried over a turn end that names no place never moves the pointer unread', async () => {
    const { keeper, follower, pointer, later } = await carried('Carried')
    await turnEnd(keeper, AGAIN)
    await later()
    expect(await pointerOf(follower)).toEqual(pointer)
    await behind(follower, keeper.id, cameUp.length)
    // Told it is another decision, the same turn end leaves its own ask his.
    expect(await pass()).toEqual([follower.id])
    await later()
    await onHim(follower)
    expect(await pointerOf(follower)).toBeUndefined()
  })
})

/** Every kind of place a mark of the pass names (StandingAsk: a card, or with no card a task's status), and how it asks him again. */
const MARKED: Record<string, { card?: string; ask: (k: Worker) => Promise<unknown>; again: (k: Worker) => Promise<unknown> }> = {
  'a card': {
    card: 'th-90170101',
    ask: (k) => putCard(k.id, card(k.id, 'th-90170101', FIRST)),
    // Filed again while it asks: another question, new facts, a new id.
    again: (k) => putCard(k.id, { ...card(k.id, 'th-90170101', AGAIN), askId: 'ask-90170199', reply: 'The office closes early this week.' } as OrgThread),
  },
  'a task\'s status ask': { ask: (k) => turnEnd(k, FIRST), again: (k) => turnEnd(k, AGAIN) },
}

type Side = 'keeper' | 'follower'
/** The user's private mark on one of the two: never sent to the service its project syncs to. */
const makePrivate = (t: Worker) => updateTaskRaw(t.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(5) } } as never, { source: 'test' })

/** A keeper of the Orchard that asks him, and a follower of the Allotment that the pass told to leave it there, and did. `hidden`: both of the Orchard instead, each of a team of its own, and that one private. */
async function marked(where: string, hidden?: Side) {
  const place = MARKED[where]!
  const keeper = await worker('Parish form', { project: 'Orchard', ...(hidden ? {} : { parent: orchard }) })
  if (hidden === 'keeper') await makePrivate(keeper)
  await place.ask(keeper)
  await settle()
  const follower = await (hidden ? worker('Watering', { project: 'Orchard' }) : worker('Watering'))
  if (hidden === 'follower') await makePrivate(follower)
  await turnEnd(follower, FIRST)
  expect(await tick()).toEqual([follower.id])
  await turnEnd(follower, FIRST, { same: keeper.id })
  expect((await getTask(follower.id)).status_report?.decision_owner).toMatchObject({ taskId: keeper.id, standing: expect.any(String) })
  sent.length = 0
  const since = cameUp.length
  await behind(follower, keeper.id, since)
  return { place, keeper, follower, since }
}
const markOf = async (t: Worker) => (await getTask(t.id)).standing_asks!.at(-1)!
const noModel = async () => { throw new Error('no model') }

describe('a place of another team the pass told it to leave the decision to, asking again', () => {
  for (const where of Object.keys(MARKED)) {
    it(`${where}, other words and a new id: not told as ended before it was read; another decision, and it is told once and asks him itself`, async () => {
      const { place, keeper, follower, since } = await marked(where)
      setMeaningJudgeOverride(noModel)
      await place.again(keeper)
      await settle()
      expect(await tick()).toEqual([])
      expect(sentTo(follower)).toEqual([])
      expect((await markOf(follower)).ended).toBeUndefined()
      await behind(follower, keeper.id, since)

      setMeaningJudgeOverride(async () => 'NONE')
      expect(await tick()).toEqual([follower.id])
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain(`That place asks him another decision now: "${AGAIN}".`)
      expect((await markOf(follower)).ended).toBeTruthy()
      await onHim(follower, FIRST)
      expect(await tick()).toEqual([])
      expect(sentTo(follower)).toHaveLength(1)
    })

    it(`${where}: the same decision, so nobody is told, the mark holds the ask of now, and his answer to it reaches the task once`, async () => {
      const { place, keeper, follower, since } = await marked(where)
      await place.again(keeper)
      await settle()
      const inputs: string[] = []
      setMeaningJudgeOverride(async (input) => { inputs.push(input); return 'SAME: 1' })
      expect(await tick()).toEqual([])
      // What that place asked then against what it asks now, and not a word of the follower's.
      expect(inputs.some((x) => x.includes(FIRST) && x.includes(AGAIN))).toBe(true)
      expect(await markOf(follower)).toMatchObject({ said: FIRST, key: askKey(AGAIN) })
      inputs.length = 0
      expect(await tick()).toEqual([])
      expect(inputs).toEqual([])
      await behind(follower, keeper.id, since)
      expect(sentTo(follower)).toEqual([])

      if (place.card) {
        await replyOnThread({ viewer: keeper.id, node: keeper.id, threadId: place.card, text: 'Signed this morning', askId: 'ask-90170199', by: 'human', at: new Date().toISOString() })
      } else {
        const a = { key: askKey(AGAIN), ask: AGAIN, text: 'Signed this morning', by: 'human', byTitle: 'The user', at: new Date().toISOString() }
        await updateTaskRaw(keeper.id, { ask_answered: a, asks_answered: [a] } as never, { source: 'test' })
        await asksNothing(keeper)
      }
      await tick()
      await tick()
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain('Signed this morning')
      expect(cameUp.slice(since)).not.toContain(follower.id)
    })

    it(`${where}: no verdict in three passes, so it is told that nobody could say and asks him itself`, async () => {
      const { place, keeper, follower, since } = await marked(where)
      setMeaningJudgeOverride(noModel)
      await place.again(keeper)
      await settle()
      for (let i = 0; i < 2; i++) {
        expect(await tick()).toEqual([])
        await behind(follower, keeper.id, since)
      }
      expect(await tick()).toEqual([follower.id])
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain(`That place asks him in other words now, and it could not be read whether that is still the decision you left to it: "${AGAIN}".`)
      expect(sentTo(follower)[0]).not.toContain('another decision')
      await onHim(follower, FIRST)
      expect(await tick()).toEqual([])
    })
  }

  for (const where of Object.keys(MARKED)) {
    for (const hidden of ['keeper', 'follower'] as const) {
      it(`${where}, two tasks of one project and the ${hidden} private: asked in other words it is read, and still followed`, async () => {
        const { place, keeper, follower, since } = await marked(where, hidden)
        await place.again(keeper)
        await settle()
        setMeaningJudgeOverride(async () => 'SAME: 1')
        for (let i = 0; i < 4; i++) expect(await tick()).toEqual([])
        const mark = await markOf(follower)
        expect(mark).toMatchObject({ said: FIRST, key: askKey(AGAIN) })
        expect([mark.apart, mark.ended]).toEqual([undefined, undefined])
        await behind(follower, keeper.id, since)
        expect(sentTo(follower)).toEqual([])
      })
    }
  }

  it('a task\'s status ask, in one long turn while its new question stands: it is read all the same', async () => {
    const { place, keeper, follower } = await marked('a task\'s status ask')
    await place.again(keeper)
    await updateSessionRecord(keeper.sid, { process_status: 'running' } as never)
    await settle()
    expect((await getTask(keeper.id)).user_status).toMatchObject({ state: 'working' })
    expect(await tick()).toEqual([follower.id])
    await onHim(follower, FIRST)
  })

  it('the end note did not go: its own ask is his meanwhile, and the next pass sends it, once', async () => {
    const { place, keeper, follower } = await marked('a card')
    await place.again(keeper)
    failFor.sid = follower.sid
    expect(await tick()).toEqual([])
    await onHim(follower, FIRST)
    expect((await markOf(follower)).ended).toBeUndefined()
    expect(await tick()).toEqual([follower.id])
    expect(await tick()).toEqual([])
    expect(sentTo(follower)).toHaveLength(1)
  })

  it('he wrote on the card before it was filed again: read first, and only when it asks another decision is the task sent to his words', async () => {
    const { place, keeper, follower, since } = await marked('a card')
    const r = await call('POST', `/api/v1/tasks/${keeper.id}/threads`, { text: 'Does the office need my passport for this?', thread: place.card })
    expect(r.status, r.text).toBeLessThan(300)
    const said = (await readThreads(keeper.id)).threads.find((t) => t.id === place.card)!.messages
    expect(said.length).toBeGreaterThan(0)
    await putCard(keeper.id, { ...card(keeper.id, place.card!, AGAIN), askId: 'ask-90170199', messages: said } as OrgThread)
    await settle()
    setMeaningJudgeOverride(noModel)
    expect(await tick()).toEqual([])
    await behind(follower, keeper.id, since)
    setMeaningJudgeOverride(async () => 'NONE')
    expect(await tick()).toEqual([follower.id])
    expect(sentTo(follower)[0]).toContain('he wrote on that card')
  })
})

/** His answer to `ask` recorded on the task, which then works on. */
async function answered(keeper: Worker, ask: string): Promise<void> {
  const a = { key: askKey(ask), ask, text: 'Signed this morning', by: 'human', byTitle: 'The user', at: new Date(Date.now() + 120_000).toISOString() }
  await updateTaskRaw(keeper.id, { ask_answered: a, asks_answered: [a] } as never, { source: 'test' })
  await asksNothing(keeper)
}
const spokeIn = (t: Worker) => updateSessionRecord(t.sid, hisChat(new Date(Date.now() + 120_000).toISOString()) as never)
const closeCard = async (k: Worker, id: string) => {
  const open = (await readThreads(k.id)).threads.find((t) => t.id === id)!
  await putCard(k.id, { ...open, state: 'answered', closed: { how: 'acked', at: new Date().toISOString(), by: `task:${k.id}` } } as OrgThread)
  await settle()
}
/** Several ticks of the whole clock: the reads, the ends and what is sent again. */
const clock = async (times = 4) => { for (let i = 0; i < times; i++) { await tick(); await runCardAnswers(); await settle() } }

const HIS_CARD = 'th-90170301'
/**
 * Every way the new question of the owner ends. `ask`: how it comes to ask it; `end`: how that ends;
 * `his`: he answered it. While nobody read whether it is the follower's decision, none of them answers
 * the follower: its own ask is his again. A new way that tells it "answered" unread fails here, and a new
 * kind of evidence in the fold itself in tests/core/fold-unread-guard.test.ts.
 */
const ENDS: Record<string, { ask: (k: Worker) => Promise<unknown>; end: (k: Worker) => Promise<unknown>; his?: true }> = {
  'his answer recorded on it': { ask: (k) => turnEnd(k, OTHER), end: (k) => answered(k, OTHER), his: true },
  'his words in its chat': { ask: (k) => turnEnd(k, OTHER), end: async (k) => { await spokeIn(k); await asksNothing(k, 'working', null) }, his: true },
  'his answer on its card': {
    ask: async (k) => { await putCard(k.id, card(k.id, HIS_CARD, OTHER)); await asksNothing(k) },
    end: async (k) => {
      await replyOnThread({ viewer: k.id, node: k.id, threadId: HIS_CARD, text: 'Yes, tar it', askId: 'ask-90170301', by: 'human', at: new Date(Date.now() + 120_000).toISOString() })
      await closeCard(k, HIS_CARD)
    },
    his: true,
  },
  'the first one withdrawn while another card of it is open, then his words in its chat': {
    ask: async (k) => { await putCard(k.id, card(k.id, HIS_CARD, OTHER)); await settle(); await asksNothing(k) },
    end: async (k) => { await spokeIn(k); await closeCard(k, HIS_CARD) },
    his: true,
  },
  'taken back without a word of his': { ask: (k) => turnEnd(k, OTHER), end: (k) => asksNothing(k) },
  'complete without a word of his': { ask: (k) => turnEnd(k, OTHER), end: async (k) => { await updateTaskRaw(k.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' }); await settle() } },
}

describe('the new question of the owner ends', () => {
  for (const [how, { ask, end, his }] of Object.entries(ENDS)) {
    it(`${how}, before anybody read it: the follower's own ask is his again, and it is told so once, never that it was answered`, async () => {
      const { keeper, follower } = await pair('Unjudged')
      await updateSessionRecord(follower.sid, { process_status: 'stopped' } as never)
      await ask(keeper)
      await settle()
      await behind(follower, keeper.id, cameUp.length)
      expect((await getTask(follower.id)).user_status?.sameAsk).toMatchObject({ ask: OTHER, unread: true })
      await end(keeper)
      await settle()
      await onHim(follower)
      expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, apart: 'ended', told_at: expect.any(String) })
      const notes = sentTo(follower)
      expect(notes).toHaveLength(1)
      expect(notes[0]).toContain(`You left your decision to "${keeper.title}" (${keeper.id}). It asked him something else since: "${OTHER}". That ended before Walnut read whether it was your decision.`)
      expect(notes[0]).toContain(`Read what he wrote there (task_history ${keeper.id})`)
      expect(notes[0]).not.toMatch(/answered there|do not ask/)
      await clock()
      await onHim(follower)
      expect(sentTo(follower)).toHaveLength(1)
    })

    it(`${how}, once it was read as the same decision: ${his ? 'the follower is told he answered it, once' : 'its own ask is his again with no note, and its next question says why'}`, async () => {
      const { keeper, follower, since } = await pair('Judged')
      await updateSessionRecord(follower.sid, { process_status: 'stopped' } as never)
      await ask(keeper)
      await settle()
      setMeaningJudgeOverride(async () => 'SAME: 1')
      expect(await pass()).toEqual([])
      expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, askKey: askKey(OTHER) })
      await behind(follower, keeper.id, since)
      expect((await getTask(follower.id)).user_status?.sameAsk?.unread).toBeUndefined()
      await end(keeper)
      await settle()
      await clock()
      if (his) {
        expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, answered: true } })
        expect(sentTo(follower)).toHaveLength(1)
        expect(sentTo(follower)[0]).toContain('it was answered there')
        expect(cameUp.slice(since)).not.toContain(follower.id)
      } else {
        await onHim(follower)
        expect(sentTo(follower)).toEqual([])
        expect(await sameAskQuestionFor(follower.id)).toContain('so your own ask is before him again: keep it only if you still need it.')
      }
    })
  }

  it('read as the same and answered in the same breath, before the status was written again: that is his answer', async () => {
    const { keeper, follower, since } = await moved('Same breath')
    setMeaningJudgeOverride(async () => 'SAME: 1')
    await runStandingAsks()
    expect((await getTask(follower.id)).user_status?.sameAsk).toMatchObject({ unread: true })
    const a = { key: askKey(AGAIN), ask: AGAIN, text: 'Signed this morning', by: 'human', byTitle: 'The user', at: new Date(Date.now() + 120_000).toISOString() }
    await updateTaskRaw(keeper.id, { ask_answered: a, asks_answered: [a] } as never, { source: 'test' })
    await settle()
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { answered: true } })
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

  it('read as the same and taken back in the same breath: nothing is told as unread', async () => {
    const { keeper, follower } = await moved('Same breath, gone')
    setMeaningJudgeOverride(async () => 'SAME: 1')
    await runStandingAsks()
    await asksNothing(keeper)
    await onHim(follower)
    await clock(2)
    expect(sentTo(follower)).toEqual([])
    expect((await pointerOf(follower))?.apart).toBeUndefined()
  })

  it('back to the first question after his words to the other one: those words are no answer to the first', async () => {
    const { keeper, follower } = await pair('Back')
    await turnEnd(keeper, OTHER)
    // After the fold on the first one, and before the pass that finds it again (settle runs a minute ahead).
    await updateSessionRecord(keeper.sid, hisChat(new Date(Date.now() + 60_000).toISOString()) as never)
    await turnEnd(keeper, FIRST)
    await behind(follower, keeper.id, cameUp.length)
    await asksNothing(keeper)
    await onHim(follower)
    expect(sentTo(follower)).toEqual([])
  })

  it('answered there, in its new words: the follower is told once, though its session is stopped', async () => {
    const { keeper, follower, since } = await moved('Answered')
    setMeaningJudgeOverride(async () => 'SAME: 1')
    await pass()
    await updateSessionRecord(follower.sid, { process_status: 'stopped' } as never)
    failFor.sid = follower.sid
    await answered(keeper, AGAIN)
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, answered: true } })
    expect(sentTo(follower)).toEqual([])
    // That send failed: the clock sends it, once.
    expect(await runCardAnswers()).toEqual([follower.id])
    expect(await runCardAnswers()).toEqual([])
    await pass()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('The user answered it for the user: "Signed this morning".')
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })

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
    expect(why).toBe(`You had left this decision to task ${keeper.id} (task_get ${keeper.id} reads it). That task asks him nothing now, so your own ask is before him again: keep it only if you still need it.`)
    expect(await reads(why, follower)).toContain('digging the next bed')
  })

  it('the note that it ended unread did not go: the next pass sends it, once', async () => {
    const { keeper, follower } = await moved('Lost end')
    failFor.sid = follower.sid
    await asksNothing(keeper)
    await onHim(follower)
    expect(sentTo(follower)).toEqual([])
    expect(await sameAskQuestionFor(follower.id)).toContain('asked him something else since, which ended before it was read whether that was yours, so your own ask is before him again')
    expect(await pass()).toEqual([follower.id])
    expect(await pass()).toEqual([])
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('That ended before Walnut read whether it was your decision.')
  })

  it('he answered the first one, that note did not go, and the owner asks its next decision: his answer is told, and the question never comes back to him', async () => {
    const { keeper, follower, since } = await pair('Next decision')
    failFor.sid = follower.sid
    await answered(keeper, FIRST)
    expect(sentTo(follower)).toEqual([])
    await turnEnd(keeper, OTHER)
    // The reads first, as when the clock starts both at once and the resend comes second.
    await pass()
    expect(sentTo(follower)).toEqual([])
    await clock()
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { answered: true } })
    expect((await pointerOf(follower))?.apart).toBeUndefined()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('The user answered it for the user: "Signed this morning".')
    expect(cameUp.slice(since)).not.toContain(follower.id)
  })
})

/** He wrote in the owner's chat while it asked the pointed one: after the fold on it, and before the pass that finds its next ask (settle runs a minute ahead). */
const wroteFirst = (k: Worker) => updateSessionRecord(k.sid, hisChat(new Date(Date.now() + 60_000).toISOString()) as never)

describe('he writes something in the owner\'s chat, and the owner then asks in other words', () => {
  for (const stopped of [false, true]) {
    const who = stopped ? 'its session stopped' : 'its session there'
    it(`read as the same: the follower keeps waiting and hears nothing, until he answers it (${who})`, async () => {
      const { keeper, follower, since } = await pair('Asked back')
      if (stopped) await updateSessionRecord(follower.sid, { process_status: 'stopped' } as never)
      await wroteFirst(keeper)
      await turnEnd(keeper, AGAIN)
      await behind(follower, keeper.id, since)
      expect((await getTask(follower.id)).user_status?.sameAsk).toMatchObject({ ask: AGAIN, unread: true })
      expect((await getTask(follower.id)).user_status?.sameAsk?.answered).toBeUndefined()
      setMeaningJudgeOverride(async () => 'SAME: 1')
      await clock()
      expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, askKey: askKey(AGAIN) })
      expect((await getTask(follower.id)).user_status?.sameAsk?.answered).toBeUndefined()
      expect(sentTo(follower)).toEqual([])
      await answered(keeper, AGAIN)
      await clock()
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain('The user answered it for the user: "Signed this morning".')
      expect(cameUp.slice(since)).not.toContain(follower.id)
    })

    it(`read as another decision: his words were about the first one, so the follower is told it was answered there, once (${who})`, async () => {
      const { keeper, follower, since } = await pair('Asked another')
      if (stopped) await updateSessionRecord(follower.sid, { process_status: 'stopped' } as never)
      await wroteFirst(keeper)
      await turnEnd(keeper, OTHER)
      expect(sentTo(follower)).toEqual([])
      // It says that in other words once more before anybody read it: his words are still about the first one.
      await turnEnd(keeper, 'Tar on the roof of the old shed, yes or no, while the nights are still mild?')
      expect(sentTo(follower)).toEqual([])
      failFor.sid = follower.sid
      await clock()
      expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, ask: FIRST, answered: true } })
      expect(sentTo(follower)).toHaveLength(1)
      expect(sentTo(follower)[0]).toContain(`("${FIRST}")`)
      expect(sentTo(follower)[0]).toContain('it was answered there')
      expect(cameUp.slice(since)).not.toContain(follower.id)
    })
  }

  it('no verdict: its own ask is his again after three passes, and it is never said to be answered', async () => {
    const { keeper, follower } = await pair('Asked, no model')
    await wroteFirst(keeper)
    await turnEnd(keeper, AGAIN)
    setMeaningJudgeOverride(noModel)
    await clock()
    await onHim(follower)
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('it could not be read whether that is still yours')
  })

  it('the owner worked on first, and the note of his words did not go: its next ask is read before anything is told', async () => {
    const { keeper, follower, since } = await pair('Asked, lost')
    await wroteFirst(keeper)
    failFor.sid = follower.sid
    await asksNothing(keeper)
    expect((await getTask(follower.id)).user_status?.sameAsk).toMatchObject({ answered: true })
    await turnEnd(keeper, AGAIN)
    await behind(follower, keeper.id, since)
    setMeaningJudgeOverride(async () => 'SAME: 1')
    await clock()
    expect(sentTo(follower)).toEqual([])
    expect((await getTask(follower.id)).user_status?.sameAsk?.answered).toBeUndefined()
  })
})

const teamStop = (members: Worker[]) => updateTaskRaw(lead, { team_stop: members.length ? { at: new Date().toISOString(), members: members.map((m) => ({ id: m.id })) } : null } as never, { source: 'test' })

describe('a task the pass does not read is not kept behind a question nobody will read', () => {
  it('of a team he stopped: its own ask is before him, with no note; back at work it waits again, and is read', async () => {
    const { keeper, follower, pointer, later } = await carried('Stopped')
    try {
      await teamStop([follower])
      await turnEnd(keeper, OTHER)
      await onHim(follower)
      await clock()
      await onHim(follower)
      // Its turn ends all the same: the pointer never moves to the question nobody read.
      await later()
      expect(await pointerOf(follower)).toEqual(pointer)
      await onHim(follower)
      expect(sentTo(follower)).toEqual([])
    } finally { await teamStop([]) }
    await settle()
    expect((await getTask(follower.id)).user_status?.sameAsk).toMatchObject({ ask: OTHER, unread: true })
    expect(await pass()).toEqual([follower.id])
    await onHim(follower)
    expect(sentTo(follower)).toHaveLength(1)
  })

  it('its team is stopped while it waits on such a question: its own ask is before him, and nothing is said to have ended', async () => {
    const { follower } = await moved('Stopped later')
    try {
      await teamStop([follower])
      await settle()
      await clock()
      await onHim(follower)
      expect(sentTo(follower)).toEqual([])
      expect((await pointerOf(follower))?.apart).toBeUndefined()
    } finally { await teamStop([]) }
  })

  it('of a stopped team, and he wrote in the owner\'s chat before it asked in other words: not said to be answered', async () => {
    const { keeper, follower } = await pair('Stopped, asked back')
    try {
      await teamStop([follower])
      await wroteFirst(keeper)
      await turnEnd(keeper, AGAIN)
      await clock()
      await onHim(follower)
      expect(sentTo(follower)).toEqual([])
    } finally { await teamStop([]) }
  })

  it('a lead while the org is off: its question is its own again', async () => {
    const org = await import('../../src/core/org/org-enabled.js')
    const keeper = await worker('Org permit')
    await turnEnd(keeper, FIRST)
    const node = { id: lead, sid: await newSession(lead) }
    try {
      await turnEnd(node, MINE, { same: keeper.id })
      expect((await getTask(lead)).user_status).toMatchObject({ sameAsk: { id: keeper.id } })
      org._resetOrgEnabledForTesting(false)
      await turnEnd(keeper, OTHER)
      await clock()
      expect((await getTask(lead)).user_status?.sameAsk).toBeUndefined()
      expect((await getTask(lead)).user_status?.chatAsk).toBe(MINE)
      expect(sentTo(node)).toEqual([])
    } finally {
      org._resetOrgEnabledForTesting(true)
      await updateTaskRaw(lead, { status_report: null, session_id: null } as never, { source: 'test' })
      await updateSessionRecord(node.sid, { archived: true, process_status: 'stopped' } as never)
    }
  })
})

describe('the one in between left it to a place of another team, where he only wrote', () => {
  for (const where of Object.keys(MARKED)) {
    it(`${where}: the one in between is sent to his words, and the last one is not told they were an answer`, async () => {
      const { place, keeper, follower: middle } = await marked(where)
      const last = await worker('Nets')
      await turnEnd(last, 'The nets go up only once the beds are wet.', { same: middle.id })
      await behind(last, middle.id, cameUp.length)
      if (place.card) {
        await putCard(keeper.id, { ...card(keeper.id, place.card, OTHER), askId: 'ask-90170199' } as OrgThread)
        await settle()
        await replyOnThread({ viewer: keeper.id, node: keeper.id, threadId: place.card, text: 'Yes, tar it', askId: 'ask-90170199', by: 'human', at: new Date(Date.now() + 120_000).toISOString() })
        await closeCard(keeper, place.card)
      } else {
        await turnEnd(keeper, OTHER)
        await spokeIn(keeper)
        await asksNothing(keeper, 'needs-you')
      }
      await clock()
      expect(sentTo(middle)).toHaveLength(1)
      expect(sentTo(middle)[0]).toContain('Read what he wrote first')
      expect(sentTo(last)).toEqual([])
      await onHim(last, 'The nets go up only once the beds are wet.')
      expect(await sameAskQuestionFor(last.id)).toContain('so your own ask is before him again')
      // The one in between asks it itself: the last one waits on it once more.
      await turnEnd(middle, FIRST)
      await behind(last, middle.id, cameUp.length)
    })
  }
})

describe('chains and older records', () => {
  it('a chain to a card of the lead: the middle one asks again in other words, and the last stays behind', async () => {
    await putCard(lead, card(lead, 'th-90170005', 'Renew every permit of the allotment for next year?'))
    const middle = await worker('Chain permit')
    await turnEnd(middle, FIRST, { same: 'th-90170005' })
    const last = await worker('Chain seedlings')
    await turnEnd(last, MINE, { same: middle.id })
    const since = cameUp.length
    await updateTaskRaw(last.id, { status_report: { ...(await getTask(last.id)).status_report, same_as: middle.id, decision_owner: { taskId: middle.id, decisionId: (await getTask(middle.id)).status_report!.ask_id, askKey: askKey(FIRST) } } } as never, { source: 'test' })
    await settle()
    await behind(last, lead, since)
    await turnEnd(middle, AGAIN, { same: 'th-90170005' })
    await behind(middle, lead, since)
    await behind(last, lead, since)
    await putCard(lead, { ...card(lead, 'th-90170005', 'Renew every permit of the allotment for next year?'), state: 'answered', closed: { how: 'acked', at: new Date().toISOString(), by: `task:${lead}` } } as OrgThread)
  })

  it('a middle task found apart asks him itself, and the one behind it waits on it', async () => {
    const { keeper, follower: middle } = await pair('Middle')
    const last = await worker('Middle nets')
    await turnEnd(last, 'The nets go up only once the beds are wet.', { same: middle.id })
    // Named at the middle one, as a pointer bound before that one gave way to the keeper.
    await updateTaskRaw(last.id, { status_report: { ...(await getTask(last.id)).status_report, same_as: middle.id, decision_owner: { taskId: middle.id, decisionId: (await getTask(middle.id)).status_report!.ask_id, askKey: askKey(MINE) } } } as never, { source: 'test' })
    await turnEnd(keeper, AGAIN)
    await behind(last, keeper.id, cameUp.length)
    expect(await pass()).toEqual([middle.id])
    await onHim(middle)
    await behind(last, middle.id, cameUp.length)
  })

  /** last waits on middle, which later left its decision to root; root then asks another one. */
  async function chain(name: string) {
    const root = await worker(`${name} root`)
    await turnEnd(root, 'Sign the parish form for every bed?')
    const middle = await worker(`${name} middle`)
    await turnEnd(middle, FIRST)
    const last = await worker(`${name} last`)
    await turnEnd(last, MINE, { same: middle.id })
    await turnEnd(middle, FIRST, { same: root.id })
    await behind(last, root.id, cameUp.length)
    return { root, middle, last }
  }
  /** Every reason the pass has not to read the task in between. */
  const UNREAD_HOP: Record<string, (middle: Worker) => Promise<unknown>> = {
    'he snoozed it': (m) => updateTaskRaw(m.id, { start_date: '2099-01-01' } as never, { source: 'test' }),
    'it is of a team he stopped': (m) => teamStop([m]),
    'it is in one long turn': (m) => updateSessionRecord(m.sid, { process_status: 'running' } as never),
  }
  for (const [why, hold] of Object.entries(UNREAD_HOP)) {
    for (const verdict of ['NONE', 'SAME: 1']) {
      it(`the one in between is not read (${why}): the last one is read itself by the second pass (${verdict})`, async () => {
        const { root, middle, last } = await chain('Held')
        try {
          await hold(middle)
          await turnEnd(root, OTHER)
          await behind(last, root.id, cameUp.length)
          setMeaningJudgeOverride(async () => verdict)
          await pass()
          await pass()
          if (verdict === 'NONE') {
            await onHim(last)
            expect(sentTo(last)).toHaveLength(1)
            expect(sentTo(last)[0]).toContain(`You left your decision to "${middle.title}" (${middle.id}), which waits on "${root.title}" (${root.id}). It asks him another decision now: "${OTHER}".`)
            expect(sentTo(last)[0]).toContain(`same_as ${root.id} once more`)
          } else {
            await behind(last, root.id, cameUp.length)
            expect((await getTask(last.id)).user_status?.sameAsk?.unread).toBeUndefined()
            // The one in a turn has its own pointer put right all the same, so the last one's still holds.
            if (why !== 'it is in one long turn') expect(await pointerOf(last)).toMatchObject({ taskId: root.id, askKey: askKey(OTHER) })
          }
        } finally {
          await teamStop([])
        }
      })
    }
  }

  it('a pointer an older Walnut stored, with no id and no time, reads and follows', async () => {
    const { keeper, follower, since } = await pair('Older')
    const r = (await getTask(follower.id)).status_report!
    await updateTaskRaw(follower.id, { status_report: { ...r, decision_owner: { taskId: keeper.id, askKey: askKey(FIRST) } } } as never, { source: 'test' })
    await settle()
    await behind(follower, keeper.id, since)
    await turnEnd(keeper, AGAIN)
    await behind(follower, keeper.id, since)
    setMeaningJudgeOverride(async () => 'SAME: 1')
    await pass()
    expect(await pointerOf(follower)).toMatchObject({ taskId: keeper.id, askKey: askKey(AGAIN) })
  })
})
