/**
 * The class "a card's entry time moves while its group on that list stays" (experiment
 * threads_feed_stable; src/core/org/thread-entered.ts, thread-entry-read.ts): no change event marks
 * it, so the feed probe's kinds do not cover it. For every way the read's group function can put a
 * thread in a group (its branches read from the source of thread-groups.ts threadGroupWhy: every
 * `waits('…')`, `works('…')`, `reads('…')` and `only(…)`), on both paths a list reads:
 *  - the node's own threads (its stored file, by their own stamp), and
 *  - the threads of a task below drawn on the node's list (stored in that task's file, held by their
 *    record for this list); a branch no thread of a task below can reach is named with why,
 * a fixture that lands there is read through the list route's own read (readEntries), and the entry
 * it is served stays the same over: a status update of its task, the clock moving on, a write to
 * another thread of its file, writes to the thread itself that leave its group (a retitle, a rewritten
 * summary, his read mark), a server restart (fresh modules) and a read on a second instance (fresh
 * modules again, the same store). Each fixture runs twice: stamped in its group (on its own node),
 * and stamped in another group (a move with no write). A new branch fails until it has a fixture (or,
 * below, a reason), and a branch whose time comes from a value that moves fails the reads. With the
 * reviews' cases: a pending thread whose task works, drawn in Working, through its task's status
 * updates; a task below's answered thread stamped `read` on its node and drawn in Waiting here, in the
 * middle of Waiting, through a write to it; and a record dropped once the list no longer draws it.
 * Lines: their time is stored with the status (task-lines.ts withLineSince), the same after a restart.
 * Invented garden data on a temp home.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments, quotedStrings } from '../../helpers/source-literals'

const H = vi.hoisted(() => ({ constants: null as Record<string, unknown> | null, tasks: [] as unknown[] }))
// One home for every fresh module instance below (a restart reads the same store).
vi.mock('../../../src/constants.js', async () => (H.constants ??= (await import('../../helpers/mock-constants.js')).createMockConstants('walnut-entry-stable')))
vi.mock('../../../src/core/task-manager.js', () => ({ taskStoreSnapshot: async () => H.tasks }))

const NODE = 'task-orchard'
const BELOW = 'task-below'
const T0 = Math.floor(Date.now() / 60_000) * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0
const OLD = at(-3 * 24 * 60)

type Mods = {
  read: typeof import('../../../src/core/org/thread-entry-read.js')
  store: typeof import('../../../src/core/org/threads-store.js')
  groups: typeof import('../../../src/core/org/thread-groups.js')
  view: typeof import('../../../src/core/org/thread-view.js')
  db: typeof import('../../../src/core/org/threads-db.js')
}

/** Whether the group goes by the thread's status (threads_conversation_status), as it does live: set before an instance is made. */
let byStatus = false

/** A fresh instance of the read path (a restart, or a second server reading the same store), its switches as the config says. */
async function instance(): Promise<Mods> {
  const read = await import('../../../src/core/org/thread-entry-read.js')
  ;(await import('../../../src/core/org/thread-at-work-switch.js')).setAtWorkSwitch(true)
  ;(await import('../../../src/core/org/thread-feed-switch.js')).setFeedStableSwitch(true)
  // reply-is-card-switch.ts registers its reader when it loads, so it loads first.
  await import('../../../src/core/org/reply-is-card-switch.js')
  ;(await import('../../../src/core/org/reads-nothing.js')).setReadsNothingRead(() => true)
  // His choice's boxes with the card's boxes on (choice-reads-switch.ts registers its reader first).
  await import('../../../src/core/org/choice-reads-switch.js')
  ;(await import('../../../src/core/org/reads-nothing.js')).setChoiceReadsRead(() => true)
  ;(await import('../../../src/core/org/conversation-status-switch.js')).setConversationStatus(byStatus)
  // The finished kind follows the close switch on the server (thread-settle.ts).
  ;(await import('../../../src/core/org/thread-settle.js')).setSettle(true)
  return {
    read,
    store: await import('../../../src/core/org/threads-store.js'),
    groups: await import('../../../src/core/org/thread-groups.js'),
    view: await import('../../../src/core/org/thread-view.js'),
    db: await import('../../../src/core/org/threads-db.js'),
  }
}

