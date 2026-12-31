/**
 * He types a line in a task's chat, which names no question, while the task's report asks him one: the line ends that question
 * whatever it is about, and the message the session gets says so: which question, by its id, and that he chose no option. It is
 * the sentence a card's own words are told with. A card of the task that still waits is named as waiting, never as ended.
 *
 * What's real: server, task store, threads store, routes, the socket, the message queue, the send's own stamp on the session, the
 * switches of daily use. Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { recordTold } from '../helpers/session-told.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-line-ends-question'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { answerBeforeAskNow } from '../../src/core/org/answer-before-ask-switch.js'
import { asksHim } from '../../src/core/org/card-decision.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { looseAsks } from '../../src/core/ask-decision.js'
import { endedQuestionWords } from '../../src/core/org/thread-capture.js'
import { askAnswerText, askFormFrom } from '../../src/core/user-status.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const PAINT = 'Which paint for the fence?', HEDGE = 'Which day for the hedge?', DAYS = ['Friday', 'Monday']
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }
/** A question he left in the chat, which chooses nothing. */
const WORDS = 'How long does the oil take to dry?'

interface Node { id: string; sid: string }
let port = 0, n = 0
let record: ReturnType<typeof recordTold>

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.status, text.slice(0, 600)).toBeLessThan(300)
  return text
}
async function node(threads: boolean): Promise<Node> {
  n += 1
  const { id } = (JSON.parse(await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: threads } as never, { source: 'test' })
  return { id, sid }
}
async function settled(w: Node): Promise<void> {
  for (let i = 0; i < 3; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])) }
}
/** A card of the task's own asks the paint. */
async function fenceCard(w: Node): Promise<string> {
  const { thread } = JSON.parse(await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The fence', text: 'The fence came up.', reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)) as { thread: { id: string } }
  await call('PATCH', `/api/v1/tasks/${w.id}/threads/${thread.id}`, { state: 'needs', ask: PAINT, reply: 'The rain comes on Friday.', options: [{ label: 'Linseed oil' }, { label: 'Green paint' }], ...KIND }, w.sid)
  return thread.id
}
/** The task's report asks `ask`; its decision id. */
async function report(w: Node, ask: string, more: object = { ask_kind: 'single', ask_options: DAYS }): Promise<string> {
  await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ...more, ...KIND }, w.sid)
  await settled(w)
  const id = (await getTask(w.id)).status_report?.ask_id
  expect(id, 'the question of the report has an id').toBeTruthy()
  return id!
}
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
/** He sends `text`; the message as the session gets it. */
async function told(w: Node, text: string, from: 'web' | 'phone' = 'web', extra: object = {}): Promise<string> {
  const had = (await record.rowsTo(w.sid)).length, before = (await getSessionByClaudeId(w.sid))?.humanInputAt
  if (from === 'web') await overSocket({ sessionId: w.sid, message: text, ...extra })
  else await call('POST', `/api/v1/sessions/${w.sid}/messages`, { text, ...extra })
  await vi.waitFor(async () => expect((await getSessionByClaudeId(w.sid))?.humanInputAt).not.toBe(before), SOON)
  const rows = await vi.waitFor(async () => { const all = await record.rowsTo(w.sid); expect(all.length).toBe(had + 1); return all }, SOON)
  await settled(w)
  return rows.at(-1)!.message
}
const ENDED = 'His words ended the question you had waiting on him'
const endedWith = (ask: string, id: string): string => endedQuestionWords(`"${ask}" (${id})`)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } })
  await vi.waitFor(() => expect(askThreadsNow() && answerBeforeAskNow()).toBe(true), { timeout: 10_000 })
  record = recordTold()
}, 120_000)

