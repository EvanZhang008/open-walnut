/**
 * A task asks him two things by its report, one after the other, and a third on a card. Whatever card the third is put on, each waits on
 * him once, with its own choices; his answer to one ends that one alone; the task cannot close over the others; and what the task itself
 * says is over stays over.
 *
 * What's real: server, task store, threads store, routes, the socket, the status answer's reading. Mocked: constants and the Claude CLI
 * (a turn's end is the status answer of a fake session). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-questions-both-doors-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsOn } from '../../src/core/org/ask-threads.js'
import { decisionsAsked } from '../../src/core/org/ask-alike.js'
import { HELD_BY_THREAD } from '../../src/core/org/thread-holds.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { besideAsks } from '../../src/core/ask-decision.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { UserStatus } from '../../src/core/user-status.js'

const SOON = { timeout: 15_000, interval: 100 }
const KIND = { user_kind: 'user_own', user_kind_why: 'The gardener of the shared garden picks' }
interface Node { id: string; sid: string }
interface Question { ask: string; picks: [string, string] }
const PAINT: Question = { ask: 'Which paint for the fence?', picks: ['Linseed oil', 'Green paint'] }
const SHED: Question = { ask: 'Where shall the shed stand?', picks: ['By the hedge', 'By the gate'] }
const POT: Question = { ask: 'Which pot for the basil?', picks: ['The clay pot', 'The blue pot'] }

let port = 0
let n = 0
const held = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: { status: number; text: string }): void => expect(r.status, r.text.slice(0, 600)).toBeLessThan(300)

async function node(): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })
  went(made)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-ffffffffffff`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

/** The two doors a task's report comes in by. */
const DOORS: Record<string, (w: Node, q: Question, id?: string) => Promise<void>> = {
  'its report': async (w, q, id) => went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: q.ask, ask_kind: 'single', ask_options: q.picks, ...KIND, ...(id ? { ask_id: id } : {}) }, w.sid)),
  'its turn\'s end': async (w, q, id) => {
    const lines = ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${q.ask}`, `FOR_USER_ASK_OWN: user_own: ${KIND.user_kind_why}`, 'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${q.picks.join(' | ')}`, ...(id ? [`FOR_USER_ASK_ID: ${id}`] : [])]
    held.set(w.sid, { sessionId: w.sid, askSideQuestion: async () => lines.join('\n'), detach: () => {}, kill: () => {}, get active() { return false } })
    try { expect(await askStatus(w.id, w.sid, Date.now())).toBe(true) } finally { await settleStatusQuestion(w.sid, 10_000); held.delete(w.sid) }
  },
}
const patch = (w: Node, id: string, body: object) => call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, body, w.sid)
const puts = (q: Question) => ({ state: 'needs', ask: q.ask, reply: 'The rain comes on Friday.', options: q.picks.map((label) => ({ label })), ...KIND })

type Served = OrgThread & { heldAsk?: { id: string; ask: string } }
const served = async (w: Node): Promise<Served[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  went(r)
  return (JSON.parse(r.text) as { threads: Served[] }).threads
}
interface Asked { card: string; id: string; q: string }
const said = (ask: string | null | undefined, picks: readonly string[]): string => `${ask} (${picks.join(', ')})`
/** Every question he is asked for the task, with its choices: on a card (each one it asks), or in the status on none. One asked twice is here twice. */
async function askedNow(w: Node): Promise<Asked[]> {
  const cards = (await readThreads(w.id)).threads.flatMap((t) => decisionsAsked(t).map((as) => ({ card: t.id, id: as.askId!, q: said(as.ask, as.options?.map((o) => o.label) ?? []) })))
  const rows = await served(w)
  const shown = rows.filter((t) => t.heldAsk && !t.closed).map((t) => ({ card: t.id, id: t.heldAsk!.id, q: said(t.heldAsk!.ask, t.options?.map((o) => o.label) ?? []) }))
  const s = (await getTask(w.id)).user_status as UserStatus | undefined, on = [...cards, ...shown]
  // What the page draws of the status itself: each item no card holds, by the page's own rule.
  const loose = (s?.state === 'needs' ? s.actions ?? [] : []).filter((i) => i.kind === 'ask' && !rows.some((t) => !t.closed && HELD_BY_THREAD.ask!(i, t as never))).map((i) => ({ card: '', id: i.id, q: said(i.summary, i.options?.map((o) => o.label) ?? []) }))
  return [...on, ...loose]
}
/** These questions and no other, each once and with its choices, and nothing derived from it moves it later; the status says how many. */
async function asks(w: Node, step: string, want: Question[]): Promise<void> {
  const check = async (): Promise<void> => {
    await syncUserStatuses(new Set([w.id])); await settleUserStatusSync()
    expect((await askedNow(w)).map((x) => x.q).sort(), step).toEqual(want.map((q) => said(q.ask, q.picks)).sort())
    const s = (await getTask(w.id)).user_status
    expect(s?.state === 'needs', `${step}: it needs him`).toBe(want.length > 0)
    if (want.length) expect((s?.more ?? 0) + 1, `${step}: how many it says wait`).toBe(want.length)
  }
  await vi.waitFor(check, SOON)
  for (let i = 0; i < 3; i++) await check()
}
const where = async (w: Node, q: Question): Promise<Asked> => (await askedNow(w)).find((x) => x.q === said(q.ask, q.picks))!