/** The tasks of the fixture: those named working read as Working; `statusAt` is every status's write time. */
function tasksOf(working: readonly string[], statusAt: string): unknown[] {
  return [NODE, 'task-hedge', 'task-shed', BELOW].map((id) => ({
    id, title: id, phase: 'IN_PROGRESS', status: 'in_progress',
    user_status: { state: working.includes(id) ? 'working' : 'waiting', at: statusAt, checkedAt: statusAt },
  }))
}

let n = 0
const exchange = (min: number, answered: boolean) => ({ id: `tm-${(++n).toString(16).padStart(6, '0')}`, at: at(min - 1), text: `Net row ${n}?`, via: 'chat', ...(answered ? { answer: { text: 'Netted.', at: at(min) } } : {}) })
const base = (state: string, extra: Record<string, unknown> = {}) => ({
  id: `th-${(++n).toString(16).padStart(12, '0')}`, title: `Row ${n}`, titled: true, createdAt: OLD, updatedAt: OLD, state,
  reply: `Row ${n}: where it stands.`, replyAt: OLD, messages: [exchange(-3 * 24 * 60, true)], ...extra,
})
const acked = (to?: 'working' | 'waiting' | 'closed') => ({ ackedAt: at(-60), ...(to ? { ackPlaced: { to, at: at(-30), by: 'node', why: 'It waits on the frost.' } } : {}) })
const owner = { owner: { task_id: BELOW, title: 'Below' } }
// A reply part for him under words he typed, not yet read (thread-answer-facts.ts unreadReplyOf).
const unreadPart = (via = 'chat') => ({ ...exchange(-5, false), via, answer: { text: 'The north row needs a finer net; ordered one for Thursday.', at: at(-5), part: true } })
// His reply on its way to the task (thread-view.ts replyOnItsWay): a thread below listed above it.
// His choice on its decision (threads_choice_reads_box) left the node's opening post unread (thread-view.ts choiceLeftUnread).
// `typedIn`: a choice made on a card of a task below in that node's list stores it (thread-reply.ts replyOnThread, `delivery.via`).
const choseLeft = (typedIn?: string) => ({
  opener: { text: 'The net rows are staked.', at: at(-20), from: 'node' },
  messages: [{ ...exchange(-3 * 24 * 60, true), readAt: at(-2 * 24 * 60) }, { id: `tm-${(++n).toString(16).padStart(6, '0')}`, at: at(-10), text: 'Net the far row first', via: 'follow-up', chose: true, notLive: true, readsNothing: true, ...(typedIn ? { delivery: { state: 'delivered', at: at(-10), via: typedIn, seen: at(-10) } } : {}) }],
})
const onItsWay = () => ({ id: `tm-${(++n).toString(16).padStart(6, '0')}`, at: at(-4), text: 'Use the finer net.', via: 'follow-up', delivery: { state: 'pending', at: at(-4) } })

// His question with only holding words under it, on a thread the node calls answered.
const held = () => ({ ...exchange(-10, false), answer: { text: 'Checking the net sizes.', at: at(-9), interim: true } })

type Fixture = () => { t: Record<string, unknown>; working: string[] }

