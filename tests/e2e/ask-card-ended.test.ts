/**
 * A card that ends tells the tasks that wait on it (src/core/sessions/card-end.ts, card-answered.ts).
 *
 * Merging an open thread into another must not leave its matter with no one following it, because
 * whoever waits on it would then wait with no end. Shown on invented garden data: a subtask leaves its
 * decision to a card of another task; the card then ends in each way a card can.
 *
 *   ENDINGS: each way, made by the store's own writers where there is one.
 *   told     the user wrote on the card and the subtask was told, so it follows the card: one note says how it ended;
 *            once with a reply that names the decision, once with a plain Follow up, which names none
 *   untold   nobody wrote there: its own ask comes back to the user by itself, and its session learns why
 *
 * A new ending goes in ENDINGS: the class fails while one leaves the subtask waiting with no note and
 * no ask back to the user.
 *
 *   READERS  the card listed another task and took another title after the subtask pointed at it. With a task
 *            of another area on the card: every note and line names it by ids alone, with the call that reads it
 *            in place of its words. Else today's words, and the very same ones whether the reader is of another
 *            project and the holder and that task are kept local or not
 *
 * What's real: server, task store, threads store, the report route, the status sync. Mocked:
 * constants, the Claude CLI (no session runs), the send into a session (kept, to read the note).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { itsQuestion as questionOf } from '../helpers/its-question.js'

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
import { addTask, deleteTask, ensureProject, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, mergeThread, moveThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { mergeAcrossNodes } from '../../src/core/org/thread-tree-merge.js'
import { completeClosedThread } from '../../src/core/org/thread-complete-close.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { executeOp } from '../../src/ops/index.js'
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

/** The tasks of the case that runs now. */
const made: string[] = []

/** A task that keeps Threads, in the lead's team or outside it. */
async function keeper(title: string, over: Record<string, unknown> = {}, inTeam = true): Promise<string> {
  const id = (await addTask({ title, ...(inTeam ? { project: PROJECT, parent_task_id: lead } : {}) } as never)).task.id
  made.push(id)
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

/** A subtask whose decision is left to a card of a teammate, or of `at.holder`. */
async function pointing(at?: { holder: string; project: string; task: Record<string, unknown> }): Promise<Case> {
  n += 1
  const nn = String(n).padStart(4, '0')
  const title = `Bed number ${nn}`
  const holder = at?.holder ?? await keeper(`Planner of bed ${nn}`)
  const id = (await addTask({ title, project: at?.project ?? PROJECT, parent_task_id: at?.holder ?? lead } as never)).task.id
  made.push(id)
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, at?.project ?? PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, ...at?.task } as never, { source: 'test' })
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

const WALLED = { router_area_id: 'area-kitchen' }
const PRIVATE = { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }
const closes = (closed: () => NonNullable<OrgThread['closed']>) => (c: Case) => editCard(c.holder, c.th, (t) => ({ ...t, closed: closed() }))
const moves = (over: Record<string, unknown>, pointerOnly: boolean) => async (c: Case) => {
  // An ordinary task is of the team; one that hides is of no project, so nobody shares one with it.
  const to = await keeper(`Greenhouse plan ${c.th}`, over, !Object.keys(over).length)
  await popUp(pointerOnly)
  await moveThread({ threadId: c.th, from: { task: c.holder, title: 'Planner' }, to: { task: to, title: `Greenhouse plan ${c.th}` }, by: `task:${c.holder}`, kind: 'hand' })
  await popUp(false)
  await tick()
  // Its new holder asks him something else on it.
  await editCard(to, c.th, (t) => ({ ...t, title: 'Heating the glass house', state: 'needs', ask: 'Heat the glass house at night?', askId: `ask-e${c.th.slice(4)}`, needsAt: now() }))
  await fileThreadMessage(to, { text: 'Words only for the plan.', images: [], via: 'follow-up', threadId: c.th, at: now(), key: `plan-${c.th}` })
}

