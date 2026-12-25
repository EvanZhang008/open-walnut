/**
 * An open sign-in letter and the card that shows it on the main agent's Threads are ONE place, and that
 * place still stops a second ask (2026-12-25: the card had been left out of every list of cards that
 * ask him, and nothing took its place, so tasks asked him for the same sign-in again). The id a task is
 * offered and stores is the letter's; the card's id is another name for it; where the letter cannot be
 * pointed at, the card stays (src/core/sessions/letter-pointer.ts, src/core/decision-owner.ts,
 * src/core/sessions/letter-answered.ts, src/core/same-ask-tree.ts).
 *
 * Invented garden data: the sign-in is a "greenhouse door code", the other machine the "potting-shed".
 * What's real: server, task store, inbox, the card's sync, the report route, the status sync, the write
 * check. Mocked: constants, the Claude CLI (no session runs), the send into a session (kept) and the fast
 * model (setMeaningJudgeOverride).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-sign-in-one-place-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { asksOnceOn, openAsksNow } from '../../src/core/ask-repeat.js'
import { answerLetterAndDeliver } from '../../src/core/human-inbox/letter-ops.js'
import { isSignInCard, syncSignInCard } from '../../src/core/human-inbox/sign-in-card.js'
import { clearRenewedSignIns } from '../../src/core/human-inbox/sign-in-renewed.js'
import { getLetter, openLettersShared, sendLetter, setArchived, settleLetter } from '../../src/core/human-inbox/store.js'
import type { LetterRecord, NewLetter } from '../../src/core/human-inbox/types.js'
import { cardAsk, pointerTo } from '../../src/core/org/card-pointer.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { clearMeaningCache, meaningCheckOn, setMeaningJudgeOverride } from '../../src/core/same-ask-meaning.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { runLetterEnds } from '../../src/core/sessions/letter-answered.js'
import { followed, runStandingAsks, runStandingEnded, standingTellOn } from '../../src/core/sessions/standing-asks.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'

const KIND = { user_kind: 'irreversible', user_kind_why: 'Seed sown this week cannot be taken back out of the bed' }
const MORE = 'The beds are dug and the seed is on the bench. I recommend sowing on Saturday while the soil is still workable; waiting means a later harvest.'
const ASK = 'Please set a new greenhouse door code.'
const HOUR = 3_600_000
let base = ''
let main = ''
let n = 0
const made: string[] = []

interface Worker { id: string; sid: string; title: string }
/** A task under the main agent with an idle session of its own on this machine. */
async function worker(title: string): Promise<Worker> {
  n += 1
  const id = (await addTask({ title, project: 'Allotment', parent_task_id: main } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, 'Allotment', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid } as never, { source: 'test' })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  made.push(id)
  return { id, sid, title }
}

const WALNUT = { sessionId: 'external', host: 'local' }
const taskSender = (w: Worker) => ({ sessionId: w.sid, host: 'local', taskId: w.id, taskTitle: w.title })
/** A letter asking for a new door code, in the shape of a sign-in letter: a review with no buttons. */
const codeLetter = (sender: Record<string, unknown> = WALNUT, host = '__local__', subject = 'Set a new greenhouse door code'): Promise<LetterRecord> =>
  sendLetter({ subject, type: 'review', markdown: 'It has run out.', sender, credentialAsk: { host, kind: 'login' } } as NewLetter)

/** The card that shows `l` and waits on him, made to match the letters first. */
async function cardOf(l: LetterRecord): Promise<OrgThread> {
  await syncSignInCard()
  const card = (await readThreads(main)).threads.find((t) => isSignInCard(t) && !t.closed && t.state === 'needs' && t.signInLetters?.includes(l.id))
  expect(card, 'the letter has its card').toBeDefined()
  return card!
}

async function report(s: Worker, body: Record<string, unknown>): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}/api/v1/tasks/${s.id}/report`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': s.sid }, body: JSON.stringify({ state: 'needs', ask: ASK, ...KIND, ask_more: MORE, ...body }) })
  return { status: res.status, text: await res.text() }
}
/** The answer of the status question at a turn's end, naming `same`. */
const turnEnds = (s: Worker, same: string) =>
  applyStatusAnswer(s.id, s.sid, readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ASK}\nFOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}\nFOR_USER_ASK_SAME: ${same}\nFOR_USER_NOW: ready to start`)!, Date.now(), { bound: { sid: s.sid, since: new Date().toISOString() } })

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
}
const notes = (s: Worker) => sent.filter((m) => m.sid === s.sid).map((m) => m.text)