/** The node's own threads: one fixture per branch. */
const FIXTURES: Record<string, Fixture> = {
  'only:archived': () => ({ t: base('answered', { closed: { how: 'acked', at: at(-2 * 24 * 60), by: 'human' } }), working: [] }),
  'only:done': () => ({ t: base('answered', { closed: { how: 'acked', at: at(-60), by: 'human' } }), working: [] }),
  'waits:snoozed': () => ({ t: base('answered', { snoozed: { until: at(24 * 60), at: at(-10) } }), working: [] }),
  'waits:asked_in_task': () => ({ t: base('needs', { ask: 'Net it?', askedIn: { task: 'task-shed', title: 'Shed', ask: 'Net it?', via: 'owner' } }), working: [] }),
  'waits:below_not_listed': () => ({ t: base('pending', { ...owner }), working: [] }),
  'works:task_working': () => ({ t: base('pending', { tasks: ['task-hedge'] }), working: ['task-hedge'] }),
  'waits:no_one_working': () => ({ t: base('working', { tasks: ['task-hedge'] }), working: [] }),
  'waits:below_needs': () => ({ t: base('needs', { ...owner, ask: 'Net it?', heldAsk: { id: 'ask-1' } }), working: [] }),
  // A row whose reasons (thread-view.ts aboveReasonsOf, a completed task's) leave out `his`, listed for another one: never Needs you.
  'waits:done_task_needs': () => ({ t: base('needs', { ...owner, above: ['on_its_way'], ask: 'Net it?', messages: [exchange(-3 * 24 * 60, true), onItsWay()] }), working: [] }),
  'waits:placed_waiting': () => ({ t: base('pending', acked('waiting')), working: [] }),
  'works:placed_working': () => ({ t: base('pending', acked('working')), working: [] }),
  'only:needs': () => ({ t: base('needs', { ask: 'Net the row now or in May?', messages: [exchange(-10, false)] }), working: [] }),
  'waits:result_read': () => ({ t: base('answered', { messages: [{ ...exchange(-10, false), answer: { text: 'Checking the net sizes.', at: at(-9), interim: true } }], opener: { text: 'Row checked', at: OLD, from: 'node', by: 'agent' }, reactedAt: at(-1) }), working: [] }),
  'only:finished': () => ({ t: base('answered', { doneAt: at(-30), replyAt: at(-31), messages: [exchange(-31, true)] }), working: [] }),
  'reads:result_in': () => ({ t: base('answered', { replyAt: at(-20), messages: [exchange(-20, true)] }), working: [] }),
  'only:known': () => ({ t: base('pending', acked()), working: [] }),
  'waits:placed_closed': () => ({ t: base('pending', acked('closed')), working: [] }),
  'waits:pending': () => ({ t: base('pending'), working: [] }),
  'works:node_working': () => ({ t: base('working', { tasks: ['task-hedge'] }), working: [NODE] }),
  'works:own_word': () => ({ t: base('working'), working: [] }),
  'works:still_owed': () => ({ t: base('answered', { messages: [held()] }), working: [] }),
  'reads:unread_reply': () => ({ t: base('working', { messages: [unreadPart()] }), working: [] }),
  'reads:chose_unread': () => ({ t: base('working', choseLeft()), working: [] }),
}

/**
 * The threads of a task below, as the node's list draws them (`owner` set, stored in the task's own
 * file without it): one fixture per branch that such a thread can reach.
 */
