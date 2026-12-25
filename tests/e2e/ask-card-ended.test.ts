/**
 * A card that ends tells the tasks that wait on it (src/core/sessions/card-end.ts, card-answered.ts).
 *
 * 2026-12-24, the user, paraphrased: an open thread was merged into another, nobody tracked the matter
 * any more, and a colleague waited over two days. Replayed on invented garden data: a subtask left its
 * decision to a card of a teammate; the card then ends in each way a card can.
 *
 *   ENDINGS: each way, made by the store's own writers where there is one.
 *   told     he wrote on the card and the subtask was told, so it follows the card: one note says how it ended;
 *            once with a reply that names the decision, once with a plain Follow up, which names none
 *   untold   nobody wrote there: its own ask comes back on him by itself, and its session learns why
 *
 * A new ending goes in ENDINGS: the class fails while one leaves the subtask waiting with no note and
 * no ask back on him.
 *
 * What's real: server, task store, threads store, the report route, the status sync. Mocked:
 * constants, the Claude CLI (no session runs), the send into a session (kept, to read the note).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-card-ended-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
const failNext = { on: false }
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    if (failNext.on) { failNext.on = false; throw new Error('store busy') }
    sent.push({ sid, text })
    return { queued: true }
  }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, deleteTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, mergeThread, moveThread, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { mergeAcrossNodes } from '../../src/core/org/thread-tree-merge.js'
import { completeClosedThread } from '../../src/core/org/thread-complete-close.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup-rules.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { runNeedsRecheck } from '../../src/core/sessions/needs-recheck.js'

const PROJECT = 'Allotment'
const HOUR = 3600_000
let base = ''
let lead = ''
let n = 0
const now = () => new Date().toISOString()
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const tick = () => new Promise((r) => setTimeout(r, 10))

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
async function popUp(on: boolean): Promise<void> {
  expect((await call('PUT', '/api/config', { experimental: { threads_pop_up: on } })).status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow()).toBe(on), { timeout: 5000 })
}

/** A task that keeps Threads, in the lead's team or outside it. */
async function keeper(title: string, over: Record<string, unknown> = {}, inTeam = true): Promise<string> {
  const id = (await addTask({ title, ...(inTeam ? { project: PROJECT, parent_task_id: lead } : {}) } as never)).task.id
  await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS', ...over } as never, { source: 'test' })
  return id
}
const card = (owner: string, id: string, ask: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId: `ask-${id.slice(3)}`, needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${owner}`,
  reply: 'The details are on this card. Say which you want.', replyAt: ago(30), reply_by: `task:${owner}`,
  opener: { text: 'A decision about the beds.', at: ago(31), from: 'node', by: `task:${owner}` }, messages: [], ...over,
} as OrgThread)
const putCard = (owner: string, c: OrgThread) => writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))
const editCard = (owner: string, id: string, edit: (t: OrgThread) => OrgThread) =>
  writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...edit(t), updatedAt: now() } : t)) }, out: null, changed: { kind: 'updated', threadId: id } }))

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  await new Promise((r) => setTimeout(r, 200))
}
/** The clock's pass, `later` ms from now. */
async function clock(later = 0): Promise<void> {
  const real = Date.now.bind(Date)
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + later)
  try { await runCardAnswers() } finally { spy.mockRestore() }
}

interface Case { s: { id: string; sid: string; title: string }; holder: string; th: string; ask: string }

/** A subtask whose decision is left to a card of a teammate. */
async function pointing(): Promise<Case> {
  n += 1
  const nn = String(n).padStart(4, '0')
  const title = `Bed number ${nn}`
  const holder = await keeper(`Planner of bed ${nn}`)
  const id = (await addTask({ title, project: PROJECT, parent_task_id: lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid } as never, { source: 'test' })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  const th = `th-ce0d${nn}`
  const ask = `Plant bed ${nn} with tulips or with garlic?`
  await putCard(holder, card(holder, th, ask, { tasks: [id] }))
  const r = await call('PUT', `/api/v1/tasks/${id}/report`, {
    state: 'needs', ask: `${title} cannot start until you have said how.`, same_as: th, user_kind: 'irreversible', user_kind_why: 'Bulbs planted this week cannot be taken back out of the bed',
    ask_more: 'The bed is dug and both are on the bench. I recommend planting on Saturday while the soil is still workable; waiting means a later harvest.',
  }, sid)
  expect(r.status, r.text).toBe(200)
  await settle()
  expect((await getTask(id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: holder } })
  await tick()
  return { s: { id, sid, title }, holder, th, ask }
}
const notes = (c: Case) => sent.filter((m) => m.sid === c.s.sid && m.text.includes(c.th)).map((m) => m.text)

/** He asked back on the card, the subtask was told that, and it still waits there. `named`: his reply names the decision; a Follow up names none. */
async function told(named = true): Promise<Case> {
  const c = await pointing()
  await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: 'What would each cost?', ...(named ? { askId: `ask-${c.th.slice(3)}` } : {}), by: 'human', at: now() })
  await settle()
  await vi.waitFor(() => expect(notes(c)).toHaveLength(1), { timeout: 5000 })
  await vi.waitFor(async () => expect((await getTask(c.s.id)).card_follows).toMatchObject([{ node: c.holder, threadId: c.th }]), { timeout: 5000 })
  await tick()
  return c
}

/** The subtask's session cannot be told, until it is back (`hears`). */
const away = (c: Case) => updateSessionRecord(c.s.sid, { archived: true } as never)

const PRIVATE = { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }
const closes = (closed: () => NonNullable<OrgThread['closed']>) => (c: Case) => editCard(c.holder, c.th, (t) => ({ ...t, closed: closed() }))
const moves = (over: Record<string, unknown>, pointerOnly: boolean) => async (c: Case) => {
  const to = await keeper(`Greenhouse plan ${c.th}`, over, false)
  await popUp(pointerOnly)
  await moveThread({ threadId: c.th, from: { task: c.holder, title: 'Planner' }, to: { task: to, title: `Greenhouse plan ${c.th}` }, by: `task:${c.holder}`, kind: 'hand' })
  await popUp(false)
  await tick()
  // Its new holder asks him something else on it.
  await editCard(to, c.th, (t) => ({ ...t, title: 'Heating the glass house', state: 'needs', ask: 'Heat the glass house at night?', askId: `ask-e${c.th.slice(4)}`, needsAt: now() }))
  await fileThreadMessage(to, { text: 'Words only for the plan.', images: [], via: 'follow-up', threadId: c.th, at: now(), key: `plan-${c.th}` })
}

/** `back`: told, its own ask is on him again too, since nothing he wrote is left where the card was; else it reads Waiting, and the note is its only wake. `asksAnew`: another question on the very card, so which one a reply that names none answered is not certain (card-pointer.ts). */
interface Ending { back?: boolean; how: string; end: (c: Case) => Promise<unknown>; says: RegExp; later?: number; quiet?: boolean; open?: boolean; asksAnew?: boolean }
const ENDINGS: Ending[] = [
  { how: 'closed by him', end: closes(() => ({ how: 'acked', at: now(), by: 'human' })), says: /, was closed by him\./ },
  { how: 'closed by its session', end: closes(() => ({ how: 'dropped', at: now(), by: 'agent', told: true })), says: /, was closed\./ },
  { how: 'closed by Walnut once its task was long complete', end: (c) => editCard(c.holder, c.th, (t) => completeClosedThread(t, ago(1500), now())), says: /, was closed\./ },
  {
    how: 'merged into another card of the same task', back: true,
    end: async (c) => {
      const kept = c.th.replace('ce0d', 'ce1d')
      await putCard(c.holder, card(c.holder, kept, 'Order the bulbs from the market?', { title: 'Kept card about bulbs', needsAt: ago(40), createdAt: ago(41) }))
      await mergeThread(c.holder, c.th, kept, 'human', { sameDecision: true })
    },
    says: /, was merged into card th-ce1d\d{4} "Kept card about bulbs" of "Planner of bed \d{4}" \(/,
  },
  {
    how: 'merged into a card of another task',
    end: async (c) => {
      const kept = c.th.replace('ce0d', 'ce2d')
      const to = await keeper(`Bulb order ${c.th}`)
      await putCard(to, card(to, kept, 'Order the bulbs from the market?', { title: 'Bulbs for all beds', needsAt: ago(40), createdAt: ago(41) }))
      expect(await mergeAcrossNodes({ from: c.holder, threadId: c.th, intoId: kept, by: 'human', opts: { sameDecision: true } })).toBeTruthy()
    },
    // The move is an end by itself: a pass between the two names the task alone.
    says: /, was (merged into card th-ce2d\d{4} "Bulbs for all beds" of|moved to) "Bulb order th-ce0d\d{4}" \(/,
  },
  { how: 'moved to another task leaving a pointer', back: true, end: moves({}, true), says: /, was moved to "Greenhouse plan th-ce0d\d{4}" \(/ },
  { how: 'moved to another task leaving a copy', end: moves({}, false), says: /, was moved to "Greenhouse plan th-ce0d\d{4}" \(/ },
  { how: 'moved to a private task leaving a pointer', back: true, end: moves(PRIVATE, true), says: /, was moved to another place\./, quiet: true },
  { how: 'moved to a private task leaving a copy', end: moves(PRIVATE, false), says: /, was moved to another place\./, quiet: true },
  { how: 'moved to a task of another area', back: true, end: moves({ router_area_id: 'area-mail' }, true), says: /, was moved to another place\./, quiet: true },
  {
    how: 'handed to the task that waits on it',
    end: (c) => moveThread({ threadId: c.th, from: { task: c.holder, title: 'Planner' }, to: { task: c.s.id, title: c.s.title }, by: `task:${c.holder}`, kind: 'hand' }),
    says: /, was moved to your own Threads\.[\s\S]*It is yours now/,
  },
  { how: 'asking another decision', end: (c) => editCard(c.holder, c.th, (t) => ({ ...t, state: 'needs', ask: 'Mulch it with bark or with straw?', askId: `ask-n${c.th.slice(4)}`, needsAt: now() })), says: /, went on to another question\./, asksAnew: true },
  { how: 'settled by its task and left open', end: (c) => editCard(c.holder, c.th, (t) => ({ ...t, state: 'answered', reply: 'Bulbs are cheap this year.' })), says: /, asks him nothing any more: its task settled it or put it aside\./, later: HOUR, open: true },
  { how: 'put aside by its task', end: (c) => editCard(c.holder, c.th, (t) => ({ ...t, state: 'pending' })), says: /, asks him nothing any more: its task settled it or put it aside\./, later: HOUR, open: true },
  { how: 'left on a task that is complete', end: (c) => updateTaskRaw(c.holder, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' }), says: /, asks him nothing any more: its task is complete\./, later: HOUR, open: true },
  {
    how: 'gone from its task\'s Threads', back: true,
    end: (c) => writeThreadsFor(c.holder, (cur) => ({ file: { ...cur, threads: [card(c.holder, c.th.replace('ce0d', 'ce3d'), 'Sharpen the spade?')] }, out: null, changed: { kind: 'updated' } })),
    says: /, is no longer there\./,
  },
  { how: 'on a task that was deleted', end: (c) => deleteTask(c.holder), says: /, is no longer there\./ },
]

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a subtask told of his words still waits on the card, and the card is', () => {
  it.each([true, false].flatMap((named) => ENDINGS.map((e) => ({ ...e, named, reply: named ? 'named the decision' : 'named no decision' }))))('$how, his reply $reply: one note says so, with what he wrote there and what to do', async ({ end, says, later, quiet, open, back, asksAnew, named }) => {
    const c = await told(named)
    // The second time nobody can be told until all of it is over: a new holder has changed the question by then.
    if (!named) await away(c)
    await end(c)
    await settle()
    if (!named) await updateSessionRecord(c.s.sid, { archived: false } as never)
    expect((await getTask(c.s.id)).user_status?.state).toBe(back || (asksAnew && !named) ? 'needs' : 'waiting')
    // One still open is settled right after he wrote as a rule: nothing before the note with his words had its turn.
    if (later) { await clock(); expect(notes(c)).toHaveLength(1) }
    await clock(later)
    expect(notes(c)).toHaveLength(2)
    const note = notes(c)[1]!
    expect(note).toMatch(says)
    if (!/is no longer there/.test(note) && (named || !asksAnew)) expect(note).toContain('after what you were told: "What would each cost?".')
    if (!/It is yours now/.test(note)) {
      expect(note).toContain('If it does not and you still need your decision, ask him yourself, as a new one')
      // Only where the card is over for it does nothing he writes there reach it any more.
      expect(note.includes('nothing on that card will wake you for it')).toBe(!open)
      expect(note.includes('What he writes on that card later still reaches you.')).toBe(!!open)
    }
    expect(note).not.toContain('Words only for the plan')
    if (quiet) for (const w of ['Greenhouse', 'Heating']) expect(note).not.toContain(w)
    expect((await getTask(c.s.id)).card_follows ?? []).toHaveLength(open ? 1 : 0)
    await clock(later)
    await clock((later ?? 0) + 5 * HOUR)
    expect(notes(c)).toHaveLength(2)
  })
})

describe('a subtask waits on a card nobody wrote on, and the card is', () => {
  it.each(ENDINGS)('$how: its own ask is back on him with no note, and its session is told why at its next look', async ({ end, says, quiet }) => {
    const c = await pointing()
    await end(c)
    await settle()
    await clock(HOUR)
    expect((await getTask(c.s.id)).user_status).toMatchObject({ state: 'needs' })
    expect(notes(c)).toEqual([])
    const question = await sameAskQuestionFor(c.s.id)
    const why = question.split('\n').find((l) => l.startsWith('You had left this decision to')) ?? ''
    expect(why).toContain(c.th)
    // The same words as the note's, in the line's own sentence.
    expect(why).toMatch(new RegExp(says.source.replace(/^, /, 'That card ').replace(/\\\.[\s\S]*$/, '')))
    expect(why).toContain('he wrote nothing there to it, so your own ask is before him again')
    if (quiet) for (const w of ['Greenhouse', 'Heating', 'Words only']) expect(why).not.toContain(w)
  })

  it('closed: the re-check of its own ask says why too', async () => {
    const c = await pointing()
    await ENDINGS[0]!.end(c)
    await settle()
    await runNeedsRecheck(Date.now() + 5 * HOUR)
    expect(notes(c)).toHaveLength(1)
    expect(notes(c)[0]).toContain('That card was closed by him, and he wrote nothing there to it')
    expect(notes(c)[0]).toContain('Your status asks the user')
  })
})

/**
 * A merge as stored before every merge could be taken back (2026-12-25): the same merge, its record with no way
 * back on it (MergeKept). Cards merged then still read so.
 */
async function mergeWithNoWayBack(node: string, from: string, into: string): Promise<void> {
  await mergeThread(node, from, into, 'human', { sameDecision: true })
  await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => { if (t.id !== from) return t; const { mergeKept: _wayBack, ...old } = t; return old }) }, out: null }))
}
/** The card merged into a second one, and that into a third. `noWayBack`: both are old merges. */
async function mergeTwice(c: Case, { noWayBack, last = {} }: { noWayBack?: true; last?: Partial<OrgThread> } = {}): Promise<string> {
  const [second, third] = ['ce4d', 'ce5d'].map((x) => c.th.replace('ce0d', x)) as [string, string]
  await putCard(c.holder, card(c.holder, second, 'Order the bulbs from the market?', { title: 'Market order', needsAt: ago(40), createdAt: ago(41) }))
  await putCard(c.holder, card(c.holder, third, 'Which shed holds the tools?', { title: 'Tool shed', needsAt: ago(50), createdAt: ago(51), ...last }))
  for (const [from, into] of [[c.th, second], [second, third]] as const) {
    await (noWayBack ? mergeWithNoWayBack(c.holder, from, into) : mergeThread(c.holder, from, into, 'human', { sameDecision: true }))
    await tick()
  }
  return third
}
/** He writes on the card meanwhile. */
async function writesUnheard(c: Case, text: string): Promise<void> {
  await away(c)
  await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text, by: 'human', at: now() })
  await settle()
  await tick()
}
const hears = async (c: Case) => { await settle(); await updateSessionRecord(c.s.sid, { archived: false } as never); await clock() }
const NOT_READ = 'What he may have written there to your decision after what you were told could not be read'

describe('a card merged twice', () => {
  it('his words are read through the card between, when that merge kept the way back', async () => {
    const c = await told(false)
    await away(c)
    const third = await mergeTwice(c)
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    expect(notes(c)[1]).toContain(`was merged into card ${third} "Tool shed"`)
    expect(notes(c)[1]).toContain('after what you were told: "What would each cost?".')

    const late = await pointing()
    await writesUnheard(late, 'Garlic, all of it.')
    await mergeTwice(late)
    await hears(late)
    expect(notes(late)).toHaveLength(1)
    expect(notes(late)[0]).toContain('He wrote there: "Garlic, all of it."')
  })

  it('what he wrote after the subtask was told is in the note, word for word, and only that', async () => {
    const c = await told(false)
    await writesUnheard(c, 'Garlic, all of it.')
    await mergeTwice(c)
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    expect(notes(c)[1]).toContain('Only his new words: "Garlic, all of it."')
    expect(notes(c)[1]).not.toContain(NOT_READ)
  })

  it('an old merge, with no way back: words that cannot be traced are never "he wrote nothing": the note says so and sends it to the card first', async () => {
    const c = await told(false)
    await writesUnheard(c, 'Garlic, all of it.')
    const third = await mergeTwice(c, { noWayBack: true })
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    const note = notes(c)[1]!
    expect(note).toContain(`was merged into card ${third} "Tool shed"`)
    expect(note).toContain(NOT_READ)
    expect(note).toContain('Read the card it went into first. If that decides yours')
    expect(note).not.toContain('wrote nothing')
    await clock(5 * HOUR)
    expect(notes(c)).toHaveLength(2)
  })

  it('the same into a place it may not be told: not read, and never sent there', async () => {
    const hidden = await keeper('Greenhouse surprise', PRIVATE, false)
    const c = await told(false)
    await writesUnheard(c, 'Garlic, all of it.')
    await mergeTwice(c, { noWayBack: true, last: { tasks: [hidden] } })
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    const note = notes(c)[1]!
    expect(note).toContain('was merged into a card in another place.')
    expect(note).toContain(NOT_READ)
    expect(note).toContain('If you still need your decision, ask him yourself, as a new one')
    for (const w of ['wrote nothing', 'Read the card', 'Tool shed', 'Greenhouse', 'Garlic']) expect(note).not.toContain(w)
  })

  it('before the subtask was told: its own ask is back, and the line does not say he wrote nothing', async () => {
    const c = await pointing()
    await writesUnheard(c, 'Garlic, all of it.')
    const third = await mergeTwice(c, { noWayBack: true })
    await hears(c)
    expect((await getTask(c.s.id)).user_status).toMatchObject({ state: 'needs' })
    const why = (await sameAskQuestionFor(c.s.id)).split('\n').find((l) => l.startsWith('You had left this decision to')) ?? ''
    expect(why).toContain(`was merged into card ${third} "Tool shed"`)
    expect(why).toContain('what he may have written there to it could not be read')
    expect(why).toContain('read the card it went into first')
    expect(why).not.toContain('wrote nothing')
  })

  it('and he wrote nothing on it: other words of his on the kept card make no doubt', async () => {
    const c = await told(false)
    await away(c)
    const said = now()
    await tick()
    const third = await mergeTwice(c, { noWayBack: true })
    // A third card, merged straight there: his reply on it is from before this one left.
    const other = c.th.replace('ce0d', 'ce6d')
    await putCard(c.holder, card(c.holder, other, 'Sharpen the spade?', { title: 'Spade', state: 'new', messages: [{ id: `tm-${other.slice(3)}`, at: said, text: 'Yes, sharpen it.', via: 'follow-up' }] as never }))
    await mergeWithNoWayBack(c.holder, other, third)
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    expect(notes(c)[1]).toContain('He wrote nothing there to your decision after what you were told')
  })
})

describe('the notes of an ended card', () => {
  it.each([true, false])('his answer taken along by a merge before the subtask was told (it names the decision: %s): his words, where the card went, once', async (named) => {
    const c = await pointing()
    await updateSessionRecord(c.s.sid, { archived: true } as never)
    await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: 'Garlic, all of it.', ...(named ? { askId: `ask-${c.th.slice(3)}` } : {}), by: 'human', at: now() })
    await settle()
    await tick()
    const kept = c.th.replace('ce0d', 'ce1d')
    await putCard(c.holder, card(c.holder, kept, 'Order the bulbs from the market?', { title: 'Market order', state: 'working' }))
    await mergeThread(c.holder, c.th, kept, 'human')
    await settle()
    await updateSessionRecord(c.s.sid, { archived: false } as never)
    await clock()
    expect(notes(c)).toHaveLength(1)
    expect(notes(c)[0]).toContain('He wrote there: "Garlic, all of it."')
    expect(notes(c)[0]).toContain(`That card was merged into card ${kept} "Market order"`)
    await clock(HOUR)
    expect(notes(c)).toHaveLength(1)
  })

  it('not while its session is in a turn; a failed send goes again; a completed task gets none', async () => {
    const c = await told()
    await updateSessionRecord(c.s.sid, { process_status: 'running' } as never)
    await ENDINGS[0]!.end(c)
    await settle()
    await clock()
    expect(notes(c)).toHaveLength(1)
    await updateSessionRecord(c.s.sid, { process_status: 'idle' } as never)
    failNext.on = true
    await clock()
    expect(failNext.on).toBe(false)
    expect(notes(c)).toHaveLength(1)
    await clock()
    expect(notes(c)).toHaveLength(2)

    const over = await told()
    await updateTaskRaw(over.s.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
    await ENDINGS[0]!.end(over)
    await settle()
    await clock(HOUR)
    expect(notes(over)).toHaveLength(1)
  })

  it('a card settled and left open is followed on: his later words there reach the subtask', async () => {
    const c = await told()
    await editCard(c.holder, c.th, (t) => ({ ...t, state: 'answered', reply: 'Bulbs are cheap this year.' }))
    await clock(HOUR)
    expect(notes(c)).toHaveLength(2)
    await tick()
    await fileThreadMessage(c.holder, { text: 'Then tulips.', images: [], via: 'follow-up', threadId: c.th, at: now(), key: `late-${c.th}` })
    await vi.waitFor(() => expect(notes(c)).toHaveLength(3), { timeout: 5000 })
    expect(notes(c)[2]).toContain('Only his new words: "Then tulips."')
  })
})
