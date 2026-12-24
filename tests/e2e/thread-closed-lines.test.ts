/**
 * A line aimed at a closed thread, by who closed it (src/core/org/thread-closed-by.ts), on a real
 * server and the real turn-end path (tests/helpers/reply-card-flow.ts): he types, the CLI takes it,
 * the Stop hook reads the reply, the turn ends, and the node's own ops reach the routes. His follow-up
 * is chat until the session opens a thread for it (thread_create from chat), so its lines can name it.
 *
 * Every card line kind (src/lib/card-tag.ts: each state and each attribute that is a kind; the
 * opening line alone and paired; the thread_update door with news, short progress and a state alone, and
 * the thread_create door) x {closed by Walnut's
 * settle, closed by him, closed by a session, gone into another thread} x threads_followup_joins on
 * and off, one test each, with the production switches:
 *   - closed by Walnut (today): a line with something for him to read opens it again (a state line's
 *     words, a decision with its question and options); a merge
 *     line merges nothing (merges are calls) and is told; a bare progress
 *     line keeps it closed with its words as the latest line and the answer he read; a thread put
 *     under it leaves it closed (its own card, with its Parent: link), and with
 *     threads_branch_keeps_parent on opens it again, the sub-card under it (2026-12-12, thread-layers.ts
 *     openedForBranch); older than the window, a line is told;
 *   - closed by him: it stays closed and unchanged, a line and a thread_update alike refused, told
 *     once per thread (not every turn); closed by a session: stays closed, told as before;
 *   - nothing is stored nowhere: every line is written, or told.
 * Each case asserts the state, the group and the news of the closed thread afterwards.
 * A new kind in card-tag.ts fails the first test until it has a case here.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI, the model's reads. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-closed-lines-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Walnut's own grouping reads nothing here: the session's lines are what is watched.
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async () => {},
}))

import { CARD_ATTRIBUTES, CARD_STATES, SAID_STATE } from '../../src/lib/card-tag.js'
import { patchThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { closedBy, REOPEN_WINDOW_MS, type ClosedBy } from '../../src/core/org/thread-closed-by.js'
import { threadGroupOf } from '../../src/core/org/thread-groups.js'
import { hasThreadNews } from '../../src/core/org/thread-view.js'
import { branchKeepsParentNow, followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import type { OrgThread, ThreadClosed } from '../../src/core/org/threads-model.js'
import { cliTakesAndAnswers, filedUnderNow, flow, opensHisChat, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'
import '../../src/ops/index.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-00000000c105'
/** The switches production ran with when the loss was seen (ids only), plus the joins switch under test. */
const PROD = ['task_threads', 'threads_sqlite', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'threads_one_card',
  'threads_done_has_result', 'threads_one_matter', 'threads_card_whole', 'threads_close_settled', 'threads_done_group', 'threads_modes', 'ask_threads', 'threads_card_check',
  'threads_join_later', 'threads_decision_one_card', 'threads_line_words_current', 'threads_card_full', 'threads_layers', 'threads_layers_auto', 'threads_close_motion', 'threads_reply_is_card', 'threads_hand_quoted', 'threads_fold_by_state', 'threads_card_stream', 'threads_card_boxes', 'threads_ask_is_needs',
  'threads_ack_stays', 'threads_box_input', 'threads_feed_stable', 'threads_holding_ack', 'threads_reply_said']

async function switches(joins: boolean, keeps = false): Promise<void> {
  await setTag(true, { ...Object.fromEntries(PROD.map((k) => [k, true])), threads_kept_by_walnut: true, threads_followup_joins: joins, threads_branch_keeps_parent: keeps })
  await vi.waitFor(() => { expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(joins); expect(branchKeepsParentNow()).toBe(keeps) }, { timeout: 5000 })
}