const BELOW_FIXTURES: Record<string, Fixture> = {
  'only:archived': () => ({ t: base('answered', { closed: { how: 'acked', at: at(-2 * 24 * 60), by: 'human' } }), working: [] }),
  'only:done': () => ({ t: base('answered', { closed: { how: 'acked', at: at(-60), by: 'human' } }), working: [] }),
  'waits:snoozed': () => ({ t: base('answered', { snoozed: { until: at(24 * 60), at: at(-10) } }), working: [] }),
  'waits:asked_in_task': () => ({ t: base('needs', { ask: 'Net it?', askedIn: { task: 'task-shed', title: 'Shed', ask: 'Net it?', via: 'owner' } }), working: [] }),
  'waits:below_not_listed': () => ({ t: base('pending'), working: [] }),
  'works:task_working': () => ({ t: base('working', { tasks: ['task-hedge'] }), working: ['task-hedge'] }),
  'waits:no_one_working': () => ({ t: base('working', { tasks: ['task-hedge'] }), working: [] }),
  'waits:below_needs': () => ({ t: base('needs', { ask: 'Net it?', heldAsk: { id: 'ask-1' } }), working: [] }),
  'waits:placed_waiting': () => ({ t: base('pending', acked('waiting')), working: [] }),
  'works:placed_working': () => ({ t: base('pending', acked('working')), working: [] }),
  'only:needs': () => ({ t: base('needs', { ask: 'Net the row now or in May?', messages: [exchange(-10, false)] }), working: [] }),
  'only:finished': () => ({ t: base('answered', { carries: 'th-subject', doneAt: at(-30), replyAt: at(-31), messages: [exchange(-31, true)] }), working: [] }),
  'reads:result_in': () => ({ t: base('answered', { carries: 'th-subject', replyAt: at(-20), messages: [exchange(-20, true)] }), working: [] }),
  // Answered before he read it: one nobody answered keeps the thread at work (works:still_owed).
  'only:known': () => ({ t: base('pending', { ...acked(), messages: [exchange(-3 * 24 * 60, true), { ...onItsWay(), at: at(-90), delivery: { state: 'pending', at: at(-90) }, answer: { text: 'The finer one is on.', at: at(-80) } }] }), working: [] }),
  'waits:placed_closed': () => ({ t: base('pending', { ...acked('closed'), messages: [exchange(-3 * 24 * 60, true), { ...onItsWay(), at: at(-90), delivery: { state: 'pending', at: at(-90) } }] }), working: [] }),
  'waits:pending': () => ({ t: base('pending', { messages: [exchange(-3 * 24 * 60, true), onItsWay()] }), working: [] }),
  // His Follow up typed on its card in this node's list: what a reply there stores (thread-reply.ts replyOnThread, `delivery.via`).
  'reads:unread_reply': () => ({ t: base('working', { messages: [{ ...unreadPart('follow-up'), delivery: { state: 'delivered', at: at(-6), via: NODE, seen: at(-6) } }] }), working: [] }),
  'reads:chose_unread': () => ({ t: base('working', choseLeft(NODE)), working: [] }),
  'works:still_owed': () => ({ t: base('answered', { messages: [held()] }), working: [] }),
}
/** Branches no thread of a task below reaches, with why (read from threadGroupWhy's order of tests). */
const NOT_BELOW: Record<string, string> = {
  'waits:done_task_needs': 'reached only through `above`, which poppedIndex projects on a completed task\'s row (thread-popup.ts poppedRow) and no stored thread holds, so this path\'s rows built from the stored file never carry it; tests/core/org/listed-above-one-rule.test.ts covers the completed task\'s row',
  'waits:result_read': 'an answered thread not listed here: a thread of a task below that is not listed is judged by the owner branch before it (`t.owner && !listed`)',
  'works:node_working': 'the node backing its own threads works (thread-at-work.ts nodeWorks): never a thread with an owner, whose only backer is its task',
  'works:own_word': 'the node\'s own word on a thread with no task to check it against (thread-at-work.ts withTasks): a thread with an owner always has its task (with threads_working_by_task off its word is the group, from data that moves only with a change of its state)',
}

/** Branches only a group read by the thread's status takes (thread-groups.ts statusGroupWhy). */
const ONLY_BY_STATUS = new Set(['works:still_owed'])

/** The branches of the group function, from its source. */
function branches(): string[] {
  const src = blankComments(fs.readFileSync(path.join(process.cwd(), 'src/core/org/thread-groups.ts'), 'utf8'))
  const from = src.indexOf('export function threadGroupWhy')
  const body = src.slice(from, src.indexOf('export const threadGroupOf', from))
  const out = new Set<string>()
  for (const m of body.matchAll(/\b(waits|works|reads)\('([a-z_]+)'\)/g)) out.add(`${m[1]}:${m[2]}`)
  // only(...): its argument up to the matching paren (a ternary of two groups is two branches).
  for (const m of body.matchAll(/\bonly\(/g)) {
    let depth = 1
    let i = m.index! + m[0].length
    for (; i < body.length && depth; i++) depth += body[i] === '(' ? 1 : body[i] === ')' ? -1 : 0
    for (const g of quotedStrings(body.slice(m.index!, i))) out.add(`only:${g}`)
  }
  for (const m of body.matchAll(/\bwhy: '([a-z_]+)'/g)) out.add(m[1]!)
  return [...out].filter((b) => b !== 'only:waiting' && b !== 'only:working').sort()
}

const label = (why: { group: string; why?: string }) => (why.why ? `${why.group === 'waiting' ? 'waits' : why.group === 'read' ? 'reads' : 'works'}:${why.why}` : `only:${why.group}`)

function writeFile(node: string, threads: unknown[]): void {
  const dir = path.join(String(H.constants!.WALNUT_HOME), 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads }))
}

let mods: Mods
/** Fresh modules, with the group read by the thread's status or by its stored state. */
async function restart(status: boolean): Promise<void> {
  byStatus = status
  vi.resetModules()
  mods = await instance()
}
beforeEach(async () => {
  mods?.db.closeThreadsDb()
  fs.rmSync(path.join(String((H.constants ??= (await import('../../helpers/mock-constants.js')).createMockConstants('walnut-entry-stable')).WALNUT_HOME), 'org'), { recursive: true, force: true })
  // The switches the read takes, as his config says them (the routes read it fresh).
  fs.writeFileSync(String(H.constants!.CONFIG_FILE), 'experimental:\n  threads_working_by_task: true\n  threads_feed_stable: true\n  threads_reply_is_card: true\n  threads_close_settled: true\n')
  await restart(false)
})
afterAll(() => { mods?.db.closeThreadsDb() })

