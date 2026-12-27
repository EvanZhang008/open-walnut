/**
 * What the phone reads of a decision he has not made, and of one he made, at each moment around it: the real server with
 * only the Claude CLI faked, the writes through the doors an agent and the phone use, the reads word for word as the phone
 * asks for them (ios-native WalnutAPIThreads.swift orgThreads). Invented garden data in a temp home.
 *
 *   1a  a card asks; the agent then writes a plain answer on it, state done; he picks, then acknowledges that answer
 *   1b  the same, then the task's status report puts the same question again
 *   2a  one question on two cards of a task (left open on the first by a plain answer, then asked on the second): he picks
 *       on the second, by the phone's own send
 *   2b  a lead's card asks what a task below puts to him in its status report; he answers in that task
 *   2c  the same, the task below asking on a card of its own
 *   3   two cards that each ask, both Yes or No, put together by the agent: he picks on the newer question, then on the older
 *   4   a question with no words of its own beside it, one long text that is both; a plain answer follows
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
import { answerMark } from '../../src/core/org/answer-mark.js'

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

/** Why the questions of a card ask no more, where nothing else on it says so. */
const over = (t: Raw): string[] => [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => m.replies ?? []).flatMap((r: Raw) => r.voidWhy ?? [])
/** What he has not acknowledged on a card. */
const unread = (t: Raw): string[] => [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.kind !== 'ask' && !r.acted).map((r: Raw) => r.text)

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
    // Once case 1a's bed has his answer, the same question for this one is refused once and goes through the second time (ask-repeat.ts).
    await asks(n, card, Q, WHY, WOODS).catch((e: Error) => { if (!e.message.includes('"code":"same_ask"')) throw e; return asks(n, card, Q, WHY, WOODS) })
    await holds(); await save('asked')
    await writes(n, card, { state: 'done', reply: PLAIN })
    await holds(); await save('after-the-answer')
    if (!again) {
      await picks(n, card, 'Oak')
      await save('after-his-pick')
      expect(waiting(await cardOf(n, card)), 'the decision is settled').toEqual([])
      expect(unread(await cardOf(n, card)), 'the later answer waits for his Acknowledge').toEqual([PLAIN])
      await reads(n, card)
      await save('after-his-acknowledge')
      expect(unread(await cardOf(n, card))).toEqual([])
      return
    }
    await reports(n, Q, WOODS)
    await save('after-the-report'); await holds()
  }, 60_000)

  it('3: two questions on one card, the newer first, then the older', async () => {
    const PAVING = 'Move the path to the south side?', HEDGE = 'Cut the hedge before spring?', YES_NO = ['Yes', 'No']
    const n = await withSession('Tidy the front garden')
    const older = await opens(n, 'The path', 'The path is worn through by the gate.')
    const newer = await opens(n, 'The hedge', 'The hedge stands over the path.')
    await asks(n, older, PAVING, 'The south side is dry all year. It costs a day of digging.', YES_NO)
    await asks(n, newer, HEDGE, 'Cut now it is thin till May. Cut in summer the birds have left it.', YES_NO)
    // Two that both wait are refused as one card; a plain answer on the older leaves its question open, and then it goes in.
    await writes(n, older, { state: 'done', reply: 'The new slabs came today.' })
    for (const id of [older, newer]) await reads(n, id)
    await writes(n, older, { merge_into: newer, left_open: PAVING })
    const save = await start('3', n, 'Tidy the front garden', { asks: newer })
    await save('asked')
    expect(waiting(await cardOf(n, newer)).map((q) => q.ask).sort(), 'both wait').toEqual([HEDGE, PAVING])
    expect((await cardOf(n, newer)).ask).toBe(HEDGE)
    await picks(n, newer, 'Yes')
    await save('after-the-first-pick')
    expect(waiting(await cardOf(n, newer)).map((q) => q.ask)).toEqual([PAVING])
    expect(await cardOf(n, newer)).toMatchObject({ state: 'needs', ask: PAVING })
    await picks(n, newer, 'No')
    await save('after-the-second-pick')
    expect(waiting(await cardOf(n, newer))).toEqual([])
  }, 60_000)

  it('4: a question with no words of its own beside it', async () => {
    // Longer than the 200 letters the phone's list asks for.
    const LONG = 'A sun lamp or a cable for the light in the shed? The lamp is 40 and goes dim in December, when you are in there most. The cable is 180 and takes a day to bury, and it is bright all year. The switch by the door stays where it is with either one. My pick is the lamp, since the shed may move with the path next year.'
    const LAMPS = ['A sun lamp', 'A cable']
    const n = await withSession('Light the shed')
    const card = await opens(n, 'Light for the shed', 'I measured the shed for a lamp.')
    await reads(n, card)
    await writes(n, card, { state: 'needs', reply: LONG, options: LAMPS.map((label, i) => ({ label, ...(i ? {} : { recommended: true }) })), ...KIND })
    const save = await start('4', n, 'Light the shed', { asks: card })
    await save('asked')
    await writes(n, card, { state: 'done', reply: 'The hooks are up.' })
    await save('after-the-answer')
    const t = await cardOf(n, card)
    expect(t).toMatchObject({ state: 'needs', reply: LONG })
    expect(t.options.map((o: Raw) => o.label)).toEqual(LAMPS)
    // The one text is served once.
    expect(t).not.toHaveProperty('ask')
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
    for (const id of [first, second]) expect(waiting(await cardOf(n, id)), 'neither card asks more').toEqual([])
    expect(over(await cardOf(n, first))).toEqual(['You answered this on "Spring budget": Wire.'])
    expect(over(await cardOf(n, second)), 'the card he picked on says it by his pick').toEqual([])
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
    if (name === '2c') {
      expect(waiting(await cardOf(lead, above)), 'the card above asks no more').toEqual([])
      expect(over(await cardOf(lead, above))).toEqual(['You answered this on "The well" of "Water at the well": Repair.'])
    }
    // 2b: the card above is a pointer to the task's question, before his answer and after it.
    if (name === '2b') expect(cases.at(-1)!.stages.map((s) => s.open.threads.find((t: Raw) => t.id === above).state)).toEqual(['pending', 'pending'])
  }, 60_000)
})

