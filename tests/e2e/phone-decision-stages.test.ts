/**
 * What the phone reads of a decision he has not made, and of one he made, at each moment around it: the real server with
 * only the Claude CLI faked, the writes through the doors an agent and the phone use, the reads word for word as the phone
 * asks for them (ios-native WalnutAPIThreads.swift orgThreads). Invented garden data in a temp home.
 *
 *   1a  a card asks; the agent then writes a plain answer on it, state done
 *   1b  the same, then the task's status report puts the same question again
 *   2a  one question on two cards of a task (left open on the first by a plain answer, then asked on the second): he picks
 *       on the second, by the phone's own send
 *   2b  a lead's card asks what a task below puts to him in its status report; he answers in that task
 *   2c  the same, the task below asking on a card of its own
 *
 * With WALNUT_STAGES_OUT set to a path, the reads are written there as the data of
 * ios-native/WalnutUITests/ThreadDecisionStaysUITests.swift (ThreadDecisionStages.swift), which shows them on the phone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-phone-decision-stages'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

type Raw = Record<string, any>
type Node = { id: string; sid: string }
type Stage = { name: string; open: Raw; closed: Raw }
/** `cards`: the ids the walk names, by its own words for them. */
type Case = { name: string; task: string; session: string; title: string; cards: Record<string, string>; stages: Stage[] }

const PHONE = 'Walnut/412 CFNetwork/3826.500.111.2.2 Darwin/24.4.0'
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden and his money.' }
const cases: Case[] = []
let base = '', count = 0, sends = 0

/** `sid`: the agent's session; without one it is his phone. */
async function call(method: string, url: string, body?: unknown, sid?: string): Promise<Raw> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : { 'user-agent': PHONE }) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const json = await r.json().catch(() => ({})) as Raw
  expect(r.ok, `${method} ${url} ${r.status} ${JSON.stringify(json).slice(0, 500)}`).toBe(true)
  return json
}
async function withSession(title: string, over: Raw = {}, lead = false): Promise<Node> {
  count += 1
  const id = lead ? (await ensureProjectLead(title)).id : (await addTask({ title, project: title, ...over } as never)).task.id
  const sid = `${String(count).padStart(8, '0')}-6666-4777-8888-cccccccccccc`
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true, threads_only: true } as never, { source: 'test' })
  return { id, sid }
}
/** A card the agent opens, with its first words. */
const opens = async (n: Node, title: string, text: string, more: Raw = {}): Promise<string> =>
  (await call('POST', `/api/v1/tasks/${n.id}/threads/open`, { title, text, from: 'node', state: 'working', description: `${title}: what stands and what is open.`, ...more }, n.sid)).thread.id
const writes = (n: Node, card: string, patch: Raw) => call('PATCH', `/api/v1/tasks/${n.id}/threads/${card}`, patch, n.sid)
const asks = (n: Node, card: string, ask: string, reply: string, labels: string[]) =>
  writes(n, card, { state: 'needs', ask, reply, options: labels.map((label, i) => ({ label, ...(i ? {} : { recommended: true }) })), ...KIND })
const reports = (n: Node, ask: string, labels: string[]) =>
  call('PUT', `/api/v1/tasks/${n.id}/report`, { state: 'needs', ask, ...KIND, ask_kind: 'single', ask_options: labels.map((label, i) => ({ id: label.toLowerCase().replace(/ /g, '-'), label, ...(i ? {} : { recommended: true }) })) }, n.sid)
/** His Acknowledge of what he read on a card, as the phone names it (OrgThreadEdit.ackAnswersBody). */
async function reads(n: Node, card: string): Promise<void> {
  const t = await cardOf(n, card)
  const ack_replies = [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.kind !== 'ask' && !r.acted).map((r: Raw) => ({ req: m.req, name: r.name })))
  if (ack_replies.length) await call('PATCH', `/api/v1/tasks/${n.id}/threads/${card}`, { ack_replies })
}
/** His press on a choice, as the phone sends it (OrgThreadsStore.followUp): the thread announced, then the label in its chat. */
async function picks(n: Node, card: string, label: string): Promise<void> {
  const messageId = `qm-mobile-stage${String(++sends).padStart(5, '0')}`
  await call('PUT', `/api/v1/tasks/${n.id}/threads/${card}/follow-ups/${messageId}`, {})
  await call('POST', `/api/v1/sessions/${n.sid}/messages`, { text: label, messageId, threadId: card })
}
const list = (n: Node, query: string): Promise<Raw> => call('GET', `/api/v1/tasks/${n.id}/threads?${query}`)
const cardOf = async (n: Node, card: string): Promise<Raw> => (await list(n, 'open=1&answer_max=200')).threads.find((t: Raw) => t.id === card)
async function start(name: string, n: Node, title: string, cards: Record<string, string>): Promise<(stage: string) => Promise<void>> {
  const c: Case = { name, task: n.id, session: n.sid, title, cards, stages: [] }
  cases.push(c)
  // The status report reaches the cards a moment after its answer (status-threads.ts).
  return async (stage) => {
    await new Promise((r) => setTimeout(r, 1000))
    c.stages.push({ name: stage, open: await list(n, 'open=1&answer_max=200'), closed: await list(n, 'closed=1&limit=30&answer_max=120') })
  }
}
/** The questions a card puts to him, by the server's own word: their own text, and their choices. */
const waiting = (t: Raw): Raw[] => [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => m.replies ?? [])
  .filter((r: Raw) => r.kind === 'ask' && t.status5.messages[r.id] === 'decide').map((r: Raw) => ({ ask: r.ask, text: r.text, options: r.options }))

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } })
  await vi.waitFor(() => { expect(requestResponseNow()).toBe(true) }, { timeout: 10_000 })
}, 90_000)

