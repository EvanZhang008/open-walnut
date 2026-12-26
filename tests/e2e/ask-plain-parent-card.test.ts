/**
 * A decision a plain parent task already asks him on a card, asked again by its subtask in other words
 * (src/core/same-ask-meaning.ts treeThreadAsksOf, src/core/ask-repeat.ts askAgainIfRepeat).
 *
 * A replay of 2026-12-25 on invented garden data: a parent task that is no Org node, with Threads on, held
 * a card that had asked him one decision for 40 minutes. Its subtask ended a turn and its status asked him
 * the same in other words. The card was in no list the check by meaning read, so he had both.
 *
 *   Terrace rebuild (a plain task, Threads on) -> its card asks; the card lists the subtask it is about
 *     Terrace drainage (its subtask) -> its turn ends asking the same, naming no place
 *
 * What's real: server, task store, threads store, the switches, the status question, the status sync, the
 * report route. Mocked: constants, the Claude CLI (a fake session answers the status question), the send
 * into a session (kept, to read the note) and the fast model (setMeaningJudgeOverride).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-plain-parent-card-e2e'))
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
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { pendingLiveStatusNote } from '../../src/core/sessions/status-push.js'
import { unrideLine } from '../../src/core/sessions/status-riding.js'
import { sendPointerNote } from '../../src/core/sessions/card-answered.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { askAgainIfRepeat, asksOnceOn } from '../../src/core/ask-repeat.js'
import type { StatusReport } from '../../src/core/user-status.js'
import { clearMeaningCache, meaningCheckOn, setMeaningJudgeOverride } from '../../src/core/same-ask-meaning.js'

/** What the card `threadId` asks: each family's own wall, since an answer he gave on one says nothing of another. */
const cardAsk = (threadId: string) => `Lay the gravel bed under wall ${threadId.slice(-4)} before the rains, or leave the clay as it is?`
let asksNow = ''
/** The same decision with no content word in common with the card. */
const OWN_ASK = 'May I put pebbles beneath that terrace edge this month so water runs off?'
const MORE = 'Water stands behind the stones after each storm. I recommend the pebbles: they cost one morning and keep the edge dry; without them it may lean by spring.'

let base = ''
let n = 0
const sids: string[] = []
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

type Made = { id: string; sid: string }
/** A plain task (no Org role) with an idle session of its own. */
async function plainTask(title: string, project: string, over: Record<string, unknown> = {}, parent?: string): Promise<Made> {
  n += 1
  const id = (await addTask({ title, project, ...(parent ? { parent_task_id: parent } : {}) } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  sids.push(sid)
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, ...over } as never, { source: 'test' })
  return { id, sid }
}

/** The status lines of a turn that asks him `ask`; `same`: the place it says asks that already. */
const asking = (ask: string, same?: string) => [
  'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`,
  'FOR_USER_ASK_OWN: user_own: only he knows how the terrace is used',
  'FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Put the pebbles in (recommended) | Leave it',
  `FOR_USER_ASK_MORE: ${MORE}`, ...(same ? [`FOR_USER_ASK_SAME: ${same}`] : []),
].join('\n')
const WORKING = ['FOR_USER_STATE: working', 'FOR_USER_NOW: Digging the trench on the upper side meanwhile.'].join('\n')

/** The session's answers to the status question, one per time it is asked (the last one again after that); every question kept. */
function answers(t: Made, ...said: Array<string | ((question: string) => string)>): string[] {
  const asked: string[] = []
  const side = vi.fn(async (question: string) => {
    const a = said[Math.min(asked.length, said.length - 1)]!
    asked.push(question)
    return typeof a === 'string' ? a : a(question)
  })
  const fake = { sessionId: t.sid, askSideQuestion: side, detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(t.sid, fake)
  return asked
}
/** Asked once more about its ask, the session names the card that question names. */
const namesTheCard = (question: string) => asking(OWN_ASK, /not shown to the user yet[\s\S]*?(th-[0-9a-f]+)/.exec(question)?.[1])

const card = (owner: string, id: string, askId: string, tasks: string[]): OrgThread => ({
  id, title: 'Lower wall', titled: true, ask: cardAsk(id), state: 'needs', askId, tasks, needsAt: ago(40), createdAt: ago(41), updatedAt: ago(40), by: `task:${owner}`,
  reply: 'The clay holds the rain. Gravel takes one morning; I recommend it.', replyAt: ago(40), reply_by: `task:${owner}`,
  options: [{ id: 'o1', label: 'Lay the gravel' }, { id: 'o2', label: 'Leave the clay' }],
  opener: { text: 'The lower wall leans after rain.', at: ago(41), from: 'node', by: `task:${owner}` }, messages: [],
} as unknown as OrgThread)
const putCard = (owner: string, c: OrgThread) => writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))