/** He presses `pick` on the card that asks `q`. The report was written hours before he reads it. */
async function picks(w: Node, q: Question, pick: string): Promise<void> {
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
  await updateTaskRaw(w.id, (cur) => (!cur.status_report || Date.parse(cur.status_report.at) < Date.now() - 3_600_000 ? null : { status_report: { ...cur.status_report, at, turn_ended_at: at }, phase_changed_at: at }) as never, { source: 'test' })
  await syncUserStatuses(new Set([w.id]))
  const { card, id } = await where(w, q), ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message: pick, threadId: card, ...pressWire({ ask: id, pick }) } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }; if (f.type === 'res' && f.id === 'r-1') resolve(f) })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } }))
  await vi.waitFor(async () => expect(await askThreadsOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The card the third question is put on. */
const CARDS: Record<string, (w: Node) => Promise<string>> = {
  'a card of its own': async (w) => {
    const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The basil', text: 'The basil came up this morning.', reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
    went(r)
    return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
  },
  'the card of the first question': async (w) => (await where(w, PAINT)).card,
  'the card of the second question': async (w) => (await where(w, SHED)).card,
}

/** The paint and the shed asked by the report, then the pot on `on`; the ids of the three. */
async function three(put: (w: Node, q: Question, id?: string) => Promise<void>, on: (w: Node) => Promise<string>): Promise<{ w: Node; paint: Asked; shed: Asked; pot: Asked }> {
  const w = await node()
  await put(w, PAINT)
  await asks(w, 'the first', [PAINT])
  await put(w, SHED)
  await asks(w, 'the second beside it', [PAINT, SHED])
  went(await patch(w, await on(w), puts(POT)))
  await asks(w, 'the third on a card', [PAINT, SHED, POT])
  return { w, paint: await where(w, PAINT), shed: await where(w, SHED), pot: await where(w, POT) }
}

describe.each(Object.entries(DOORS))('two questions by %s', (_door, put) => {
  describe.each(Object.entries(CARDS))('and a third on %s', (_card, on) => {
    it('he answers the second: the other two wait with their choices, the task cannot close over them, and each ends by his answer', async () => {
      const { w, paint, pot } = await three(put, on)
      expect(new Set([paint.id, pot.id]).size).toBe(2)
      await picks(w, SHED, 'By the hedge')
      await asks(w, 'he answered the second', [PAINT, POT])
      const close = await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
      expect([close.status, close.text.includes('owed_to_user'), close.text.includes(paint.id), close.text.includes(pot.id)], close.text).toEqual([409, true, true, true])
      expect((await getTask(w.id)).phase).not.toBe('COMPLETE')
      await asks(w, 'after the refused close', [PAINT, POT])
      await picks(w, POT, 'The clay pot')
      await asks(w, 'he answered the third', [PAINT])
      await picks(w, PAINT, 'Green paint')
      await asks(w, 'nothing left', [])
    }, 90_000)

    it('the report asks the first again by its id in newer words: it is asked once, in those, and the other two wait', async () => {
      const { w, paint } = await three(put, on), again: Question = { ...PAINT, ask: 'What shall the fence be painted with?' }
      await put(w, again, paint.id)
      await asks(w, 'the first in newer words', [again, SHED, POT])
      expect((await where(w, again)).id).toBe(paint.id)
      await picks(w, again, 'Green paint')
      await asks(w, 'he answered it', [SHED, POT])
    }, 90_000)

    it('and in the words it had before, with no id: it is that question still, asked once', async () => {
      const { w, paint, pot } = await three(put, on), newer: Question = { ...PAINT, ask: 'What shall the fence be painted with?' }
      await put(w, newer, paint.id)
      await put(w, PAINT)
      // Sharing its card with the third, it is a question that card asks itself by now: a report that asks it too leaves the card's words as they are.
      const stands = pot.card === paint.card ? newer : PAINT
      await asks(w, 'in its earlier words', [stands, SHED, POT])
      expect((await where(w, stands)).id).toBe(paint.id)
    }, 90_000)
  })

  it('the report says its second question is the first, which shares its card with the third: the two are one, and the third waits', async () => {
    const { w, paint } = await three(put, CARDS['the card of the first question']!)
    await put(w, SHED, paint.id)
    await asks(w, 'the second is the first', [SHED, POT])
    expect((await where(w, SHED)).id).toBe(paint.id)
    await picks(w, SHED, 'By the gate')
    await asks(w, 'he answered it', [POT])
  }, 90_000)

  it('he answered the second, and the task says that one is the first: his answer ends both, and the third waits', async () => {
    const { w, paint } = await three(put, CARDS['the card of the first question']!)
    await picks(w, SHED, 'By the gate')
    await asks(w, 'he answered the second', [PAINT, POT])
    // Its report is told his answer (409): the first is over all the same.
    await put(w, SHED, paint.id).catch((err: Error) => { if (!err.message.includes('same_ask')) throw err })
    await asks(w, 'the second is the first', [POT])
  }, 90_000)

  it('the first is asked again on its card, and the report names it: it waits once, and the third with it', async () => {
    const { w, paint, pot } = await three(put, CARDS['the card of the first question']!), again: Question = { ...PAINT, ask: 'What shall the fence be painted with?' }
    went(await patch(w, paint.card, { ...puts(PAINT), decision: paint.id }))
    await asks(w, 'the first is the card\'s own again', [PAINT, SHED, POT])
    await put(w, again, paint.id)
    await asks(w, 'the report names it in newer words', [again, SHED, POT])
    expect([(await where(w, again)).id, (await where(w, POT)).id]).toEqual([paint.id, pot.id])
  }, 90_000)

  it('the task says on its card that the third takes the place of the first: that one is over, and no report asks it again', async () => {
    const { w, paint, pot } = await three(put, CARDS['the card of the first question']!)
    expect(pot.card).toBe(paint.card)
    went(await patch(w, paint.card, { supersedes: [paint.id] }))
    await asks(w, 'the first is over', [SHED, POT])
    await picks(w, SHED, 'By the gate')
    await asks(w, 'he answered the second', [POT])
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Set up the shed' }, w.sid))
    await asks(w, 'the task works on', [POT])
    expect(besideAsks((await getTask(w.id)).status_report).map((q) => q.ask)).toEqual([])
  }, 90_000)

  it('a reason given for the first in the report says how to end it on its card alone, and doing that leaves the third', async () => {
    const { w, paint } = await three(put, CARDS['the card of the first question']!)
    const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Set up the shed', ask_id: paint.id, close_why: 'The fence is torn down.' }, w.sid)
    went(r)
    const call2 = /thread_update (\{.*?\})(?=[. ])/.exec((JSON.parse(r.text) as { ask_kept?: string }).ask_kept ?? '')
    expect(call2, r.text).not.toBeNull()
    const { id, ...body } = JSON.parse(call2![1]!) as { id: string }
    went(await patch(w, id, body))
    await asks(w, 'the first is over', [SHED, POT])
  }, 90_000)
})

it('he turns the Threads of the task off: the first, which shares its card with the third, is asked over the chat', async () => {
  const { w, paint } = await three(DOORS['its report']!, CARDS['the card of the first question']!)
  await updateTaskRaw(w.id, { threads_on: false } as never, { source: 'test' })
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id])); await settleUserStatusSync()
    const s = (await getTask(w.id)).user_status
    expect((s?.actions ?? []).filter((i) => i.kind === 'ask').map((i) => i.summary).sort()).toEqual([PAINT.ask, SHED.ask].sort())
  }, SOON)
  // The card of the third keeps it, for when he turns them on again.
  const card = (await readThreads(w.id)).threads.find((t) => t.id === paint.card)!
  expect(decisionsAsked(card).map((as) => as.ask)).toEqual([POT.ask])
}, 90_000)