/** A path a list reads: where its thread is stored, how the read is asked, and the entry it serves the thread. */
interface ListPath {
  file: string
  /** The thread as the list draws it, from what is stored. */
  row: (stored: Record<string, unknown>) => Record<string, unknown>
  served: (m: Mods, id: string, now: number) => Promise<{ group: string; at: string } | undefined>
}
const listed = (m: Mods, row: Record<string, unknown>, now: number) => m.view.listedForHim([row as never], now).length > 0
const groupOn = (m: Mods, row: Record<string, unknown>, working: string[], now: number) => m.groups.threadGroupWhy(row as never, listed(m, row, now), now, new Set(working), NODE).group
const storedOf = async (m: Mods, file: string, id: string) => (await m.store.readThreads(file)).threads.find((x) => x.id === id) as unknown as Record<string, unknown>
const OWN_PATH: ListPath = {
  file: NODE,
  row: (t) => t,
  served: async (m, id, now) => (await m.read.readEntries(NODE, now)).own(id),
}
const BELOW_PATH: ListPath = {
  file: BELOW,
  row: (t) => ({ ...t, ...owner }),
  served: async (m, id, now) => {
    const rows = (await m.store.readThreads(BELOW)).threads.map((t) => ({ ...t, ...owner }))
    const r = await m.read.readEntries(NODE, now, { below: { rows: rows as never, listed: (t) => m.view.listedForHim([t as never], now).length > 0, owners: [BELOW] } })
    const row = rows.find((t) => t.id === id)!
    return r.other(row as never, listed(m, row, now))
  },
}

/** Writes to the thread itself; each is judged only where it leaves the thread's group on the list. */
const SELF_WRITES: Array<[string, (t: Record<string, unknown>, now: number) => Record<string, unknown>]> = [
  ['a retitle', (t, now) => ({ ...t, title: 'Row renamed', updatedAt: new Date(now).toISOString() })],
  ['a rewritten summary (a new answer of the node)', (t, now) => ({ ...t, reply: 'Row netted twice, the frost cloth is on.', replyAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() })],
  ['his read mark', (t, now) => ({ ...t, reactedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() })],
]

/** One fixture on one path, stamped on its own node in its group or in another: the same entry over every perturbation. */
async function holds(p: ListPath, fixture: Fixture, b: string, stamped: 'in its group' | 'in another group'): Promise<void> {
  if (ONLY_BY_STATUS.has(b)) await restart(true)
  const { t, working } = fixture()
  H.tasks = tasksOf(working, at(-120))
  const g = groupOn(mods, p.row(t), working, NOW)
  const other = g === 'needs' ? 'read' : 'needs'
  const thread = { ...t, entered: { group: stamped === 'in its group' ? g : other, at: OLD } }
  const sibling = base('answered', { entered: { group: 'read', at: OLD } })
  writeFile(p.file, [thread, sibling])
  const id = String(thread.id)
  const want = await p.served(mods, id, NOW)
  expect(want?.group, b).toBe(g)
  const again = async (m: Mods, now: number, step: string) => expect(await p.served(m, id, now), `${b}: ${step}`).toEqual(want)
  // A status update of its task (and of every task): new status times, the same work.
  H.tasks = tasksOf(working, at(-1))
  await again(mods, NOW, 'a status update')
  await again(mods, NOW + 60_000, 'the clock a minute on')
  await mods.store.writeThreadsFor(p.file, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === sibling.id ? { ...x, title: 'Row renamed' } : x)) }, out: null }))
  await again(mods, NOW + 60_000, 'a write to another thread')
  mods.db.closeThreadsDb()
  vi.resetModules()
  mods = await instance()
  await again(mods, NOW + 120_000, 'a restart')
  vi.resetModules()
  const second = await instance()
  await again(second, NOW + 120_000, 'a second instance')
  second.db.closeThreadsDb()
  // Writes to the thread itself, last (one that moves its group ends the walk): judged while its group on the list stays.
  let judged = 0
  for (const [step, write] of SELF_WRITES) {
    const now = NOW + 180_000 + judged * 1000
    await mods.store.writeThreadsFor(p.file, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === id ? write(x as never, now) as never : x)) }, out: null }))
    if (groupOn(mods, p.row(await storedOf(mods, p.file, id)), working, now) !== g) break
    judged++
    await again(mods, now, step)
  }
  // The retitle never leaves its group: every fixture is judged on a write to itself.
  expect(judged, `${b}: writes to the thread itself judged`).toBeGreaterThan(0)
}

