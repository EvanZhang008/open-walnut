/**
 * A task has two decisions for him at once: one on a card of its own ("Which paint for the fence?") and one in its report
 * ("Which day for the hedge?"). Each is put before him once, each ends by his answer to it alone, and what he does to one never
 * moves the other. After EVERY step of a walk: what Needs you shows for the task, the card, and the report's question.
 *
 * What makes two questions one is an id or the agent's own word (`same_as`), or the very same words inside one task; never that they
 * stand side by side. Each walk runs through every way a report puts its question there (WAYS).
 *
 * What's real: server, task store, threads store, routes, the socket, the message queue, the send's own stamp on the session, the
 * switches of daily use. Mocked: constants and the Claude CLI (no turn runs; its end is the event it sends, its status answer the
 * words of a fake session). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-two-questions-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { TAKEN_MAX } from '../../src/core/org/ask-taken-report.js'
import { createSessionRequest } from '../../src/core/session-requests.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { boxWire, pressWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'
import type { UserStatus } from '../../src/core/user-status.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }

interface Node { id: string; sid: string }
interface Decision { ask: string; picks: string[] }
const PAINT: Decision = { ask: 'Which paint for the fence?', picks: ['Linseed oil', 'Green paint'] }
const HEDGE: Decision = { ask: 'Which day for the hedge?', picks: ['Friday', 'Monday'] }
/** The same two in other words of the task's. */
const PAINT_AGAIN: Decision = { ask: 'What shall the fence be painted with?', picks: PAINT.picks }
const HEDGE_AGAIN: Decision = { ask: 'When shall it be cut?', picks: HEDGE.picks }
const GRIT: Decision = { ask: 'How many bags of grit?', picks: ['Two bags', 'Five bags'] }

let port = 0
let n = 0
/** The sessions the runner holds: a fake one here answers the side questions. */
const held = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: { status: number; text: string }): void => expect(r.status, r.text.slice(0, 600)).toBeLessThan(300)

async function node(name: string): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `${name} ${n}`, source: 'local' })
  went(made)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}
const cardsOf = async (w: Node): Promise<OrgThread[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  went(r)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const cardOf = async (w: Node, id: string): Promise<OrgThread> => (await cardsOf(w)).find((x) => x.id === id)!
const stored = async (w: Node, id: string): Promise<OrgThread> => (await readThreads(w.id)).threads.find((x) => x.id === id)!
const reportOf = async (w: Node) => (await getTask(w.id)).status_report
const statusOf = async (w: Node): Promise<UserStatus | undefined> => {
  const r = await call('GET', `/api/tasks/${w.id}`)
  went(r)
  return (JSON.parse(r.text) as { task: { user_status?: UserStatus } }).task.user_status
}
const stateOf = (t: OrgThread): string => asAsked(t as never).state as string
const aside = (t: OrgThread): boolean => !!t.snoozed && Date.parse(t.snoozed.until) > Date.now()

const said = (ask: string | undefined, picks: readonly string[]): string => `${ask} (${picks.join(', ')})`
/** What Needs you shows of the task: each question its cards ask him, and each its status asks that no card of it holds, with its choices. A question shown twice is in it twice. */
async function needsYou(w: Node): Promise<string[]> {
  const s = await statusOf(w), cards = (await cardsOf(w)).filter((t) => stateOf(t) === 'needs' && !t.closed && !t.movedTo && !aside(t))
  const on = new Set(cards.map((t) => t.id))
  const loose = (s?.state === 'needs' ? s.actions ?? [] : []).filter((i) => i.kind === 'ask' && !i.snoozedUntil && !(i.threadId && on.has(i.threadId)))
  expect(s?.state === 'needs', 'the task reads Needs you while a question of it waits').toBe(cards.length + loose.length > 0)
  return [...cards.map((t) => said(t.ask, t.options?.map((o) => o.label) ?? [])), ...loose.map((i) => said(i.summary, i.options?.map((o) => o.label) ?? []))].sort()
}
/** After a step, and once nothing derived from it is left to run: these questions in Needs you, each once, the cards in these states, and the question the report keeps. */
async function shows(w: Node, step: string, want: { needs: Decision[]; cards: Record<string, string>; report: string | undefined }): Promise<void> {
  const check = async (): Promise<void> => {
    expect(await needsYou(w), step).toEqual(want.needs.map((d) => said(d.ask, d.picks)).sort())
    const cards = await cardsOf(w)
    for (const [id, state] of Object.entries(want.cards)) expect(stateOf(cards.find((t) => t.id === id)!), `${step}: ${id}`).toBe(state)
    expect((await reportOf(w))?.ask, `${step}: the question of the report`).toBe(want.report)
  }
  await vi.waitFor(check, SOON)
  await settled(w)
  await check()
}

/** Every derive of the task's status has run, those a derive starts behind it too. */
async function settled(w: Node): Promise<void> {
  for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync() }
}