afterAll(async () => {
  record?.stop()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['keeps Threads', true], ['keeps none', false]] as const)('the report of a task that %s asks him, and he writes in its chat', (_what, threads) => {
  it.each(['web', 'phone'] as const)('from the %s: the session reads which question his line ended, with its id, once', async (from) => {
    const w = await node(threads), id = await report(w, HEDGE)
    const first = await told(w, WORDS, from)
    expect(first).toContain(WORDS)
    expect(first).toContain(endedWith(HEDGE, id))
    expect(first).toContain(`no option chosen: "${HEDGE}" (${id}).`)
    // No card is said to wait on him: the one Walnut put the question on is over with it.
    expect(first).not.toContain('waits on him: if this answers it')
    // It is over: his next line ends nothing.
    expect(await told(w, 'And how much of it do we need?', from)).not.toContain(ENDED)
  })

  it('a line that opens with a choice may answer something else: told as ended, never as "no option chosen"; a question with no choices is named', async () => {
    for (const words of ['Friday, after lunch', 'friday works', 'Friday.']) {
      const w = await node(threads), id = await report(w, HEDGE)
      const said = await told(w, words)
      expect(said, words).toContain(endedQuestionWords(undefined, `"${HEDGE}" (${id})`))
      expect(said, words).not.toContain('no option chosen')
    }
    const gate = await node(threads), yes = await report(gate, 'Shall I close the gate at night?', { ask_kind: 'yes_no' })
    expect(await told(gate, 'Yes please')).toContain(`${ENDED}: "Shall I close the gate at night?" (${yes}).`)
    const open = await node(threads), id = await report(open, 'What shall the gate be called?', {})
    expect(await told(open, WORDS)).toContain(endedWith('What shall the gate be called?', id))
  })

  it('asked again in a newer report, the question is told again when his next line ends it', async () => {
    const w = await node(threads), id = await report(w, HEDGE)
    expect(await told(w, WORDS)).toContain(endedWith(HEDGE, id))
    const again = await report(w, 'Which day shall I cut the hedge, now that the oil is dry?')
    expect(await told(w, 'Is the ladder back?')).toContain(`(${again})`)
  })

  it('a report that asks nothing adds no word', async () => {
    const w = await node(threads)
    await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Oil the fence' }, w.sid)
    expect(await told(w, WORDS)).not.toContain(ENDED)
  })
})