/** The model's stand-in: the subtask's words ask what the parent's card asks, and nothing else does; every input kept. */
const judged: string[] = []
function model(): void {
  setMeaningJudgeOverride(async (input) => {
    judged.push(input)
    const own = input.split('new request\n')[1]?.split('\n')[0] ?? ''
    const row = input.split('\n').map((l) => /^(\d+)\. From (.*)$/.exec(l)).find((m) => m?.[2]!.includes(asksNow))
    return row && own.includes('pebbles') ? `SAME: ${row[1]}` : 'NONE'
  })
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
}
const toldOn = (sid: string) => sent.filter((m) => m.sid === sid)
/** What Walnut puts in front of the session's next message. */
const nextNote = async (sid: string): Promise<string> => (await pendingLiveStatusNote(sid))?.text ?? ''
const WAITS = 'Your ask to the user'
/** Its own ask is on him, in its words. */
async function asksHimItself(sub: Made, ask = OWN_ASK): Promise<void> {
  await settle()
  const t = await getTask(sub.id)
  expect(t.status_report?.decision_owner).toBeUndefined()
  expect(t.user_status).toMatchObject({ state: 'needs', ask })
}
const closeCard = (parent: Made, threadId: string, askId: string, tasks: string[]) => {
  const at = new Date().toISOString()
  return putCard(parent.id, { ...card(parent.id, threadId, askId, tasks), state: 'answered', updatedAt: at, closed: { how: 'dropped', at, by: `task:${parent.id}` } } as unknown as OrgThread)
}

/** The subtask's own ask is off him, and its status waits on the parent's card. */
async function waitsOnCard(sub: Made, parent: Made, threadId: string): Promise<void> {
  await settle()
  const t = await getTask(sub.id)
  expect(t.status_report?.decision_owner).toMatchObject({ taskId: parent.id, thread: threadId })
  expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: parent.id } })
  expect(t.user_status?.sameAsk?.answered).toBeUndefined()
  expect(t.user_status?.ask).toBeUndefined()
  expect((t.user_status?.actions ?? []).filter((a) => a.kind === 'ask')).toEqual([])
}