const CLOSERS = ['walnut', 'him', 'session', 'gone'] as const satisfies readonly ClosedBy[]
type Closer = typeof CLOSERS[number]
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const closeOf = (who: Closer, at: string): ThreadClosed => who === 'walnut' ? { how: 'acked', at, by: 'agent', settled: 'chat' }
  : who === 'him' ? { how: 'acked', at, by: 'human' }
  : { how: 'dropped', at, by: `task:${flow.taskId}` }

let seq = 0
const nextId = (p: string) => { seq += 1; return { th: `th-c105${p}${String(seq).padStart(7, '0')}`, tm: `tm-c105${p}${String(seq).padStart(7, '0')}` } }
/** A thread of his, answered and read a while ago, closed by `who` `closedMin` minutes ago (gone: merged into an open thread of its own). */
async function closedThread(who: Closer, title: string, closedMin = 5): Promise<{ id: string; into?: string }> {
  const { th, tm } = nextId('0')
  const answer = { text: `In rows a spade apart (${seq}).`, at: ago(39), sid: SID }
  const t: OrgThread = {
    id: th, title, titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(closedMin), by: `task:${flow.taskId}`,
    messages: [{ id: tm, at: ago(40), text: `How should the ${title.toLowerCase()} be planted?`, via: 'chat', sid: SID, answer, readAt: ago(30) }],
    known: { through: tm, by: 'human', at: ago(30) }, reactedAt: ago(30),
    closed: closeOf(who, ago(closedMin)),
  }
  let into: OrgThread | undefined
  if (who === 'gone') {
    const q = nextId('1')
    into = { id: q.th, title: `${title} rows`, titled: true, state: 'answered', createdAt: ago(41), updatedAt: ago(20), by: `task:${flow.taskId}`,
      messages: [{ id: q.tm, at: ago(41), text: `Which rows for the ${title.toLowerCase()}?`, via: 'chat', sid: SID, answer: { text: 'The two by the fence.', at: ago(39), sid: SID }, readAt: ago(30) }] }
    t.mergedInto = { id: into.id, title: into.title, at: ago(closedMin), by: `task:${flow.taskId}` }
  }
  await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, t, ...(into ? [into] : [])] }, out: null }))
  expect(closedBy(t)).toBe(who)
  return { id: th, ...(into ? { into: into.id } : {}) }
}

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID }) as Promise<{ ok: boolean; message?: string; result?: { outcome?: string } }>
const rows = (msg: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === msg && (d as { sessionId?: string }).sessionId === SID).map(([, d]) => d as Record<string, any>)
type Told = { thread?: string; kind: string; reason: string; told: string }
/** Refusals after a turn's end (reply-card-told.ts tellRefusals) about thread `p`: on it, or on his follow-up `f` naming it. */
const toldOf = (since: number, p: string, f?: string, how = 'now') => rows('reply card lines: refused').slice(since).flatMap((r) => r.refused as Told[])
  .filter((r) => r.told === how && (r.thread === p || (!!f && r.thread === f && r.reason.includes(p))))
/** What he sees of a thread: its state, group and whether it holds news for him. */
const seen = (t: OrgThread) => ({ closed: !!t.closed, state: t.state, group: threadGroupOf(t as never, true), news: hasThreadNews(t as never) })
const SHUT = { closed: true, state: 'answered', group: 'done', news: false }
/** A card Walnut closed, opened again for a session's sub-card under it: open, the answer he read its state. */
const SUB_CARD_OPENS = { closed: false, state: 'answered' }
/** A sub-card a session hangs under a card Walnut closed: closed as on main, opened again with threads_branch_keeps_parent on. */
const subCard = (keeps: boolean) => (keeps ? { opens: 'open' as const, view: SUB_CARD_OPENS } : { opens: 'shut' as const })
/** The kinds that hang a sub-card under the closed card: run again with threads_branch_keeps_parent on. */
const SUB_CARD_KINDS = ['under', 'apart', 'needs_under', 'thread_create']

