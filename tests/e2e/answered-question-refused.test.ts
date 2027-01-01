/**
 * A question he answered is not asked again: the same question, by its id or in its very words, is refused every time a report puts
 * it, in the turn he answered it, after that turn and after a restart, on both stores, and taken off the status lines of a turn's end.
 * It goes through only with a word on what changed about it (`same_ask_reason`, FOR_USER_ASK_NEW). Other words are another question,
 * and so are words of his that the task did not mark as the answer: there the older rule stands.
 *
 * What's real: server, task store, threads store, the report's route, the thread's route, the socket he sends over, the message queue,
 * the status sync. Mocked: constants and the Claude CLI. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-refused-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getQueue, markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { __resetAskRepeat } from '../../src/core/ask-repeat.js'
import { resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { boxWire, pressWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'
import type { UserStatus } from '../../src/core/user-status.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }

interface Node { id: string; sid: string }
interface Decision { ask: string; picks: string[] }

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
/** As turnSays, for an end the task is asked about once more: it answers `first`, then `then`. What it was asked. */
async function turnTold(w: Node, first: string[], then: string[]): Promise<string[]> {
  const heard: string[] = []
  held.set(w.sid, { sessionId: w.sid, askSideQuestion: async (q: string) => { heard.push(q); return (heard.length > 1 ? then : first).join('\n') }, detach: () => {}, kill: () => {}, get active() { return false } })
  try { expect(await askStatus(w.id, w.sid, Date.now())).toBe(true) } finally { await settleStatusQuestion(w.sid, 10_000); held.delete(w.sid) }
  await syncUserStatuses(new Set([w.id]))
  return heard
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
  await send(w, words, { threadId: id, ...pressWire({ ask: drawn.askId!, ...(pick ? { pick: words } : {}) }), ...(pick ? {} : boxWire(keptQuestionOf(shown)?.box)) }, from)
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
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


const TREE: Decision = { ask: 'Which tree is best beside a gate?', picks: ['Apple', 'Pear'] }
const MORE = 'The apple fruits sooner.', TYPED = 'Neither for now, I look in the shed first.', IN_THE_CHAT = 'Take the apple tree then.'
const HOWS = ['presses a choice', 'writes in the chat, and the task marks it as the answer', 'types words of his own on the card'] as const
type How = (typeof HOWS)[number]
/** The task's session takes what waits in its queue, as its CLI does: no turn runs in this file. */
const reads = async (w: Node): Promise<void> => { const rows = await markProcessing(w.sid); await removeProcessed(w.sid, rows.map((r) => r.id)) }
/** The task asks TREE by its report, he answers it `how`, the task reads it, and answers him on that card. */
async function answered(w: Node, how: How, { replied = true, own = true } = {}): Promise<void> {
  if (own) await openCard(w, 'The garden')
  expect((await puts(w)).status).toBe(200)
  const on = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => stateOf(x) === 'needs' && !x.closed && x.ask === TREE.ask); expect(t, 'a card asks it').toBeDefined(); return t!.id }, SOON)
  if (how === HOWS[1]) { await send(w, IN_THE_CHAT); await settled(w) } else await says(w, on, how === HOWS[0] ? 'Apple' : TYPED)
  await reads(w); await settled(w)
  if (!replied) return
  went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${on}`, { state: 'answered', reply: 'Good.', ...(how === HOWS[1] ? { user_words: IN_THE_CHAT } : {}) }, w.sid))
  await settled(w)
}
const askId = async (w: Node): Promise<string> => (await readThreads(w.id)).threads.flatMap((t) => [t.opener, ...t.messages]).flatMap((m) => m?.replies ?? []).find((r) => r.ask === TREE.ask)!.askId!
/** The task's report asks TREE, with `more` of its own. */
async function puts(w: Node, more: object = {}): Promise<{ status: number; text: string }> {
  const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: TREE.ask, ask_more: MORE, ask_kind: 'single', ask_options: TREE.picks, ...KIND, ...more }, w.sid)
  await settled(w); return r
}
const NEXT = 'Which stake holds the young tree?'
const OTHER = 'By the gate, which tree shall it be?', CHANGED = 'The nursery has no apple tree left.'
/** The ways a report puts the question he answered. */
const AGAIN: Record<string, (w: Node) => Promise<object>> = {
  'the same': async () => ({}),
  'another explanation': async () => ({ ask_more: 'The pear is cheaper this week.' }),
  'new choices': async () => ({ ask_options: [...TREE.picks, 'Plum'] }),
  'its id, in other words': async (w) => ({ ask_id: await askId(w), ask: OTHER }),
}
const WHEN: Record<string, (w: Node) => Promise<void>> = {
  'in the same turn': async () => {},
  'once the turn is over, and it reported nothing': turnWithNoReport,
  'once the turn is over, which said it works on': async (w) => { await turnTold(w, WORKING, WORKING) },
}
const WORKING = ['FOR_USER_STATE: working', 'FOR_USER_NOW: I order the tree.']
const atEnd = (more: string[] = []): string[] => ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${TREE.ask}`, `FOR_USER_ASK_OWN: user_own: ${KIND.user_kind_why}`, 'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${TREE.picks.join(' | ')}`, `FOR_USER_ASK_MORE: ${MORE}`, ...more]