async function openCard(w: Node, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  went(r)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
}
/** A card of `w` that asks `d` and waits on him. */
async function asking(w: Node, title: string, d: Decision): Promise<string> {
  const id = await openCard(w, title)
  went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND }, w.sid))
  return id
}

/** The turn's end asks the session where the work stands, once; it answers `lines`. */
async function turnSays(w: Node, lines: string[]): Promise<void> {
  let asked = 0
  held.set(w.sid, { sessionId: w.sid, askSideQuestion: async () => { asked += 1; return lines.join('\n') }, detach: () => {}, kill: () => {}, get active() { return false } })
  try { expect(await askStatus(w.id, w.sid, Date.now())).toBe(true) } finally { await settleStatusQuestion(w.sid, 10_000); held.delete(w.sid) }
  expect(asked, 'the questions put to the session at that end').toBe(1)
  await syncUserStatuses(new Set([w.id]))
}
/** As turnSays, for an end the task is asked about once more: it answers `first`, then `then`. What it was asked. */
async function turnTold(w: Node, first: string[], then: string[]): Promise<string[]> {
  const heard: string[] = []
  held.set(w.sid, { sessionId: w.sid, askSideQuestion: async (q: string) => { heard.push(q); return (heard.length > 1 ? then : first).join('\n') }, detach: () => {}, kill: () => {}, get active() { return false } })
  try { expect(await askStatus(w.id, w.sid, Date.now())).toBe(true) } finally { await settleStatusQuestion(w.sid, 10_000); held.delete(w.sid) }
  await syncUserStatuses(new Set([w.id]))
  return heard
}
const WORKING = ['FOR_USER_STATE: working', 'FOR_USER_NOW: Oiling the fence.']
const asksAtEnd = (d: Decision, more: string[] = []): string[] => ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${d.ask}`, `FOR_USER_ASK_OWN: user_own: ${KIND.user_kind_why}`, 'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${d.picks.join(' | ')}`, `FOR_USER_ASK_MORE: ${REPLY}`, ...more]
const report = async (w: Node, d: Decision, more: object = {}): Promise<void> => went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND, ...more }, w.sid))

/** The ways the task's report puts a question beside a card of its own. */
const WAYS: Record<string, (w: Node, d: Decision) => Promise<void>> = {
  'its report': (w, d) => report(w, d),
  'the end of its turn': (w, d) => turnSays(w, asksAtEnd(d)),
  'its report, which says it is another decision': (w, d) => report(w, d, { same_ask_reason: 'It is about something else than the card beside it.' }),
  'the end of its turn, which says it is another decision': (w, d) => turnSays(w, asksAtEnd(d, ['FOR_USER_ASK_SAME: different'])),
}

/** The ways the task says again what its card asks: at both doors a report comes in by, in the card's very words, or in others with the card named. */
const AGAIN: Record<string, (w: Node, card: string) => Promise<void>> = {
  'its turn ends with the card\'s question in its very words': (w) => turnSays(w, asksAtEnd(PAINT)),
  'its turn ends with the card\'s question in its very words, and names the card': (w, card) => turnSays(w, asksAtEnd(PAINT, [`FOR_USER_ASK_SAME: ${card}`])),
  'its turn ends with the card\'s question in other words, and names the card': (w, card) => turnSays(w, asksAtEnd(PAINT_AGAIN, [`FOR_USER_ASK_SAME: ${card}`])),
  'its report puts the card\'s question in its very words': (w) => report(w, PAINT),
  'its report puts the card\'s question in other words, and names the card': (w, card) => report(w, PAINT_AGAIN, { same_as: card }),
}
/** The ways the task says a card of its own asks what its report asked before, its question `id`: the card's words are others. */
const ITS_OWN: Record<string, (w: Node, card: string, id: string) => Promise<void>> = {
  'its turn ends with that question word for word, and names the card': (w, card) => turnSays(w, asksAtEnd(HEDGE, [`FOR_USER_ASK_SAME: ${card}`])),
  'its turn ends with that question by its id in other words, and names the card': (w, card, id) => turnSays(w, asksAtEnd(HEDGE_AGAIN, [`FOR_USER_ASK_ID: ${id}`, `FOR_USER_ASK_SAME: ${card}`])),
  'its report puts that question word for word, and names the card': (w, card) => report(w, HEDGE, { same_as: card }),
  'its report puts that question by its id in other words, and names the card': (w, card, id) => report(w, HEDGE_AGAIN, { ask_id: id, same_as: card }),
}