/** He answers on the parent's card, and the subtask's session is told his words once. */
async function hisAnswerReaches(sub: Made, parent: Made, threadId: string, askId: string): Promise<void> {
  const words = 'Lay the gravel, before the first storm.'
  await replyOnThread({ viewer: parent.id, node: parent.id, threadId, text: words, askId, by: 'human', at: new Date().toISOString() })
  await settle()
  await vi.waitFor(() => expect(toldOn(sub.sid).filter((m) => m.text.includes(words))).toHaveLength(1), { timeout: 10_000 })
  const note = toldOn(sub.sid).find((m) => m.text.includes(words))!.text
  expect(note).toContain(threadId)
  expect(note).toContain('do not ask him again')
  expect((await getTask(sub.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: parent.id, answered: true } })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  // The sessions here have no process: a tick of the monitor marks them failed in the middle of a test.
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  expect((await call('PUT', '/api/config', { experimental: { threads_reply_tag: true, asks_same_by_meaning: true, asks_once_across_org: true } })).status).toBe(200)
  await vi.waitFor(async () => expect(replyTagNow() && await meaningCheckOn() && await asksOnceOn()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  setMeaningJudgeOverride(null)
  for (const sid of sids) {
    await settleStatusQuestion(sid, 10_000)
    ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(sid)
  }
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => { clearMeaningCache(); judged.length = 0; model() })

/** A plain parent whose card asks him, and the subtask that card is about (`listed`: the card says so). The family before is done, so each case meets its own alone. */
let before: string[] = []
async function family(threadId: string, askId: string, listed = true): Promise<{ parent: Made; sub: Made }> {
  for (const id of before) await updateTaskRaw(id, { phase: 'COMPLETE' } as never, { source: 'test' })
  const parent = await plainTask('Terrace rebuild', `Terrace ${threadId}`, { threads_on: true })
  const sub = await plainTask('Terrace drainage', `Terrace ${threadId}`, {}, parent.id)
  before = [parent.id, sub.id]
  asksNow = cardAsk(threadId)
  expect((await getTask(parent.id)).org_role).toBeFalsy()
  await putCard(parent.id, card(parent.id, threadId, askId, listed ? [sub.id] : []))
  await settle()
  return { parent, sub }
}

describe('a subtask\'s turn ends asking what a card of its plain parent asks him, in other words', () => {
  it.each([
    ['the card lists the subtask', 'th-7e4a0001', 'ask-wall0001', true],
    ['the card lists no task', 'th-7e4a0002', 'ask-wall0002', false],
  ] as const)('%s: its ask is not put on him, it waits on the card, and his answer there reaches it', async (_name, threadId, askId, listed) => {
    const { parent, sub } = await family(threadId, askId, listed)
    const asked = answers(sub, asking(OWN_ASK), namesTheCard)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    // The model read the parent's card, and the session was asked once more with where the decision waits.
    expect(judged.some((i) => i.includes(asksNow))).toBe(true)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain(threadId)
    expect(asked[1]).toContain(parent.id)
    await waitsOnCard(sub, parent, threadId)
    // It pointed at the card in a side question: its next message says where its ask waits, until his answer does.
    expect(await nextNote(sub.sid)).toContain(`(${threadId}) of Terrace rebuild (${parent.id})`)
    // One thing to do with the ask, never two: name the card, or say "different".
    expect(asked[1]).toContain(`write ${threadId} in FOR_USER_ASK_SAME`)
    expect(asked[1]).not.toContain('leave it out')
    expect(asked[1]).not.toContain('it is shown')
    await hisAnswerReaches(sub, parent, threadId, askId)
    expect(await nextNote(sub.sid)).not.toContain(WAITS)
  })

  it('the parent is in a turn of its own at that moment: the same', async () => {
    const { parent, sub } = await family('th-7e4a0003', 'ask-wall0003')
    await updateSessionRecord(parent.sid, { process_status: 'running' } as never)
    await settle()
    expect((await getTask(parent.id)).user_status?.state).toBe('working')
    const asked = answers(sub, asking(OWN_ASK), namesTheCard)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(2)
    await waitsOnCard(sub, parent, 'th-7e4a0003')
    // The parent's turn ends: the card still asks, and the subtask still waits on it.
    await updateSessionRecord(parent.sid, { process_status: 'idle' } as never)
    await waitsOnCard(sub, parent, 'th-7e4a0003')
    await hisAnswerReaches(sub, parent, 'th-7e4a0003', 'ask-wall0003')
  })

  it('the first question names the card, so a session that sees it names it at once and is asked no second time', async () => {
    const { parent, sub } = await family('th-7e4a0004', 'ask-wall0004')
    const asked = answers(sub, (q) => asking(OWN_ASK, /its card (th-7e4a0004) /.exec(q)?.[1]))
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(1)
    await waitsOnCard(sub, parent, 'th-7e4a0004')
  })

  it('a later turn that says the ask again and names no place keeps it off him, reworded or not', async () => {
    const { parent, sub } = await family('th-7e4a0005', 'ask-wall0005')
    answers(sub, asking(OWN_ASK), namesTheCard)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    await waitsOnCard(sub, parent, 'th-7e4a0005')
    for (const again of [OWN_ASK, 'Shall the pebbles go beneath that terrace edge so the storms drain away?']) {
      answers(sub, asking(again), (q) => namesTheCard(q).replace(OWN_ASK, again))
      expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
      await waitsOnCard(sub, parent, 'th-7e4a0005')
    }
  })

  it('the parent closes the card with no word of his: the subtask\'s own ask is his again', async () => {
    const { parent, sub } = await family('th-7e4a0009', 'ask-wall0009')
    answers(sub, asking(OWN_ASK), namesTheCard)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    await waitsOnCard(sub, parent, 'th-7e4a0009')
    expect(await nextNote(sub.sid)).toContain(WAITS)
    await closeCard(parent, 'th-7e4a0009', 'ask-wall0009', [sub.id])
    // Read as it is sent: his next words to the subtask do not come behind "he answers it on that card".
    expect(await nextNote(sub.sid)).not.toContain(WAITS)
    await settle()
    expect((await getTask(sub.id)).user_status).toMatchObject({ state: 'needs', ask: OWN_ASK })
    expect(await nextNote(sub.sid)).not.toContain(WAITS)
  })

  it('the card ends while the session is asked again: its ask is on him, and it is not told that it waits there', async () => {
    const { parent, sub } = await family('th-7e4a0010', 'ask-wall0010')
    let ended: Promise<unknown> | undefined
    answers(sub, asking(OWN_ASK), (q) => { ended = closeCard(parent, 'th-7e4a0010', 'ask-wall0010', [sub.id]); return namesTheCard(q) })
    // The answer reaches Walnut after the card's end does.
    const side = (sessionRunner as unknown as { sessions: Map<string, { askSideQuestion: (q: string) => Promise<string> }> }).sessions.get(sub.sid)!
    const say = side.askSideQuestion
    side.askSideQuestion = async (q) => { const a = await say(q); await ended; return a }
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    await asksHimItself(sub)
    const note = await nextNote(sub.sid)
    expect(note).not.toContain(WAITS)
    // What is true is said, and stays said: the place it named does not hold.
    expect(note).toContain('it does not hold')
  })

  it('the session wrote its own report in that turn, which stands: it is not told that it waits on the card', async () => {
    const { sub } = await family('th-7e4a0011', 'ask-wall0011')
    const OTHER = 'Order forty more seed trays for the spring sowing, or reuse the cracked ones?'
    const put = await call('PUT', `/api/v1/tasks/${sub.id}/report`, { state: 'needs', ask: OTHER, ask_more: 'Half of the trays are cracked. I recommend forty new ones: the old ones leak on the shelf.', user_kind: 'spending', user_kind_why: 'It buys trays' }, sub.sid)
    expect(put.status, put.text).toBe(200)
    answers(sub, asking(OWN_ASK), namesTheCard)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    await asksHimItself(sub, OTHER)
    expect(await nextNote(sub.sid)).not.toContain(WAITS)
  })

  it('a note about another card, or one that does not reach the session, leaves the line on this card', async () => {
    const { parent, sub } = await family('th-7e4a0012', 'ask-wall0012')
    answers(sub, asking(OWN_ASK), namesTheCard)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    await waitsOnCard(sub, parent, 'th-7e4a0012')
    const noteOn = async (threadId: string) => sendPointerNote(await getTask(sub.id), sub.sid, { from: 'Walnut', note: 'a card', body: `News of the card ${threadId}.` }, { holder: parent.id, threadId })
    expect(await noteOn('th-7e4affff')).toBe(true)
    expect(await nextNote(sub.sid)).toContain(WAITS)
    vi.mocked(sendMessageToSession).mockRejectedValueOnce(new Error('no link to the host'))
    expect(await noteOn('th-7e4a0012')).toBe(false)
    expect(await nextNote(sub.sid)).toContain(WAITS)
    // The one that reaches it says how that card went: the line is over.
    expect(await noteOn('th-7e4a0012')).toBe(true)
    expect(await nextNote(sub.sid)).not.toContain(WAITS)
  })

  // Asked once more, a session often cuts its question short: what it says of the card is read before any id beside it.
  it.each([
    ['its kind cut short', '7e4a0013', 'different from th-7e4a0013, which is about gravel', (a: string) => a.replace('user_own: only', 'as said: only')],
    ['its question left out', '7e4a0014', 'different from th-7e4a0014', (a: string) => a.replace(/^FOR_USER_ASK: .*\n/m, '')],
    ['the word in quotes', '7e4a0015', '"different" from th-7e4a0015', (a: string) => a],
    ['the word in quotes, its kind cut short', '7e4a0016', '**"Different"** from th-7e4a0016', (a: string) => a.replace('user_own: only', 'as said: only')],
    ['"none" of them', '7e4a0017', 'none: th-7e4a0017 is about gravel', (a: string) => a],
  ])('"different" with the card\'s id beside it, %s: its ask is on him', async (_what, no, same, cut) => {
    const { sub } = await family(`th-${no}`, `ask-wall${no.slice(-4)}`)
    const asked = answers(sub, asking(OWN_ASK), cut(asking(OWN_ASK, same)))
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(2)
    await asksHimItself(sub)
    expect(`${toldOn(sub.sid).map((m) => m.text).join('\n')}\n${await nextNote(sub.sid)}`).not.toContain(`th-${no}`)
  })

  it.each([
    ['says nothing of the card', '7e4a0019', undefined],
    ['says it cannot tell', '7e4a0020', 'not sure'],
  ])('its second answer asks it still with its kind cut short, and %s: nobody read it as the same, so its ask is on him', async (_what, no, same) => {
    const { sub } = await family(`th-${no}`, `ask-wall${no.slice(-4)}`)
    const asked = answers(sub, asking(OWN_ASK), asking(OWN_ASK, same).replace('user_own: only', 'as said: only'))
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(2)
    await asksHimItself(sub)
    // Nor is it told that it left the ask out.
    expect(`${toldOn(sub.sid).map((m) => m.text).join('\n')}\n${await nextNote(sub.sid)}`).not.toContain(`th-${no}`)
  })

  it.each([
    ['says nothing of the card', '7e4a0021', ''],
    ['says it cannot tell', '7e4a0022', '\nFOR_USER_ASK_SAME: not sure'],
  ])('its second answer needs him still with its question left out, and %s: the one it asked first is on him', async (_what, no, says) => {
    const { sub } = await family(`th-${no}`, `ask-wall${no.slice(-4)}`)
    const asked = answers(sub, asking(OWN_ASK), `FOR_USER_STATE: needs-you${says}`)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(2)
    await asksHimItself(sub)
    expect(`${toldOn(sub.sid).map((m) => m.text).join('\n')}\n${await nextNote(sub.sid)}`).not.toContain(`th-${no}`)
  })

  it('an older ask that names a card now is read anew only where that card is another task\'s: its own card may hold it already', async () => {
    const { sub } = await family('th-7e4a0023', 'ask-wall0023', false)
    const ask = `${OWN_ASK.slice(0, -1)} from the wall?`
    await updateTaskRaw(sub.id, { threads_on: true } as never, { source: 'test' })
    await putCard(sub.id, { ...card(sub.id, 'th-7e4a0123', 'ask-own0123', []), ask: 'Pebbles or bark on the path?', title: 'Path' } as OrgThread)
    const reads = async (same_as: string) => {
      judged.length = 0
      clearMeaningCache()
      const asked: string[] = []
      const report: StatusReport = { state: 'needs', ask, same_as, at: new Date().toISOString() }
      const out = await askAgainIfRepeat({ sessionId: sub.sid, taskId: sub.id, report, answer: asking(ask, same_as), prompt: 'Where does it stand?', prev: { state: 'needs', ask }, ask: async (q) => { asked.push(q); return '' }, read: () => null })
      expect(out?.report).toBe(report)
      return { model: judged.length, asked: asked.length }
    }
    expect(await reads('th-7e4a0123')).toEqual({ model: 0, asked: 0 })
    expect((await reads('th-7e4affff')).model).toBeGreaterThan(0)
  })

  it('he presses an option while the session names the card: it is asked once more with what he chose, and the question is not his again', async () => {
    const { parent, sub } = await family('th-7e4a0018', 'ask-wall0018')
    const ask = `${OWN_ASK.slice(0, -1)} from the wall?`
    let pressed: Promise<unknown> | undefined
    const asked = answers(sub, () => {
      pressed = replyOnThread({ viewer: parent.id, node: parent.id, threadId: 'th-7e4a0018', text: 'Lay the gravel', askId: 'ask-wall0018', by: 'human', at: new Date().toISOString() })
      return asking(ask, 'th-7e4a0018')
    }, WORKING)
    const side = (sessionRunner as unknown as { sessions: Map<string, { askSideQuestion: (q: string) => Promise<string> }> }).sessions.get(sub.sid)!
    const say = side.askSideQuestion
    side.askSideQuestion = async (q) => { const a = await say(q); await pressed; return a }
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain('he chose "Lay the gravel"')
    await settle()
    expect((await getTask(sub.id)).user_status?.state).not.toBe('needs')
  })

  it('it says it is another decision: its ask is put on him as it said it', async () => {
    const { sub } = await family('th-7e4a0006', 'ask-wall0006')
    const asked = answers(sub, asking(OWN_ASK), asking(OWN_ASK, 'different'))
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    expect(asked).toHaveLength(2)
    await settle()
    expect((await getTask(sub.id)).user_status).toMatchObject({ state: 'needs', ask: OWN_ASK })
  })

  it('it leaves the ask out: nothing is on him, and it is told in its conversation where the decision waits', async () => {
    const { parent, sub } = await family('th-7e4a0007', 'ask-wall0007')
    answers(sub, asking(OWN_ASK), WORKING)
    expect(await askStatus(sub.id, sub.sid, Date.now())).toBe(true)
    await settle()
    expect((await getTask(sub.id)).user_status?.state).not.toBe('needs')
    const told = `${toldOn(sub.sid).map((m) => m.text).join('\n')}\n${await nextNote(sub.sid)}`
    expect(told).toContain('th-7e4a0007')
    expect(told).toContain(parent.id)
    // A conversation has no such line to fill in.
    expect(told).not.toContain('FOR_USER_ASK')
  })
})

describe('a subtask puts that ask up itself (task_report_set)', () => {
  it('refused with the card and its task; pointing at the card goes through, and his answer reaches it', async () => {
    const { parent, sub } = await family('th-7e4a0008', 'ask-wall0008')
    const report = { state: 'needs', ask: OWN_ASK, ask_more: MORE, user_kind: 'irreversible', user_kind_why: 'The edge is built over the pebbles and stays' }
    const refused = await call('PUT', `/api/v1/tasks/${sub.id}/report`, report, sub.sid)
    expect(refused.status, refused.text).toBe(409)
    expect(refused.text).toContain('same_ask')
    expect(refused.text).toContain('th-7e4a0008')
    expect(refused.text).toContain(parent.id)
    const pointed = await call('PUT', `/api/v1/tasks/${sub.id}/report`, { ...report, same_as: 'th-7e4a0008' }, sub.sid)
    expect(pointed.status, pointed.text).toBe(200)
    await waitsOnCard(sub, parent, 'th-7e4a0008')
    await hisAnswerReaches(sub, parent, 'th-7e4a0008', 'ask-wall0008')
  })
})

describe('the ask it put up itself (task_report_set) before the parent\'s card asked, its turn\'s end naming that card', () => {
  const REPORT = { state: 'needs', ask: OWN_ASK, ask_more: MORE, user_kind: 'irreversible', user_kind_why: 'The edge is built over the pebbles and stays' }
  /** The card comes after the ask: the write door met nothing. `turns` 'an earlier turn': that turn ended since, with the ask standing. */
  async function ownAsk(no: string, turns: 'this turn' | 'an earlier turn', report: Record<string, unknown> = REPORT): Promise<{ parent: Made; sub: Made; threadId: string; askId: string; endedMs: number }> {
    const threadId = `th-${no}`, askId = `ask-wall${no.slice(-4)}`
    const { parent, sub } = await family(threadId, askId)
    await writeThreadsFor(parent.id, (cur) => ({ file: { ...cur, threads: [] }, out: null }))
    const put = await call('PUT', `/api/v1/tasks/${sub.id}/report`, report, sub.sid)
    expect(put.status, put.text).toBe(200)
    let endedMs = Date.now()
    if (turns === 'an earlier turn') {
      answers(sub, asking(report.ask as string))
      expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
      endedMs += 30_000
    }
    await putCard(parent.id, card(parent.id, threadId, askId, [sub.id]))
    await settle()
    expect((await getTask(sub.id)).status_report).toMatchObject({ state: 'needs', ask: report.ask, ask_by_self: true })
    return { parent, sub, threadId, askId, endedMs }
  }
  const TURNS = ['this turn', 'an earlier turn'] as const
  const idOf = async (sub: Made) => (await getTask(sub.id)).status_report!.ask_id!

  it.each(TURNS)('written in %s: it waits on the card, as it wrote it, and his answer there reaches it', async (turns) => {
    const { parent, sub, threadId, askId, endedMs } = await ownAsk(turns === 'this turn' ? '7e4b1001' : '7e4b1002', turns)
    answers(sub, asking(OWN_ASK, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await waitsOnCard(sub, parent, threadId)
    expect((await getTask(sub.id)).status_report).toMatchObject({ ask: OWN_ASK, ask_more: MORE, ask_by_self: true })
    await hisAnswerReaches(sub, parent, threadId, askId)
  })

  it.each(TURNS)('written in %s, said in other words by its decision\'s id: the same', async (turns) => {
    const { parent, sub, threadId, endedMs } = await ownAsk(turns === 'this turn' ? '7e4b1003' : '7e4b1004', turns)
    const id = await idOf(sub)
    const asked = answers(sub, `${asking('Shall the pebbles go beneath that edge?', threadId)}\nFOR_USER_ASK_ID: ${id}`)
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    expect(asked).toHaveLength(1)
    await waitsOnCard(sub, parent, threadId)
    // The card closes with no word of his: its own ask, as it wrote it, is his again.
    await closeCard(parent, threadId, `ask-wall${threadId.slice(-4)}`, [sub.id])
    await settle()
    expect((await getTask(sub.id)).user_status).toMatchObject({ state: 'needs', ask: OWN_ASK })
  })

  it('said in other words with no card named: asked once more it names the card, and its next message says where its ask waits', async () => {
    const { parent, sub, threadId, endedMs } = await ownAsk('7e4b1011', 'an earlier turn')
    const say = (same?: string) => `${asking('Shall the pebbles go beneath that edge?', same)}\nFOR_USER_ASK_ID: `
    const id = await idOf(sub)
    const asked = answers(sub, say() + id, say(threadId) + id)
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    expect(asked).toHaveLength(2)
    await waitsOnCard(sub, parent, threadId)
    expect(await nextNote(sub.sid)).toContain(`(${threadId}) of Terrace rebuild (${parent.id})`)
  })

  it('pointed at that card by mistake at one turn\'s end, "different" at the next takes it back: it is on him, as it wrote it, and stays there', async () => {
    const { parent, sub, threadId, endedMs } = await ownAsk('7e4b1012', 'an earlier turn')
    answers(sub, asking(OWN_ASK, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await waitsOnCard(sub, parent, threadId)
    answers(sub, asking(OWN_ASK, 'different'))
    expect(await askStatus(sub.id, sub.sid, endedMs + 30_000)).toBe(true)
    await asksHimItself(sub)
    expect((await getTask(sub.id)).status_report).toMatchObject({ ask: OWN_ASK, ask_more: MORE, ask_by_self: true, ask_distinct: true })
    expect(await nextNote(sub.sid)).not.toContain(WAITS)
    answers(sub, asking(OWN_ASK))
    expect(await askStatus(sub.id, sub.sid, endedMs + 60_000)).toBe(true)
    await asksHimItself(sub)
  })

  const NOT_USED = (threadId: string) => `The card ${threadId} you named was not used`
  it.each([
    ['this turn', '7e4b1013', 'Can I do it?', 'Is this ok?'],
    ['an earlier turn', '7e4b1014', 'Merge it?', 'Merge it?'],
  ] as const)('written in %s, too short to be told by its words: it stays on him, and the session is told once why the card was not used', async (turns, no, mine, said) => {
    const { sub, threadId, endedMs } = await ownAsk(no, turns, { ...REPORT, ask: mine })
    answers(sub, asking(said, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await asksHimItself(sub, mine)
    expect(await nextNote(sub.sid)).toContain(NOT_USED(threadId))
    // The same ask and the same card at the next turn's end: it knows.
    unrideLine(sub.sid, `same-as:${sub.id}`)
    answers(sub, asking(said, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs + 30_000)).toBe(true)
    await asksHimItself(sub, mine)
    expect(await nextNote(sub.sid)).not.toContain(NOT_USED(threadId))
  })

  it.each(TURNS)('written in %s, longer than a status line holds, its words said again: it waits on the card, whole', async (turns) => {
    const long = `${OWN_ASK.slice(0, -1)}, ${Array.from({ length: 27 }, (_, i) => `row${i + 10}`).join(', ')}, and leave the upper path?`
    expect(long.length).toBeGreaterThan(280)
    const { parent, sub, threadId, endedMs } = await ownAsk(turns === 'this turn' ? '7e4b1015' : '7e4b1016', turns, { ...REPORT, ask: long })
    answers(sub, asking(long, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await waitsOnCard(sub, parent, threadId)
    expect((await getTask(sub.id)).status_report?.ask).toBe(long)
    expect(await nextNote(sub.sid)).not.toContain(NOT_USED(threadId))
  })

  it('it waits on one card and the turn\'s end names another: it stays where it waits, and the session is told so', async () => {
    const { parent, sub, threadId, endedMs } = await ownAsk('7e4b1017', 'an earlier turn')
    answers(sub, asking(OWN_ASK, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await waitsOnCard(sub, parent, threadId)
    const other = 'th-7e4b1117'
    await putCard(parent.id, { ...card(parent.id, other, 'ask-wall1117', []), ask: 'Which mortar for the upper steps?' } as OrgThread)
    // The card it waits on, named again, is no news.
    answers(sub, asking(OWN_ASK, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs + 30_000)).toBe(true)
    expect(await nextNote(sub.sid)).not.toContain('was not used')
    answers(sub, asking(OWN_ASK, other))
    expect(await askStatus(sub.id, sub.sid, endedMs + 60_000)).toBe(true)
    await waitsOnCard(sub, parent, threadId)
    expect(await nextNote(sub.sid)).toContain(`${NOT_USED(other)}: your ask waits on the card ${threadId}`)
  })

  it.each(TURNS)('written in %s, about something else than what the turn\'s end names the card for: it stays on him', async (turns) => {
    const OTHER = 'Order forty more seed trays for the spring sowing, or reuse the cracked ones?'
    const { sub, threadId, endedMs } = await ownAsk(turns === 'this turn' ? '7e4b1005' : '7e4b1006', turns,
      { state: 'needs', ask: OTHER, ask_more: 'Half of the trays are cracked. I recommend forty new ones: the old ones leak on the shelf.', user_kind: 'spending', user_kind_why: 'It buys trays' })
    answers(sub, asking(OWN_ASK, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await asksHimItself(sub, OTHER)
    const note = await nextNote(sub.sid)
    expect(note).not.toContain(WAITS)
    expect(note).toContain(NOT_USED(threadId))
  })

  it.each(TURNS)('written in %s, and the card it names asks him no more: its ask stays on him, and it is told why', async (turns) => {
    const { parent, sub, threadId, askId, endedMs } = await ownAsk(turns === 'this turn' ? '7e4b1007' : '7e4b1008', turns)
    await closeCard(parent, threadId, askId, [sub.id])
    answers(sub, asking(OWN_ASK, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    await asksHimItself(sub)
    expect(await nextNote(sub.sid)).toContain('it does not hold')
  })

  it.each(TURNS)('written in %s, and he answered on the card before it is named: it is asked once more with what he chose, and never waits on that card', async (turns) => {
    // A word in common with the card: of what he answered, only such cards are read by the model.
    const ask = `${OWN_ASK.slice(0, -1)} from the wall?`
    const { parent, sub, threadId, askId, endedMs } = await ownAsk(turns === 'this turn' ? '7e4b1009' : '7e4b1010', turns, { ...REPORT, ask })
    await replyOnThread({ viewer: parent.id, node: parent.id, threadId, text: 'Lay the gravel', askId, by: 'human', at: new Date().toISOString() })
    const asked = answers(sub, asking(ask, threadId))
    expect(await askStatus(sub.id, sub.sid, endedMs)).toBe(true)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain('he chose "Lay the gravel"')
    await asksHimItself(sub, ask)
  })
})