/** His follow-up's own line, placing it as its own card when the case's line is for the closed thread. */
const own = (f: string) => `Garlic goes in next month.\n<walnut-card thread="${f}" state="answered" title="Garlic" apart="garlic is another crop, planted another month"/>`
const NEWS = 'The soil test came back from the lab this morning: the bed needs a bucket of lime per square metre, dug in two weeks before sowing, and the pH checked again after rain.'

/**
 * One case per kind: the reply (or the op) aimed at closed thread `p` in the turn that answered his
 * follow-up `f`. `follow`: the line is his follow-up's own (it names `p` as where it goes). `opens`:
 * what a Walnut-closed card becomes ('open': opened again with `view`; 'latest': stays closed, the
 * line's words its latest line; 'shut': stays closed and unchanged).
 */
interface Case {
  follow?: true; reply?: (p: string, f: string, joins: boolean) => string; door?: (p: string) => ReturnType<typeof asSession>; aims?: (joins: boolean) => boolean
  walnut: (joins: boolean, keeps: boolean) => { opens: 'open' | 'latest' | 'shut'; view?: Partial<ReturnType<typeof seen>>; words?: RegExp }
}
const CASES: Record<string, Case> = {
  // Bare progress words (under bareHold's cut): never open the card, never replace the answer he read.
  // Words the TL;DR check takes as a latest line (thread-tldr-check.ts: a status-shaped "I am ..." naming nothing of the card is refused).
  working: { reply: (p, f) => `${own(f)}\nSowing a test row of seed to see what comes up.\n<walnut-card thread="${p}" state="working"/>`, walnut: () => ({ opens: 'latest', words: /test row/ }) },
  waiting: { reply: (p, f) => `${own(f)}\nStill on it.\n<walnut-card thread="${p}" state="waiting"/>`, walnut: () => ({ opens: 'latest', words: /Still on it/ }) },
  // Progress with something for him to read: opens it, out of his sight while the work goes on.
  working_news: { reply: (p, f) => `${own(f)}\n${NEWS}\n<walnut-card thread="${p}" state="working"/>`, walnut: () => ({ opens: 'open', view: { state: 'working', group: 'working' }, words: /bucket of lime/ }) },
  answered: { reply: (p, f) => `${own(f)}\nThe soil test came back: the bed needs lime before sowing.\n<walnut-card thread="${p}" state="answered"/>`, walnut: () => ({ opens: 'open', view: { state: 'answered', group: 'read', news: true }, words: /lime/ }) },
  done: { reply: (p, f) => `${own(f)}\n<walnut-card thread="${p}" state="done"/>`, walnut: () => ({ opens: 'shut' }) },
  needs: {
    reply: (p, f) => `${own(f)}\n${withAfterPick('The shop has two seed mixes left.')}\n<walnut-card thread="${p}" state="needs" ask="Which seed mix for the bed?" options="Early mix;Late mix" kind="user_own" why="his own garden and his own choice of crop"/>`,
    walnut: () => ({ opens: 'open', view: { state: 'needs', group: 'needs' } }),
  },
  [SAID_STATE]: { reply: (p, f) => `${own(f)}\nThe first shoots are up in the test row.\n<walnut-card thread="${p}" state="update"/>`, walnut: () => ({ opens: 'open', view: { closed: false }, words: /first shoots/ }) },
  // A merge line with no words of his merges nothing (merges are calls: reply-card-merged.ts mergesAsked): it is told,
  // his follow-up stays its own card (the line names it, thread-chat-first.ts placeTurn), and the closed thread stays as it was.
  merge: { reply: (p, f) => `A bucket of sand per metre keeps the roots straight.\n<walnut-card thread="${f}" merge="${p}"/>`, walnut: () => ({ opens: 'shut' }) },
  // A branch under it, which leaves it closed (its own card with its Parent: link), or with threads_branch_keeps_parent on
  // opens it again with the sub-card under it. Joins on or off alike: his follow-up is a thread the session opened
  // (thread_create from chat), no thread Walnut holds for his chat, so threads_followup_joins never joins it (sessionBranchJoins).
  under: { follow: true, reply: (p, f) => `A bucket of sand per metre keeps the roots straight.\n<walnut-card thread="${f}" state="answered" under="${p}"/>`, walnut: (_joins, keeps) => subCard(keeps) },
  // With the joins switch off a line is under= or apart=, never both (card-tag.ts): apart then names no thread, so it aims at none.
  apart: {
    follow: true, aims: (joins) => joins,
    reply: (p, f, joins) => `I will order a mesh frame for it.\n<walnut-card thread="${f}" state="answered" ${joins ? `under="${p}" ` : 'title="Mesh frame" '}apart="ordering a mesh frame from the hardware shop"/>`,
    walnut: (_joins, keeps) => subCard(keeps),
  },
  // Not a kind of its own: his decision asked on his follow-up, hung under the closed thread (the decision a refused under= lost, 2026-12-11).
  needs_under: { follow: true, reply: (p, f) => `${withAfterPick('Both mixes grow well there.')}\n<walnut-card thread="${f}" state="needs" under="${p}" ask="Which seed mix for the bed?" options="Early mix;Late mix" kind="user_own" why="his own garden and his own choice of crop"/>`, walnut: (_joins, keeps) => subCard(keeps) },
  continues: { reply: (p, f) => `${own(f)}\nMore on that: water the rows weekly.\n<walnut-card thread="${p}" state="answered" continues="#1"/>`, walnut: () => ({ opens: 'open', view: { state: 'answered', group: 'read', news: true }, words: /weekly/ }) },
  replaces: { reply: (p, f) => `${own(f)}\nA correction: the rows go two spades apart, not one.\n<walnut-card thread="${p}" state="answered" replaces="#1"/>`, walnut: () => ({ opens: 'open', view: { state: 'answered', group: 'read', news: true }, words: /two spades/ }) },
  // The opening line alone: it pairs with no line, so it writes nothing anywhere and is told.
  open: { reply: (p, f) => `${own(f)}\n<walnut-card open="${p}"/>\nThe seed shop answered: the stock is back next week.`, walnut: () => ({ opens: 'shut' }) },
  open_answered: { reply: (p, f) => `${own(f)}\n<walnut-card open="${p}"/>\nThe seed shop answered: the stock is back next week.\n<walnut-card thread="${p}" state="answered"/>`, walnut: () => ({ opens: 'open', view: { state: 'answered', group: 'read', news: true }, words: /stock is back/ }) },
  // The op meets the card line's rule (thread-closed-by.ts settledUpdate): short progress words are the latest line only,
  // a state alone changes nothing he sees, and news opens it, as the same words in a line would.
  thread_update: { door: (p) => asSession('thread_update', { id: p, state: 'working', reply: 'Sowing a test row to see what comes up.' }), walnut: () => ({ opens: 'latest', words: /test row/ }) },
  thread_update_state: { door: (p) => asSession('thread_update', { id: p, state: 'working' }), walnut: () => ({ opens: 'shut' }) },
  thread_update_news: { door: (p) => asSession('thread_update', { id: p, state: 'working', reply: NEWS }), walnut: () => ({ opens: 'open', view: { state: 'working' }, words: /bucket of lime/ }) },
  thread_create: { door: (p) => asSession('thread_create', { title: 'Seed shop order', text: 'The seed shop wrote that the order is ready.', from: 'mail', state: 'answered', reply: 'The order is ready to collect at the shop.', branch_of: p }), walnut: (_joins, keeps) => subCard(keeps) },
}
/** The attributes that only ride on a kind above (a title, words, a decision's parts): no case of their own. */
const RIDES_ON_A_KIND = ['thread', 'state', 'title', 'summary', 'seen', 'ask', 'options', 'kind', 'why', 'since', 'decision', 'words', 'latest', 'same', 'follows', 'asks']

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  vi.spyOn(log.task, 'info')
  await startFlow({ sid: SID, title: 'Kitchen garden helper', project: 'Allotment' })
}, 60_000)
afterAll(async () => {
  _resetOrgEnabledForTesting()
  await stopFlow()
})