/** Where he writes from: the web page sends over its socket, the phone posts to the session. */
type From = 'web' | 'phone'
async function overSocket(payload: object): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
async function send(w: Node, message: string, extra: object = {}, from: From = 'web'): Promise<void> {
  const before = (await getSessionByClaudeId(w.sid))?.humanInputAt
  if (from === 'web') await overSocket({ sessionId: w.sid, message, ...extra })
  else went(await call('POST', `/api/v1/sessions/${w.sid}/messages`, { text: message, ...extra }))
  // The send's own bookkeeping runs behind it: the session says when he last wrote.
  await vi.waitFor(async () => expect((await getSessionByClaudeId(w.sid))?.humanInputAt).not.toBe(before), SOON)
}
/** His answer on the card: a press on a choice, or what he typed in its box. */
async function says(w: Node, id: string, words: string, from: From = 'web'): Promise<void> {
  const drawn = await cardOf(w, id), shown = asAsked(drawn as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  const pick = drawn.options?.some((o) => o.label === words)
  await send(w, words, { threadId: id, ...(pick ? pressWire({ ask: drawn.askId!, pick: words }) : boxWire(keptQuestionOf(shown)?.box)) }, from)
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
/** He chose the oil on the card `id`, and the task answered him there. */
async function setCardAnswered(w: Node, id: string): Promise<void> {
  await says(w, id, 'Linseed oil')
  went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'answered', reply: 'Linseed oil it is.' }, w.sid))
}
/** He takes his last words on that card back before the task read them. */
const takesBack = async (w: Node, id: string): Promise<void> => went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${(await stored(w, id)).messages.at(-1)!.key!}`))

/** The report was set three hours ago, and its phase moved with it: a turn of now is a later one, not the end of the turn that wrote it. */
async function setAWhileAgo(w: Node): Promise<void> {
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
  await updateTaskRaw(w.id, (cur) => ({ status_report: { ...cur.status_report!, at, turn_ended_at: at, ...(cur.status_report!.own_write_at ? { own_write_at: at } : {}) }, phase_changed_at: at }) as never, { source: 'test' })
  await syncUserStatuses(new Set([w.id]))
}
/** A turn of `w` runs and ends the way a real one does, and its session says nothing new of its status. */
async function turnWithNoReport(w: Node): Promise<void> {
  const said = await reportOf(w)
  await updateTaskRaw(w.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never)
  await syncUserStatuses(new Set([w.id]))
  await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  bus.emit(EventNames.SESSION_RESULT, { sessionId: w.sid, taskId: w.id, result: 'Read it.', isError: false }, ['*'], { source: 'session-runner' })
  await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('NEED_ACTION'), SOON)
  await syncUserStatuses(new Set([w.id]))
  const r = await reportOf(w)
  expect([r?.at, r?.ask_id, r?.ask], 'no new report').toEqual([said?.at, said?.ask_id, said?.ask])
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } }))
  await vi.waitFor(() => expect(askThreadsNow() && eachMessageRead()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The task asks him the paint on a card of its own, and `d` in its report, which Walnut puts on a card too. `age`: how long ago the report was written, at the turn that ends now or hours before. */
async function twoQuestions(puts: (w: Node, d: Decision) => Promise<void>, age: 'now' | 'hours ago' = 'hours ago'): Promise<{ w: Node; fence: string; hedge: string }> {
  const w = await node('Fence'), fence = await asking(w, 'The fence', PAINT)
  await shows(w, 'the card asks', { needs: [PAINT], cards: { [fence]: 'needs' }, report: undefined })
  await puts(w, HEDGE)
  const hedge = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === HEDGE.ask); expect(t, 'the card of the report\'s question').toBeDefined(); return t!.id }, SOON)
  if (age === 'hours ago') await setAWhileAgo(w)
  await shows(w, 'the report asks too', { needs: [PAINT, HEDGE], cards: { [fence]: 'needs', [hedge]: 'needs' }, report: HEDGE.ask })
  return { w, fence, hedge }
}

describe.each(Object.entries(WAYS))('a card of the task asks him, and beside it %s', (_way, puts) => {
  it.each([
    ['presses a choice on the card', 'Linseed oil', 'hours ago', 'web'],
    ['presses a choice on the card on his phone', 'Linseed oil', 'hours ago', 'phone'],
    ['presses a choice on the card right after the report', 'Linseed oil', 'now', 'web'],
    ['types words of his own in the card\'s box', 'Neither, leave the wood as it is', 'hours ago', 'web'],
  ] as const)('he %s, and the turns after it write no report: the card is answered, and the hedge question waits on him, until he answers it too', async (_how, words, age, from) => {
    const { w, fence, hedge } = await twoQuestions(puts, age)
    const hedgeAlone = { needs: [HEDGE], cards: { [fence]: 'working', [hedge]: 'needs' }, report: HEDGE.ask }
    await says(w, fence, words, from)
    await shows(w, 'he answered the card', hedgeAlone)
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', hedgeAlone)
    await turnWithNoReport(w)
    await shows(w, 'one more', hedgeAlone)
    await setAWhileAgo(w)
    await says(w, hedge, 'Monday', from)
    await shows(w, 'he answered it, before any turn', { needs: [], cards: { [fence]: 'working', [hedge]: 'working' }, report: undefined })
    await turnWithNoReport(w)
    await shows(w, 'he answered the hedge question too', { needs: [], cards: { [fence]: 'working', [hedge]: 'working' }, report: undefined })
  })

  // A line in the chat names no question, so it counts for the report's: that one is off him from the line on, and ends when the task next reports.
  it('he answers the hedge question in the chat: it is off him, and the card still waits', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await send(w, 'Take the hedge on Friday')
    await shows(w, 'he wrote in the chat', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'pending' }, report: HEDGE.ask })
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'pending' }, report: HEDGE.ask })
    await turnSays(w, WORKING)
    await shows(w, 'the task works on', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'pending' }, report: undefined })
    expect((await reportOf(w))?.last_ask).toMatchObject({ ask: HEDGE.ask, over: { why: 'You wrote in the chat after it was asked.' } })
  })

  it('he answers the hedge question on the card Walnut put it on: it ends, and the card of the task\'s own still waits', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await says(w, hedge, 'Friday')
    await shows(w, 'he answered the hedge question', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'working' }, report: undefined })
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'working' }, report: undefined })
    await turnSays(w, WORKING)
    await shows(w, 'the task works on', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'working' }, report: undefined })
  })

  it('he answers the card, and the task reports that it works on with no word on the hedge: the hedge question still waits on him', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    const hedgeAlone = { needs: [HEDGE], cards: { [fence]: 'working', [hedge]: 'needs' }, report: HEDGE.ask }
    await says(w, fence, 'Linseed oil')
    await turnSays(w, WORKING)
    await shows(w, 'its turn ends with "working"', hedgeAlone)
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Oil the fence' }, w.sid))
    await shows(w, 'its report says "working"', hedgeAlone)
    // With the reason it is over, it ends.
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Oil the fence', close_why: 'The hedge waits for the paint now.' }, w.sid))
    await shows(w, 'its report says why the hedge question is over', { needs: [], cards: { [fence]: 'working', [hedge]: 'pending' }, report: undefined })
  })

  it('he takes his answer to the card back: the card asks him again, and the hedge question never moved', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await says(w, fence, 'Linseed oil')
    await shows(w, 'he answered the card', { needs: [HEDGE], cards: { [fence]: 'working', [hedge]: 'needs' }, report: HEDGE.ask })
    await takesBack(w, fence)
    const both = { needs: [PAINT, HEDGE], cards: { [fence]: 'needs', [hedge]: 'needs' }, report: HEDGE.ask }
    await shows(w, 'he took it back', both)
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', both)
  })

  it('a second card of the task asks a third decision: three wait, each once, and each answer moves its own alone', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    const grit = await asking(w, 'The grit', GRIT)
    await shows(w, 'the third asks', { needs: [PAINT, HEDGE, GRIT], cards: { [fence]: 'needs', [hedge]: 'needs', [grit]: 'needs' }, report: HEDGE.ask })
    await says(w, grit, 'Two bags')
    await shows(w, 'he answered the grit', { needs: [PAINT, HEDGE], cards: { [fence]: 'needs', [hedge]: 'needs', [grit]: 'working' }, report: HEDGE.ask })
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', { needs: [PAINT, HEDGE], cards: { [fence]: 'needs', [hedge]: 'needs', [grit]: 'working' }, report: HEDGE.ask })
    await says(w, hedge, 'Monday')
    await turnWithNoReport(w)
    await shows(w, 'he answered the hedge question', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'working', [grit]: 'working' }, report: undefined })
    await says(w, fence, 'Green paint')
    await turnWithNoReport(w)
    await shows(w, 'he answered the fence', { needs: [], cards: { [fence]: 'working', [hedge]: 'working', [grit]: 'working' }, report: undefined })
  })

  // What the task says of the card's question is of that one alone: the hedge question, which he has not answered, is not over by it.
  it.each(Object.entries(AGAIN))('%s: the hedge question still waits on him, each once, and each ends by his answer to it', async (_how, tells) => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await tells(w, fence)
    const both = { needs: [PAINT, HEDGE], cards: { [fence]: 'needs', [hedge]: 'needs' }, report: HEDGE.ask }
    await shows(w, 'it said the paint again', both)
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', both)
    await setAWhileAgo(w)
    await says(w, fence, 'Linseed oil')
    await turnWithNoReport(w)
    await shows(w, 'he answered the card', { needs: [HEDGE], cards: { [fence]: 'working', [hedge]: 'needs' }, report: HEDGE.ask })
    await says(w, hedge, 'Monday')
    await turnSays(w, WORKING)
    await shows(w, 'he answered the hedge question too', { needs: [], cards: { [fence]: 'working', [hedge]: 'working' }, report: undefined })
    expect(await cardsOf(w), 'no card beside the two').toHaveLength(2)
  })

  it('he answers the card, and a report puts its question again in its very words: the hedge question still waits on him', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await says(w, fence, 'Linseed oil')
    await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT.ask, ask_more: REPLY, ask_kind: 'single', ask_options: PAINT.picks, ...KIND }, w.sid)
    await shows(w, 'it said the paint again', { needs: [HEDGE], cards: { [fence]: 'working', [hedge]: 'needs' }, report: HEDGE.ask })
  })

  // A card its lead put up holds no decision id: what the report says of it must never be read as the hedge question for reading alike.
  it.each([
    ['its turn ends with that question in its very words', (w: Node) => turnSays(w, asksAtEnd(PAINT))],
    ['its turn ends with that question in its very words, and names the card', (w: Node, card: string) => turnSays(w, asksAtEnd(PAINT, [`FOR_USER_ASK_SAME: ${card}`]))],
    ['its report puts that question in its very words', (w: Node) => report(w, PAINT)],
    ['its report puts that question in its very words, and names the card', (w: Node, card: string) => report(w, PAINT, { same_as: card })],
  ] as const)('its lead asks the paint on a card of the task, and %s: the hedge question still waits on him, each once', async (_how, tells) => {
    const w = await node('Fence'), lead = await node('Garden')
    await updateTaskRaw(w.id, { parent_task_id: lead.id } as never, { source: 'test' })
    const fence = await openCard(w, 'The fence')
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${fence}`, { state: 'needs', ask: PAINT.ask, reply: REPLY, options: PAINT.picks.map((label) => ({ label })), ...KIND }, lead.sid))
    await puts(w, HEDGE)
    const hedge = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === HEDGE.ask); expect(t, 'the card of the report\'s question').toBeDefined(); return t!.id }, SOON)
    await setAWhileAgo(w)
    const both = { needs: [PAINT, HEDGE], cards: { [fence]: 'needs', [hedge]: 'needs' }, report: HEDGE.ask }
    await shows(w, 'both ask', both)
    await tells(w, fence)
    await shows(w, 'it said the paint again', both)
    await says(w, fence, 'Linseed oil')
    await turnWithNoReport(w)
    await shows(w, 'he answered the card', { needs: [HEDGE], cards: { [fence]: 'working', [hedge]: 'needs' }, report: HEDGE.ask })
  })

  // Naming the card says the question is that card's, and he answered it there. Whether it is that very question is the task's to say, once it knows his answer.
  // "new" is what the status question asks it to write for any question but the hedge's: it says nothing of the card's.
  it.each([
    ['has not read it yet', false, [] as string[]],
    ['read it and answered him there', true, []],
    ['read it and answered him there, and says "new"', true, ['FOR_USER_ASK_ID: new']],
  ])('he answers the card, the task %s, and its turn ends with the card\'s question in other words, the card named: the hedge question still waits on him, and the paint is not asked again', async (_how, read, more) => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await says(w, fence, 'Linseed oil')
    if (read) went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${fence}`, { state: 'answered', reply: 'Linseed oil it is.' }, w.sid))
    const hedgeAlone = { needs: [HEDGE], cards: { [fence]: read ? 'answered' : 'working', [hedge]: 'needs' }, report: HEDGE.ask }
    const again = asksAtEnd(PAINT_AGAIN, [...more, `FOR_USER_ASK_SAME: ${fence}`])
    expect((await turnTold(w, again, WORKING)).map((q) => q.includes('he chose "Linseed oil"')), 'asked once more, with his answer').toEqual([false, true])
    await shows(w, 'it left the paint out', hedgeAlone)
    const told = pendingRiding(w.sid)?.text ?? ''
    if (read) expect(told, 'the task hears what he answered').toContain('he chose "Linseed oil"')
    else expect(told, 'his answer is on its way to it').not.toContain('already answered')
    await turnSays(w, again)
    await shows(w, 'it said the very same once more', hedgeAlone)
    const set = (set1: object = {}) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT_AGAIN.ask, ask_kind: 'single', ask_options: PAINT.picks, ...KIND, same_as: fence, ...set1 }, w.sid)
    const refused = await set()
    expect([refused.status, refused.text]).toEqual([409, expect.stringMatching(/he chose .*Linseed oil.*To ask it all the same, leave out same_as\./)])
    await shows(w, 'its report was told his answer', hedgeAlone)
    await setAWhileAgo(w)
    await says(w, hedge, 'Monday')
    await turnSays(w, WORKING)
    await shows(w, 'he answered the hedge question too', { needs: [], cards: { [fence]: read ? 'answered' : 'working', [hedge]: 'working' }, report: undefined })
    went(await set({ same_ask_reason: 'The oil he chose is sold out.' }))
    await vi.waitFor(async () => expect(await needsYou(w)).toEqual([said(PAINT_AGAIN.ask, PAINT.picks)]), SOON)
  })

  // The card named is where another question was answered: the one asked now he never saw, and it is before him.
  it.each([
    ['that names no decision', [] as string[]],
    ['that it says is new', ['FOR_USER_ASK_ID: new']],
  ])('he answers the card, and its turn ends with another question %s, that card named: it is asked, each other one too', async (_how, more) => {
    const w = await node('Fence'), fence = await asking(w, 'The fence', PAINT)
    await setCardAnswered(w, fence)
    for (const next of [GRIT, { ask: 'Linseed oil is sold out: which other one?', picks: ['Tung oil', 'Walnut oil'] }]) {
      const lines = asksAtEnd(next, [...more, `FOR_USER_ASK_SAME: ${fence}`])
      expect(await turnTold(w, lines, lines), 'told his answer, it keeps its question').toHaveLength(2)
      await vi.waitFor(async () => expect(await needsYou(w)).toEqual([said(next.ask, next.picks)]), SOON)
      await settled(w)
      expect(await needsYou(w)).toEqual([said(next.ask, next.picks)])
      await turnSays(w, [...WORKING, 'FOR_USER_ASK_CLOSE_WHY: It was settled in the garden.'])
      await vi.waitFor(async () => expect(await needsYou(w)).toEqual([]), SOON)
    }
  })

  // The card Walnut opened for the report's question holds no decision of its own: his answer there is one all the same.
  it('he answers the card of the hedge question, and the task asks it again in other words, that card named: it is told his answer at both doors', async () => {
    const { w, fence, hedge } = await twoQuestions(puts)
    const early = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: HEDGE_AGAIN.ask, ask_kind: 'single', ask_options: HEDGE.picks, ...KIND, same_as: hedge }, w.sid)
    expect([early.status, early.text], 'not answered yet: that card shows this question').toEqual([409, expect.stringContaining(`pass ask_id \\"${(await reportOf(w))!.ask_id}\\"`)])
    await says(w, hedge, 'Monday')
    const refused = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: HEDGE_AGAIN.ask, ask_kind: 'single', ask_options: HEDGE.picks, ...KIND, same_as: hedge }, w.sid)
    expect([refused.status, refused.text]).toEqual([409, expect.stringContaining('he chose \\"Monday\\"')])
    expect((await turnTold(w, asksAtEnd(HEDGE_AGAIN, [`FOR_USER_ASK_SAME: ${hedge}`]), WORKING))[1]).toContain('he chose "Monday"')
    await vi.waitFor(async () => expect(await needsYou(w)).toEqual([said(PAINT.ask, PAINT.picks)]), SOON)
    expect(stateOf(await cardOf(w, fence))).toBe('needs')
  })

  it('a task that may not read his words on a private card names it for that task: it is told where he answered, not what', async () => {
    const w = await node('Fence'), other = await node('Shed'), fence = await asking(w, 'The fence', PAINT)
    await setCardAnswered(w, fence)
    await updateTaskRaw(w.id, { sync_hold: true } as never, { source: 'test' })
    const refused = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT_AGAIN.ask, ask_kind: 'single', ask_options: PAINT.picks, ...KIND, same_as: fence }, other.sid)
    expect(refused.status, refused.text).toBe(409)
    expect(refused.text).toContain(fence)
    expect(refused.text).not.toContain('Linseed')
  })

  it.each(['a card of the task', 'a card of its own'])('its lead says, by the hedge question\'s id, that %s asks it already: that one call puts it there alone', async (whose) => {
    const w = await node('Hedge'), lead = await node('Garden')
    await updateTaskRaw(w.id, { parent_task_id: lead.id } as never, { source: 'test' })
    await puts(w, HEDGE)
    const hedge = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === HEDGE.ask); expect(t, 'the card of the report\'s question').toBeDefined(); return t!.id }, SOON)
    await setAWhileAgo(w)
    const ours = whose === 'a card of the task', onIt: Decision = { ...HEDGE, ask: 'Which day suits the hedge cutting?' }, card = await asking(ours ? w : lead, 'The hedge cutting', onIt)
    const set = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: HEDGE_AGAIN.ask, ask_kind: 'single', ask_options: HEDGE.picks, ...KIND, ask_id: (await reportOf(w))!.ask_id, same_as: card }, lead.sid)
    went(set)
    expect(JSON.parse(set.text), 'nothing of it is left to end').not.toHaveProperty('ask_kept')
    await vi.waitFor(async () => expect((await stored(w, hedge)).closed?.why).toBe(`It is asked on "The hedge cutting"${ours ? '' : ` of "${(await getTask(lead.id)).title}"`} now.`), SOON)
    await settled(w)
    expect(await needsYou(w)).toEqual(ours ? [said(onIt.ask, onIt.picks)] : [])
    expect(stateOf(await cardOf(ours ? w : lead, card))).toBe('needs')
  })

  // Word for word the question its report asked before: he answered it, and the card beside it asks another matter.
  it.each(['its turn\'s end', 'its report'])('he answers the hedge question, and the task asks it again in its very words by %s: it is told his answer first, and he is not asked again', async (door) => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await says(w, hedge, 'Monday')
    if (door === 'its report') {
      const again = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: HEDGE.ask, ask_more: REPLY, ask_kind: 'single', ask_options: HEDGE.picks, ...KIND }, w.sid)
      expect([again.status, again.text]).toEqual([409, expect.stringContaining('he chose \\"Monday\\"')])
      await shows(w, 'it was told his answer', { needs: [PAINT], cards: { [fence]: 'needs', [hedge]: 'working' }, report: undefined })
    } else {
      expect((await turnTold(w, asksAtEnd(HEDGE), WORKING)).map((q) => q.includes('he chose "Monday"')), 'asked once more, with his answer').toEqual([false, true])
      await vi.waitFor(async () => expect(await needsYou(w)).toEqual([said(PAINT.ask, PAINT.picks)]), SOON)
      expect((await reportOf(w))?.ask).toBeUndefined()
    }
  })

  it.each(['its turn\'s end', 'its report'])('the task hands the hedge question to its lead by %s: the card Walnut opened for it says who has it', async (door) => {
    const lead = await node('Garden'), w = await node('Hedge')
    await updateTaskRaw(lead.id, { org_role: 'vp' } as never, { source: 'test' })
    await puts(w, HEDGE)
    const hedge = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === HEDGE.ask); expect(t, 'the card of the report\'s question').toBeDefined(); return t!.id }, SOON)
    await setAWhileAgo(w)
    const rq = await createSessionRequest({ fromSessionId: w.sid, toSessionId: lead.sid, toTaskId: lead.id, text: 'Please ask him which day suits for the hedge.', fromTaskId: w.id } as never)
    await (door === 'its report' ? report(w, HEDGE, { same_as: rq.id }) : turnSays(w, asksAtEnd(HEDGE, [`FOR_USER_ASK_SAME: ${rq.id}`])))
    await vi.waitFor(async () => expect((await stored(w, hedge)).closed?.why).toBe(`The task handed it to "${(await getTask(lead.id)).title}", which has it now.`), SOON)
  })

  it.each([['its turn\'s end', true], ['its turn\'s end', false], ['its report', true], ['its report', false]] as const)('one card after another asks him, each said again by %s and answered by him (the task writes that it is done: %s): the hedge question waits through all of them, and none comes back', async (door, writes) => {
    const w = await node('Beds')
    await puts(w, HEDGE)
    const hedge = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === HEDGE.ask); expect(t, 'the card of the report\'s question').toBeDefined(); return t!.id }, SOON)
    await setAWhileAgo(w)
    // A card asks beside one he answered only once the task wrote what came of that: with nothing written, all of them ask first.
    const seeds = Array.from({ length: TAKEN_MAX + 2 }, (_, i): Decision => ({ ask: `Which seed for bed ${i + 1}?`, picks: [`Kale ${i + 1}`, `Beet ${i + 1}`] }))
    const opened = writes ? [] : await Promise.all(seeds.map((seed, i) => asking(w, `Bed ${i + 1}`, seed)))
    for (const [i, seed] of seeds.entries()) {
      const bed = opened[i] ?? await asking(w, `Bed ${i + 1}`, seed), later = writes ? [] : seeds.slice(i + 1)
      await (door === 'its report' ? report(w, seed, { same_as: bed }) : turnSays(w, asksAtEnd(seed, [`FOR_USER_ASK_SAME: ${bed}`])))
      await shows(w, `bed ${i + 1} asks`, { needs: [seed, HEDGE, ...later], cards: { [bed]: 'needs', [hedge]: 'needs' }, report: HEDGE.ask })
      await setAWhileAgo(w)
      await says(w, bed, seed.picks[0]!)
      await shows(w, `he answered bed ${i + 1}`, { needs: [HEDGE, ...later], cards: { [bed]: 'working', [hedge]: 'needs' }, report: HEDGE.ask })
      if (writes) went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${bed}`, { state: 'answered', reply: `${seed.picks[0]} is sown.` }, w.sid))
    }
  })

  it.each(Object.entries(ITS_OWN))('%s: it is asked once, on that card, and the card Walnut opened for it says where it went', async (_how, tells) => {
    const w = await node('Hedge')
    await puts(w, HEDGE)
    const hedge = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === HEDGE.ask); expect(t, 'the card of the report\'s question').toBeDefined(); return t!.id }, SOON)
    const own = await asking(w, 'The hedge cutting', { ...HEDGE, ask: 'Which day suits the hedge cutting?' }), onIt: Decision = { ...HEDGE, ask: 'Which day suits the hedge cutting?' }
    await setAWhileAgo(w)
    await shows(w, 'worded apart, both ask', { needs: [HEDGE, onIt], cards: { [hedge]: 'needs', [own]: 'needs' }, report: HEDGE.ask })
    await tells(w, own, (await reportOf(w))!.ask_id!)
    await shows(w, 'it said they are one', { needs: [onIt], cards: { [own]: 'needs' }, report: undefined })
    expect((await stored(w, hedge)).closed?.why).toBe('It is asked on "The hedge cutting" now.')
    await turnWithNoReport(w)
    await says(w, own, 'Friday')
    await turnSays(w, WORKING)
    await shows(w, 'he answered it there', { needs: [], cards: { [own]: 'working' }, report: undefined })
  })

  it.each([
    ['a choice', 'Linseed oil'],
    ['words of his own', 'Neither, leave the wood as it is'],
  ])('he answers the card with %s, and the task merges it into the hedge question\'s card: the hedge question still waits on him', async (_how, words) => {
    const { w, fence, hedge } = await twoQuestions(puts)
    await says(w, fence, words)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${fence}`, { merge_into: hedge, left_open: 'The wood itself is not oiled yet.' }, w.sid))
    const hedgeAlone = { needs: [HEDGE], cards: { [hedge]: 'needs' }, report: HEDGE.ask }
    await shows(w, 'one card now', hedgeAlone)
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', hedgeAlone)
    await turnSays(w, WORKING)
    await shows(w, 'its turn ends with "working"', hedgeAlone)
  })

  // Not held here, for it is to change: a report that asks again in other words and names no id takes the place of the question it
  // asked before (one shown, the newest; other choices or another subject the same), and the earlier one leaves his sight unanswered.

  // The very same words with the same choices inside one task are one decision: the card keeps it, the report gives it up, and his answer on the card ends it.
  it('the report asks the card\'s very question: it is put once, on that card, and his answer there ends it', async () => {
    const w = await node('Fence'), fence = await asking(w, 'The fence', PAINT)
    await puts(w, PAINT)
    await shows(w, 'the report asks it too', { needs: [PAINT], cards: { [fence]: 'needs' }, report: undefined })
    expect(await cardsOf(w), 'no card beside it').toHaveLength(1)
    await setAWhileAgo(w)
    await says(w, fence, 'Linseed oil')
    await shows(w, 'he answered the card', { needs: [], cards: { [fence]: 'working' }, report: undefined })
    await turnWithNoReport(w)
    await shows(w, 'a turn with no report', { needs: [], cards: { [fence]: 'working' }, report: undefined })
  })
})