/** It waits, its pointer names the letter and no card, and he is asked nothing by it. */
async function waitsOnLetter(s: Worker, l: LetterRecord): Promise<void> {
  await settle()
  const t = await getTask(s.id)
  expect(t.status_report?.decision_owner).toMatchObject({ taskId: l.id, letter: l.id })
  expect(t.status_report?.decision_owner?.thread).toBeUndefined()
  expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: l.id, letter: true } })
  expect(t.user_status?.ask).toBeUndefined()
}
/** Told once that the letter ended, and to try its step again; its own ask is on him only until it acts. */
async function toldOnce(s: Worker, l: LetterRecord): Promise<void> {
  await settle()
  await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
  expect(notes(s)[0]).toContain(`The letter ${l.id}`)
  expect(notes(s)[0]).toContain('Try your step again. If it still fails and you need him, ask it yourself as a new decision.')
  expect((await getTask(s.id)).status_report?.decision_owner?.told_at).toEqual(expect.any(String))
  await runLetterEnds()
  await settle()
  expect(notes(s)).toHaveLength(1)
}
/** A task's letter for the sign-in of this machine, run out a minute ago. `more`: what else it holds. */
const runOut = async (more: Record<string, unknown> = {}): Promise<LetterRecord> => sendLetter({
  subject: 'Set a new greenhouse door code', type: 'review', markdown: 'It has run out.', sender: taskSender(await worker('Shed keeper')),
  credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: Date.now() - 60_000 }, ...more,
} as NewLetter)
/** What the certificate check does once it sees this machine signed in: the letter is not Walnut's own, so it stays open. */
const signsIn = async (l: LetterRecord): Promise<void> => {
  expect(await clearRenewedSignIns({ host: '__local__', expiredBefore: Date.now() + HOUR })).toEqual([])
  const now = await getLetter(l.id)
  expect(now).toMatchObject({ signInDoneAt: expect.any(Number) })
  expect(now!.archived || now!.settled).toBeFalsy()
  await syncSignInCard()
  expect((await readThreads(main)).threads.some((t) => isSignInCard(t) && !t.closed && t.state === 'needs')).toBe(false)
}
/** `run` with the clock moved by `ms`. */
async function atTime<T>(ms: number, run: () => Promise<T>): Promise<T> {
  const real = Date.now.bind(Date)
  const now = vi.spyOn(Date, 'now').mockImplementation(() => real() + ms)
  try { return await run() } finally { now.mockRestore() }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  main = (await ensureMainTask()).id
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { letters_as_threads: true, asks_once_across_org: true, asks_same_by_meaning: true, asks_standing_tell: true, ask_threads: true } }) })
  expect(res.status).toBe(200)
  await vi.waitFor(async () => expect(await asksOnceOn() && await meaningCheckOn() && await standingTellOn()).toBe(true), { timeout: 5000 })
}, 120_000)