/** Three writes of it are refused, he is asked nothing, and what the refusal says is enough to go on. */
async function refused(w: Node, how: How, more: object): Promise<void> {
  const waited = await needsYou(w)
  for (let i = 0; i < 3; i++) {
    const r = await puts(w, more)
    expect(r.status, r.text.slice(0, 300)).toBe(409)
    expect(r.text).toContain('same_ask_reason')
    expect(r.text).toContain(how === HOWS[0] ? 'he chose \\"Apple\\"' : 'he wrote \\"Take the apple tree then.\\"')
  }
  expect(await needsYou(w), 'nothing more is put on him').toEqual(waited)
}
const STANDS = [HOWS[0], HOWS[1]] as const

describe.each([['the database', true], ['files', false]] as const)('on %s', (_store, onDb) => {
  beforeAll(async () => {
    went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } }))
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })

  it.each(STANDS.flatMap((how) => Object.keys(WHEN).flatMap((when) => Object.keys(AGAIN).map((what) => [how, when, what] as const))))('he %s; %s; its report puts it again (%s): refused every time', async (how, when, what) => {
    const w = await node('Garden'); await answered(w, how); await WHEN[when]!(w); await refused(w, how, await AGAIN[what]!(w))
  })

  it('after a restart it is refused every time too', async () => {
    const rows: [Node, How, string][] = []
    for (const how of STANDS) for (const what of Object.keys(AGAIN)) { const w = await node('Garden'); await answered(w, how); rows.push([w, how, what]) }
    await stopServer(); __resetAskRepeat(); resetTurnEnds()
    port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
    for (const [w, how, what] of rows) await refused(w, how, await AGAIN[what]!(w))
  }, 180_000)

  it.each([true, false].flatMap((own) => ['Which of them fruits sooner?', 'Anything that lasts.'].map((words) => [own ? 'a card of the task' : 'a card Walnut opened', words, own] as const)))('he writes back on %s, "%s", and the task asks the same again before it replies: the report tells it his words once and then goes through, and on the card it is refused until he has his reply', async (_on, words, own) => {
    const back = async (): Promise<[Node, string]> => {
      const w = await node('Garden'); if (own) await openCard(w, 'The garden')
      expect((await puts(w)).status).toBe(200)
      const on = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => stateOf(x) === 'needs' && !x.closed && x.ask === TREE.ask); expect(t).toBeDefined(); return t!.id }, SOON)
      await says(w, on, words); await reads(w); await settled(w); return [w, on]
    }
    const [w] = await back(), no = await puts(w)
    expect(no.status).toBe(409); expect(no.text).toContain(`and wrote: \\"${words}\\"`); expect(await needsYou(w)).toEqual([])
    for (let i = 0; i < 2; i++) { expect((await puts(w)).status).toBe(200); expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)]) }
    const [v, on] = await back(), asks = () => call('PATCH', `/api/v1/tasks/${v.id}/threads/${on}`, { state: 'needs', ask: TREE.ask, options: TREE.picks.map((label) => ({ label })), ...KIND }, v.sid)
    for (let i = 0; i < 2; i++) { const held = await asks(); expect(held.status).toBe(409); expect(held.text).toContain(words) }
    went(await call('PATCH', `/api/v1/tasks/${v.id}/threads/${on}`, { state: 'answered', reply: 'The apple does.' }, v.sid))
    went(await asks()); await settled(v); expect(await needsYou(v)).toEqual([said(TREE.ask, TREE.picks)])
  })
  it.each(STANDS)('he %s; the report says which term changed, or asks another question: it goes through and waits on him once', async (how) => {
    for (const more of [{ same_ask_reason: CHANGED }, { ask: OTHER }, { ask_id: 'new' }]) {
      const w = await node('Garden'); await answered(w, how)
      for (let i = 0; i < 2; i++) expect((await puts(w, more)).status, JSON.stringify(more)).toBe(200)
      expect(await needsYou(w)).toEqual([said('ask' in more ? more.ask : TREE.ask, TREE.picks)])
    }
  })

  it.each([true, false].flatMap((own) => [['presses a choice', 'Pear'], ['types words of his own', 'Anything that lasts.']].map(([how, words]) => [own ? 'a card of the task' : 'a card Walnut opened', how!, words!, own] as const)))('he answers a question on %s, the report puts a new one in the same words, and he %s there: the next new one is told once what he wrote, and then goes through', async (_on, _how, words, own) => {
    const w = await node('Garden'); await answered(w, HOWS[0], { own })
    expect((await puts(w, { ask_id: 'new' })).status).toBe(200)
    const on = (await cardsOf(w)).find((t) => stateOf(t) === 'needs' && !t.closed)!.id
    await says(w, on, words); await reads(w); await settled(w)
    const no = await puts(w, { ask_id: 'new' }); expect(no.status, no.text.slice(0, 200)).toBe(409); expect(no.text).toContain(words)
    for (let i = 0; i < 2; i++) expect((await puts(w, { ask_id: 'new' })).status).toBe(200)
    expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)])
  })

  it.each(Object.keys(WHEN).flatMap((when) => Object.keys(AGAIN).map((what) => [when, what] as const)))('he types words of his own on the card; %s; its report puts it again (%s): told once what he wrote, with no word on what they decide, and then it goes through', async (when, what) => {
    const w = await node('Garden'); await answered(w, HOWS[2]); await WHEN[when]!(w)
    const waited = await needsYou(w), more = await AGAIN[what]!(w), no = await puts(w, more)
    expect(no.status, no.text.slice(0, 300)).toBe(409)
    expect(no.text).toContain(`and wrote: \\"${TYPED}\\"`); expect(no.text).toContain('or ask again if it still needs them')
    for (const words of ['already answered', 'he chose', 'refused each time']) expect(no.text).not.toContain(words)
    expect(await needsYou(w), 'nothing is put on him yet').toEqual(waited)
    for (let i = 0; i < 2; i++) expect((await puts(w, more)).status).toBe(200)
    expect(await needsYou(w)).toHaveLength(1)
  })

  // His words on that card still wait for a reply of the task: what it asks knowing them must not be held behind that reply, or it is asked nowhere.
  const CARDS = [['a card of the task', true], ['a card Walnut opened', false]] as const
  it.each(CARDS.flatMap(([on, own]) => Object.keys(AGAIN).map((what) => [on, what, own] as const)))('he types words of his own on %s, and before the task replies its report puts it again (%s): told once, and sent again it is before him, once', async (_on, what, own) => {
    const w = await node('Garden'); await answered(w, HOWS[2], { replied: false, own })
    const more = await AGAIN[what]!(w), no = await puts(w, more)
    expect(no.status, no.text.slice(0, 300)).toBe(409); expect(no.text).toContain(TYPED)
    expect((await puts(w, more)).status).toBe(200)
    await vi.waitFor(async () => { await settled(w); expect(await needsYou(w)).toHaveLength(1) }, SOON)
    await turnWithNoReport(w); await settled(w); expect(await needsYou(w)).toHaveLength(1)
    // Said once more, by the report and at a turn's end, it stays.
    for (let i = 0; i < 2; i++) { expect((await puts(w, more)).status).toBe(200); await settled(w); expect(await needsYou(w), 'said once more').toHaveLength(1) }
    // The time moved back puts the report before his answer, which no report is: what that sets off ends before the turn does.
    await setAWhileAgo(w); await settled(w); await turnTold(w, atEnd(), atEnd()); await settled(w); expect(await needsYou(w), 'at the end of a later turn').toHaveLength(1)
  })
  it.each(CARDS.flatMap(([on, own]) => [true, false].map((shown) => [on, shown ? 'after' : 'before', own, shown] as const)))('he types words of his own on %s, and more words there %s the question is before him again: the question is asked, and not hidden by them', async (_on, _when, own, shown) => {
    const w = await node('Garden'); await answered(w, HOWS[2], { replied: false, own })
    const on = (await cardsOf(w)).find((t) => t.messages.some((m) => m.text === TYPED))!.id, more = async () => { await send(w, 'And the shed has pine.', { threadId: on }); await reads(w); await settled(w) }
    if (!shown) await more()
    for (let i = 0; i < 3 && (await puts(w)).status !== 200; i++);
    await vi.waitFor(async () => { await settled(w); expect(await needsYou(w)).toHaveLength(1) }, SOON)
    if (shown) {
      // New words of his are told once as the first ones were, and the question stays before him meanwhile.
      await more(); const no = await puts(w); expect(no.status).toBe(409); expect(no.text).toContain('And the shed has pine.'); expect(await needsYou(w)).toHaveLength(1)
      expect((await puts(w)).status).toBe(200)
    }
    await settled(w); expect(await needsYou(w)).toHaveLength(1)
    await turnWithNoReport(w); await settled(w); expect(await needsYou(w)).toHaveLength(1)
  })
  it.each(CARDS)('he presses a choice on %s, and before the task replies its report says what changed: it is before him, once', async (_on, own) => {
    const w = await node('Garden'); await answered(w, HOWS[0], { replied: false, own })
    expect((await puts(w)).status).toBe(409)
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200)
    await vi.waitFor(async () => { await settled(w); expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)]) }, SOON)
  })
  it.each(CARDS.flatMap(([on, own]) => [true, false].map((threads) => [on, threads ? 'on' : 'off', own, threads] as const)))('he types words of his own on %s, the task asks it again knowing them, Threads %s, and then asks another thing: both wait, once each', async (_on, _threads, own, threads) => {
    const w = await node('Garden'), DAY = { ask: 'Which day suits you for the planting?', picks: ['Saturday', 'Sunday'] }
    await answered(w, HOWS[2], { replied: false, own })
    if (!threads) await updateTaskRaw(w.id, { threads_on: false } as never, { source: 'test' })
    expect((await puts(w)).status).toBe(409); expect((await puts(w)).status).toBe(200)
    await vi.waitFor(async () => { await settled(w); expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)]) }, SOON)
    expect((await puts(w, { ask: DAY.ask, ask_options: DAY.picks })).status).toBe(200)
    await vi.waitFor(async () => { await settled(w); expect((await needsYou(w)).sort()).toEqual([said(TREE.ask, TREE.picks), said(DAY.ask, DAY.picks)].sort()) }, SOON)
    await settled(w); expect(await needsYou(w)).toHaveLength(2)
  })
  it.each(CARDS)('he types words of his own on %s, and before the task replies its turn ends asking it again: told once, and kept, it is before him, once', async (_on, own) => {
    const w = await node('Garden'); await answered(w, HOWS[2], { replied: false, own })
    expect((await turnTold(w, atEnd(), atEnd())).length).toBe(2)
    await vi.waitFor(async () => { await settled(w); expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)]) }, SOON)
  })

  it.each([['a later turn', true], ['the turn it asked in', false]] as const)('he types words of his own on the card; the end of %s asks it again: told once what he wrote, and kept, it waits on him', async (_turn, later) => {
    const w = await node('Garden'); await answered(w, HOWS[2]); if (later) await setAWhileAgo(w)
    const heard = await turnTold(w, atEnd(), atEnd()); await settled(w)
    expect(heard.length).toBe(2); expect(heard[1]).toContain(`wrote: "${TYPED}"`)
    expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)])
    expect((await turnTold(w, atEnd(), atEnd())).length, 'told of it already').toBe(1); await settled(w)
    expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)])
  })

  it.each(STANDS)('he %s; the turn\'s end asks it again: told his answer once, and it is not put on him at that end or the next', async (how) => {
    const w = await node('Garden'); await answered(w, how)
    const heard = await turnTold(w, atEnd(), atEnd())
    expect(heard.length).toBe(2); expect(heard[1]).toContain('FOR_USER_ASK_NEW, saying which')
    expect([(await reportOf(w))?.ask, await needsYou(w)]).toEqual([undefined, []])
    expect((await turnTold(w, atEnd(), atEnd())).length, 'told of it already').toBe(1)
    expect([(await reportOf(w))?.ask, await needsYou(w)]).toEqual([undefined, []])
    // The end of a later turn, with what is new about it: it is asked.
    await setAWhileAgo(w)
    await turnTold(w, atEnd([`FOR_USER_ASK_NEW: ${CHANGED}`]), WORKING)
    expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)])
  })

  it.each(STANDS)('he %s; the turn\'s end asks the same words as another decision: that one waits on him', async (how) => {
    const w = await node('Garden'); await answered(w, how); await setAWhileAgo(w)
    const other = atEnd(['FOR_USER_ASK_SAME: different'])
    await turnTold(w, other, other)
    expect(await needsYou(w)).toEqual([said(TREE.ask, TREE.picks)])
  })

  it.each(STANDS)('he %s; the turn\'s end asks it again, and then another question whose kind cannot be read: neither is on him, and its session is told to ask the other one again', async (how) => {
    const w = await node('Garden'); await answered(w, how); await setAWhileAgo(w)
    await turnTold(w, atEnd(), ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${NEXT}`])
    expect([(await reportOf(w))?.ask, await needsYou(w)]).toEqual([undefined, []])
    const told = JSON.stringify([await getQueue(w.sid), pendingRiding(w.sid)])
    expect(told).toContain('The user already answered this')
    expect(told).toContain(NEXT)
    expect(told).toContain('It had no kind, so it is not on him either: ask it again, with its kind.')
  })
})