describe('every branch of the group function keeps its entry time while its group stays, on both paths', () => {
  it('finds the branches in the source; each has an own fixture, and a below fixture or a reason (a new branch fails here until it has them)', () => {
    const found = branches()
    expect(found.length).toBeGreaterThanOrEqual(18)
    expect(Object.keys(FIXTURES).sort()).toEqual(found)
    expect([...Object.keys(BELOW_FIXTURES), ...Object.keys(NOT_BELOW)].sort()).toEqual(found)
  })

  it.each([false, true])('each fixture lands in its branch, on its path (group by status: %s)', async (status) => {
    await restart(status)
    const mine = (all: Record<string, Fixture>) => Object.entries(all).filter(([b]) => ONLY_BY_STATUS.has(b) === status)
    for (const [b, make] of mine(FIXTURES)) {
      const { t, working } = make()
      expect(label(mods.groups.threadGroupWhy(t as never, listed(mods, t, NOW), NOW, new Set(working), NODE)), b).toBe(b)
    }
    for (const [b, make] of mine(BELOW_FIXTURES)) {
      const { t, working } = make()
      const row = BELOW_PATH.row(t)
      expect(label(mods.groups.threadGroupWhy(row as never, listed(mods, row, NOW), NOW, new Set(working), NODE)), `below ${b}`).toBe(b)
    }
  })

  for (const stamped of ['in its group', 'in another group'] as const) {
    it.each(Object.keys(FIXTURES))(`own %s, stamped ${stamped}: the same entry over a status update, the clock, another write, writes to itself, a restart and a second instance`, (b) => holds(OWN_PATH, FIXTURES[b]!, b, stamped))
    it.each(Object.keys(BELOW_FIXTURES))(`below %s, stamped ${stamped} on its own node: the same entry on this list over the same`, (b) => holds(BELOW_PATH, BELOW_FIXTURES[b]!, b, stamped))
  }

  it('the review\'s case: a pending thread whose task works, stamped by a write that could not see the task, stays at its place in Working through its task\'s status updates', async () => {
    const a = { ...base('pending', { tasks: ['task-hedge'] }), id: 'th-00000000000a', entered: { group: 'waiting', at: at(-5 * 24 * 60) } }
    const b2 = { ...base('pending', { tasks: ['task-shed'] }), id: 'th-00000000000b', entered: { group: 'working', at: at(-3 * 24 * 60) } }
    writeFile(NODE, [a, b2])
    const order = async () => {
      const r = await mods.read.readEntries(NODE, NOW)
      const served = [a, b2].map((t) => ({ id: t.id, entered: r.own(t.id) }))
      return mods.groups.inEntryOrder(served, ['working']).map((t) => t.id)
    }
    H.tasks = tasksOf(['task-hedge', 'task-shed'], at(-24 * 60))
    const first = await order()
    // It moved into Working with no write: it enters it last, once, and stays there.
    expect(first).toEqual([b2.id, a.id])
    for (const statusAt of [at(-60), at(-1)]) {
      H.tasks = tasksOf(['task-hedge', 'task-shed'], statusAt)
      expect(await order()).toEqual(first)
    }
  })

  it('the round 3 review\'s list: a task below\'s answered thread stamped read on its node, drawn among the finished here, stays in the middle of its group when it is written', async () => {
    H.tasks = tasksOf([], at(-120))
    // Ids against the order they entered in, so the order is the entries', never the ids'.
    const early = { ...base('answered'), id: 'th-0000000000e9', entered: { group: 'read', at: at(-4 * 24 * 60) } }
    const mid = { ...base('answered'), id: 'th-0000000000e5', entered: { group: 'read', at: at(-2 * 24 * 60) } }
    const late = { ...base('answered'), id: 'th-0000000000e1', entered: { group: 'read', at: at(-1 * 24 * 60) } }
    writeFile(BELOW, [early, mid, late])
    const order = async (now: number, ids = [early.id, mid.id, late.id]) => {
      const rows = (await mods.store.readThreads(BELOW)).threads.filter((t) => ids.includes(t.id)).map((t) => ({ ...t, ...owner }))
      // A result read there is over here too (Acknowledged while the finished group is not drawn).
      const r = await mods.read.readEntries(NODE, now, { below: { rows: rows as never, listed: () => false, owners: [BELOW] } })
      const served = rows.map((t) => ({ id: t.id, entered: r.other(t as never, false) }))
      expect(served.every((t) => t.entered.group === 'known')).toBe(true)
      return mods.groups.inEntryOrder(served, ['known']).map((t) => t.id)
    }
    // They come into it here one after another: each enters it last, stored once.
    await order(NOW, [early.id])
    await order(NOW + 60_000, [early.id, mid.id])
    const first = await order(NOW + 90_000)
    expect(first).toEqual([early.id, mid.id, late.id])
    // A new answer of the node on the middle one, then a retitle: it stays in the middle.
    await mods.store.writeThreadsFor(BELOW, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === mid.id ? { ...x, reply: 'Netted again.', replyAt: at(1), updatedAt: at(1) } : x)) }, out: null }))
    expect(await order(NOW + 120_000)).toEqual(first)
    await mods.store.writeThreadsFor(BELOW, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === mid.id ? { ...x, title: 'Row renamed', updatedAt: at(3) } : x)) }, out: null }))
    expect(await order(NOW + 240_000)).toEqual(first)
  })

  it('a record for this list is dropped once the list no longer draws the thread, and one drawn again enters last', async () => {
    H.tasks = tasksOf([], at(-120))
    const a = { ...base('answered'), id: 'th-0000000000f1', entered: { group: 'read', at: at(-2 * 24 * 60) } }
    const b2 = { ...base('answered'), id: 'th-0000000000f2', entered: { group: 'read', at: at(-1 * 24 * 60) } }
    writeFile(BELOW, [a, b2])
    const read = async (ids: string[], now: number) => {
      const rows = (await mods.store.readThreads(BELOW)).threads.filter((t) => ids.includes(t.id)).map((t) => ({ ...t, ...owner }))
      const r = await mods.read.readEntries(NODE, now, { below: { rows: rows as never, listed: () => false, owners: [BELOW] } })
      return new Map(rows.map((t) => [t.id, r.other(t as never, false)]))
    }
    await read([a.id, b2.id], NOW)
    const stored = async (id: string) => ((await mods.store.readThreads(BELOW)).threads.find((t) => t.id === id) as { enteredOn?: Record<string, unknown> }).enteredOn?.[NODE]
    expect(await stored(a.id)).toBeDefined()
    // The list no longer draws a: its record goes.
    await read([b2.id], NOW + 60_000)
    expect(await stored(a.id)).toBeUndefined()
    // Drawn again: it enters last, after b.
    const back = await read([a.id, b2.id], NOW + 120_000)
    expect(back.get(a.id)!.at > back.get(b2.id)!.at).toBe(true)
  })
})

describe('a line keeps the time stored with it', () => {
  it('the same since on every derivation and after a restart, a new one only when its state changes', async () => {
    const { withLineSince } = await import('../../../src/core/task-lines.js')
    const { lineSinceOf } = await import('../../../src/core/org/line-threads.js')
    const line = { id: 'watch:frost', kind: 'watch' as const, state: 'waiting' as const, what: 'Frost watch' }
    const stored = withLineSince([line], undefined, () => undefined, NOW)
    vi.resetModules()
    const fresh = await import('../../../src/core/task-lines.js')
    const again = fresh.withLineSince([line], stored, () => undefined, NOW + 3_600_000)
    expect(lineSinceOf(again[0]!)).toBe(lineSinceOf(stored[0]!))
    expect(fresh.withLineSince([{ ...line, state: 'working' as const }], again, () => undefined, NOW + 7_200_000)[0]!.since).toBe(new Date(NOW + 7_200_000).toISOString())
  })
})