describe('the report of a task asks him three questions', () => {
  const GATE = 'What shall the gate be called?', SHED = 'Which paint for the shed?'
  /** Asked one after the other, so the last is the report's own and the first two wait beside it. */
  async function three(w: Node): Promise<{ hedge: string; shed: string; gate: string }> {
    const hedge = await report(w, HEDGE), shed = await report(w, SHED, { ask_kind: 'single', ask_options: ['White', 'Grey'] }), gate = await report(w, GATE, {})
    await setHoursAgo(w)
    await waits(w, [HEDGE, SHED, GATE])
    return { hedge, shed, gate }
  }
  const waits = async (w: Node, asks: string[]): Promise<void> => {
    await vi.waitFor(async () => { await settled(w); expect(((await getTask(w.id)).user_status?.actions ?? []).filter((a) => a.kind === 'ask').map((a) => a.summary).sort()).toEqual([...asks].sort()) }, SOON)
  }
  /** The report was set hours before he writes: within a few seconds of it, the status takes any move of the task for the report's own. */
  async function setHoursAgo(w: Node): Promise<void> {
    const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
    await updateTaskRaw(w.id, (cur) => ({ status_report: { ...cur.status_report!, at, turn_ended_at: at, ...(cur.status_report!.own_write_at ? { own_write_at: at } : {}) }, phase_changed_at: at }) as never, { source: 'test' })
  }
  /** A board where a task's questions stay in its status, on no card (ask_threads off). */
  async function withoutCards(walk: (w: Node) => Promise<void>): Promise<void> {
    const cards = async (on: boolean): Promise<void> => {
      await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, ask_threads: on } })
      await vi.waitFor(() => expect(askThreadsNow()).toBe(on), { timeout: 10_000 })
    }
    await cards(false)
    try { await walk(await node(false)) } finally { await cards(true) }
  }
  const kept = async (w: Node): Promise<string[]> => looseAsks((await getTask(w.id)).status_report).map((q) => q.ask!)

  it('one line in the chat ends all three, by name and with no choice, on his page and in the record too', () => withoutCards(async (w) => {
    const { hedge, shed, gate } = await three(w)
    expect(await told(w, WORDS)).toContain(endedQuestionWords(`"${GATE}" (${gate}) and "${SHED}" (${shed}) and "${HEDGE}" (${hedge})`))
    await waits(w, [])
    expect((await getTask(w.id)).user_status?.state).not.toBe('needs')
    await vi.waitFor(async () => expect(await kept(w)).toEqual([]), SOON)
    expect(await told(w, 'And how much of it do we need?')).not.toContain(ENDED)
    // None comes back with the next report.
    await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Oil the fence' }, w.sid)
    await waits(w, [])
    // Asked again by its id, one is a question of his again, and alone.
    await report(w, HEDGE, { ask_kind: 'single', ask_options: DAYS, ask_id: hedge })
    await waits(w, [HEDGE])
  }))

  it('words in the box of one of them end that one alone', () => withoutCards(async (w) => {
    const { hedge, shed, gate } = await three(w)
    expect(await told(w, `Answer to "${SHED}": Not before the rain`, 'web', { threadAsk: shed })).toContain(endedWith(SHED, shed))
    await waits(w, [HEDGE, GATE])
    expect(await told(w, `Answer to "${GATE}": Not sure yet`, 'web', { threadAsk: gate })).not.toContain(HEDGE)
    await waits(w, [HEDGE])
    expect(await told(w, WORDS)).toContain(endedWith(HEDGE, hedge))
    await waits(w, [])
  }))

  it('one of them that a close left him stays: the line ends the others alone', () => withoutCards(async (w) => {
    const hedge = await report(w, HEDGE)
    const closed = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${w.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': w.sid }, body: '{}' })
    expect(closed.status).toBe(409)
    const shed = await report(w, SHED, { ask_kind: 'single', ask_options: ['White', 'Grey'] }), gate = await report(w, GATE, {})
    await setHoursAgo(w)
    const said = await told(w, WORDS)
    expect(said).toContain(endedQuestionWords(`"${GATE}" (${gate}) and "${SHED}" (${shed})`))
    expect(said).not.toContain(HEDGE)
    // The hold of the close asks that one: the report keeps none.
    await vi.waitFor(async () => expect(await kept(w)).toEqual([]), SOON)
    await waits(w, [HEDGE])
    expect(await told(w, `Answer to "${HEDGE}": Not before the birds are gone`, 'web', { threadAsk: hedge })).toContain(endedWith(HEDGE, hedge))
    await waits(w, [])
  }))

  it('where the first two have a card each, the line ends the last alone: each card still waits, and none is told as ended', async () => {
    const w = await node(true), hedge = await report(w, HEDGE), shed = await report(w, SHED, { ask_kind: 'single', ask_options: ['White', 'Grey'] }), gate = await report(w, GATE, {})
    const said = await told(w, WORDS)
    expect(said).toContain(endedWith(GATE, gate))
    for (const id of [hedge, shed]) expect(said).not.toContain(id)
    await vi.waitFor(async () => { await settled(w); expect((await readThreads(w.id)).threads.filter(asksHim).map((t) => t.ask).sort()).toEqual([HEDGE, SHED].sort()) }, SOON)
  })
})

describe('a card of the task asks him beside its report', () => {
  it('a line in the chat ends the question of the report alone: the card is named as waiting, the question as ended', async () => {
    const w = await node(true), fence = await fenceCard(w), id = await report(w, HEDGE)
    const said = await told(w, WORDS)
    expect(said).toContain(`${fence} waits on him: if this answers it, say so there. ${endedWith(HEDGE, id)}`)
    expect(said).not.toContain(PAINT)
  })

  it('his words on the card end the card\'s question: nothing is said of the report\'s, which still waits', async () => {
    const w = await node(true), fence = await fenceCard(w), id = await report(w, HEDGE)
    const said = await told(w, WORDS, 'web', { threadId: fence })
    expect(said).toContain(`no option chosen: "${PAINT}"`)
    expect(said).not.toContain(`${HEDGE}" (${id})`)
    expect(said).not.toContain(ENDED)
    expect(await told(w, 'One more thing'), 'the report\'s question waited until this line').toContain(endedWith(HEDGE, id))
  })
})