afterEach(async () => {
  setMeaningJudgeOverride(null)
  for (const id of made.splice(0)) await updateTaskRaw(id, { phase: 'COMPLETE', status: 'done', status_report: undefined } as never, { source: 'test' })
  for (const l of await openLettersShared()) await setArchived(l.id, true)
  await syncSignInCard()
  await settle()
  sent.length = 0
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the card\'s id is another name for its letter', () => {
  it('named at the report door: the task waits on the letter, and is told once when the sign-in is done', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const s = await worker('Tomato upload')
    const r = await report(s, { same_as: card.id })
    expect(r.status, r.text).toBe(200)
    await waitsOnLetter(s, l)
    // Named again, it is the pointer it holds already.
    const { at } = (await getTask(s.id)).status_report!.decision_owner!
    expect((await report(s, { same_as: card.id })).status).toBe(200)
    expect((await getTask(s.id)).status_report!.decision_owner).toMatchObject({ letter: l.id, at })
    await settleLetter(l.id, { reason: 'signed in again' })
    await syncSignInCard()
    await toldOnce(s, l)
  })

  it('named at a turn\'s end, or asked in the card\'s own words with the main agent\'s id: the same', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const a = await worker('Bean upload')
    expect(await turnEnds(a, card.id)).toBeTruthy()
    await waitsOnLetter(a, l)
    const b = await worker('Pumpkin upload')
    const r = await report(b, { same_as: main, ask: card.title })
    expect(r.status, r.text).toBe(200)
    await waitsOnLetter(b, l)
  })

  it('a card with two letters: the one that asks for the sign-in of the task\'s own machine', async () => {
    const shed = await codeLetter(WALNUT, 'potting-shed', 'Set a new potting shed code')
    const l = await codeLetter()
    const card = await cardOf(l)
    expect(card.signInLetters).toEqual([shed.id, l.id])
    const s = await worker('Marrow upload')
    // One of its letters cannot be pointed at from here, so the card stays beside the one that can.
    const question = await sameAskQuestionFor(s.id)
    expect(question).toContain(l.id)
    expect(question).not.toContain(shed.id)
    expect(question).toContain(card.id)
    const r = await report(s, { same_as: card.id })
    expect(r.status, r.text).toBe(200)
    await waitsOnLetter(s, l)
  })
})

describe('the write check reads the open sign-in letters', () => {
  it('a task that names nothing is refused with one call of the model, and the refusal names the letter', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const s = await worker('Kale upload')
    clearMeaningCache()
    const read: string[] = []
    setMeaningJudgeOverride(async (input) => { read.push(input); return /^1\. From /m.test(input) ? 'SAME: 1' : 'NONE' })
    const r = await report(s, { ask: 'The greenhouse login ran out: please sign in again on this machine.' })
    expect(r.status, r.text).toBe(409)
    expect(read).toHaveLength(1)
    expect(read[0]!.match(/^\d+\. From /gm), 'one place, not the letter and its card').toHaveLength(1)
    expect(r.text).toContain(`same_as \\"${l.id}\\"`)
    expect(r.text).not.toContain(card.id)
    await settle()
    expect((await getTask(s.id)).user_status?.state).not.toBe('needs')
    // And what it says works.
    expect((await report(s, { same_as: l.id })).status).toBe(200)
    await waitsOnLetter(s, l)
  })

  it('a letter of a teammate too, and no card is needed for it', async () => {
    const from = await worker('Shed keeper')
    const l = await codeLetter(taskSender(from))
    const s = await worker('Chard upload')
    clearMeaningCache()
    setMeaningJudgeOverride(async () => 'SAME: 1')
    const r = await report(s, { ask: 'The greenhouse login ran out: please sign in again on this machine.' })
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain(`same_as \\"${l.id}\\"`)
  })
})

describe('while its card stands, a sign-in letter asks now', () => {
  it('the morning after, its round long over: listed, and bound by either id', async () => {
    const from = await worker('Shed keeper')
    const l = await codeLetter(taskSender(from))
    const card = await cardOf(l)
    const byLetter = await worker('Onion upload')
    const byCard = await worker('Shallot upload')
    await atTime(13 * HOUR, async () => {
      expect((await cardOf(l)).id).toBe(card.id)
      const question = await sameAskQuestionFor(byLetter.id)
      expect(question).toContain(l.id)
      expect(question).not.toContain(card.id)
      const r = await report(byLetter, { same_as: l.id })
      expect(r.status, r.text).toBe(200)
      expect(await turnEnds(byCard, card.id)).toBeTruthy()
    })
    await waitsOnLetter(byLetter, l)
    // The turn's end moved its phase by the moved clock and wrote its report by the real one, so only what it stored is read.
    expect((await getTask(byCard.id)).status_report?.decision_owner).toMatchObject({ taskId: l.id, letter: l.id })
  })

  it('sent by a session with no task: listed and bound, and none of its words are told', async () => {
    const l = await codeLetter({ sessionId: '99999999-aaaa-4bbb-8ccc-dddddddddddd', host: 'local' }, '__local__', 'A subject nobody can place')
    const card = await cardOf(l)
    const s = await worker('Leek upload')
    const question = await sameAskQuestionFor(s.id)
    expect(question).toContain(l.id)
    expect(question).not.toContain(card.id)
    expect(question).not.toContain('nobody can place')
    const r = await report(s, { same_as: l.id })
    expect(r.status, r.text).toBe(200)
    await waitsOnLetter(s, l)
    await setArchived(l.id, true)
    await syncSignInCard()
    await toldOnce(s, l)
    expect(notes(s)[0]).not.toContain('nobody can place')
  })
})