afterAll(async () => {
  try {
    if (process.env.WALNUT_STAGES_OUT) await fs.writeFile(process.env.WALNUT_STAGES_OUT, await swiftOf())
  } finally {
    delete process.env.WALNUT_THREAD_JOIN_SECS
    await stopServer()
    vi.restoreAllMocks()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  }
})

async function swiftOf(): Promise<string> {
  const [status, config] = [await call('GET', '/api/v1/status'), await call('GET', '/api/v1/config')]
  const served = { capabilities: status.capabilities, experimental: config.config.experimental, sendCapabilities: config.sendCapabilities }
  const lines = [served, ...cases].map((x) => JSON.stringify(x))
  // Invented data alone goes into the repo: no path of the machine that made it.
  expect(lines.join('\n')).not.toMatch(/\/(home|Users|tmp)\//)
  return `/// Made by tests/e2e/phone-decision-stages.test.ts (WALNUT_STAGES_OUT), never by hand: what the real server answers the
/// phone at each moment. The first line is its switches, then a case a line.
enum ThreadDecisionStages {
    static let json = #"""
${lines.join('\n')}
"""#
}
`
}

describe('a decision not made yet, then other words, state done', () => {
  const Q = 'Larch or oak for the raised bed?', WOODS = ['Larch', 'Oak']
  const WHY = 'Larch costs 90 and lasts about ten years. Oak costs 210 and lasts about twenty five. My pick is larch, since the bed may move.'
  const PLAIN = 'The soil came today: twelve bags, stacked by the shed.'

  it.each([['1a', false], ['1b', true]] as const)('%s: the question keeps its own words and its choices', async (name, again) => {
    const n = await withSession(`Build the raised bed ${name}`)
    const card = await opens(n, 'Wood for the raised bed', 'I am pricing the wood for the raised bed.')
    await reads(n, card)
    const save = await start(name, n, 'Build the raised bed', { asks: card })
    const holds = async () => { expect(waiting(await cardOf(n, card))).toEqual([{ ask: Q, text: WHY, options: WOODS }]) }
    await asks(n, card, Q, WHY, WOODS)
    await holds(); await save('asked')
    await writes(n, card, { state: 'done', reply: PLAIN })
    await holds(); await save('after-the-answer')
    if (!again) return
    await reports(n, Q, WOODS)
    await save('after-the-report'); await holds()
  }, 60_000)
})

describe('what he answered', () => {
  it('2a: one question on two cards, his pick on one', async () => {
    const Q = 'Wire or wood for the fence?', WHY = 'Wire is 300 and up in a day. Wood is 900, takes a week and hides the road.'
    const n = await withSession('Plan the orchard')
    const first = await opens(n, 'Fence for the orchard', 'The deer come through the north side.')
    const second = await opens(n, 'Spring budget', 'The fence is the one open sum in the budget.')
    await asks(n, first, Q, WHY, ['Wire', 'Wood'])
    await writes(n, first, { state: 'done', reply: 'The posts came today.' })
    await asks(n, second, Q, WHY, ['Wire', 'Wood'])
    for (const id of [first, second]) await reads(n, id)
    const save = await start('2a', n, 'Plan the orchard', { other: first, picked: second })
    await save('asked')
    await picks(n, second, 'Wire')
    await save('after-his-pick')
    expect(waiting(await cardOf(n, second)), 'the one he picked on asks no more').toEqual([])
    // Whether the other card still asks is what the walk shows: the two asks have ids of their own, so nothing here says it must not.
  }, 60_000)

  it.each([['2b', 'in its status report'], ['2c', 'on a card of its own']] as const)('%s: a task below asks %s, and he answers there', async (name) => {
    // Another question in each: one still open is asked in no second place, whatever the project.
    const [q, labels, about] = name === '2b' ? ['Dig a second well or keep one?', ['Keep one', 'Dig a second'], 'A second well is 4000 and takes a month.'] as const
      : ['New pump or repair the old one?', ['Repair', 'New pump'], 'A new seal is 25 and holds a few years. A new pump is 340.'] as const
    const lead = await withSession(`Garden ${name}`, {}, true)
    const below = await withSession('Water at the well', { project: `Garden ${name}`, parent_task_id: lead.id })
    const above = await opens(lead, 'Water for the garden', 'The beds need more water this summer.', { tasks: [below.id] })
    const own = await opens(below, 'The well', 'I looked at the well today.')
    await reads(lead, above); await reads(below, own)
    await asks(lead, above, q, `The plan waits on the well. ${about}`, [...labels])
    if (name === '2b') await reports(below, q, [...labels])
    else await asks(below, own, q, about, [...labels])
    const save = await start(name, lead, 'Garden', { above, below: own })
    await save('asked')
    const asked = (await list(below, 'open=1&answer_max=200')).threads.find((t: Raw) => t.state === 'needs')
    expect(asked, 'the task below asks him').toBeTruthy()
    await picks(below, asked.id, labels[0])
    await save('after-his-answer-below')
    expect(waiting(await cardOf(below, asked.id)), 'the task he answered in asks no more').toEqual([])
    // 2b: the card above is a pointer to the task's question, before his answer and after it.
    if (name === '2b') expect(cases.at(-1)!.stages.map((s) => s.open.threads.find((t: Raw) => t.id === above).state)).toEqual(['pending', 'pending'])
  }, 60_000)
})