it.each([['keeps Threads', true], ['keeps none', false]] as const)('sent from the question\'s own card in the chat, in a task that %s: his words are read, never the question they quote, and each is told once', async (_what, threads) => {
  const w = await node(threads), id = await report(w, HEDGE), form = askFormFrom(HEDGE, 'single', DAYS)
  const typed = await told(w, askAnswerText(form, { words: 'Not before the birds are gone' }))
  expect(typed.split(`no option chosen: "${HEDGE}" (${id})`)).toHaveLength(2)
  expect(typed.split('Answer each thing he says first')).toHaveLength(2)
  const other = await node(threads)
  await report(other, HEDGE)
  const pressed = await told(other, askAnswerText(form, { picked: [form.options![0]!.id] }))
  expect(pressed).toContain('Its buttons: "Friday"')
  expect(pressed).not.toContain('Answer each thing he says first')
})

describe.each([['keeps Threads', true], ['keeps none', false]] as const)('a line that ends nothing of the report of a task that %s says nothing of it', (_what, threads) => {
  const HINGE = 'oil the hinge'
  /** The task's report asks HEDGE, and its close is refused over that and a step of his in its note. */
  async function leftBoth(): Promise<{ w: Node; id: string }> {
    const w = await node(threads), id = await report(w, HEDGE)
    await updateTaskRaw(w.id, { note: `## Progress\n- [WAIT] You: ${HINGE}\n` } as never, { source: 'test' })
    const closed = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${w.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': w.sid }, body: '{}' })
    expect(closed.status).toBe(409)
    await settled(w)
    return { w, id }
  }

  it('a question a close left him is ended by words in its own box alone, and told then', async () => {
    const { w, id } = await leftBoth()
    expect(await told(w, WORDS)).not.toContain(ENDED)
    expect(await told(w, 'And the ladder?')).not.toContain(ENDED)
    expect((await getTask(w.id)).user_status, 'it still waits on him').toMatchObject({ state: 'needs' })
    // On a card that holds it, the card's own sentence names it.
    expect(await told(w, `Answer to "${HEDGE}": Not before the birds are gone`, 'web', { threadAsk: id })).toContain(`, no option chosen: "${HEDGE}" (${id}).`)
  })

  it.each(['web', 'phone'] as const)('words typed in the box of another thing, from the %s, are to that thing alone', async (from) => {
    const w = await node(threads)
    await updateTaskRaw(w.id, { note: `## Progress\n- [WAIT] You: ${HINGE}\n- [WAIT] You: order the netting\n` } as never, { source: 'test' })
    const closed = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${w.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': w.sid }, body: '{}' })
    expect(closed.status).toBe(409)
    await settled(w)
    const box = (await getTask(w.id)).user_status?.actions?.find((a) => a.summary.includes(HINGE))
    expect(box?.hold, 'the box names its thing').toBeTruthy()
    const id = await report(w, HEDGE)
    expect(await told(w, `Answer to "${box!.summary}": It is done.`, from, { threadAsk: box!.hold })).not.toContain(ENDED)
    expect(await told(w, WORDS, from), 'the question waited until this line').toContain(endedWith(HEDGE, id))
  })

  it('words from the box of a question the report asks no more are to that one alone: the one it asks now waits on, and no line says it ended', async () => {
    const w = await node(threads), id = await report(w, HEDGE)
    expect(await told(w, `Answer to "${PAINT}": ${WORDS}`, 'web', { threadAsk: 'ask-0lder1' })).not.toContain(endedWith(HEDGE, id))
    expect(await told(w, WORDS, 'web'), 'it waited until this line').toContain(endedWith(HEDGE, id))
  })

  it('what a task asked before a close that stood is over already; after a close undone at once it still stands', async () => {
    const closedFor = async (hours: number): Promise<{ said: string; id: string }> => {
      const w = await node(threads), id = await report(w, HEDGE)
      const at = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString()
      await updateTaskRaw(w.id, (cur) => ({ phase: 'COMPLETE', status: 'done', completed_at: at(hours), status_report: { ...cur.status_report!, at: at(hours + 1) } }) as never, { source: 'test' })
      return { said: await told(w, WORDS), id }
    }
    expect((await closedFor(48)).said).not.toContain(ENDED)
    const slip = await closedFor(0.1)
    expect(slip.said).toContain(endedWith(HEDGE, slip.id))
  })
})