describe('a pointer that names the card ends as a pointer to its letter does', () => {
  /** A pointer to the card, as this Walnut wrote one before the letter took its place. */
  const onCard = async (s: Worker, card: OrgThread) => updateTaskRaw(s.id, { status_report: {
    state: 'needs', ask: ASK, at: new Date().toISOString(), same_as: main, session_id: s.sid, decision_owner: pointerTo(cardAsk((await getTask(main))!, card)),
  } } as never, { source: 'test' })

  it('stored before this rule: told once when the sign-in is done', async () => {
    const l = await codeLetter()
    const s = await worker('Pea upload')
    await onCard(s, await cardOf(l))
    await settle()
    expect((await getTask(s.id)).user_status?.state).toBe('waiting')
    await settleLetter(l.id, { reason: 'signed in again' })
    await syncSignInCard()
    await toldOnce(s, l)
  })

  it('its next report names it again: the pointer is the letter\'s from then on', async () => {
    const l = await codeLetter()
    const s = await worker('Lentil upload')
    await onCard(s, await cardOf(l))
    expect(await turnEnds(s, main)).toBeTruthy()
    await waitsOnLetter(s, l)
  })

  it('a letter for another machine cannot be pointed at from here: its card stays, holds, and tells the end', async () => {
    const l = await codeLetter(WALNUT, 'potting-shed', 'Set a new potting shed code')
    const card = await cardOf(l)
    const s = await worker('Fig upload')
    const question = await sameAskQuestionFor(s.id)
    expect(question).toContain(card.id)
    expect(question).not.toContain(l.id)
    const r = await report(s, { same_as: card.id })
    expect(r.status, r.text).toBe(200)
    await settle()
    expect((await getTask(s.id)).status_report?.decision_owner).toMatchObject({ taskId: main, thread: card.id })
    expect((await getTask(s.id)).user_status?.state).toBe('waiting')
    // Walnut writes the card's words again as another machine joins: still the sign-in it waits on.
    await codeLetter(WALNUT, 'cold-frame', 'Set a new cold frame code')
    expect((await cardOf(l)).title).not.toBe(card.title)
    await settle()
    expect((await getTask(s.id)).user_status?.state).toBe('waiting')
    for (const x of await openLettersShared()) await setArchived(x.id, true)
    await syncSignInCard()
    await toldOnce(s, l)
    // The same card asks him again: nothing would tell this pointer its next end, so its own ask is not hidden behind it.
    await setArchived(l.id, false)
    expect((await cardOf(l)).id).toBe(card.id)
    await settle()
    expect((await getTask(s.id)).user_status?.state).toBe('needs')
    expect(notes(s)).toHaveLength(1)
  })

  it('another card of the main agent, written as the sign-in card ends, is never read as that one filed again', async () => {
    const l = await codeLetter(WALNUT, 'potting-shed', 'Set a new potting shed code')
    const card = await cardOf(l)
    const s = await worker('Plum upload')
    expect((await report(s, { same_as: card.id })).status).toBe(200)
    await settle()
    expect((await getTask(s.id)).user_status?.state).toBe('waiting')
    const at = new Date().toISOString()
    const other = { id: 'th-9018001', title: 'Hens on Sunday', titled: true, ask: 'Who feeds the hens on Sunday?', state: 'needs', askId: 'ask-9018001', needsAt: at, createdAt: at, updatedAt: at, by: `task:${main}`,
      reply: 'They need two scoops.', replyAt: at, reply_by: `task:${main}`, opener: { text: 'The hens need feeding.', at, from: 'node', by: `task:${main}` }, messages: [] } as unknown as OrgThread
    const put = (threads: OrgThread[]) => writeThreadsFor(main, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== other.id), ...threads] }, out: null, changed: { kind: 'updated', threadId: other.id } }))
    await put([other])
    try {
      await setArchived(l.id, true)
      await syncSignInCard()
      expect((await readThreads(main)).threads.find((t) => t.id === other.id)).toMatchObject({ state: 'needs', ask: other.ask })
      await toldOnce(s, l)
      expect((await getTask(s.id)).user_status?.state).toBe('needs')
      // It asks again, and the task names it again: a pointer of now, which is told its own end, never the told one.
      await setArchived(l.id, false)
      expect((await cardOf(l)).id).toBe(card.id)
      expect((await report(s, { same_as: card.id })).status).toBe(200)
      await settle()
      const t = await getTask(s.id)
      expect(t.status_report?.decision_owner).toMatchObject({ taskId: main, thread: card.id })
      expect(t.status_report?.decision_owner?.told_at).toBeUndefined()
      expect(t.user_status?.state).toBe('waiting')
      expect(notes(s)).toHaveLength(1)
    } finally {
      await put([])
    }
  })
})

