/**
 * A task reads Needs you for a question only while an open card shows him that question: his answer ends it, in the chat too once the
 * task marked it, and so does his close of the card. Asked again it is refused and the task told what he did, unless it says what changed: then
 * it is asked on a card he sees. Read over every way its card can go, on both stores, from what the page is served.
 *
 * What's real: server, task store, threads store, the report's route, the thread's routes, the socket he sends over, the message queue,
 * the status sync. Mocked: constants and the Claude CLI. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-needs-a-card-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { decisionsAsked } from '../../src/core/org/ask-alike.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { noteClosesTold, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { completeArchiveIdle } from '../../src/core/human-inbox/complete-archive.js'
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
/** Every derive of the task's status has run, those a derive starts behind it too. */
async function settled(w: Node): Promise<void> {
  for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync() }
}

async function openCard(w: Node, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  went(r)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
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
const MORE = 'The apple fruits sooner.', IN_THE_CHAT = 'Take the apple tree then.', CHANGED = 'The nursery has no apple tree left.'
/** The task's session takes what waits in its queue, as its CLI does: no turn runs in this file. */
const reads = async (w: Node): Promise<void> => { const rows = await markProcessing(w.sid); await removeProcessed(w.sid, rows.map((r) => r.id)) }
async function puts(w: Node, more: object = {}): Promise<{ status: number; text: string }> {
  const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: TREE.ask, ask_more: MORE, ask_kind: 'single', ask_options: TREE.picks, ...KIND, ...more }, w.sid)
  await settled(w); return r
}
/** The open cards that ask him, and the questions his task's status asks: each stands on one of those cards. */
async function waits(w: Node): Promise<{ status: boolean; cards: string[] }> {
  const s = await statusOf(w), cards = (await cardsOf(w)).filter((t) => stateOf(t) === 'needs' && !t.closed && !t.movedTo && !aside(t)), on = new Set(cards.map((t) => t.id))
  const loose = (s?.state === 'needs' ? s.actions ?? [] : []).filter((i) => i.kind === 'ask' && !on.has(i.threadId ?? ''))
  expect(loose.map((i) => i.summary), 'asked with no open card that shows it').toEqual([])
  return { status: s?.state === 'needs', cards: cards.map((t) => t.ask ?? '') }
}
const NONE = { status: false, cards: [] }, ASKED = { status: true, cards: [TREE.ask] }
/** What waits once nothing derived is left to run: a question's card is opened behind the derive that asks it, and named by the next. */
async function wait(w: Node, want: typeof NONE | typeof ASKED, step: string): Promise<void> {
  const check = async (): Promise<void> => { await settled(w); expect(await waits(w), step).toEqual(want) }
  await vi.waitFor(check, SOON); await check()
}
const close = async (w: Node, id: string): Promise<void> => { went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { close: 'dropped' })); await settled(w) }
const answers = async (w: Node, id: string, more: object = {}): Promise<void> => { await reads(w); went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'answered', reply: 'An apple tree it is.', ...more }, w.sid)); await settled(w) }
/** The ways the question ends, by him. `T`: the card that asks it. */
const ENDS: Record<string, (w: Node, T: string) => Promise<void>> = {
  'he presses a choice': async (w, T) => { await says(w, T, 'Apple'); await answers(w, T) },
  'he answers in the chat, and the task marks it': async (w, T) => { await send(w, IN_THE_CHAT); await settled(w); await answers(w, T, { user_words: IN_THE_CHAT }) },
  'he closes the card': close,
  'he presses a choice, and closes the card': async (w, T) => { await says(w, T, 'Apple'); await answers(w, T); await close(w, T) },
  'he presses a choice, and closes the card at once': async (w, T) => { await says(w, T, 'Apple'); await close(w, T) },
}
/** What he does and takes back before the task reads it, and how he takes it back. */
const BACK: Record<string, (w: Node, T: string) => Promise<void>> = {
  'he presses a choice': async (w, T) => { await says(w, T, 'Apple'); await settled(w); await wait(w, NONE, 'answered'); await takesBack(w, T) },
  'he types an answer': async (w, T) => { await says(w, T, 'A plum, if one is left'); await settled(w); await takesBack(w, T) },
  'he closes the card': async (w, T) => { await close(w, T); await wait(w, NONE, 'closed'); went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { reopen: true })); await settled(w) },
}
const takesBack = async (w: Node, id: string): Promise<void> => { went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${(await stored(w, id)).messages.at(-1)!.key!}`)); await settled(w) }
/** The cards it can stand on. */
const ON: Record<string, (w: Node) => Promise<unknown>> = {
  'a card of the task': (w) => openCard(w, 'The garden'),
  'a card Walnut opens for it': async () => {},
}

describe.each([['the database', true], ['files', false]] as const)('on %s', (_store, onDb) => {
  beforeAll(async () => {
    went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } }))
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })
  const asked = async (on: string): Promise<[Node, string]> => {
    const w = await node('Garden'); await ON[on]!(w); expect((await puts(w)).status).toBe(200)
    await wait(w, ASKED, 'then')
    return [w, (await cardsOf(w)).find((t) => stateOf(t) === 'needs')!.id]
  }

  describe.each(Object.keys(ON))('%s', (on) => {
    it.each(Object.keys(ENDS))('%s: nothing waits, it is refused when asked again, and with what changed it is asked on an open card', async (how) => {
      const [w, T] = await asked(on); await ENDS[how]!(w, T)
      await wait(w, NONE, 'once he ended it')
      await turnWithNoReport(w); await wait(w, NONE, 'after a turn that reports nothing')
      for (let i = 0; i < 2; i++) {
        const no = await puts(w); expect(no.status, no.text.slice(0, 200)).toBe(409)
        expect(no.text).toContain(how === 'he closes the card' ? 'The user closed the card \\"' : 'The user already answered this')
        expect(no.text).toContain('same_ask_reason')
      }
      await wait(w, NONE, 'refused')
      for (let i = 0; i < 2; i++) { const yes = await puts(w, { same_ask_reason: CHANGED }); expect(yes.status, yes.text.slice(0, 200)).toBe(200); await wait(w, ASKED, 'asked anew') }
      // What he did before is still there to read.
      const all = (await readThreads(w.id)).threads.flatMap((t) => [t.opener, ...t.messages]).flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask' && r.ask === TREE.ask && r.acted)
      expect(all.length).toBe(1)
    })
  })

  describe.each(Object.keys(ON))('%s', (on) => {
    it.each(Object.keys(BACK))('%s and takes it back: the same card asks him again, once, and his answer then ends it', async (how) => {
      const [w, T] = await asked(on), other = await openCard(w, 'The gate')
      await BACK[how]!(w, T)
      await wait(w, ASKED, 'taken back')
      expect((await cardsOf(w)).filter((t) => stateOf(t) === 'needs').map((t) => t.id)).toEqual([T])
      expect(other).not.toBe(T)
      await turnWithNoReport(w); await wait(w, ASKED, 'after a turn that reports nothing')
      await says(w, T, 'Pear'); await answers(w, T); await wait(w, NONE, 'answered after all')
    })
  })

  it.each(Object.keys(ON).flatMap((on) => [true, false].map((read) => [on, read] as const)))('%s: he presses a choice, and before the card says a word of it (read by the task: %s) the report asks the next question: that one stands on a card', async (on, read) => {
    const [w, T] = await asked(on), GATE: Decision = { ask: 'Which hinge suits the gate?', picks: ['Brass', 'Steel'] }
    await says(w, T, 'Apple'); if (read) await reads(w)
    await settled(w)
    expect((await puts(w, { ask: GATE.ask, ask_options: GATE.picks, ask_more: 'Brass does not rust.', ask_id: 'new' })).status).toBe(200)
    await wait(w, { status: true, cards: [GATE.ask] }, 'the next one')
    const card = (await cardsOf(w)).find((t) => stateOf(t) === 'needs')!; await says(w, card.id, 'Steel'); await wait(w, NONE, 'answered too')
    const picks = (await readThreads(w.id)).threads.flatMap((t) => [t.opener, ...t.messages]).flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.ask, r.acted?.pick?.label]).sort()
    expect(picks).toEqual([[GATE.ask, 'Steel'], [TREE.ask, 'Apple']])
  })

  it.each(Object.keys(ON))('%s: he closes it while a turn runs: it showed him the question, so the question ends with it, before and after the turn', async (on) => {
    const [w, T] = await asked(on)
    await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never); await settled(w)
    await close(w, T)
    await updateSessionRecord(w.sid, { process_status: 'stopped' } as never); await settled(w)
    await wait(w, NONE, 'the turn is over')
    await turnWithNoReport(w); await wait(w, NONE, 'after a turn that reports nothing')
  })

  it.each(['Apple', 'A plum, if one is left'])('he answers "%s" on the card Walnut opened, the task reports on and Walnut closes the card, and he takes his answer back: it asks him again', async (words) => {
    const [w, T] = await asked('a card Walnut opens for it')
    await says(w, T, words); await settled(w)
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'I water the beds.' }, w.sid)); await settled(w)
    await vi.waitFor(async () => { await settled(w); expect((await stored(w, T)).closed, 'Walnut closed it').toBeDefined() }, SOON)
    await takesBack(w, T); await wait(w, ASKED, 'taken back')
    expect((await cardsOf(w)).filter((t) => stateOf(t) === 'needs').map((t) => t.id)).toEqual([T])
    await turnWithNoReport(w); await wait(w, ASKED, 'after a turn that reports nothing')
    await says(w, T, 'Pear'); await answers(w, T); await wait(w, NONE, 'answered after all')
  })

  it('the same where a refused close of the task still held the question', async () => {
    const [w, T] = await asked('a card Walnut opens for it')
    expect((await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)).status).toBe(409); await settled(w);
    await says(w, T, 'Apple'); await settled(w)
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'I water the beds.' }, w.sid)); await settled(w)
    await vi.waitFor(async () => { await settled(w); expect((await stored(w, T)).closed, 'Walnut closed it').toBeDefined() }, SOON)
        await takesBack(w, T)
    const asks = async (): Promise<void> => {
      await settled(w)
      const s = await statusOf(w), its = (s?.actions ?? []).filter((i) => i.kind === 'ask')
      expect([s?.state, its.map((i) => [i.threadId, i.summary, i.options?.map((o) => o.label)])], 'the status leads to the card').toEqual(['needs', [[T, TREE.ask, TREE.picks]]])
      expect((await cardsOf(w)).filter((t) => stateOf(t) === 'needs' && !t.closed).map((t) => [t.id, t.ask])).toEqual([[T, TREE.ask]])
    }
    await vi.waitFor(asks, SOON); await asks()
  })

  const SECOND: Decision = { ask: 'Which colour is the gate?', picks: ['Green', 'White'] }
  it.each(['Anything that lasts.', 'Which of them fruits sooner?'].flatMap((words) => [['the same words', TREE.ask], ['other words', 'By the gate, which tree shall it be?']].map(([how, ask]) => [words, how!, ask!] as const)))('his words "%s" are on a card of the task that asks for itself, and its report asks that question by its id in %s: told once, and then it stands on that card at once', async (words, _how, ask) => {
    const w = await node('Garden'), T = await openCard(w, 'The garden')
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { state: 'needs', ask: TREE.ask, options: TREE.picks.map((label) => ({ label })), reply: MORE, ...KIND }, w.sid)); await settled(w)
    await wait(w, ASKED, 'asked by the card')
    const id = (await stored(w, T)).askId!
    await says(w, T, words); await reads(w); await settled(w)
    const again = () => puts(w, { ask, ask_id: id }), no = await again()
    expect(no.status, no.text.slice(0, 200)).toBe(409); expect(no.text).toContain(words)
    for (let i = 0; i < 2; i++) {
      expect((await again()).status).toBe(200); await settled(w)
      const on = (await cardsOf(w)).filter((t) => stateOf(t) === 'needs' && !t.closed)
      expect(on.map((t) => [t.id, t.ask]), `${i}: it stands on that card`).toEqual([[T, ask]])
      expect((await statusOf(w))?.state).toBe('needs')
    }
    await says(w, T, 'Apple'); await wait(w, NONE, 'answered')
  })

  const OTHERS: Record<string, (w: Node, T: string) => Promise<void>> = {
    'he closes': close,
    'its session closes': async (w, T) => { went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'dropped', close_why: 'The garden is done.' }, w.sid)) },
    'another task closes': async (w, T) => { went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'dropped', close_why: 'The garden is done.' }, (await node('Shed')).sid)) },
    'its session, quoting him, closes': async (w, T) => {
      const words = 'Close the card of the garden, please.'
      await send(w, words); await settled(w)
      went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'dropped', why: 'You asked to close it.', user_words: words }, w.sid))
    },
  }
  it.each(Object.keys(OTHERS))('he answers on the card Walnut opened, %s it, the task is told, and he takes his answer back: the card stays closed and nothing waits on him', async (who) => {
    const [w, T] = await asked('a card Walnut opens for it')
    await says(w, T, 'Apple'); await settled(w)
    await OTHERS[who]!(w, T); await settled(w)
    await noteClosesTold(w.id, [T])
    expect((await stored(w, T)).closed).toMatchObject({ told: true })
    await takesBack(w, T)
    expect((await stored(w, T)).closed, 'still closed').toBeDefined()
    await wait(w, NONE, 'taken back')
  })

  it.each(Object.keys(ON))('%s: its session closes it quoting his words: that is his close, so the question is refused until the report says what changed', async (on) => {
    const [w, T] = await asked(on), words = 'Close the card of the garden, please.'
    await send(w, words); await reads(w); await settled(w)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'dropped', why: 'You asked to close it.', user_words: words }, w.sid)); await settled(w)
    await wait(w, NONE, 'closed')
    for (let i = 0; i < 2; i++) { const no = await puts(w); expect(no.status, no.text.slice(0, 200)).toBe(409); expect(no.text).toContain(`He wrote: \\"${words}\\"`); expect(no.text).not.toContain('without') }
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })

  it.each(Object.keys(ON))('%s: its session closes it for a reason of its own, quoting words from before the questions: none of them is closed by the user, so each may be asked again', async (on) => {
    const w = await node('Garden'), words = 'The fence looks good to me.'
    await ON[on]!(w); await send(w, words); await reads(w); await settled(w)
    expect((await puts(w)).status).toBe(200); await wait(w, ASKED, 'asked')
    const T = (await cardsOf(w)).find((t) => stateOf(t) === 'needs')!.id
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { state: 'needs', ask: SECOND.ask, options: SECOND.picks.map((label) => ({ label })), reply: 'A word on each colour.', ...KIND }, w.sid)); await settled(w)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'dropped', close_why: 'The gate is not built this year.', user_words: words }, w.sid)); await settled(w)
    const asks = [(await stored(w, T)).opener, ...(await stored(w, T)).messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask')
    expect(asks.filter((r) => r.acted?.how === 'close')).toEqual([])
    expect((await puts(w)).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })

  it.each(Object.keys(ON).flatMap((on) => [[on, 'in its box'], [on, 'on the card']]))('%s: his words %s ask to close it, and its session closes it quoting them: the question is refused until the report says what changed', async (on, where) => {
    const [w, T] = await asked(on), words = where === 'in its box' ? 'A plum it is. And close this one please.' : 'Close this one please, it is over.'
    if (where === 'in its box') await says(w, T, words); else await send(w, words, { threadId: T })
    await reads(w); await settled(w)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'dropped', why: 'You asked to close it.', user_words: words }, w.sid)); await settled(w)
    await wait(w, NONE, 'closed')
    for (let i = 0; i < 2; i++) { const no = await puts(w); expect(no.status, no.text.slice(0, 200)).toBe(409); expect(no.text).toContain(`He wrote: \\"${words}\\"`); expect(no.text).not.toContain('without') }
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })

  const LEFT = 'The hole is dug on the left side, and the soil there is good.'
  /** The task's session ends a turn with these words in its chat, and no line for a card: Walnut files them under what he wrote. */
  async function answersInChat(w: Node, T: string, words: string): Promise<void> {
    const rows = await markProcessing(w.sid); await removeProcessed(w.sid, rows.map((r) => r.id))
    const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME)), at = Date.now()
    await fs.mkdir(dir, { recursive: true })
    await fs.appendFile(path.join(dir, `${w.sid}.jsonl`), ([...rows.map((r) => ['user', r.message]), ['assistant', words]] as Array<[string, string]>).map(([role, text], k) =>
      `${JSON.stringify({ type: role, uuid: `${w.sid.slice(0, 8)}-0000-4000-8000-${String(at + k).slice(-12).padStart(12, '0')}`, timestamp: new Date(at + k).toISOString(), message: { role, ...(role === 'assistant' ? { id: `msg-${at}` } : {}), content: [{ type: 'text', text }] } })}\n`).join(''))
    bus.emit(EventNames.SESSION_RESULT, { sessionId: w.sid, taskId: w.id, result: words, isError: false }, ['*'], { source: 'session-runner' })
    await vi.waitFor(async () => expect(JSON.stringify(await stored(w, T))).toContain(words), SOON); await settled(w)
  }
  /** He acknowledges every reply on the card. */
  async function acks(w: Node, T: string): Promise<void> {
    const drawn = await cardOf(w, T), ack_replies = [drawn.opener, ...drawn.messages].flatMap((m) => ((m as { req?: number; replies?: Array<{ kind: string; name: string; acted?: unknown }> } | undefined)?.replies ?? []).filter((r) => r.kind !== 'ask' && !r.acted).map((r) => ({ req: (m as { req?: number }).req ?? 1, name: r.name })))
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { ack_replies }))
  }
  const five = async (w: Node, T: string) => (await cardOf(w, T) as OrgThread & { status5?: { thread: string } }).status5?.thread
  const THEN: Record<string, (w: Node) => Promise<unknown>> = {
    'nothing more': async () => {}, 'that it works on': (w) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'I water the beds.' }, w.sid), 'that it is done': (w) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'done' }, w.sid),
  }
  const completes = async (w: Node): Promise<void> => { went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {})); await completeArchiveIdle(); await settled(w) }
  const FINISHED: Record<string, (w: Node, T: string) => Promise<void>> = {
    'answers, and is completed': async (w, T) => { await answersInChat(w, T, LEFT); await completes(w); expect((await stored(w, T)).closed, 'unread').toBeUndefined(); expect(await five(w, T)).toBe('read'); await acks(w, T) },
    'answers and says it is done, and is completed': async (w, T) => { await answersInChat(w, T, LEFT); await THEN['that it is done']!(w); await completes(w); expect(await five(w, T)).toBe('read'); await acks(w, T) },
    'is completed with no answer': async (w) => { await reads(w); await completes(w) },
    'is completed, and answers after that': async (w, T) => { await completes(w); await answersInChat(w, T, LEFT); await acks(w, T) },
  }
  it.each(Object.keys(FINISHED))('a card Walnut opens for it: he presses a choice, the task %s: the card is done once nothing on it is unread', async (how) => {
    const [w, T] = await asked('a card Walnut opens for it')
    await says(w, T, 'Apple'); await FINISHED[how]!(w, T)
    await vi.waitFor(async () => { await settled(w); expect(await five(w, T)).toBe('done') }, SOON)
    // An answer that came after the completion opened the card again: it is an ordinary answered card from then, read as done.
    if (!how.includes('after that')) expect((await stored(w, T)).closed).toMatchObject({ how: 'dropped' })
  })
  it('a card Walnut opens for it: what he writes on it after the task was completed keeps it open', async () => {
    const [w, T] = await asked('a card Walnut opens for it')
    await says(w, T, 'Apple'); await answersInChat(w, T, LEFT); await completes(w)
    await send(w, 'Which soil is it?', { threadId: T }); await reads(w); await settled(w); await acks(w, T); await settled(w); await settled(w)
    expect((await stored(w, T)).closed).toBeUndefined()
  })
  it.each(Object.keys(ON).flatMap((on) => [true, false].flatMap((again) => Object.keys(THEN).map((then) => [on, again ? 'asks the same again and is refused, then' : 'then', then, again] as const))))('%s: he presses a choice, the task answers in its chat, %s reports %s: the answer he has not read keeps the card before him', async (on, _how, then, again) => {
    const [w, T] = await asked(on)
    await says(w, T, 'Apple'); await answersInChat(w, T, LEFT)
    expect(await five(w, T)).toBe('read')
    if (again) expect((await puts(w)).status).toBe(409)
    await THEN[then]!(w); await settled(w); await turnWithNoReport(w); await settled(w)
    const card = await stored(w, T)
    expect(card.closed, JSON.stringify(card.closed)).toBeUndefined()
    expect(await five(w, T)).toBe('read')
    // Once he has acknowledged it, nothing keeps the card.
    await acks(w, T)
    await vi.waitFor(async () => { await settled(w); expect(['done', 'wip']).toContain(await five(w, T)); if (on !== 'a card of the task') expect((await stored(w, T)).closed).toMatchObject({ how: 'dropped' }) }, SOON)
  })

  /** The card is put aside for an hour, as its Snooze does; '' takes that off. */
  const snooze = async (w: Node, id: string, until = new Date(Date.now() + 3_600_000).toISOString()): Promise<void> => { went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { snooze: until })); await settled(w) }
  const BEFORE_IT: Record<string, (w: Node, T: string) => Promise<void>> = {
    'as it was asked': async () => {},
    'after a close was refused over it': async (w) => { expect((await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)).status).toBe(409); await settled(w) },
    'after a press he took back': async (w, T) => { await says(w, T, 'Apple'); await settled(w); await takesBack(w, T) },
    'after a refused close and a press he took back': async (w, T) => { expect((await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)).status).toBe(409); await says(w, T, 'Apple'); await settled(w); await takesBack(w, T) },
  }
  describe.each(Object.keys(ON))('%s', (on) => {
    it.each(Object.keys(BEFORE_IT))('he snoozes the card, %s: the task sleeps with it, through a turn too, and asks him on that card again once the snooze is off', async (how) => {
      const [w, T] = await asked(on); await BEFORE_IT[how]!(w, T); await wait(w, ASKED, 'before')
      const card = (await cardsOf(w)).find((t) => stateOf(t) === 'needs')!.id
      await snooze(w, card); await wait(w, NONE, 'snoozed')
      // Words of the task he has not read are his to read meanwhile; with none, the task waits until the snooze ends.
      const slept = await statusOf(w); if (slept?.state !== 'read') expect(slept).toMatchObject({ state: 'waiting', until: (await stored(w, card)).snoozed!.until })
      await turnWithNoReport(w); await wait(w, NONE, 'after a turn that reports nothing')
      await snooze(w, card, ''); await wait(w, ASKED, 'the snooze is off')
      expect((await cardsOf(w)).find((t) => stateOf(t) === 'needs')!.id).toBe(card)
      await says(w, card, 'Apple'); await answers(w, card); await wait(w, NONE, 'answered')
    })
    it('the snooze of the card runs out: the task asks him on that card again', async () => {
      const [w, T] = await asked(on); await snooze(w, T); await wait(w, NONE, 'snoozed')
      await writeThreadsFor(w.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === T ? { ...t, snoozed: { ...t.snoozed!, until: new Date(Date.now() - 1000).toISOString() } } : t)) } }) as never)
      await wait(w, ASKED, 'run out')
    })
  })

  it.each(Object.keys(ON))('%s: he answers in words, it is asked again knowing them, and he writes one more line on the card: the question stays on one card, and his answer there ends it', async (on) => {
    const [w, T] = await asked(on)
    await says(w, T, 'A plum, if one is left'); await settled(w)
    expect((await puts(w)).status).toBe(409); expect((await puts(w)).status).toBe(200)
    await wait(w, ASKED, 'asked knowing his words')
    const line = async (text: string): Promise<void> => { await send(w, text, { threadId: T }); await wait(w, ASKED, text) }
    await line('The ladder is in the shed.'); await reads(w); await line('And the spade too.')
    await turnWithNoReport(w); await wait(w, ASKED, 'after a turn that reports nothing')
    const card = (await cardsOf(w)).find((t) => stateOf(t) === 'needs')!.id
    await says(w, card, 'Apple'); await wait(w, NONE, 'answered')
  })
  it.each(Object.keys(ON).flatMap((on) => ['asleep', 'awake again'].map((how) => [on, how])))('%s: he snoozes the card and closes it, %s: the question is over, and only what changed asks it again', async (on, how) => {
    const [w, T] = await asked(on); await snooze(w, T); if (how !== 'asleep') await snooze(w, T, '')
    await close(w, T); await wait(w, NONE, 'closed')
    await turnWithNoReport(w); await wait(w, NONE, 'after a turn that reports nothing')
    expect((await puts(w)).status).toBe(409); await wait(w, NONE, 'refused')
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })

  it.each(Object.keys(ON).flatMap((on) => ['closes it', 'closes it asleep', 'presses, and closes it', 'presses, the task reads it, and he closes it', 'writes on it, and closes it', 'writes on it, the task reads it, and he closes it'].map((how) => [on, how])))('%s: he %s, then writes one more line on that card: the line opens the card and the question stays over', async (on, how) => {
    const [w, T] = await asked(on)
    if (how.startsWith('presses')) { await says(w, T, 'Apple'); if (how.includes('reads')) await reads(w); await settled(w) }
    if (how.startsWith('writes')) {
      await send(w, 'How tall does it grow?', { threadId: T })
      await vi.waitFor(async () => expect((await stored(w, T)).messages.at(-1)?.text).toBe('How tall does it grow?'), SOON)
      if (how.includes('reads')) { await reads(w); await settled(w) }
    }
    if (how.endsWith('asleep')) await snooze(w, T)
    await close(w, T); await wait(w, NONE, 'closed')
    await send(w, 'One more line.', { threadId: T })
    await vi.waitFor(async () => expect((await stored(w, T)).messages.at(-1)?.text).toBe('One more line.'), SOON)
    expect((await stored(w, T)).closed, 'the line opens the card').toBeUndefined()
    await wait(w, NONE, 'after the line')
    await reads(w); await turnWithNoReport(w); await wait(w, NONE, 'after the turn that read it')
    expect((await puts(w)).status, 'the same again with no reason').toBe(409); await wait(w, NONE, 'refused')
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })

  const WROTE = { 'a question back, in its box': [true, 'How tall does it grow?'], 'plain words, in its box': [true, 'Not yet, please.'], 'a question back, on the card': [false, 'How tall does it grow?'], 'plain words, on the card': [false, 'Some other words.'] } as const
  it.each(Object.keys(ON).flatMap((on) => (Object.keys(WROTE) as Array<keyof typeof WROTE>).flatMap((what) => [[on, what, 'unread'], [on, what, 'read']] as const)))('%s: he writes %s, and closes it with that %s: the question is refused each time, until the report says what changed', async (on, what, read) => {
    const [w, T] = await asked(on), [inBox, words] = WROTE[what]
    if (inBox) await says(w, T, words); else await send(w, words, { threadId: T })
    await vi.waitFor(async () => expect((await stored(w, T)).messages.at(-1)?.text).toBe(words), SOON)
    if (read === 'read') { await reads(w); await settled(w) }
    await close(w, T); await wait(w, NONE, 'closed')
    for (let i = 0; i < 2; i++) { const no = await puts(w); expect(no.status, `${i}: ${no.text.slice(0, 200)}`).toBe(409); expect(no.text).toContain('without answering'); await wait(w, NONE, 'refused') }
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })

  it.each(Object.keys(ON).flatMap((on) => ['in time', 'at once', 'while the report asks the older one too', 'snoozed', 'with the newer one answered', 'with the older one answered', 'with words to the newer one'].map((how) => [on, how])))('%s: a second question is put on it and the card is closed, %s: every question on it is over, and none goes up on another card', async (on, how) => {
    const [w, T] = await asked(on)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { state: 'needs', ask: SECOND.ask, options: SECOND.picks.map((label) => ({ label })), reply: 'A word on each colour.', ...KIND }, w.sid))
    // At once: no pass has left the older one to the card yet, and the report still asks it.
    if (how !== 'at once') await settled(w)
    if (how === 'while the report asks the older one too') { expect((await puts(w)).status).toBe(200); await settled(w) }
    const older = (await stored(w, T)).opener?.replies?.concat((await stored(w, T)).messages.flatMap((m) => m.replies ?? [])).find((r) => r.kind === 'ask' && r.ask === TREE.ask)
    expect(older, 'the older one stands on the card').toMatchObject({ undecided: true })
    if (how === 'with the newer one answered') { await send(w, 'Green', { threadId: T, ...pressWire({ ask: (await stored(w, T)).askId!, pick: 'Green' }) }); await vi.waitFor(async () => expect((await stored(w, T)).messages.at(-1)?.text).toBe('Green'), SOON) }
    if (how === 'with the older one answered') { await send(w, 'Apple', { threadId: T, ...pressWire({ ask: older!.askId!, pick: 'Apple' }) }); await vi.waitFor(async () => expect((await stored(w, T)).messages.at(-1)?.text).toBe('Apple'), SOON) }
    if (how === 'with words to the newer one') { await send(w, 'Is there a third one?', { threadId: T, ...pressWire({ ask: (await stored(w, T)).askId! }) }); await vi.waitFor(async () => expect((await stored(w, T)).messages.at(-1)?.text).toBe('Is there a third one?'), SOON) }
    if (how === 'snoozed') await snooze(w, T)
    await close(w, T); await wait(w, NONE, 'closed')
    await reads(w); await turnWithNoReport(w); await wait(w, NONE, 'after a later turn')
    expect((await readThreads(w.id)).threads.filter((t) => !t.closed).map((t) => t.title), 'no other card went up').toEqual([])
    expect((await puts(w)).status, 'the older one again with no reason').toBe(409)
    expect((await puts(w, { same_ask_reason: CHANGED })).status).toBe(200); await wait(w, ASKED, 'asked anew')
  })
  it.each(Object.keys(ON))('%s: a second question put on it by a call with no session stands beside the first, and the close ends both', async (on) => {
    const [w, T] = await asked(on)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { state: 'needs', ask: SECOND.ask, options: SECOND.picks.map((label) => ({ label })), reply: 'A word on each colour.', ...KIND })); await settled(w)
    expect(decisionsAsked(await stored(w, T)).map((t) => t.ask)).toEqual([SECOND.ask, TREE.ask])
    await close(w, T); await wait(w, NONE, 'closed')
    await reads(w); await turnWithNoReport(w); await wait(w, NONE, 'after a later turn')
    expect((await readThreads(w.id)).threads.filter((t) => !t.closed).map((t) => t.title), 'no other card went up').toEqual([])
  })
  it.each(Object.keys(ON))('%s: closed with two questions on it and opened again by the button: both wait there again', async (on) => {
    const [w, T] = await asked(on)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { state: 'needs', ask: SECOND.ask, options: SECOND.picks.map((label) => ({ label })), reply: 'A word on each colour.', ...KIND }, w.sid)); await settled(w)
    const waiting = async () => decisionsAsked(await stored(w, T)).map((t) => t.ask)
    expect(await waiting()).toEqual([SECOND.ask, TREE.ask])
    await close(w, T); expect(await waiting()).toEqual([])
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { reopen: true })); await settled(w); await reads(w)
    expect(await waiting()).toEqual([SECOND.ask, TREE.ask])
    expect((await readThreads(w.id)).threads.filter((t) => !t.closed).map((t) => t.id)).toEqual([T])
  })

  /** What he, the task and Walnut can do while the question stands or is over, in any order. A step that has nothing to act on does nothing. */
  const asking = async (w: Node): Promise<string | undefined> => (await cardsOf(w)).find((t) => stateOf(t) === 'needs' && !t.closed && !t.movedTo && !aside(t))?.id
  const newest = async (w: Node): Promise<OrgThread> => (await readThreads(w.id)).threads.filter((t) => !t.movedTo && !t.mergedInto).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))[0]!
  const STEPS: Record<string, (w: Node) => Promise<unknown>> = {
    'he presses': async (w) => { const id = await asking(w); if (id) await says(w, id, 'Apple') },
    'he types': async (w) => { const id = await asking(w); if (id) await says(w, id, 'A plum, if one is left') },
    'he writes on the card': async (w) => { await send(w, 'The ladder is in the shed.', { threadId: (await newest(w)).id }) },
    'he writes in the chat': (w) => send(w, 'I am in the garden.'),
    'he takes it back': async (w) => { const m = (await newest(w)).messages.at(-1); if (m?.key) await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${m.key}`) },
    'he snoozes': async (w) => { const id = await asking(w); if (id) await snooze(w, id) },
    'the snooze is off': async (w) => { const t = (await cardsOf(w)).find((x) => aside(x)); if (t) await snooze(w, t.id, '') },
    'he closes': async (w) => { const t = await newest(w); if (!t.closed) await close(w, t.id) },
    'he reopens': async (w) => { const t = await newest(w); if (t.closed) await call('PATCH', `/api/v1/tasks/${w.id}/threads/${t.id}`, { reopen: true }) },
    'the task asks': (w) => puts(w), 'it asks with new words': (w) => puts(w, { ask_more: 'The pear is taller.' }), 'it says what changed': (w) => puts(w, { same_ask_reason: CHANGED }),
    'it reads': reads, 'it answers on the card': async (w) => { const t = await newest(w); await reads(w); if (!t.closed) await call('PATCH', `/api/v1/tasks/${w.id}/threads/${t.id}`, { state: 'answered', reply: 'Noted.' }, w.sid) },
    'a turn ends': turnWithNoReport,
    'its session completes it': (w) => call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid),
  }
  /** One walk is told by its number alone, so a red one runs again as it was. */
  const rolls = (seed: number): (() => number) => { let x = seed * 2654435761 >>> 0; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32 } }
  const WALKS = Number(process.env.WALKS ?? 12), FROM = Number(process.env.WALK_FROM ?? 1)
  it.each(Object.keys(ON).flatMap((on) => Array.from({ length: WALKS }, (_, i) => [on, FROM + i] as const)))('%s, walk %i: whenever the task asks him, its question is on exactly one open card, and on none when it does not', async (on, seed) => {
    const roll = rolls(seed), names = Object.keys(STEPS), did: string[] = [], [w] = await asked(on)
    for (let i = 0; i < 9; i++) {
      const name = names[Math.floor(roll() * names.length)]!; did.push(name)
      await STEPS[name]!(w); await settled(w)
      // A completed task asks him nothing, whatever he does on its cards since.
      if ((await getTask(w.id)).phase === 'COMPLETE') break
      await vi.waitFor(async () => {
        await settled(w); const s = await statusOf(w), is = await waits(w), needs = s?.state === 'needs'
        expect({ needs, cards: is.cards.filter((x) => x === TREE.ask).length }, did.join(' > ')).toEqual({ needs, cards: needs ? 1 : 0 })
      }, { timeout: 6_000, interval: 150 })
    }
  })

  it('the count of cards closed over an unread answer: those Walnut closed, by day, none of the user\'s or a session\'s, one of a task kept local as any other, and it writes nothing', async () => {
    type Counted = { total: Record<string, number>; last_7_days: Record<string, number>; older: Record<string, number>; by_day: Record<string, unknown>; threads: Array<{ task: string; thread: string; replies: number }>; opened_after_the_close: string; older_holds: string; read: { cards: number; closed: number; for_a_question: number; for_a_question_closed: Record<string, number>; answered_after_the_user: number; acts: Record<string, number> } }
    const count = async (): Promise<Counted> => { const r = await call('GET', '/api/v1/thread-closed-unread'); went(r); return JSON.parse(r.text) as Counted }
    const was = await count(), now = Date.now(), day = (d: number) => new Date(now - d * 86_400_000).toISOString()
    /** A card with an answer he has not read, closed as an older Walnut left it. */
    const shut = async (closed: object, more: (w: Node, T: string) => Promise<void> = async () => {}): Promise<[Node, string]> => {
      const [w, T] = await asked('a card Walnut opens for it')
      await says(w, T, 'Apple'); await answersInChat(w, T, LEFT); await more(w, T)
      await writeThreadsFor(w.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === T ? { ...t, closed: { how: 'dropped', by: 'agent', why: 'You answered it on this card.', told: true, at: day(0), ...closed } as never } : t)) }, out: undefined, changed: { kind: 'updated', threadId: T } }))
      return [w, T]
    }
    const [a, A] = await shut({ by: 'human' }, async (w, T) => { await send(w, 'Thanks, and water it.', { threadId: T }) }), [b, B] = await shut({ at: day(9) })
    await shut({ why: undefined, by: 'human' }); await shut({ quoted: { message: 'tm-000000000000', from: 0, to: 3 } }); await shut({ settled: 'chat' })
    const [p, P] = await shut({})
    await updateTaskRaw(p.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: day(0) } } as never, { source: 'test' })
    const before = JSON.stringify([(await readThreads(a.id)).threads, (await readThreads(b.id)).threads, (await readThreads(p.id)).threads])
    const is = await count(), less = (k: 'total' | 'last_7_days' | 'older') => Object.fromEntries(Object.entries(is[k]).map(([n, v]) => [n, v - (was[k][n] ?? 0)]))
    expect(less('total')).toMatchObject({ cards: 3, replies: 3, replies_with_later_word: 1, replies_without: 2 })
    expect(less('last_7_days')).toMatchObject({ cards: 2, replies_with_later_word: 1, replies_without: 1 })
    expect(less('older')).toMatchObject({ cards: 1, replies_without: 1 })
    expect(is).not.toHaveProperty('kept_local')
    expect(is.opened_after_the_close).toBe('not recorded')
    // What was read, so that a 0 shows where the cards went.
    const n = (f: (r: Counted['read']) => number) => f(is.read) - f(was.read)
    expect([n((r) => r.for_a_question), n((r) => r.closed)]).toEqual([6, 6])
    expect(n((r) => r.for_a_question_closed.its_question)).toBe(3)
    expect([n((r) => r.for_a_question_closed.user), n((r) => r.for_a_question_closed.rule), n((r) => r.for_a_question_closed.session)]).toEqual([1, 1, 1])
    expect([n((r) => r.answered_after_the_user), n((r) => r.acts.none ?? 0)]).toEqual([3, 3])
    expect(is.older_holds).toContain('only the cards still in sight')
    expect(is.threads.filter((x) => [a.id, b.id, p.id].includes(x.task)).map((x) => x.thread).sort()).toEqual([A, B, P].sort())
    const text = JSON.stringify(is)
    for (const words of [LEFT.slice(0, 20), TREE.ask, 'Apple']) expect(text).not.toContain(words)
    expect(JSON.stringify([(await readThreads(a.id)).threads, (await readThreads(b.id)).threads, (await readThreads(p.id)).threads])).toBe(before)
    expect(JSON.parse((await call('GET', '/api/v1/thread-closed-unread?totals=1')).text)).not.toHaveProperty('threads')
  })

  it('the count of open cards that nothing holds open on a completed task: none with an answer unread or words written after it, and none of an open task', async () => {
    const count = async () => { const r = await call('GET', '/api/v1/thread-closed-unread?totals=1'); went(r); return (JSON.parse(r.text) as { stuck_open: { last_7_days: number; older: number } }).stuck_open }
    const was = await count()
    /** A card he answered on a completed task, as an older Walnut left it: the task is marked complete with no word to its cards. */
    const left = async (done: boolean, answer: boolean, more: (w: Node, T: string) => Promise<void> = async () => {}): Promise<void> => {
      const [w, T] = await asked('a card Walnut opens for it')
      await says(w, T, 'Apple'); if (answer) await answersInChat(w, T, LEFT); else { await reads(w); await settled(w) }
      if (done) await updateTaskRaw(w.id, { phase: 'COMPLETE', status: 'done', completed_at: new Date().toISOString() } as never, { source: 'test' })
      await more(w, T)
      expect((await stored(w, T)).closed).toBeUndefined()
    }
    await left(true, false); await left(true, true); await left(false, false)
    await left(true, false, async (w, T) => { await send(w, 'Which soil is it?', { threadId: T }); await reads(w) })
    expect(await count()).toEqual({ last_7_days: was.last_7_days + 1, older: was.older })
  })

  it('an agent closes the card he has not answered: the question stands on another card', async () => {
    const [w, T] = await asked('a card of the task')
    await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { close: 'acked', close_why: 'The garden is done.' }, w.sid); await settled(w)
    await wait(w, ASKED, 'then')
  })
  it('its card is merged into another one, or moved to another task: it waits on an open card, or nowhere', async () => {
    const [w, T] = await asked('a card of the task'), to = await openCard(w, 'The gate')
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${T}`, { merge_into: to })); await settled(w); await wait(w, ASKED, 'then')
    const [v, U] = await asked('a card of the task'), other = await node('Shed')
    went(await call('POST', `/api/v1/tasks/${v.id}/threads/${U}/move`, { to: other.id })); await vi.waitFor(async () => { await settled(v); await waits(v) }, SOON)
  })
  it('a private task: the same', async () => {
    const [w, T] = await asked('a card of the task')
    await updateTaskRaw(w.id, { sync_hold: { at: new Date().toISOString(), reason: 'private' } } as never, { source: 'test' }); await settled(w)
    await close(w, T); await wait(w, NONE, 'then')
  })
})