describe('what he has not read yet', () => {
  /** His Acknowledge of one message, as the phone sends it: a reply by its name, words no reply records by where they stand and their time. */
  const ack = (n: Node, card: string, one: { req: number; name: string } | { id: string; at: string }) =>
    call('PATCH', `/api/v1/tasks/${n.id}/threads/${card}`, 'name' in one ? { ack_replies: [one] } : { ack_answers: [one] })
  /** The card asks him to read, and what of it he has not read, oldest first. */
  const asksToRead = async (n: Node, card: string, unread: string[]) => {
    const t = await cardOf(n, card)
    const said = [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => (m.replies ?? []).map((r: Raw) => ({ ...r, req: m.req })))
    expect({ thread: t.status5.thread, unread: said.filter((r: Raw) => t.status5.messages[r.id ?? t.opener.id] === 'read').map((r: Raw) => r.text) }).toEqual({ thread: unread.length ? 'read' : t.status5.thread, unread })
    if (!unread.length) expect(t.status5.thread).not.toBe('read')
    return said.map((r: Raw) => ({ req: r.req as number, name: r.name as string, text: r.text as string }))
  }

  it('5: his one question with three answers, the newest acknowledged first', async () => {
    const SAID = ['Two rows of beans fit on the south side.', 'Three rows fit if the path moves by a foot.', 'The seed for three rows is 12.']
    const n = await withSession('Plan the bean rows')
    const card = await opens(n, 'Bean rows', 'I am measuring the bed for the beans.')
    await reads(n, card)
    await picks(n, card, 'How many rows of beans fit?')
    for (const reply of SAID) await writes(n, card, { state: 'answered', reply })
    const save = await start('5', n, 'Plan the bean rows', { reads: card })
    const all = await asksToRead(n, card, SAID)
    await save('three-unread')
    for (const [i, left, stage] of [[2, SAID.slice(0, 2), 'the-newest-acknowledged'], [0, SAID.slice(1, 2), 'one-left'], [1, [], 'all-acknowledged']] as const) {
      const { req, name } = all.find((r) => r.text === SAID[i])!
      await ack(n, card, { req, name })
      await asksToRead(n, card, [...left])
      await save(stage)
    }
  }, 60_000)

  it('6: an update of the task itself, older than everything he has read', async () => {
    const OLD = 'The net for the beans is ordered.', NEW = 'The poles are in.'
    const n = await withSession('Net the bean rows')
    const card = await opens(n, 'Net and poles', 'I am looking for a net and poles.')
    await reads(n, card)
    await writes(n, card, { state: 'answered', reply: OLD })
    await writes(n, card, { state: 'answered', reply: NEW })
    const save = await start('6', n, 'Net the bean rows', { reads: card })
    const all = await asksToRead(n, card, [OLD, NEW])
    await save('two-unread')
    for (const [text, left, stage] of [[NEW, [OLD], 'only-the-older-update'], [OLD, [], 'all-acknowledged']] as const) {
      const { req, name } = all.find((r) => r.text === text)!
      await ack(n, card, { req, name })
      await asksToRead(n, card, [...left])
      await save(stage)
    }
  }, 60_000)

  it('7: only a line of how the work goes asks for nothing; the answer after it is his to read', async () => {
    const REACH = 'The poles reach the top wire.'
    const n = await withSession('Set the poles')
    const card = await opens(n, 'Pole height', 'I am looking at the poles.')
    await reads(n, card)
    await picks(n, card, 'Do the poles reach?')
    await writes(n, card, { state: 'working', reply: 'I am measuring them now.', latest: 'Measuring the poles.' })
    const save = await start('7', n, 'Set the poles', { reads: card })
    await asksToRead(n, card, [])
    expect((await cardOf(n, card)).status5).toMatchObject({ thread: 'wip', unanswered: [expect.any(String)] })
    await save('only-progress')
    await writes(n, card, { state: 'answered', reply: REACH })
    const { req, name } = (await asksToRead(n, card, [REACH])).find((r) => r.text === REACH)!
    await save('answered')
    await ack(n, card, { req, name })
    await asksToRead(n, card, [])
    await save('all-acknowledged')
  }, 60_000)

  it('8: a card whose one message is the line under its title is his to read by that message', async () => {
    const NETS = 'The nets are in and hold.'
    const n = await withSession('Hang the nets')
    // A card with the line alone is refused: what is his to read is always a message.
    const alone = await fetch(`${base}/api/v1/tasks/${n.id}/threads/open`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': n.sid }, body: JSON.stringify({ title: 'Nets', tldr: NETS, from: 'node', state: 'answered' }) })
    expect([alone.status, JSON.stringify(await alone.json())]).toEqual([400, expect.stringContaining('text (what reached you, for him) is required')])
    const card = await opens(n, 'Bean nets', NETS, { state: 'answered', tldr: NETS })
    expect((await cardOf(n, card)).latest).toBe(NETS)
    const save = await start('8', n, 'Hang the nets', { reads: card })
    const { req, name } = (await asksToRead(n, card, [NETS]))[0]!
    await save('the-line-alone')
    await ack(n, card, { req, name })
    await asksToRead(n, card, [])
    // The line alone, written on it since, calls him to nothing.
    await writes(n, card, { state: 'answered', latest: 'The nets hold in the wind.' })
    await asksToRead(n, card, [])
    await save('all-acknowledged')
  }, 60_000)

  /**
   * Words of the task no message of the list holds. No write makes them since 2026-12-26 (thread-summary-said.ts, thread-unrecorded.ts), so the
   * row is put down as an older version stored it, before this server first reads the task; the reads and his presses are the real ones.
   */
  const min = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString()
  const HIS = { acted: { at: min(40), how: 'ack', by: 'human' } }
  const reply = (id: string, name: string, ago: number, text: string, from: string, more: Raw = {}) =>
    ({ at: min(ago), text, kind: from === 'answer' ? 'answer' : 'update', from, name, id: `rp-0000000000${id}`, filedAt: min(ago), ...more })
  const post = (by: string, text: string, replies?: Raw[]) => ({ text, at: min(90), from: 'node', by, req: 1, round: 'A', ...(replies ? { replies } : {}) })
  const his = (id: string, ago: number, text: string, more: Raw) => ({ id: `tm-0000000000${id}`, at: min(ago), text, via: 'chat', req: 2, round: 'A', ...more })
  const read = (by: string, text: string) => post(by, text, [reply('0c', 'A1', 90, text, 'opener', HIS)])
  const TAP = 'The tap of the water butt is changed and holds. The lid is on.', SEEDS = 'I sorted the seed box: eleven kinds are past their year.'
  const LID = 'The lid fits and is on.', HINGE = 'The hinge needs a longer screw.', SORT = 'The labels are written.', LONG = `The hose reaches every bed. ${'It runs along the wall, under the bench and past the shed. '.repeat(6)}`.trim(), LEAK = 'It leaks at the second joint.'
  /** What he presses, by its words, and the moment after it. */
  type Press = { text: string; left: string[]; stage: string }
  const last = (text: string): Press[] => [{ text, left: [], stage: 'all-acknowledged' }]
  const STORED: Array<{ name: string; title: string; row: (by: string) => Raw; unread: string[]; listed: Raw | undefined; first: string; presses: Press[]; after: string }> = [
    { // A summary, with a message beside it that says one sentence of it.
      name: '6-old-summary', title: 'Fix the water butt', unread: [TAP], listed: { description: 'read' }, first: 'the-old-words-unread', presses: last(TAP), after: 'done',
      row: (by) => ({ title: 'Water butt', state: 'answered', reply: TAP, replyAt: min(30), reply_by: by, opener: read(by, 'I am looking at the water butt.'), messages: [his('a6', 60, 'Is the lid on?', { replies: [reply('0a', 'A1', 50, 'The lid is on.', 'answer', HIS)] })] }),
    },
    { // A first post, on a card still at work.
      name: '6-old-post', title: 'Sort the seed box', unread: [SEEDS], listed: { opener: 'read' }, first: 'the-old-words-unread', presses: last(SEEDS), after: 'wip',
      row: (by) => ({ title: 'Seed box', state: 'working', opener: post(by, SEEDS), messages: [] }),
    },
    { // A first post with an unread update beside it: his press on the update files the post as a message of its own, still his to read.
      name: '6-old-post-beside', title: 'Label the seed box', unread: [SEEDS, SORT], listed: { opener: 'read' }, first: 'both-unread', after: 'wip',
      presses: [{ text: SORT, left: [SEEDS], stage: 'the-newer-acknowledged' }, ...last(SEEDS)],
      row: (by) => ({ title: 'Seed labels', state: 'working', opener: post(by, SEEDS, [reply('0b', 'A2', 60, SORT, 'summary')]), messages: [] }),
    },
    { // An answer kept on his message alone, with a later one beside it: the same.
      name: '6-old-answer', title: 'Fit the lid', unread: [LID, HINGE], listed: { 'tm-0000000000a6': 'read' }, first: 'both-unread', after: 'done',
      presses: [{ text: HINGE, left: [LID], stage: 'the-newer-acknowledged' }, ...last(LID)],
      row: (by) => ({ title: 'The lid', state: 'answered', opener: read(by, 'I am fitting the lid.'), messages: [his('a6', 60, 'Does the lid fit?', { answer: { text: LID, at: min(55) }, answerFiled: answerMark({ text: LID, at: min(55) }), replies: [reply('0a', 'A1', 50, HINGE, 'answer')] })] }),
    },
    { // One long answer to two of his messages, read, kept as a message under the second: no words of their own under the first.
      name: '6-one-answer-twice', title: 'Lay the hose', unread: [LEAK], listed: undefined, first: 'the-later-unread', presses: last(LEAK), after: 'done',
      row: (by) => ({ title: 'The hose', state: 'answered', opener: read(by, 'I am laying the hose.'), messages: [
        his('a6', 62, 'Does it reach the far bed?', { answer: { text: LONG, at: min(55) }, readAt: min(40) }),
        his('b6', 60, 'And the near one?', { answer: { text: LONG, at: min(55) }, readAt: min(40), replies: [reply('0a', 'A1', 55, LONG, 'answer', HIS), reply('0b', 'A2', 45, LEAK, 'answer')] }),
      ] }),
    },
  ]
  /** All he has to read there, oldest first: the messages by their status, and the words the server lists beside them. */
  const toRead = (t: Raw): string[] => {
    const heads = [{ ...t.opener, id: 'opener', answer: { text: t.opener.text, at: t.opener.at } }, ...t.messages, { id: 'description', answer: { text: t.reply, at: t.replyAt } }] as Raw[]
    return heads.flatMap((m) => [...(m.replies ?? []).filter((r: Raw) => t.status5.messages[r.id ?? t.opener.id] === 'read'), ...(t.status5.unrecorded?.[m.id] === 'read' ? [m.answer] : [])])
      .sort((a: Raw, b: Raw) => a.at.localeCompare(b.at)).map((x: Raw) => x.text)
  }
  /** What his Acknowledge of `text` names there. */
  const named = (t: Raw, text: string): { req: number; name: string } | { id: string; at: string } => {
    for (const m of [t.opener, ...t.messages]) for (const r of m.replies ?? []) if (r.text === text) return { req: m.req, name: r.name }
    if (t.opener.text === text) return { id: 'opener', at: t.opener.at }
    const m = t.messages.find((x: Raw) => x.answer?.text === text)
    return m ? { id: m.id, at: m.answer.at } : { id: 'description', at: t.replyAt }
  }

  it.each(STORED)('$name: each of such words is his to read once, and his press on one reads that one', async ({ name, title, row, unread, listed, first, presses, after }) => {
    const n = await withSession(title), card = 'th-0000000000a6', by = `task:${n.id}`
    await fs.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
    await fs.writeFile(`${WALNUT_HOME}/org/threads/${n.id}.json`, JSON.stringify({ version: 1, taskId: n.id, threads: [{ id: card, titled: true, by, tno: 1, nextN: 9, createdAt: min(90), updatedAt: min(30), ...row(by) }] }))
    const save = await start(name, n, title, { reads: card })
    const t = await cardOf(n, card)
    expect({ thread: t.status5.thread, unread: toRead(t), listed: t.status5.unrecorded }).toEqual({ thread: 'read', unread, listed })
    // The read of the one card says what the list says.
    expect((await call('GET', `/api/v1/tasks/${n.id}/threads/${card}`)).thread.status5).toEqual(t.status5)
    await save(first)
    for (const { text, left, stage } of presses) {
      await ack(n, card, named(await cardOf(n, card), text))
      const now = await cardOf(n, card)
      expect({ stage, thread: now.status5.thread, unread: toRead(now) }).toEqual({ stage, thread: left.length ? 'read' : after, unread: left })
      await save(stage)
    }
  }, 60_000)
})