/** `back`: told, its own ask is on him again too, since nothing he wrote is left where the card was; else it reads Waiting, and the note is its only wake. `asksAnew`: another question on the very card, so which one a reply that names none answered is not certain (card-pointer.ts). */
/** A place it may not be told, by ids with the call that reads it. */
const MOVED_BY_IDS = /, was moved to the task [0-9a-z-]+ \(thread_get \{[^}]*\} reads it\)\./
/** `untold`: how it ends for a subtask with no word of his: its pointer went with the card (ask-card-follows.test.ts), and the new holder asks something else there. `onward`: it ended there as it did here. `follows`: the question waits there still, no end. */
interface Ending { untold?: RegExp; onward?: true; follows?: true; back?: boolean; how: string; end: (c: Case) => Promise<unknown>; says: RegExp; later?: number; quiet?: boolean; open?: boolean; asksAnew?: boolean }
const WENT_ON = /, has asked him in other words since, he replied there, and nobody read whether that was to your decision/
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
    how: 'merged into a card of another task', onward: true,
    end: async (c) => {
      const kept = c.th.replace('ce0d', 'ce2d')
      const to = await keeper(`Bulb order ${c.th}`)
      await putCard(to, card(to, kept, 'Order the bulbs from the market?', { title: 'Bulbs for all beds', needsAt: ago(40), createdAt: ago(41) }))
      expect(await mergeAcrossNodes({ from: c.holder, threadId: c.th, intoId: kept, by: 'human', opts: { sameDecision: true } })).toBeTruthy()
    },
    // The move is an end by itself: a pass between the two names the task alone.
    says: /, was (merged into card th-ce2d\d{4} "Bulbs for all beds" of|moved to) "Bulb order th-ce0d\d{4}" \(/,
  },
  { how: 'moved to another task leaving a pointer', back: true, untold: WENT_ON, end: moves({}, true), says: /, was moved to "Greenhouse plan th-ce0d\d{4}" \(/ },
  { how: 'moved to another task leaving a copy', untold: WENT_ON, end: moves({}, false), says: /, was moved to "Greenhouse plan th-ce0d\d{4}" \(/ },
  { how: 'moved to a task kept local leaving a pointer', back: true, untold: WENT_ON, end: moves(PRIVATE, true), says: /, was moved to "Greenhouse plan th-ce0d\d{4}" \(/ },
  { how: 'moved to a task of another area leaving a copy', end: moves(WALLED, false), says: MOVED_BY_IDS, quiet: true },
  { how: 'moved to a task of another area', back: true, end: moves({ router_area_id: 'area-mail' }, true), says: MOVED_BY_IDS, quiet: true },
  {
    how: 'handed to the task that waits on it', follows: true,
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

// Each case's tasks go with it: every pass reads every task there is, so 190 cases' worth of them made
// the file run 10 minutes on CI, and its shard over the job's limit (2026-12-27).
afterEach(async () => {
  for (const id of made.splice(0).reverse()) {
    const task = await getTask(id).catch(() => null)
    if (!task) continue // the case deleted it
    if (task.session_id) await updateSessionRecord(task.session_id, { process_status: 'stopped' } as never)
    await deleteTask(id)
  }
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
    if (quiet) {
      for (const w of ['Greenhouse', 'Heating']) expect(note).not.toContain(w)
      // The card as it is now, where it went.
      await runsAnyway(c, note, 'Heat the glass house at night?')
    }
    expect((await getTask(c.s.id)).card_follows ?? []).toHaveLength(open ? 1 : 0)
    await clock(later)
    await clock((later ?? 0) + 5 * HOUR)
    expect(notes(c)).toHaveLength(2)
  })
})

describe('a subtask waits on a card nobody wrote on, and the card is', () => {
  it.each(ENDINGS.filter((e) => !e.follows))('$how: its own ask is back on him with no note, and its session is told why at its next look', async ({ end, says: saysTold, untold, quiet }) => {
    const says = untold ?? saysTold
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
    expect(why).toContain(untold ? 'so your own ask is before him again' : 'he wrote nothing there to it, so your own ask is before him again')
    if (quiet) for (const w of ['Greenhouse', 'Heating', 'Words only']) expect(why).not.toContain(w)
    if (quiet) await runsAnyway(c, why, 'Heat the glass house at night?')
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
async function writesUnheard(c: Case, text: string, askId?: string): Promise<void> {
  await away(c)
  await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text, ...(askId ? { askId } : {}), by: 'human', at: now() })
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

  it('the same into a place it may not be told: named by ids, with the call that reads what he wrote there', async () => {
    const hidden = await keeper('Greenhouse surprise', WALLED, false)
    const c = await told(false)
    await writesUnheard(c, 'Garlic, all of it.')
    await toAnotherProject(c)
    await mergeTwice(c, { noWayBack: true, last: { tasks: [hidden] } })
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    const note = notes(c)[1]!
    expect(note).toContain(`was merged into card ${c.th.replace('ce0d', 'ce5d')} of the task ${c.holder} (${CALL(c)} reads it).`)
    expect(note).toContain(NOT_READ)
    expect(note).toContain('Read the card it went into first. If that decides yours')
    for (const w of ['wrote nothing', 'Tool shed', 'Greenhouse', 'Garlic']) expect(note).not.toContain(w)
    await runsAnyway(c, note, 'Garlic, all of it.')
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

const TITLE = 'Surprise bed plan'
const SECRET = 'Buy the swing for the surprise bed.'
/** Who reads the card: `stranger` is of another project than its holder, and the card lists a task of another area; `local` is of another project too, and that task and the holder are kept local; `plain` is of the holder's, and nothing is. */
type Reader = 'stranger' | 'local' | 'plain'
const READERS: Array<{ who: Reader; hides: boolean; which: string }> = [
  { who: 'stranger', hides: true, which: 'of another project, where the card lists a task of another area,' },
  { who: 'local', hides: false, which: 'of another project, where the holder and a listed task are kept local,' },
  { who: 'plain', hides: false, which: 'of the same project, where nothing is kept local,' },
]
const toAnotherProject = (c: Case) => updateTaskRaw(c.s.id, { project: 'Hedges' } as never, { source: 'test' })
/** The card gains a task, and a title that says that matter. */
async function lists(c: Case, who: Reader, over: Partial<OrgThread> = {}): Promise<void> {
  const other = await keeper('Swing for the surprise', who === 'plain' ? {} : who === 'local' ? PRIVATE : WALLED, false)
  if (who === 'local') await updateTaskRaw(c.holder, PRIVATE as never, { source: 'test' })
  if (who !== 'plain') await toAnotherProject(c)
  await editCard(c.holder, c.th, (t) => ({ ...t, title: TITLE, tasks: [c.s.id, other], ...over }))
}
/** The question of the task's own report, as a note to it names it. */
const itsQuestion = (c: Case): Promise<string> => questionOf(c.s.id)
const byIds = (c: Case) => `ard ${c.th} of the task ${c.holder}`
const byName = (c: Case, title = TITLE) => `ard ${c.th} "${title}" of "Planner of bed ${c.th.slice(-4)}" (${c.holder})`
/** Nothing of the card, its task or his words there. */
const tellsNothing = (text: string) => {
  for (const w of ['urprise', 'swing', 'Planner of bed', 'Plant bed', 'What would each cost']) expect(text).not.toContain(w)
}
const CALL = (c: Case) => `thread_get {"id":"${c.th}","task":"${c.holder}"}`
/** The one call `text` names, run as it is written by the subtask's session: what an agent reads of the card (the answer as it is cut for one). */
async function runs(c: Case, text: string): Promise<string> {
  const calls = [...text.matchAll(/thread_get (\{.*?\})/g)].map((m) => m[1]!)
  expect(calls, text).toHaveLength(1)
  const got = await executeOp('thread_get', JSON.parse(calls[0]!), { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: c.s.sid, forAgent: 'mcp' })
  expect(got.ok, JSON.stringify(got)).toBe(true)
  return JSON.stringify(got)
}
/** The call for a card that ended as `how`: a card merged on another task is read by the id of the one it went into, for its own names an emptied record there. */
const callNow = (how: string, c: Case) => (how === 'merged into a card of another task' ? CALL(c).replace('ce0d', 'ce2d') : CALL(c))
/** `runs`, with the switch that decides what a move leaves behind (threads_pop_up) off and on: the same words are read. */
async function runsAnyway(c: Case, text: string, reads: string): Promise<void> {
  expect(await runs(c, text)).toContain(reads)
  await popUp(true)
  try { expect(await runs(c, text)).toContain(reads) } finally { await popUp(false) }
}
const lineOf = async (c: Case) => (await sameAskQuestionFor(c.s.id)).split('\n').find((l) => l.startsWith('You had left this decision to')) ?? ''
/** Gone from the list, nothing is known of the card any more: its task alone is asked about. */
const unknown = (how: string) => how.startsWith('gone from')
/** Words with the ids and the number of their own case taken out: two cases told the same read the same. */
const sameFor = (c: Case, text: string) => text.replace(/\b[0-9a-z]{8}-[0-9a-f]{4}\b/g, 'ID').replaceAll(c.th.slice(-4), 'NNNN').replace(/\d\d(:\d\d)+/g, 'HH')

// Each case runs one or two whole notes through the server: 20 to 57 s each on a busy host, over the default 60 s.
describe('a card that lists another task and has another title since', { timeout: 180_000 }, () => {
  /** One subtask of each kind, each on its own card, and the cards end so. */
  async function each(start: () => Promise<Case>, end: (c: Case) => Promise<unknown>): Promise<[hidden: Case, team: Case, plain: Case]> {
    const cases = [await start(), await start(), await start()] as [Case, Case, Case]
    for (const [i, c] of cases.entries()) await lists(c, READERS[i]!.who)
    // Nobody can be told until all of it is over: a merge on another task is a move first, and a note between the two would name that.
    for (const c of cases) { await away(c); await end(c) }
    await settle()
    for (const c of cases) await updateSessionRecord(c.s.sid, { archived: false } as never)
    return cases
  }

  it.each(ENDINGS)('$how: the note that nothing more came', async ({ how, end, later, says }) => {
    const [hidden, shown, plain] = await each(told, end)
    await clock(later)
    for (const c of [hidden, shown, plain]) expect(notes(c)).toHaveLength(2)
    const note = notes(shown)[1]!
    expect(note).toMatch(says)
    expect(sameFor(shown, note)).toBe(sameFor(plain, notes(plain)[1]!))
    if (!/is no longer there/.test(note)) {
      expect(note).toContain(`The c${byName(shown)}, which you said asks your decision, `)
      expect(note).toContain('after what you were told: "What would each cost?".')
    }
    if (unknown(how)) return
    expect(notes(hidden)[1]).toContain(`The c${byIds(hidden)}, which you said asks your decision, `)
    tellsNothing(notes(hidden)[1]!)
    // Its task is gone, and the card with it: nothing would be found.
    if (/is no longer there/.test(notes(hidden)[1]!)) {
      expect(notes(hidden)[1]).toContain('He wrote nothing there to your decision after what you were told.\n')
      expect(notes(hidden)[1]).not.toContain('thread_get')
      return
    }
    expect(notes(hidden)[1]).toContain(`He wrote nothing there to your decision after what you were told (${callNow(how, hidden)} reads that card).\n`)
    await runsAnyway(hidden, notes(hidden)[1]!, 'What would each cost?')
  })

  it.each(ENDINGS.filter((e) => !e.follows))('$how: the line that says why its own ask is back', async ({ how, end, says: saysTold, untold, onward }) => {
    const says = untold ?? saysTold
    const [hidden, shown, plain] = await each(pointing, end)
    await clock(HOUR)
    const [byId, why] = [await lineOf(hidden), await lineOf(shown)]
    expect(sameFor(shown, why)).toBe(sameFor(plain, await lineOf(plain)))
    if (!untold) for (const line of [byId, why]) expect(line).toContain('and he wrote nothing there to it, so your own ask is before him again: keep it only if you still need it')
    expect(why).toMatch(new RegExp(says.source.replace(/^, /, 'That card ').replace(/\\\.[\s\S]*$/, '')))
    // Where its pointer went, the card is told as it is there.
    if (untold || onward) for (const c of [hidden, shown]) expect(await lineOf(c)).toMatch(new RegExp(`^You had left this decision to card ${c.th} ${c === shown ? '".+" of ".+"' : 'of the task [0-9a-z-]+'}(?<!${c.holder})`))
    else if (!/is no longer there/.test(why)) expect(why).toContain(`You had left this decision to c${byName(shown)}. That card `)
    if (unknown(how)) return
    if (!untold && !onward) expect(byId).toContain(`You had left this decision to c${byIds(hidden)}. That card `)
    tellsNothing(byId)
    // Only where it went is there a place to read: by ids, for it may not be told that one either.
    if (/^(merged into|moved to)/.test(how)) await runsAnyway(hidden, byId, how.startsWith('merged') ? 'Order the bulbs from the market?' : 'Heat the glass house at night?')
    else expect(byId).not.toContain('thread_get')
  })

  it.each(READERS)('and still asks the decision, his answer there: a subtask $which reads his words, for they are to its decision', async ({ who, hides }) => {
    const c = await pointing()
    await lists(c, who)
    await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: 'Garlic, all of it.', askId: `ask-${c.th.slice(3)}`, by: 'human', at: now() })
    await settle()
    await vi.waitFor(() => expect(notes(c)).toHaveLength(1), { timeout: 5000 })
    expect(notes(c)[0]).toContain([
      `He replied to your question ${await itsQuestion(c)} on c${hides ? byIds(c) : byName(c)}.`,
      'He wrote there: "Garlic, all of it."',
      'His reply ended that decision there. If it decides yours, act on it and do not ask him again; if you still need him after the card\'s task answered him, ask it as a new decision.',
    ].join('\n'))
    if (hides) tellsNothing(notes(c)[0]!)
    await vi.waitFor(async () => expect((await getTask(c.s.id)).card_follows).toHaveLength(1), { timeout: 5000 })
    await tick()
    // A Follow up names no decision; the card still holds this one.
    await fileThreadMessage(c.holder, { text: 'And mulch it.', images: [], via: 'follow-up', threadId: c.th, at: now(), key: `more-${c.th}` })
    await vi.waitFor(() => expect(notes(c)).toHaveLength(2), { timeout: 5000 })
    expect(notes(c)[1]).toContain(`He wrote again on c${hides ? byIds(c) : byName(c)}, which you said asks your decision.\n${hides ? `Read what he wrote there (${CALL(c)}).` : 'Only his new words: "And mulch it."'}\nIf they decide yours, act on them and do not ask him again.`)
    if (!hides) return
    for (const w of ['mulch', 'Garlic']) expect(notes(c)[1]).not.toContain(w)
    tellsNothing(notes(c)[1]!)
    expect(await runs(c, notes(c)[1]!)).toContain('And mulch it.')
  })

  it.each(READERS)('a long answer is cut: a subtask $which is told where the start of it is', async ({ who, hides }) => {
    const c = await pointing()
    await lists(c, who)
    await writesUnheard(c, `Garlic. ${'Water it well. '.repeat(40)}`, `ask-${c.th.slice(3)}`)
    await editCard(c.holder, c.th, (t) => ({ ...t, closed: { how: 'acked', at: now(), by: 'human' } }))
    await hears(c)
    expect(notes(c)).toHaveLength(1)
    const note = notes(c)[0]!
    expect(note).toContain('That card was closed by him: if you still need him, ask it as a new decision.')
    expect(note).toContain(`(the start is cut: ${CALL(c)} reads the whole)`)
    expect(await runs(c, note)).toContain('Garlic. Water it well.')
    if (hides) tellsNothing(note)
  })

  // Settled with no question of its own: a Follow up there names no decision, and nothing says it is still about this one.
  const settled = { ask: undefined, askId: undefined, state: 'answered', reply: 'The swing is on its way.' } as Partial<OrgThread>
  it.each(READERS)('and asks him nothing now, he writes there: a subtask $which is told so', async ({ who, hides }) => {
    const c = await told()
    await lists(c, who, settled)
    await tick()
    await fileThreadMessage(c.holder, { text: SECRET, images: [], via: 'follow-up', threadId: c.th, at: now(), key: `late-${c.th}` })
    await vi.waitFor(() => expect(notes(c)).toHaveLength(2), { timeout: 5000 })
    const note = notes(c)[1]!
    if (!hides) return expect(note).toContain(`He wrote again on c${byName(c)}, which you said asks your decision.\nOnly his new words: "${SECRET}"\nIf they decide yours`)
    expect(note).toContain(`He wrote again on c${byIds(c)}, which you said asks your decision.\nRead what he wrote there (${CALL(c)}).\nIf they decide yours`)
    tellsNothing(note)
    expect(await runs(c, note)).toContain(SECRET)
  })

  it.each(READERS)('his answer to the decision, then words on what the card is about by now: a subtask $which is told both', async ({ who, hides }) => {
    const c = await pointing()
    await away(c)
    await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: 'Garlic, all of it.', askId: `ask-${c.th.slice(3)}`, by: 'human', at: now() })
    await tick()
    await lists(c, who, settled)
    await fileThreadMessage(c.holder, { text: SECRET, images: [], via: 'follow-up', threadId: c.th, at: now(), key: `both-${c.th}` })
    await hears(c)
    expect(notes(c)).toHaveLength(1)
    const note = notes(c)[0]!
    if (!hides) return expect(note).toContain(`He wrote there: "Garlic, all of it. / ${SECRET}"\n`)
    expect(note).toContain(`He wrote there: "Garlic, all of it." He wrote more there: read it (${CALL(c)}).\n`)
    tellsNothing(note)
    expect(await runs(c, note)).toContain(SECRET)
  })

  // Settled as an answered card is: it keeps the id of the decision it asked, and says another matter now.
  it.each([['its question kept', {}], ['its question gone', { ask: undefined }]] as Array<[string, Partial<OrgThread>]>)('and still carries the id of the decision it asked (%s), he writes there on what it is about by now: a subtask of another project reads none of it', async (_, over) => {
    const c = await told()
    await lists(c, 'stranger', { state: 'answered', reply: 'The swing is on its way.', ...over })
    expect((await readThreads(c.holder)).threads.find((t) => t.id === c.th)?.askId).toBe(`ask-${c.th.slice(3)}`)
    await tick()
    await fileThreadMessage(c.holder, { text: SECRET, images: [], via: 'follow-up', threadId: c.th, at: now(), key: `kept-${c.th}` })
    await vi.waitFor(() => expect(notes(c)).toHaveLength(2), { timeout: 5000 })
    const note = notes(c)[1]!
    tellsNothing(note)
    expect(note).toContain(`He wrote again on c${byIds(c)}, which you said asks your decision.\nRead what he wrote there (${CALL(c)}).\nIf they decide yours`)
    expect(await runs(c, note)).toContain(SECRET)
  })

  const LEAVES = ENDINGS.filter((e) => /^(closed by him|merged into another|merged into a card of|moved to|handed to|on a task that was deleted)/.test(e.how))
  it.each(LEAVES)('he wrote there on what the card is about by then, and it is $how before a subtask of another project could be told: the call reads his words, and none is named once the card is gone', async ({ how, end }) => {
    const c = await told()
    await away(c)
    await lists(c, 'stranger', settled)
    await tick()
    await fileThreadMessage(c.holder, { text: SECRET, images: [], via: 'follow-up', threadId: c.th, at: now(), key: `left-${c.th}` })
    await tick()
    await end(c)
    await hears(c)
    expect(notes(c)).toHaveLength(2)
    const note = notes(c)[1]!
    tellsNothing(note)
    if (how.startsWith('on a task that was deleted')) {
      expect(note).not.toContain('thread_get')
      expect(note).toContain(`He wrote again on c${byIds(c)}, which you said asks your decision.\nThat card is gone, so what he wrote there cannot be read. If you still need your decision, ask him yourself, as a new one.`)
      expect(note).not.toContain('act on')
      return
    }
    expect(note).toContain(`He wrote again on c${byIds(c)}, which you said asks your decision.\nRead what he wrote there (${callNow(how, c)}).\nIf they decide yours`)
    await runsAnyway(c, note, SECRET)
  })

  it('his answer to the decision, then words on what the card is about by then, and its task is deleted: his answer is quoted, and the rest is told as gone', async () => {
    const c = await pointing()
    await away(c)
    await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: 'Garlic, all of it.', askId: `ask-${c.th.slice(3)}`, by: 'human', at: now() })
    await tick()
    await lists(c, 'stranger', settled)
    await fileThreadMessage(c.holder, { text: SECRET, images: [], via: 'follow-up', threadId: c.th, at: now(), key: `gone-${c.th}` })
    await tick()
    await deleteTask(c.holder)
    await hears(c)
    expect(notes(c)).toHaveLength(1)
    const note = notes(c)[0]!
    expect(note).toContain('He wrote there: "Garlic, all of it." He wrote more there, and that card is no longer there to read.\nIf it decides yours, act on it and do not ask him again. That card is no longer there: if you still need him, ask it as a new decision.')
    expect(note).not.toContain('thread_get')
    tellsNothing(note)
  })

  // His words go where the card goes: a long answer is cut in the note, and the call reads the start of it there.
  it.each(LEAVES.filter((e) => !/deleted/.test(e.how)))('a long answer, then it is $how: the start is cut, and the call reads it, for a subtask that may be told and for one that may not', async ({ how, end }) => {
    for (const who of ['stranger', 'plain'] as const) {
      const c = await pointing()
      await lists(c, who)
      await writesUnheard(c, `Garlic. ${'Water it well. '.repeat(40)}`, `ask-${c.th.slice(3)}`)
      await end(c)
      await hears(c)
      expect(notes(c)).toHaveLength(1)
      const note = notes(c)[0]!
      expect(note).toContain(`(the start is cut: ${callNow(how, c)} reads the whole)`)
      await runsAnyway(c, note, 'Garlic. Water it well.')
      if (who === 'stranger') tellsNothing(note)
    }
  })

  it('moved, and then the task it was on is deleted: the call names the task that has it now', async () => {
    const c = await pointing()
    await writesUnheard(c, SECRET)
    await moves({}, true)(c)
    await deleteTask(c.holder)
    await hears(c)
    expect(notes(c)).toHaveLength(1)
    const note = notes(c)[0]!
    expect(note).toContain(`Read what he wrote there (thread_get {"id":"${c.th}","task":"`)
    expect(note).not.toContain(CALL(c))
    tellsNothing(note)
    await runsAnyway(c, note, SECRET)
  })

  it.each(['told', 'untold'])('moved, and the task it went to is deleted: that place is named by its id, with no call (a subtask %s of his words)', async (heard) => {
    const c = await (heard === 'told' ? told() : pointing())
    await away(c)
    await moves({}, true)(c)
    const to = (await readThreads(c.holder)).threads.find((t) => t.id === c.th)!.movedTo!.task
    await deleteTask(to)
    await hears(c)
    const text = heard === 'told' ? notes(c)[1]! : await lineOf(c)
    // With no word of his told, it waited on the card there already.
    expect(text).toContain(heard === 'told' ? `was moved to the task ${to} and is no longer there` : `card ${c.th} of the task ${to}. That card is no longer there`)
    expect(text).not.toMatch(/thread_get|Greenhouse|[Rr]ead the card/)
  })

  it.each([
    { left: 'only a pointer, which keeps no list,', pointer: true, says: byIds },
    { left: 'a whole copy, which lists none,', pointer: false, says: byName },
  ])('moved, and the card of now lists no task: it left $left so a subtask of its own project is told it accordingly', async ({ pointer, says }) => {
    const c = await told()
    await editCard(c.holder, c.th, (t) => ({ ...t, title: TITLE, tasks: undefined }))
    await moves({}, pointer)(c)
    await settle()
    await clock()
    expect(notes(c)).toHaveLength(2)
    expect(notes(c)[1]).toContain(`The c${says(c)}, which you said asks your decision, was moved to "Greenhouse plan ${c.th}" (`)
    if (pointer) tellsNothing(notes(c)[1]!)
  })

  it.each([false, true])('a card of a task of another area was merged into it, with his words on that (then it into a third: %s): only what names its decision is quoted', async (third) => {
    const c = await pointing()
    await away(c)
    await toAnotherProject(c)
    const other = await keeper('Swing for the surprise', WALLED, false)
    const from = c.th.replace('ce0d', 'ce7d')
    await tick()
    await putCard(c.holder, card(c.holder, from, 'Which swing?', { title: TITLE, tasks: [other], state: 'working', messages: [{ id: `tm-${from.slice(3)}`, at: now(), text: SECRET, via: 'follow-up' }] as never }))
    await mergeThread(c.holder, from, c.th, 'human')
    // Said once the other's words are there: with no decision named, nothing tells the two apart.
    if (third) {
      const into = c.th.replace('ce0d', 'ce8d')
      await putCard(c.holder, card(c.holder, into, 'Order the bulbs from the market?', { title: 'Market order', needsAt: ago(40), createdAt: ago(41) }))
      await tick()
      await mergeThread(c.holder, c.th, into, 'human', { sameDecision: true })
      await hears(c)
      expect(notes(c)).toHaveLength(1)
      const note = notes(c)[0]!
      tellsNothing(note)
      expect(note).toContain(`He replied to your question ${await itsQuestion(c)} on c${byIds(c)}.\nRead what he wrote there (${CALL(c)}).\n`)
      expect(await runs(c, note)).toContain(SECRET)
      return
    }
    await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: 'Garlic, all of it.', askId: `ask-${c.th.slice(3)}`, by: 'human', at: now() })
    await hears(c)
    expect(notes(c)).toHaveLength(1)
    expect(notes(c)[0]).toContain(`He replied to your question ${await itsQuestion(c)} on c${byIds(c)}.\nHe wrote there: "Garlic, all of it." He wrote more there: read it (${CALL(c)}).\n`)
    tellsNothing(notes(c)[0]!)
    expect(await runs(c, notes(c)[0]!)).toContain(SECRET)
  })

  for (const left of ['closed', 'open'] as const) {
    it.each(READERS)(`asked in other words, he replied to those and nobody read it, then the card is left ${left}: the line of a subtask $which never says he wrote nothing`, async ({ who, hides }) => {
      const c = await pointing()
      const askId = `ask-f${c.th.slice(4)}`
      await lists(c, who, { ask: 'Hang the swing in the pear tree?', askId, state: 'needs', needsAt: now() })
      await replyOnThread({ viewer: c.holder, node: c.holder, threadId: c.th, text: SECRET, askId, by: 'human', at: now() })
      if (left === 'closed') await editCard(c.holder, c.th, (t) => ({ ...t, closed: { how: 'dropped', at: now(), by: 'agent', told: true } }))
      await settle()
      expect((await getTask(c.s.id)).user_status).toMatchObject({ state: 'needs' })
      const why = await lineOf(c)
      expect(why).toBe([
        `You had left this decision to c${hides ? byIds(c) : byName(c)}. That card `,
        left === 'closed' ? 'was closed. It had asked him in other words' : 'has asked him in other words since',
        ', he replied there, and nobody read whether that was to your decision, so your own ask is before him again: ',
        `read it first (${CALL(c)}), `,
        'keep it only if you still need it, and do not point at that card.',
      ].join(''))
      expect(why).not.toContain('Buy the swing')
      expect(await runs(c, why)).toContain(SECRET)
      if (hides) tellsNothing(why)
    })
  }
})

it.each([true, false])('a VP of a project that syncs is itself kept from that service (%s: it is; else an ordinary lead): its team reads his answer on its card, and which card that is, just the same', async (syncs) => {
  const project = syncs ? 'Orchard' : 'Vineyard'
  if (syncs) await ensureProject(project, 'tracker' as never)
  const vp = (await ensureProjectLead(project)).id
  expect(!!(await getTask(vp)).sync_hold).toBe(syncs)
  const c = await pointing({ holder: vp, project, task: { source: 'local' } })
  if (syncs) await updateTaskRaw(c.s.id, { source: 'tracker', sync_hold: undefined } as never, { source: 'test' })
  await replyOnThread({ viewer: vp, node: vp, threadId: c.th, text: 'Garlic, all of it.', askId: `ask-${c.th.slice(3)}`, by: 'human', at: now() })
  await settle()
  await vi.waitFor(() => expect(notes(c)).toHaveLength(1), { timeout: 5000 })
  expect(notes(c)[0]).toContain(`He replied to your question ${await itsQuestion(c)} on card ${c.th} "${c.ask.slice(0, 40)}" of "${(await getTask(vp)).title}" (${vp}).\nHe wrote there: "Garlic, all of it."\n`)
})
