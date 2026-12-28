/**
 * Organize on a real server (experiment threads_organize, core/org/organize/ and its routes): the key at
 * the top of a node's Threads. A press changes no card: it asks the agents that keep them, and what they
 * then do goes through their own ops.
 *
 *   - switch off: every route answers 409 organize_off;
 *   - the actions with their prompts; the preview counts whom each would ask and sends nothing;
 *   - "all" is ONE message per agent session, each card named once per action with its id; a card that
 *     waits on his decision or holds a reply he has not seen is asked to be closed by nobody; the same
 *     press id sends once; another press within the hour asks nobody again;
 *   - what the agent does then: its close, its merge and its combined reply, each with its Undo, and an
 *     unread reply is still unread after the merge;
 *   - a prompt he edited is used by the next press and a reset restores the default; a press while the
 *     server stops hands nothing over and the same press sends once after; a session caller is a caller;
 *   - merges are listed and split back;
 *   - outdated: set by the op, shown in the thread payload, cleared by a new answer; with another
 *     field in the same call and Organize off, or with a close, the whole call is refused.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, onTestFinished, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-organize'))
// Walnut also closes the cards with nothing left for him by itself: 10 s after the server starts and at each end of an
// agent's turn, here the turns the stale requests start. Those passes are other tests' subject (thread-settle*.test.ts);
// on a slow host one landed inside a case here and closed its cards first, so here what is written is Organize's alone.
vi.mock('../../src/core/org/thread-settle-run.js', async (real) => ({
  ...await real<typeof import('../../src/core/org/thread-settle-run.js')>(), settleAllNodes: async () => 0, settleAtTurnEnd: async () => {},
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { executeOp } from '../../src/ops/index.js'
import * as store from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { exchangesOf, unreadReplyOf } from '../../src/core/org/thread-view.js'
import { compactOn } from '../../src/core/org/thread-compact-run.js'
import { organizeOn } from '../../src/core/org/organize/switch.js'
import { ORGANIZE_SOURCE, resetAsksForTests } from '../../src/core/org/organize/ask.js'
import { askFilePath } from '../../src/core/org/organize/ask-record.js'
import { STALE_PROMPT_DEFAULT } from '../../src/core/org/organize/stale.action.js'
import { CLOSE_PROMPT_DEFAULT } from '../../src/core/org/organize/close.action.js'
import { MERGE_PROMPT_DEFAULT } from '../../src/core/org/organize/merge.action.js'
import { COMPACT_PROMPT_DEFAULT } from '../../src/core/org/organize/compact.action.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../src/lib/leader-clocks.js'
import { NEVER_ALWAYS, ORGANIZE_ACTION_IDS } from '../../src/core/org/organize/types.js'

let base = ''
let lead = ''
let below = ''
const LEAD_SID = 'organize-lead-session'
const BELOW_SID = 'organize-below-session'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const DAY = 24 * 60
const id = (n: string) => `th-00000000${n}`
const SEEN_A = id('0a01'), SEEN_B = id('0a02'), UNSEEN = id('0a03'), KEEP = id('0a04'), COMPACT = id('0a05'), DECISION = id('0a06')
const M_FROM = id('0b01'), M_INTO = id('0b02'), S_ONE = id('0b03'), S_TWO = id('0b04'), STALE = id('0c01'), STALE_BELOW = id('0c02'), FLAG = id('0c03')

let n = 0
/** His message asked `min` minutes ago with the node's answer a minute later; `seen`: he read it. */
const q = (min: number, asked: string, said?: string, seen = false) => ({
  id: `tm-0000${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
  ...(said ? { answer: { text: said, at: ago(min - 1), part: true } } : {}), ...(seen && said ? { readAt: ago(min - 2) } : {}),
})
const thread = (tid: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}, idle = 90): OrgThread => ({
  id: tid, title, titled: true, state: 'answered', createdAt: ago(idle + 600), updatedAt: ago(idle), by: 'task:lead', messages, ...extra,
}) as unknown as OrgThread

const SEED = (): OrgThread[] => [
  thread(SEEN_A, 'Hedge trimming', [q(300, 'Is the hedge cut?', 'The hedge is cut.', true)]),
  thread(SEEN_B, 'Lawn mower blade', [q(290, 'Is the blade sharp?', 'The blade is sharpened.', true)]),
  thread(UNSEEN, 'Pond liner', [q(280, 'Is the liner sound?', 'The liner has one small tear, patched today.')]),
  thread(KEEP, 'Apple harvest', [q(270, 'When do we pick the apples?', 'We pick them next Saturday.', true)]),
  thread(COMPACT, 'Cold frame', [q(260, 'Is the cold frame built?', 'The frame is half built.'), q(250, 'And now?', 'The cold frame is built, 2 panes are still missing.')]),
  thread(DECISION, 'Shed roof decision', [q(240, 'What about the shed roof?', 'Two ways, your call.', true)], { state: 'needs', reply: 'Decide: patch the shed roof or replace it.', replyAt: ago(239), options: [{ label: 'Patch it' }, { label: 'Replace it' }] }),
  // One subject told twice: the moving card holds a reply he has not seen.
  thread(M_FROM, 'Greenhouse heater trips again', [q(200, 'Does the greenhouse heater still trip?', 'It tripped once more on Tuesday night.')], { reply: 'The greenhouse heater tripped once more on Tuesday night.', replyAt: ago(199) }),
  thread(M_INTO, 'Greenhouse heater trips at night', [q(230, 'Why does the heater trip?', 'The breaker is too small.', true), q(220, 'What do we do?', 'A bigger breaker is ordered.', true)], { reply: 'The greenhouse heater trips at night because the breaker is too small.', replyAt: ago(219) }),
  thread(S_ONE, 'Compost bins turning schedule', [q(190, 'When are the compost bins turned?', 'Every second Monday.', true)]),
  thread(S_TWO, 'Compost bins turning by hand', [q(180, 'Who turns the compost bins?', 'The Monday crew turns them.', true)]),
  // Nothing moved on them for four days, and he has not reacted to their reply.
  thread(STALE, 'Rain gauge readings', [q(5 * DAY, 'What did the rain gauge read?', 'It read 12 mm last week.')], {}, 4 * DAY),
  thread(FLAG, 'Seed order status', [q(6 * DAY, 'Are the seeds ordered?', 'The bean seeds are ordered.')], {}, 4 * DAY),
]

type Json = Record<string, any>
async function api<T = Json>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const run = (action: string, more: Json = {}, headers: Record<string, string> = {}) => api('POST', '/api/v1/org/organize/run', { node: lead, action, ...more }, headers)
const stored = async (tid: string, node = lead): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === tid)!
const served = async (tid: string): Promise<OrgThread> => (await api<{ thread: OrgThread }>('GET', `/api/v1/tasks/${lead}/threads/${tid}`)).json.thread
const setThread = (tid: string, patch: Partial<OrgThread>) =>
  store.writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === tid ? { ...t, ...patch } : t)) }, out: undefined }))
const unseenIds = (t: OrgThread): string[] => exchangesOf(t).filter(unreadReplyOf).flatMap((x) => x.messages.map((m) => m.id))
// Walnut's own notification under the action's source (stale.action.ts staleMessage), never his words.
// Every row a session was sent under the action's source, as queued (a row leaves the queue once its session takes it).
const staleSent: Array<{ sid: string; message: string }> = []
const STALE_ROWS = 'thread-organize-e2e-stale-rows'
const staleNotes = (sid: string) => staleSent.filter((m) => m.sid === sid)
const numbered = (input: string, word: (i: number, line: string) => string): string =>
  input.split('\n').map((l) => /^\s*(\d+)\. /.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => `${m[1]} ${word(Number(m[1]), m.input)}`).join('\n')

async function switches(on: boolean, organize = on, compact = on): Promise<void> {
  const put = await api('PUT', '/api/config', { experimental: { threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on, threads_card_boxes: on, threads_compact: compact, threads_organize: organize } })
  expect(put.status).toBe(200)
  await vi.waitFor(async () => {; expect(await compactOn()).toBe(on && compact); expect(await organizeOn()).toBe(organize) }, { timeout: 5000 })
}

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  lead = (await addTask({ title: 'Allotment VP', project: 'Allotment', source: 'local', org_role: 'lead' } as never)).task.id
  // A task below the lead that keeps Threads of its own, with its own agent session.
  below = (await addTask({ title: 'Water system', project: 'Allotment', source: 'local', parent_task_id: lead } as never)).task.id
  await updateTaskRaw(below, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: SEED() }))
  await fs.writeFile(path.join(dir, `${below}.json`), JSON.stringify({ version: 1, taskId: below, threads: [
    thread(STALE_BELOW, 'Drip line pressure', [q(5 * DAY, 'Is the drip line pressure right?', 'The pressure was 1.5 bar on Monday.')], { by: `task:${below}` }, 4 * DAY),
  ] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // Each node's agent, idle between turns: a request to it is an ordinary queued row.
  bus.subscribe(STALE_ROWS, (event) => {
    const d = event.data as { sessionId?: string; message?: string; source?: string } | undefined
    if (d?.source === ORGANIZE_SOURCE && d.sessionId && typeof d.message === 'string') staleSent.push({ sid: d.sessionId, message: d.message })
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
  await createSessionRecord(LEAD_SID, lead, 'Allotment', undefined, { initialProcessStatus: 'idle' })
  await createSessionRecord(BELOW_SID, below, 'Allotment', undefined, { initialProcessStatus: 'idle' })
  await switches(true, false)
}, 90_000)

afterAll(async () => {
  bus.unsubscribe(STALE_ROWS)
  resetAsksForTests()
  _resetOrgEnabledForTesting()
  await switches(false).catch(() => {})
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('with the switch off', () => {
  it('every route answers 409 organize_off and nothing changes', async () => {
    const before = await store.readThreads(lead)
    const calls: Array<[string, string, unknown?]> = [
      ['GET', '/api/v1/org/organize/actions'], ['PUT', '/api/v1/org/organize/prompts/close', { text: 'x' }], ['DELETE', '/api/v1/org/organize/prompts/close'],
      ['GET', `/api/v1/org/organize/preview?node=${lead}`], ['GET', `/api/v1/org/organize/merges?node=${lead}`],
      ['POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, why: 'x' }],
      ...ORGANIZE_ACTION_IDS.map((a): [string, string, unknown] => ['POST', '/api/v1/org/organize/run', { node: lead, action: a, run: 'run-off' }]),
    ]
    for (const [method, p, body] of calls) {
      const r = await api(method, p, body)
      expect(r.status, `${method} ${p}`).toBe(409)
      expect(r.json.error?.code ?? r.json.code, `${method} ${p}`).toBe('organize_off')
    }
    expect(await store.readThreads(lead)).toEqual(before)
    expect(staleNotes(LEAD_SID)).toEqual([])
  })
})

describe('with the switch on', () => {
  beforeAll(async () => { await switches(true) })

  it('the actions come with their prompts and what the server never lets them do', async () => {
    const r = await api<{ actions: Json[] }>('GET', '/api/v1/org/organize/actions')
    expect(r.status).toBe(200)
    expect(r.json.actions.map((a) => a.id)).toEqual([...ORGANIZE_ACTION_IDS])
    for (const a of r.json.actions) {
      expect(a.prompt).toBe(a.default)
      expect(a.overridden).toBe(false)
      expect(a.never.slice(0, NEVER_ALWAYS.length)).toEqual([...NEVER_ALWAYS])
    }
    expect((await api('PUT', '/api/v1/org/organize/prompts/nope', { text: 'x' })).status).toBe(404)
    expect((await api('PUT', '/api/v1/org/organize/prompts/close', { text: 'x'.repeat(4001) })).status).toBe(400)
  })

  const preview = async () => (await api('GET', `/api/v1/org/organize/preview?node=${lead}`)).json
  /** What a press handed over is forgotten, as after its hour. */
  const forget = async () => { resetAsksForTests(); await fs.rm(askFilePath(), { force: true }) }
  // A press is a real delivery: a session that just took one may take none until it has settled, so a later press waits for what the preview reaches.
  const bothReached = (action: string) => vi.waitFor(async () => { expect((await preview())[action]).toMatchObject({ agents: 2, unreached: 0 }) }, { timeout: 20_000, interval: 250 })
  const op = (name: string, args: Json) => executeOp(name, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })

  it('the preview counts whom a press would ask, by name, changes nothing and sends nothing', async () => {
    const before = await store.readThreads(lead)
    const r = await api('GET', `/api/v1/org/organize/preview?node=${lead}`)
    expect(r.status).toBe(200)
    expect(r.json.stale).toEqual({ agents: 2, cards: 3, unreached: 0 })
    // Two cards hold several replies he has not seen: the cold frame, and the heater card's summary with the reply under it.
    expect(r.json.compact).toEqual({ agents: 1, cards: 2, unreached: 0 })
    expect(r.json.close.agents).toBe(1)
    expect(r.json.merge.agents).toBe(1)
    expect(r.json.all.agents).toBe(2)
    // The node's own agent first, then the task below it.
    expect(r.json.who.stale).toEqual({ agents: [{ title: 'Allotment VP', cards: 2 }, { title: 'Water system', cards: 1 }], unreached: [] })
    expect(r.json.partial).toBeUndefined()
    expect(await store.readThreads(lead)).toEqual(before)
    expect([...staleNotes(LEAD_SID), ...staleNotes(BELOW_SID)]).toEqual([])
    expect((await api('GET', '/api/v1/org/organize/preview')).status).toBe(400)
  })

  it('"all" is one message to each agent, every action in it; the same press again sends nothing, and another press asks nobody again', async () => {
    const before = await store.readThreads(lead)
    expect((await run('all')).status).toBe(400)
    const first = await run('all', { run: 'run-garden-1' })
    expect(first.status).toBe(200)
    expect(first.json.result).toMatchObject({ agents: 2, failed: [], unreached: [] })
    expect((first.json.result.sent as Json[]).map((s) => [s.task, s.session])).toEqual([[lead, LEAD_SID], [below, BELOW_SID]])
    const [mine, theirs] = [staleNotes(LEAD_SID), staleNotes(BELOW_SID)]
    expect([mine.length, theirs.length]).toEqual([1, 1])
    const said = mine[0]!.message
    for (const words of [COMPACT_PROMPT_DEFAULT, CLOSE_PROMPT_DEFAULT, MERGE_PROMPT_DEFAULT, STALE_PROMPT_DEFAULT]) expect(said).toContain(words)
    for (const t of [SEEN_A, COMPACT, M_FROM, M_INTO, STALE]) expect(said).toContain(t)
    expect(said).toContain('outcome="threads-stale"')
    expect(said).not.toContain(STALE_BELOW)
    expect(theirs[0]!.message).toContain(`${STALE_BELOW} "Drip line pressure"`)
    expect(theirs[0]!.message).not.toContain(COMPACT_PROMPT_DEFAULT)
    // To close: only what he has seen and that waits on nobody.
    const close = said.slice(said.indexOf(CLOSE_PROMPT_DEFAULT), said.indexOf(MERGE_PROMPT_DEFAULT))
    expect(close).toContain(SEEN_A)
    for (const t of [UNSEEN, DECISION, COMPACT, M_FROM]) expect(close, t).not.toContain(t)
    expect(said).not.toContain(DECISION)

    const same = await run('all', { run: 'run-garden-1' })
    expect(same.json.result).toMatchObject({ already: true, sent: first.json.result.sent })
    const other = await run('stale', { run: 'run-garden-2' })
    expect(other.json.result).toMatchObject({ already: true, sent: [], agents: 0, cards: 0, failed: [], askedBefore: 3, askedBy: [{ node: lead, title: 'Allotment VP', cards: 3 }] })
    expect([staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]).toEqual([1, 1])
    // No thread was written by any of it.
    expect(await store.readThreads(lead)).toEqual(before)
  })

  it('what the agent then does goes through its own ops: a close with its why, a merge that keeps the unread reply unread, a combined reply, each with its way back', async () => {
    await op('thread_update', { id: SEEN_A, close: 'acked', close_why: 'The hedge is cut; nothing is left to do.' })
    expect((await stored(SEEN_A)).closed).toMatchObject({ why: 'The hedge is cut; nothing is left to do.', by: `task:${lead}` })
    expect((await store.patchThread(lead, SEEN_A, { reopen: true }, 'human')).closed).toBeUndefined()

    const [from, into] = [await stored(M_FROM), await stored(M_INTO)]
    const unseen = unseenIds(from)
    expect(unseen.length).toBeGreaterThan(0)
    await op('thread_update', { id: M_FROM, merge_into: M_INTO, left_open: 'none' })
    const kept = await stored(M_INTO)
    expect(kept.messages.map((m) => m.id)).toEqual(expect.arrayContaining([...from.messages, ...into.messages].map((m) => m.id)))
    expect(unseenIds(kept)).toEqual(expect.arrayContaining(unseen))
    expect(kept.messages.filter((m) => m.readAt).map((m) => m.id).sort()).toEqual(into.messages.filter((m) => m.readAt).map((m) => m.id).sort())
    expect((await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.merged).toEqual([expect.objectContaining({ from: M_FROM, into: M_INTO, title: 'Greenhouse heater trips again' })])
    const [{ at }] = (await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.merged
    const back = await api('POST', `/api/v1/tasks/${lead}/threads/${M_FROM}/undo`, { kind: 'merge', at })
    expect(back.status).toBe(200)
    expect([(await stored(M_FROM)).closed, unseenIds(await stored(M_FROM))]).toEqual([undefined, unseen])
    expect((await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.merged).toEqual([])

    const words = 'The cold frame is built; 2 panes are still missing.'
    await op('thread_compact', { thread: COMPACT, keep: 'combined', text: words })
    expect((await stored(COMPACT)).compact).toMatchObject({ text: words, by: `task:${lead}` })
    expect(unseenIds(await stored(COMPACT))).toHaveLength(2)
    expect((await api('POST', '/api/v1/org/threads-compact/undo', { node: lead, thread: COMPACT })).json).toEqual({ undone: true })
  })

  it('his own Compact on one card asks that card\'s agent about it alone, and the replies stay as they are', async () => {
    await forget()
    await bothReached('stale')
    const [before, n0] = [await stored(COMPACT), staleNotes(LEAD_SID).length]
    const r = await api('POST', '/api/v1/org/threads-compact/run', { node: lead, thread: COMPACT, run: 'one-card-1' })
    expect(r.json).toMatchObject({ compacted: [], skipped: [], asked: { agents: 1, cards: 1, sent: [{ task: lead, session: LEAD_SID, cards: 1 }] } })
    expect(staleNotes(LEAD_SID).length).toBe(n0 + 1)
    const said = staleNotes(LEAD_SID).at(-1)!.message
    expect(said).toContain(`${COMPACT} "Cold frame"`)
    expect(said).not.toContain(M_FROM)
    // What he undid a moment ago is the one thing the press took off: he asks for it now.
    const { compact: _memory, ...rest } = before
    expect(await stored(COMPACT)).toEqual(rest)
    // Pressed again within the hour: said as asked already, nothing sent.
    const again = await api('POST', '/api/v1/org/threads-compact/run', { node: lead, thread: COMPACT, run: 'one-card-2' })
    expect(again.json.asked).toMatchObject({ already: true, sent: [], askedBefore: 1 })
    expect(staleNotes(LEAD_SID).length).toBe(n0 + 1)
  })

  it('his own prompt is what the next press sends until he resets it; a session may press too', async () => {
    const own = 'Look at each garden card below and say in one line whether it still holds.'
    const saved = await api('PUT', '/api/v1/org/organize/prompts/stale', { text: own }, { 'x-walnut-caller-sid': LEAD_SID })
    expect(saved.json.prompt).toMatchObject({ text: own, overridden: true, by: `task:${lead}`, default: STALE_PROMPT_DEFAULT })
    await forget()
    await bothReached('stale')
    expect((await run('stale', { run: 'run-garden-3' }, { 'x-walnut-caller-sid': BELOW_SID })).json.result).toMatchObject({ agents: 2, cards: 3 })
    const second = staleNotes(LEAD_SID).at(-1)!
    expect(second.message).toContain(own)
    expect(second.message).not.toContain(STALE_PROMPT_DEFAULT)
    // Saving the default again takes his version off, as the reset does.
    expect((await api('PUT', '/api/v1/org/organize/prompts/stale', { text: STALE_PROMPT_DEFAULT })).json.prompt.overridden).toBe(false)
    await api('PUT', '/api/v1/org/organize/prompts/stale', { text: own })
    expect((await api('DELETE', '/api/v1/org/organize/prompts/stale')).json.prompt).toEqual({ text: STALE_PROMPT_DEFAULT, default: STALE_PROMPT_DEFAULT, overridden: false })
  })

  it('a press while the server is stopping hands nothing over and names each agent, and the same press sends once the server takes it', async () => {
    await forget()
    await bothReached('stale')
    const [mine, theirs] = [staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]
    // A stop for a leader switch began (what a deploy's restart is): no request leaves this server.
    stopLeaderClocks()
    let failed: { status: number; json: Json }
    try { failed = await run('stale', { run: 'run-garden-stopping' }) } finally { resumeLeaderClocks() }
    expect(failed.status).toBe(200)
    expect(failed.json.result).toMatchObject({ agents: 2, cards: 3, sent: [], unreached: [] })
    expect((failed.json.result.failed as Json[]).map((f) => [f.task, f.title, f.error])).toEqual([[lead, 'Allotment VP', 'the server is stopping'], [below, 'Water system', 'the server is stopping']])
    expect([staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]).toEqual([mine, theirs])
    // The same press id again (what the page's Retry sends): each agent gets its one request, and no second.
    expect((await run('stale', { run: 'run-garden-stopping' })).json.result).toMatchObject({ agents: 2, cards: 3, failed: [], unreached: [] })
    expect((await run('stale', { run: 'run-garden-stopping' })).json.result).toMatchObject({ already: true, failed: [] })
    expect([staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]).toEqual([mine + 1, theirs + 1])
  })

  it('with Compact switched off, its action asks nobody and says so', async () => {
    await switches(true, true, false)
    try { expect((await run('compact', { run: 'run-off-compact' })).json).toEqual({ action: 'compact', result: { off: 'threads_compact' } }) } finally { await switches(true) }
  })

  it('outdated together with a close in one thread_update: the whole call is refused before anything is written', async () => {
    const before = await stored(FLAG)
    const call = (args: Json) => executeOp('thread_update', { id: FLAG, ...args }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
      .then((v) => JSON.stringify(v), (e: unknown) => (e instanceof Error ? e.message : String(e)))
    const out = await call({ close: 'acked', close_why: 'The order arrived.', outdated: 'The seed order was cancelled.' })
    expect(out).toContain('outdated and close cannot go together')
    // Neither write landed: the thread is open, with no flag.
    expect(await stored(FLAG)).toEqual(before)
    // The check alone says the same, and still passes a flag with no close and a cleared flag with one.
    const check = (more: Json) => api('POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, check: true, ...more })
    expect((await check({ why: 'Cancelled.', closes: true })).status).toBe(400)
    expect((await check({ why: 'Cancelled.' })).json).toEqual({ ok: true })
    expect((await check({ why: '', closes: true })).json).toEqual({ ok: true })
    expect(await stored(FLAG)).toEqual(before)
  })

  it('outdated with another field while Organize is off: the whole call is refused and nothing is written', async () => {
    const before = await stored(FLAG)
    await switches(true, false)
    const out = await executeOp('thread_update', { id: FLAG, state: 'pending', outdated: 'The seed order was cancelled.' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
      .then((v) => JSON.stringify(v), (e: unknown) => (e instanceof Error ? e.message : String(e)))
    expect(out).toContain('Organize is off')
    // Neither write landed: the state is as it was, and no flag is on the card.
    expect(await stored(FLAG)).toEqual(before)
    await switches(true)
  })

  it('outdated on a card with its own question and the task\'s: its own ends, and the call\'s answer names what still asks him', async () => {
    const made = await store.openNodeThread(lead, { title: 'Greenhouse', text: 'Order glass?', reply: 'Order glass?', from: 'node', state: 'needs', ask: 'Order glass?', options: [{ label: 'Yes' }, { label: 'No' }], user_kind: 'user_own', user_kind_why: 'It is his greenhouse.' } as never, `task:${lead}`)
    await store.writeThreadsFor(lead, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id === made.id ? { ...t, reportAsk: { id: 'ask-paint00001', at: ago(1), ask: 'Paint the door?', options: ['Yes', 'No'] } } as OrgThread : t)) } }))
    // As it is for everyone now: each message read by itself.
    const requests = (on: boolean) => api('PUT', '/api/config', { experimental: { threads_request_response: on } })
    expect((await requests(true)).status).toBe(200)
    onTestFinished(async () => { await requests(false) })
    const out = JSON.stringify(await executeOp('thread_update', { id: made.id, outdated: 'The greenhouse was sold.' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID }))
    expect(out).toContain('The card still asks him')
    expect(out).toContain('Paint the door?')
    expect(out).toContain('task_report_set')
    expect((await stored(made.id)).state).not.toBe('needs')
  })

  it('outdated: the agent flags a card with thread_update, the thread payload shows it, and a new answer clears it', async () => {
    const before = await stored(FLAG)
    const out = await executeOp('thread_update', { id: FLAG, outdated: 'The seed order was cancelled and placed again elsewhere.' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID }) as Json
    expect(JSON.stringify(out)).toContain(FLAG)
    const flagged = await stored(FLAG)
    expect(flagged.outdated).toMatchObject({ why: 'The seed order was cancelled and placed again elsewhere.', by: `task:${lead}` })
    // Only the flag: the card neither closed nor moved, and nothing was marked read.
    expect({ ...flagged, outdated: undefined }).toEqual({ ...before, outdated: undefined })
    expect((await served(FLAG)).outdated?.why).toBe('The seed order was cancelled and placed again elsewhere.')
    // A person may take it off, and set it again through the route.
    expect((await api('POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, why: null })).json.thread.outdated).toBeUndefined()
    expect(await stored(FLAG)).toEqual(before)
    expect((await api('POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, why: 'Cancelled.' })).status).toBe(200)
    expect((await stored(FLAG)).outdated?.why).toBe('Cancelled.')
    // The node's new answer on it: its words are current again.
    // (a reply already kept under a message stays: the answer is to a new message of his, as in a real chat.)
    const asked = { id: 'tm-0000f00001', at: new Date().toISOString(), text: 'Did the seeds arrive?', via: 'chat', readsNothing: true }
    await setThread(FLAG, { messages: [...before.messages, asked] } as unknown as Partial<OrgThread>)
    // His own new message leaves the flag: the node wrote nothing yet.
    expect((await stored(FLAG)).outdated?.why).toBe('Cancelled.')
    expect(await store.setThreadAnswers(lead, new Map([[asked.id, { text: 'The seeds arrived this morning: beans and peas.', at: new Date(Date.now() + 1000).toISOString(), part: true }]]))).toBe(1)
    expect((await stored(FLAG)).outdated).toBeUndefined()
    expect((await served(FLAG)).outdated).toBeUndefined()
  })
})