let questions = 0
/**
 * One turn: he asks, the session opens a thread for his chat (thread_create from chat takes the thread Walnut
 * holds it on: a line never names his held chat, whose id no session is told), the CLI answers with `reply`
 * (after `door`, the op the session calls), the turn ends and its lines are written.
 */
async function turn(p: string, reply: (f: string) => string, door?: () => ReturnType<typeof asSession>) {
  const words = `And what about bed ${p}?`
  await say(words)
  const taken = await cliTakesAndAnswers()
  const held = await filedUnderNow(taken[0]!)
  const f = await opensHisChat(`Bed question ${++questions}`)
  expect(f, 'the open takes the thread his chat was held on').toBe(held)
  const his = (await thread(f)).messages[0]!.id
  const done = rows('reply card lines applied').length
  const told = rows('reply card lines: refused').length
  const op = door ? await door() : undefined
  const text = reply(f)
  const stop = await stopHook(text)
  await turnEnds(taken, text)
  // The turn's lines are written (a row of what was applied, or of what was refused when none could be read).
  await vi.waitFor(() => expect(rows('reply card lines applied').length + rows('reply card lines: refused').length).toBeGreaterThan(done + told), { timeout: 20_000, interval: 100 })
  await vi.waitFor(async () => expect((await thread(f)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
  return { f, his, told, op, stop }
}

describe('a line aimed at a closed thread', () => {
  it('every kind card-tag.ts knows has a case', () => {
    for (const s of [...CARD_STATES, SAID_STATE]) expect(CASES, `state ${s}`).toHaveProperty(s)
    const kinds = CARD_ATTRIBUTES.filter((a) => !RIDES_ON_A_KIND.includes(a))
    for (const a of kinds) expect(CASES, `attribute ${a}`).toHaveProperty(a)
    expect([...kinds, ...RIDES_ON_A_KIND].sort()).toEqual([...CARD_ATTRIBUTES].sort())
    expect(CASES).toHaveProperty('open')
  })

  // Before the matrix: the store keeps only so many closed threads (threads-model.ts prune), the oldest close first to go.
  // Every line that writes a thread's card: a state line, a needs line, a done line with his words (review r3, minor 1).
  const ONCE: Record<string, (p: string, f: string) => string> = {
    answered: (p, f) => `${own(f)}\nThe soil test came back: the bed needs lime before sowing.\n<walnut-card thread="${p}" state="answered"/>`,
    needs: (p, f) => `${own(f)}\n${withAfterPick('The shop has two seed mixes left.')}\n<walnut-card thread="${p}" state="needs" ask="Which seed mix for the bed?" options="Early mix;Late mix" kind="user_own" why="his own garden and his own choice of crop"/>`,
    done_words: (p, f) => `${own(f)}\nThe bed is sown, as he asked.\n<walnut-card thread="${p}" state="done" words="And what about bed ${p}?" summary="The bed is sown; closed as he asked."/>`,
  }
  for (const [kind, line] of Object.entries(ONCE)) it(`a thread he closed, ${kind}: the same line on a second turn is not told again`, async () => {
    await switches(false)
    const { id: p } = await closedThread('him', `Bed of herbs ${kind}`)
    const before = await thread(p)
    const first = await turn(p, (f) => line(p, f))
    expect(toldOf(first.told, p).length, 'told on the first turn').toBe(1)
    const second = await turn(p, (f) => line(p, f))
    expect(toldOf(second.told, p), 'not told again').toEqual([])
    expect(toldOf(second.told, p, undefined, 'before').length, 'its refusal still logged').toBe(1)
    expect(seen(await thread(p))).toEqual(SHUT)
    expect((await thread(p)).reply ?? null, 'the answer he read stands').toEqual(before.reply ?? null)
  }, 120_000)

  it('an under= naming a thread he closed: the same line on a second turn is not told again', async () => {
    await switches(false)
    const { id: p } = await closedThread('him', 'Bed of chives')
    const first = await turn(p, (f) => `A bucket of sand per metre keeps the roots straight.\n<walnut-card thread="${f}" state="answered" under="${p}"/>`)
    const told = (since: number, how = 'now') => toldOf(since, p, first.f, how).filter((r) => r.kind === 'under')
    expect(told(first.told).length, 'told on the first turn').toBe(1)
    expect(first.stop.reason ?? '', 'it holds no turn').not.toContain(`${first.f} was not put under`)
    const second = await turn(p, (f) => `${own(f)}\nA bucket of sand per metre keeps the roots straight.\n<walnut-card thread="${first.f}" state="answered" under="${p}"/>`)
    expect(told(second.told), 'not told again').toEqual([])
    expect(told(second.told, 'before').length, 'its refusal still logged').toBe(1)
    expect(seen(await thread(p))).toEqual(SHUT)
    expect((await thread(first.f)).branchOf).toBeUndefined()
  }, 120_000)

  it('closed for him by a split he made: the session\'s thread_update with news opens it again', async () => {
    await switches(false)
    const { id: p } = await closedThread('him', 'Bed of radish')
    // His split closes its source for him (threads-model.ts ackReaction): reacted, not his own close of it.
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === p ? { ...t, closed: { ...t.closed!, reacted: true } } : t)) }, out: null }))
    expect(closedBy(await thread(p))).toBe('session')
    const { op } = await turn(p, own, () => asSession('thread_update', { id: p, reply: NEWS }))
    expect(op!.ok, op!.message).toBe(true)
    const P = await thread(p)
    expect(seen(P)).toMatchObject({ closed: false, news: true })
    expect(P.reply ?? '').toMatch(/bucket of lime/)
  }, 120_000)

  // Review r3, minor 2: a session Walnut cannot place writes as 'agent' (thread-caller.ts), through the same door the op uses.
  it('closed by Walnut: a thread_update by a session it cannot place meets the same rule', async () => {
    await switches(false)
    const { id: a } = await closedThread('walnut', 'Bed of leeks')
    const door = { author: true }
    await patchThread(flow.taskId, a, { state: 'answered', reply: NEWS }, 'agent', undefined, door)
    const A = await thread(a)
    expect(seen(A)).toMatchObject({ closed: false, news: true })
    expect(A.reply ?? '').toMatch(/bucket of lime/)
    const { id: b } = await closedThread('walnut', 'Bed of onions')
    const before = await thread(b)
    await patchThread(flow.taskId, b, { state: 'working', reply: 'Still on it.' }, 'agent', undefined, door)
    const B = await thread(b)
    expect(seen(B)).toEqual(SHUT)
    expect(B.reply).toBe(before.reply)
    expect(B.latest).toBe('Still on it.')
  }, 120_000)

  it('closed by Walnut longer ago than the window: a thread_update with news is refused as its line is', async () => {
    await switches(false)
    const { id: p } = await closedThread('walnut', 'Bed of kale', Math.ceil(REOPEN_WINDOW_MS / 60_000) + 60)
    const before = await thread(p)
    const { op } = await turn(p, own, () => asSession('thread_update', { id: p, reply: NEWS }))
    expect(op!.ok).toBe(false)
    expect(op!.message ?? '').toMatch(/closed/)
    const P = await thread(p)
    expect(seen(P)).toMatchObject({ closed: true, news: false })
    expect(P.reply ?? '').toBe(before.reply ?? '')
  }, 120_000)

  it('closed by Walnut longer ago than the window, its matter not finished: an explicit reopen opens it, with its words', async () => {
    await switches(false)
    const { id: p } = await closedThread('walnut', 'Bed of leeks', Math.ceil(REOPEN_WINDOW_MS / 60_000) + 60)
    const LEFT = 'The leeks are not planted out yet: 40 seedlings wait in the cold frame.'
    const title = (await thread(p)).title
    const { op } = await turn(p, own, () => asSession('thread_update', { id: p, reopen: true, state: 'pending', reply: LEFT }))
    expect(op!.ok, op!.message).toBe(true)
    const P = await thread(p)
    expect(P.closed).toBeUndefined()
    expect(P).toMatchObject({ title, state: 'pending', reply: LEFT })
  }, 120_000)

  it('closed by Walnut longer ago than the window: a state line is told and writes nothing', async () => {
    const old = Math.ceil(REOPEN_WINDOW_MS / 60_000) + 60
    await switches(false)
    const a = (await closedThread('walnut', 'Bed of beans', old)).id
    const one = await turn(a, (f) => `${own(f)}\nThe soil test came back: the bed needs lime before sowing.\n<walnut-card thread="${a}" state="answered"/>`)
    expect((await thread(a)).closed, 'stays closed').toBeDefined()
    expect((await thread(a)).reply).toBeUndefined()
    expect(toldOf(one.told, a).length).toBeGreaterThan(0)
  }, 120_000)

  // Every kind with threads_branch_keeps_parent off (as on main), then the kinds that hang a sub-card with it on, closed by Walnut.
  const RUNS = [false, true].flatMap((keeps) => [true, false].flatMap((joins) => CLOSERS.filter((w) => !keeps || w === 'walnut').flatMap((who) =>
    Object.entries(CASES).filter(([kind]) => !keeps || SUB_CARD_KINDS.includes(kind)).map(([kind, c]) => ({ keeps, joins, who, kind, c })))))
  for (const { keeps, joins, who, kind, c } of RUNS) {
    it(`joins ${joins ? 'on' : 'off'}${keeps ? ', a branch keeps its parent' : ''}, closed by ${who}, ${kind}: reopened or told, never lost`, async () => {
      await switches(joins, keeps)
      const { id: p, into } = await closedThread(who, `Bed ${seq + 1}`)
      const before = await thread(p)
      const qBefore = into ? await thread(into) : undefined
      const { f, his, told, op, stop } = await turn(p, (f) => (c.reply ? c.reply(p, f, joins) : own(f)), c.door ? () => c.door!(p) : undefined)
      const P = await thread(p)
      const F = await thread(f)
      // His follow-up is never lost: on an open card, its own or the one it joined.
      const home = F.mergedInto ? await thread(F.mergedInto.id) : F
      expect(home.closed, "his follow-up's card").toBeUndefined()
      expect(home.messages.map((m) => m.id)).toContain(his)
      // Told at most once after the turn, for each line.
      for (const id of [p, f]) {
        const now = toldOf(told, id)
        expect(new Set(now.map((r) => `${r.thread}:${r.kind}`)).size, `${id} told once`).toBe(now.length)
      }
      // A decision always carries its question and options, wherever it hangs.
      const decision = kind === 'needs_under' ? F : kind === 'needs' && who === 'walnut' ? P : null
      if (decision) {
        expect(decision.state).toBe('needs')
        expect(decision.ask).toBe('Which seed mix for the bed?')
        expect(decision.options?.map((o) => o.label)).toEqual(['Early mix', 'Late mix'])
      }
      const words = `${P.reply ?? ''} ${P.latest ?? ''}`
      if (c.aims && !c.aims(joins)) {
        // A line that names no closed thread: it stays as it was, and his follow-up is its own card.
        expect(seen(P)).toEqual(SHUT)
        expect(F.mergedInto ?? F.branchOf).toBeUndefined()
        return
      }
      if (who === 'walnut') {
        const want = c.walnut(joins, keeps)
        if (op) expect(op.ok, op.message).toBe(true)
        if (want.opens === 'open') {
          expect(P.closed, 'opened again').toBeUndefined()
          expect(P.doneAt).toBeUndefined()
          expect(seen(P)).toMatchObject({ closed: false, ...want.view })
        } else {
          // Kept closed, the answer he read still its description.
          expect(seen(P)).toEqual(SHUT)
          expect(P.reply ?? '').toBe(before.reply ?? '')
          expect(P.messages.map((m) => m.answer?.text)).toEqual(before.messages.map((m) => m.answer?.text))
        }
        if (want.opens === 'latest') expect(P.latest ?? '', 'its words are the latest line').toMatch(want.words!)
        else if (want.words) expect(words, 'its words on the card').toMatch(want.words)
        if (c.follow) {
          // Never a top-level card of its own: joined into it, or hung under it.
          if (F.mergedInto) expect(F.mergedInto.id).toBe(p)
          else expect(F.branchOf?.id).toBe(p)
          if (kind === 'needs_under' || kind === 'apart') expect(F.branchOf?.id).toBe(p)
          // Opened for the sub-card under it (review r27 m4): that sub-card hangs under it.
          if (keeps && want.opens === 'open' && !F.mergedInto) expect(F.branchOf?.id).toBe(p)
        }
        if (kind === 'open') expect(toldOf(told, p).length + toldOf(told, f).length, 'the lone opening is told').toBeGreaterThan(0)
        if (kind === 'thread_create') {
          const made = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Seed shop order' && t.branchOf?.id === p && !t.closed)
          expect(made).toBeDefined()
        }
        return
      }
      // Closed by him, by a session, or gone: it stays closed, and as it was (but a session's own thread_update, below).
      expect(P.closed, 'stays closed').toBeDefined()
      expect(closedBy(P)).toBe(who)
      const ownDoor = who === 'session' && kind.startsWith('thread_update')
      if (who !== 'gone' && !ownDoor) expect(seen(P)).toEqual(SHUT)
      if (kind === 'done') return
      if (op && who === 'gone' && kind === 'thread_update') {
        // Refused with the thread it went into named, this one as it was: never words on no card.
        expect(op.ok).toBe(false)
        expect(op.message ?? '').toContain(into!)
        expect(P.reply ?? '').toBe(before.reply ?? '')
        return
      }
      if (op) {
        if (ownDoor) {
          // As before: a node's own closed thread takes its words, the outcome naming the close.
          expect(op.ok, op.message).toBe(true)
          expect(op.result?.outcome ?? '').toMatch(/: closed \(/)
          const wrote = c.walnut(joins, keeps).words
          if (wrote) expect(P.reply ?? '').toMatch(wrote)
          else expect(P.reply ?? '').toBe(before.reply ?? '')
        } else {
          expect(op.ok).toBe(false)
          expect(op.message ?? '').toMatch(/closed|merged|moved/i)
          expect(P.reply ?? '').toBe(before.reply ?? '')
        }
        return
      }
      expect(P.reply ?? '').toBe(before.reply ?? '')
      expect(P.latest).toBe(before.latest)
      if (who === 'gone') {
        // Written on the thread it went into, or told: never stored nowhere.
        const Q = await thread(into!)
        const wrote = Q.updatedAt !== qBefore!.updatedAt
        expect(wrote || toldOf(told, p, f).length > 0 || toldOf(told, into!, f).length > 0 || (stop.reason ?? '').includes(p)).toBe(true)
        return
      }
      // Told: a refusal after the turn names it (on its line, or on his follow-up's line that named it).
      expect(toldOf(told, p, f).length, `told (stop: ${stop.reason ?? 'none'})`).toBeGreaterThan(0)
      if (c.follow) expect(F.mergedInto, 'his follow-up stays its own card').toBeUndefined()
    }, 120_000)
  }

})