describe('he signed in, and the letter of a task stays open (only signInDoneAt says so)', () => {
  const SIGN = 'The greenhouse login ran out: please sign in again on this machine.'
  const BUTTONS = { type: 'action_required', actions: [{ id: 'bark', label: 'Bark' }, { id: 'straw', label: 'Straw' }] }
  const saysHeDid = (s: Worker) => {
    expect(notes(s)[0]).toContain('needs no sign-in now: he did it.')
    expect(notes(s)[0]).not.toContain('closed')
  }

  it('a task that named the card, or the letter, is told once, and does not wait for the letter to close', async () => {
    const l = await runOut()
    const card = await cardOf(l)
    const byCard = await worker('Radish upload')
    const byLetter = await worker('Beet upload')
    expect((await report(byCard, { same_as: card.id })).status).toBe(200)
    expect((await report(byLetter, { same_as: l.id })).status).toBe(200)
    await waitsOnLetter(byCard, l)
    await waitsOnLetter(byLetter, l)
    await signsIn(l)
    for (const s of [byCard, byLetter]) {
      await toldOnce(s, l)
      saysHeDid(s)
      expect((await getTask(s.id)).user_status?.state).toBe('needs')
    }
  })

  it('it lapses again: a new ask for it is not sent to the finished letter, and stands before him', async () => {
    const l = await runOut()
    await cardOf(l)
    await signsIn(l)
    const s = await worker('Swede upload')
    expect(await sameAskQuestionFor(s.id)).not.toContain(l.id)
    clearMeaningCache()
    setMeaningJudgeOverride(async (input) => (/^1\. From /m.test(input) ? 'SAME: 1' : 'NONE'))
    const r = await report(s, { ask: SIGN })
    expect(r.status, r.text).toBe(200)
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'needs', ask: SIGN })
  })

  it('with buttons he has not pressed: the sign-in is over for the task that waited on it, by the letter or its card', async () => {
    const l = await runOut(BUTTONS)
    const card = await cardOf(l)
    const byLetter = await worker('Carrot upload')
    expect((await report(byLetter, { same_as: l.id })).status).toBe(200)
    await waitsOnLetter(byLetter, l)
    const byCard = await worker('Turnip upload')
    await updateTaskRaw(byCard.id, { status_report: {
      state: 'needs', ask: ASK, at: new Date().toISOString(), same_as: main, session_id: byCard.sid, decision_owner: pointerTo(cardAsk((await getTask(main))!, card)),
    } } as never, { source: 'test' })
    await signsIn(l)
    for (const s of [byLetter, byCard]) { await toldOnce(s, l); saysHeDid(s) }
    // Told, it is not offered that letter again as the place it left its ask to, nor as a sign-in.
    expect(await sameAskQuestionFor(byLetter.id)).not.toContain(`- ${l.id} `)
  })

  it('with buttons he has not pressed: its other decision still asks, and holds a task that names it then', async () => {
    const l = await runOut(BUTTONS)
    await cardOf(l)
    await signsIn(l)
    const s = await worker('Parsnip upload')
    const r = await report(s, { same_as: l.id, ask: 'Which mulch goes on the bed?' })
    expect(r.status, r.text).toBe(200)
    await waitsOnLetter(s, l)
    // It waits for his choice, not for the sign-in of a machine.
    expect((await getTask(s.id)).status_report?.decision_owner?.machine).toBeUndefined()
    expect(await sameAskQuestionFor(s.id)).toContain(`- ${l.id} "${l.subject}" (you left your ask to it)`)
    expect(notes(s)).toEqual([])
    await answerLetterAndDeliver(l.id, { actionId: 'bark' })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`He answered the letter ${l.id}`)
    expect(notes(s)[0]).toContain('Bark')
  })
})

describe('the pass over two places that ask him one decision', () => {
  it('a task that asks for the sign-in itself is told where it stands; the card is never told to give way, and one note tells the end', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const s = await worker('Quince upload')
    // It got past the write check: the model gave no answer.
    setMeaningJudgeOverride(async () => { throw new Error('no model') })
    const r = await report(s, { ask: 'The greenhouse login ran out: please sign in again on this machine.' })
    expect(r.status, r.text).toBe(200)
    await settle()
    clearMeaningCache()
    setMeaningJudgeOverride(async () => 'SAME: 1')
    expect(await runStandingAsks()).toEqual([s.id])
    expect(sent).toHaveLength(1)
    expect(notes(s)[0]).toContain(card.id)
    // It leaves its ask to the letter: the mark on the card is followed no more, its own note tells the end.
    expect((await report(s, { same_as: l.id })).status).toBe(200)
    await waitsOnLetter(s, l)
    sent.length = 0
    await settleLetter(l.id, { reason: 'signed in again' })
    await syncSignInCard()
    await toldOnce(s, l)
    await runStandingEnded()
    expect(sent).toHaveLength(1)
  })
})

describe('a task told to leave its sign-in ask to the card, by its standing mark, hears how that ended (2026-12-25: three tasks read "no answer of his is recorded there" after he had signed in)', () => {
  const TRY = 'Try your step again. If it still fails and you need him, ask it yourself as a new decision.'
  /** `s` follows the card `id` of the main agent, as the write check or the pass has it follow a place. */
  async function follows(s: Worker, id: string): Promise<void> {
    await settle()
    const place = (await openAsksNow())!.open.find((a) => a.node === main && a.threadId === id)
    expect(place, 'the card asks him').toBeDefined()
    await followed(s.id, place!)
  }
  /** The lines of the one end note, without its first (what it was told, and when) and its envelope. */
  async function endNote(s: Worker, card: { id: string }): Promise<string[]> {
    expect(await runStandingEnded()).toEqual([s.id])
    expect(notes(s)).toHaveLength(1)
    const lines = notes(s)[0]!.split('\n')
    const first = lines.findIndex((x) => x.includes(' UTC you were told the user is asked '))
    expect(lines[first]).toContain(`on the card ${card.id} of `)
    expect(await runStandingEnded()).toEqual([])
    return lines.slice(first + 1).map((x) => x.replace(/<\/[a-z-]+>\s*$/, '').trim()).filter(Boolean)
  }
  const closeBy = (id: string, by: 'human' | 'agent') => writeThreadsFor(main, (cur) => ({
    file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'answered', updatedAt: new Date().toISOString(), closed: { how: by === 'human' ? 'acked' : 'dropped', at: new Date().toISOString(), by } } as OrgThread : t)) }, out: null, changed: { kind: 'updated', threadId: id },
  }))

  it('its letter records the sign-in of this machine: he signed in on it', async () => {
    const l = await runOut()
    const card = await cardOf(l)
    const s = await worker('Aubergine upload')
    await follows(s, card.id)
    expect(await runStandingEnded()).toEqual([])
    await signsIn(l)
    expect(await endNote(s, card)).toEqual(['It no longer waits on him there: he signed in on your machine.', TRY])
  })

  it('letters of two machines on the card, and he signed in on both: the note names the machine of the task that reads it', async () => {
    const mine = await runOut()
    await sendLetter({ subject: 'The potting shed sign-in has run out', type: 'review', markdown: 'It has run out.', sender: { sessionId: '99999999-aaaa-4bbb-8ccc-dddddddddddd', host: 'local' },
      credentialAsk: { host: 'potting-shed', kind: 'ssh-certificate', expiresAt: Date.now() - 60_000 } } as NewLetter)
    const card = await cardOf(mine)
    const s = await worker('Marrow upload')
    await follows(s, card.id)
    await clearRenewedSignIns({ host: 'potting-shed', expiredBefore: Date.now() + HOUR })
    await syncSignInCard()
    // The other machine's sign-in alone ends nothing for this task.
    expect(await runStandingEnded()).toEqual([])
    await signsIn(mine)
    expect(await endNote(s, card)).toEqual(['It no longer waits on him there: he signed in on your machine.', TRY])
  })

  it('Walnut closed its own letter, and the card with it: no letter asks, and the note guesses nothing more', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const s = await worker('Courgette upload')
    await follows(s, card.id)
    await settleLetter(l.id, { reason: 'signed in again' })
    await syncSignInCard()
    expect(await endNote(s, card)).toEqual(['It no longer waits on him there: no letter on that card asks for a sign-in any more.', TRY])
  })

  it('he closed the card himself', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const s = await worker('Fennel upload')
    await follows(s, card.id)
    await closeBy(card.id, 'human')
    await syncSignInCard()
    expect((await getLetter(l.id))!.archived).toBe(true)
    expect(await endNote(s, card)).toEqual(['It no longer waits on him there: that card was closed by him.', TRY])
  })

  it('the sign-in recorded is another machine\'s, on a letter this task may not be told of: never "he signed in", and none of its words', async () => {
    const l = await sendLetter({ subject: 'A subject nobody can place', type: 'review', markdown: 'It has run out.', sender: { sessionId: '99999999-aaaa-4bbb-8ccc-dddddddddddd', host: 'local' },
      credentialAsk: { host: 'potting-shed', kind: 'ssh-certificate', expiresAt: Date.now() - 60_000 } } as NewLetter)
    const card = await cardOf(l)
    const s = await worker('Celery upload')
    await follows(s, card.id)
    await clearRenewedSignIns({ host: 'potting-shed', expiredBefore: Date.now() + HOUR })
    expect(await getLetter(l.id)).toMatchObject({ signInDoneAt: expect.any(Number) })
    await syncSignInCard()
    expect(await endNote(s, card)).toEqual(['It no longer waits on him there: no letter on that card asks for a sign-in any more.', TRY])
    expect(notes(s)[0]).not.toContain('nobody can place')
    expect(notes(s)[0]).not.toContain(l.id)
  })

  it('the main agent closed the card while its letter still asks: never that no letter does', async () => {
    const l = await codeLetter()
    const card = await cardOf(l)
    const s = await worker('Endive upload')
    await follows(s, card.id)
    await closeBy(card.id, 'agent')
    await syncSignInCard()
    expect((await getLetter(l.id))!.archived).toBeFalsy()
    expect(await endNote(s, card)).toEqual([`It no longer waits on him there: that card was closed, and no answer of his is recorded there (thread_get {"id":"${card.id}","task":"${main}"} says why).`, TRY])
  })

  it('an ordinary card of the main agent, closed: the words it always had', async () => {
    const at = new Date().toISOString()
    const card = { id: 'th-9018002', title: 'Hens on Sunday', titled: true, ask: 'Who feeds the hens on Sunday?', state: 'needs', askId: 'ask-9018002', needsAt: at, createdAt: at, updatedAt: at, by: `task:${main}`,
      reply: 'They need two scoops.', replyAt: at, reply_by: `task:${main}`, opener: { text: 'The hens need feeding.', at, from: 'node', by: `task:${main}` }, messages: [] } as unknown as OrgThread
    await writeThreadsFor(main, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null, changed: { kind: 'updated', threadId: card.id } }))
    const s = await worker('Rhubarb upload')
    await follows(s, card.id)
    await closeBy(card.id, 'agent')
    expect(await endNote(s, card)).toEqual([
      `It no longer waits on him there: that card was closed, and no answer of his is recorded there (thread_get {"id":"${card.id}","task":"${main}"} says why).`,
      'If a card, a status or a reply of yours still tells him to do it, or waits for his answer to it, correct that in this turn: say plainly that it is off.',
      'If your work still needs that decision, ask it yourself: the write check tells you if another place asks it by then.',
    ])
  })
})
