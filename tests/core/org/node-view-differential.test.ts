/**
 * The shared Threads view (src/core/org/node-view.ts nodeThreadsView) is always the view computed
 * fresh (node-view-compute.ts nodeView): a seeded random run of the writes that can change a view,
 * and of ones that cannot, and after every step each node's kept view deep-equals a fresh
 * computation of the same node, with and without the results below (carry).
 *
 * The writes: a task below starts or stops asking him, completes or reopens, is renamed, moves in
 * the tree (into a node's team or out of it); a task
 * nowhere near is renamed; a node's thread is opened, changes state, closes, reopens, is put aside,
 * is merged into another; a task's own thread (a result a node's card waits behind) is opened or
 * changes; his word to a task's session; threads_pop_up, threads_one_card and ask_threads flip; the
 * clock moves on (past the 7-day and 14-day windows, a snooze's end); an answer recorded for him on
 * a task, near its 7-day hold, and taken back; a task added under a node asking him, and deleted;
 * a task completed or moved by another process's write to the store (the next read reloads it).
 *
 * A view kept past a change of any input it read fails here: each check of node-view.ts holds()
 * was taken out once, and this test went red each time (the handover lists the runs).
 *
 * And the rows around a node: through the same run, every field the computation reads off a row
 * around a node (proxies record it) is one node-view-compute.ts AROUND_ROW_FIELDS names, so a kept
 * view that a new row with the same such fields keeps is the fresh one. A new read of another field
 * fails here: add it there.
 *
 * And the clock: while a view is computed, nothing reads the time but the view's clock
 * (view-clock.ts), so a kept view's answers can be asked again later. A new read of Date.now or of
 * `new Date()` in the computation fails the last test here: put it through the clock.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-view-differential'))
/** The fields read off rows around a node while recording is on (and not paused: the tree's own reads). */
const readPaths = vi.hoisted(() => ({ on: 0, paused: 0, seen: new Set<string>() }))
// The tree's reads (who is around, in what order) are checked apart (node-view.ts aroundHolds): not recorded.
vi.mock('../../../src/core/same-ask-tree.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/same-ask-tree.js')>()
  const paused = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => { readPaths.paused++; try { return f(...a) } finally { readPaths.paused-- } }
  return { ...real, treeAround: paused(real.treeAround), treeAroundTasks: paused(real.treeAroundTasks), taskByIdIn: paused(real.taskByIdIn) }
})
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { sortedThreads } from '../../../src/core/org/threads-model.js'
import { addTasksBulk, deleteTask, taskStoreSnapshot, updateTaskRaw } from '../../../src/core/task-manager.js'
import * as taskDb from '../../../src/core/task-db.js'
import Database from '../../../src/lib/sqlite.js'
import { exactWords } from '../../../src/core/same-ask.js'
import { nodeView, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { nodeThreadsView, nodeViewStats, _forgetNodeViewsForTesting } from '../../../src/core/org/node-view.js'
import { AROUND_ROW_FIELDS, computeNodeView } from '../../../src/core/org/node-view-compute.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { setOneCard } from '../../../src/core/org/one-card.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'

/** A copy of the row whose every read (a dotted name inside an object field) is recorded while recording is on. */
function watchRow<T extends object>(o: T, prefix = ''): T {
  return new Proxy(o, {
    get(target, key, recv) {
      const v = Reflect.get(target, key, recv)
      if (typeof key !== 'string' || !readPaths.on || readPaths.paused) return v
      const name = prefix ? `${prefix}.${key}` : key
      readPaths.seen.add(name)
      return v && typeof v === 'object' && !Array.isArray(v) ? watchRow(v as object, name) : v
    },
  })
}
/** The node's view computed on copies of every other row that record what it reads of them. */
async function recordAroundReads(node: string, carry: boolean): Promise<void> {
  const rows = (await taskStoreSnapshot()).map((t) => (t.id === node ? t : watchRow(structuredClone(t) as Task)))
  const threads = sortedThreads((await readThreads(node)).threads)
  readPaths.on++
  try { await computeNodeView(node, threads, rows, { carry }) } finally { readPaths.on-- }
}
/** A recorded read that no AROUND_ROW_FIELDS name covers (an object field read whole covers all inside it). */
const uncoveredReads = () => [...readPaths.seen].filter((p) => !AROUND_ROW_FIELDS.some((f) => f === p || f.startsWith(`${p}.`) || p.startsWith(`${f}.`)))

/** mulberry32: the same run from the same seed. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p }
}

const DAY = 86_400_000
const OPEN_PHASES = ['TODO', 'WAITING', 'IN_PROGRESS', 'NEED_ACTION'] as const
const ASKS = ['Pick the seed supplier for the east rows?', 'Approve the spring budget for the orchard?', 'Choose the tray size for the seedlings?', 'Sign off the mill roof repair?']
const TITLES = ['Seed supplier for the east orchard rows', 'Spring budget for the orchard crews', 'Seedling trays for the greenhouse benches', 'Mill roof repair before the rains', 'East rows irrigation pipes replaced', 'Cider press cleaning schedule']
/** A task's own result on one of those subjects: the same telling words, said done. */
const resultOn = (title: string) => `${title}: done and live`

// The clock: real time moved on by `offset` (the store's own stamps read the same clock).
let offset = 0
const realNow = Date.now
const now = () => realNow() + offset
const iso = (ms: number) => new Date(ms).toISOString()

const ids = {
  main: 'main-node', vp: 'vp-orchard', mill: 'lead-mill',
  below: ['orchard-a', 'orchard-b', 'orchard-c', 'orchard-d', 'orchard-e', 'orchard-f'],
  millBelow: ['mill-a', 'mill-b', 'mill-c'],
  far: ['far-a', 'far-b'],
}
/** The nodes compared after every step: Main, two leads, a task with Threads on. */
const NODES = [ids.main, ids.vp, ids.mill, 'orchard-a']
const TREE = [...ids.below, ...ids.millBelow]
let threadSeq = 0
const sessions = new Map<string, string>()
/** Tasks a step added under a node, asking him; a later step deletes one. */
const added: string[] = []
let addedSeq = 0
/** The answer each task holds for him, for a step that takes it back. */
const answered = new Map<string, { key: string; ask: string; at: string }>()
/** A write to the store by another process (a hook, a CLI): its own connection, no cache of ours told. */
function foreign(sql: string, ...args: string[]): void {
  const other = new Database(taskDb.TASK_DB_PATH)
  try { other.prepare(sql).run(...args) } finally { other.close() }
}

async function seedBoard(): Promise<void> {
  const at = iso(now() - 30 * DAY)
  const row = (id: string, extra: Partial<Task>): Omit<Task, 'id'> & { id: string } => ({ id, title: `Task ${id}`, project: 'Orchard', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, ...extra } as never)
  await addTasksBulk([
    row(ids.main, { title: 'Main', org_role: 'main', project: '' }),
    row(ids.vp, { title: 'Orchard VP', org_role: 'lead', project: 'Orchard', parent_task_id: ids.main }),
    row(ids.mill, { title: 'Mill lead', org_role: 'lead', project: 'Mill', parent_task_id: ids.main }),
    row('orchard-a', { parent_task_id: ids.vp, threads_on: true } as never),
    row('orchard-b', { parent_task_id: ids.vp }),
    row('orchard-c', { parent_task_id: ids.vp }),
    row('orchard-d', { parent_task_id: 'orchard-a' }),
    row('orchard-e', { parent_task_id: 'orchard-a' }),
    row('orchard-f', {}),
    ...ids.millBelow.map((id) => row(id, { project: 'Mill', parent_task_id: ids.mill })),
    ...ids.far.map((id) => row(id, { project: 'Elsewhere' })),
    // Each has one open thread, and the VP one card that names it alone (seedPairs): the only shape a card is paired in.
    ...['pair-ask', 'pair-result'].map((id) => row(id, { parent_task_id: ids.vp })),
    // The per-input cases' own tasks under the VP: no random write touches them.
    ...['scene-b', 'scene-c', 'scene-d', 'scene-e', 'scene-f'].map((id) => row(id, { parent_task_id: ids.vp })),
    row('scene-far', { project: 'Elsewhere' }),
    // Far from every node for good: the random run moves far-a and far-b into teams (its step 14).
    ...['scene-far-a', 'scene-far-b'].map((id) => row(id, { project: 'Elsewhere' })),
  ])
}

function newThread(r: ReturnType<typeof rng>, node: string): OrgThread {
  const state = r.pick(['needs', 'needs', 'answered', 'answered', 'working', 'pending'] as const)
  const linked = TREE.filter(() => r.chance(0.3))
  const id = `th-${(++threadSeq).toString(16).padStart(6, '0')}`
  const createdAt = iso(now() - r.int(20) * DAY)
  const title = r.pick(TITLES)
  // A stored thread has its opener or one message at least (threads-model.ts normalizeThread).
  const words = r.chance(0.5)
    ? { messages: [{ id: `tm-${id.slice(3)}`, at: createdAt, text: `About ${title.toLowerCase()}`, via: 'chat' }] }
    : { messages: [], opener: { text: `About ${title.toLowerCase()}`, at: createdAt, from: 'node' } }
  const t: Record<string, unknown> = {
    id, title, state, ...words,
    tasks: linked.length ? linked : [r.pick(TREE)],
    createdAt, updatedAt: iso(now() - r.int(20) * DAY),
  }
  if (state === 'needs' || r.chance(0.3)) t.ask = r.pick(ASKS)
  if (state === 'answered') Object.assign(t, { reply: `Done: ${title.toLowerCase()}.`, reply_by: `task:${node}`, replyAt: t.updatedAt })
  if (r.chance(0.15)) t.snoozed = { until: iso(now() + (r.int(5) - 1) * DAY), at: iso(now() - DAY), by: 'human' }
  // Only the task the node named makes a pointer, so most asks name one.
  if (r.chance(state === 'needs' ? 0.8 : 0.15)) t.askOwner = { task: r.pick(TREE), ask: r.pick(ASKS), at: iso(now()), by: `task:${node}` }
  if (r.chance(0.1)) t.reportAsk = { id: `ask-${r.int(4)}`, at: iso(now() - DAY) }
  return t as unknown as OrgThread
}

async function setThreads(node: string, edit: (threads: OrgThread[]) => OrgThread[]): Promise<void> {
  await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: edit(cur.threads.map((t) => ({ ...t }))) }, out: null }))
}

/** The VP's card on a task that asks him now, and its card behind a newer result of a task, each beside that task's one thread. */
async function seedPairs(): Promise<void> {
  const card = (id: string, state: OrgThread['state'], task: string, days: number, extra: Partial<OrgThread> = {}): OrgThread => ({
    id, title: `Pair ${id}`, state, tasks: [task], messages: [], opener: { text: 'The pair', at: iso(now() - 9 * DAY), from: 'node' }, createdAt: iso(now() - 9 * DAY),
    updatedAt: iso(now() - days * DAY), reply: `Said ${days} days ago.`, replyAt: iso(now() - days * DAY), ...extra,
  } as unknown as OrgThread)
  await setThreads(ids.vp, (cur) => [...cur, card('th-aaaa01', 'answered', 'pair-ask', 1), card('th-aaaa02', 'pending', 'pair-result', 3)])
  await setThreads('pair-ask', () => [card('th-aaaa03', 'needs', 'pair-ask', 2, { needsAt: iso(now() - 2 * DAY), ask: 'Which pear?' })])
  await setThreads('pair-result', () => [card('th-aaaa04', 'answered', 'pair-result', 1)])
}

/** One random write; its name, for the step's message. */
async function step(r: ReturnType<typeof rng>): Promise<string> {
  const k = r.int(22)
  const task = r.pick(TREE)
  switch (k) {
    case 0: case 1: {
      const ask = r.pick(ASKS)
      // Its decision's id is the one a thread holding its ask names (reportAsk, thread-report-ask.ts).
      await updateTaskRaw(task, { user_status: { state: 'needs', source: 'session', ask, decision: { id: `ask-${ASKS.indexOf(ask)}`, key: `ask-${ASKS.indexOf(ask)}` }, at: iso(now()) } } as never)
      return `${task} asks "${ask}"`
    }
    case 2:
      await updateTaskRaw(task, { user_status: { state: 'working', source: 'session', at: iso(now()) } } as never)
      return `${task} stops asking`
    case 3: {
      // Every phase and status, not only done and open: a view reads them only as done or not (node-view-compute.ts AROUND_ROW_READS).
      const done = r.chance(0.5)
      const phase = done ? 'COMPLETE' : r.pick(OPEN_PHASES)
      const status = done ? r.pick(['done', 'done', 'in_progress'] as const) : r.pick(['todo', 'in_progress', 'in_progress', 'done'] as const)
      await updateTaskRaw(task, { phase, status } as never, { reopenTerminal: true, leaveHeld: true })
      return `${task} ${done ? 'completes' : 'reopens'} (${phase}/${status})`
    }
    case 4:
      await updateTaskRaw(task, { title: `${r.pick(TITLES)} ${r.int(100)}` } as never)
      return `${task} renamed`
    case 5: {
      const far = r.pick(ids.far)
      await updateTaskRaw(far, { title: `Far ${r.int(1000)}` } as never)
      return `${far} (unrelated) renamed`
    }
    case 6: {
      const node = r.pick(NODES)
      await setThreads(node, (ts) => [...ts, newThread(r, node)])
      return `thread opened on ${node}`
    }
    case 7: {
      const node = r.pick(NODES)
      let what = 'nothing'
      await setThreads(node, (ts) => {
        if (!ts.length) return ts
        const t = r.pick(ts) as OrgThread & Record<string, unknown>
        const how = r.int(6)
        if (how === 0) { t.state = r.pick(['needs', 'answered', 'working', 'pending'] as const); if (t.state === 'needs') t.ask ??= r.pick(ASKS) }
        else if (how === 1) t.closed = t.closed ? undefined : { how: 'ack', at: iso(now()), by: 'human' } as never
        else if (how === 2) t.snoozed = { until: iso(now() + r.int(4) * DAY), at: iso(now()), by: 'human' } as never
        else if (how === 3) t.tasks = TREE.filter(() => r.chance(0.3))
        else if (how === 4) t.updatedAt = iso(now())
        else t.ask = r.pick(ASKS)
        what = `${t.id} change ${how}`
        return ts
      })
      return `${what} on ${node}`
    }
    case 8: {
      const node = r.pick(NODES)
      let what = 'no merge'
      await setThreads(node, (ts) => {
        if (ts.length < 2) return ts
        const from = r.pick(ts)
        const into = r.pick(ts.filter((t) => t !== from))
        ;(into as OrgThread & { was?: string[] }).was = [...(into.was ?? []), from.id]
        what = `${from.id} merged into ${into.id}`
        return ts.filter((t) => t !== from)
      })
      return `${what} on ${node}`
    }
    case 9: case 10: {
      // A task's own Threads: the result (or ask) a node's card waits behind, mostly on the subject
      // of an open node thread that names the task.
      const named: Array<{ task: string; title: string }> = []
      for (const node of NODES) for (const t of (await readThreads(node)).threads) if (!t.closed && t.state !== 'needs') for (const id of t.tasks ?? []) if (id !== node) named.push({ task: id, title: t.title })
      const on = named.length && r.chance(0.8) ? r.pick(named) : { task: r.pick(TREE), title: r.pick(TITLES) }
      const own = on.task
      await setThreads(own, (ts) => (ts.length && r.chance(0.4)
        ? ts.map((t, i) => (i === ts.length - 1 ? { ...t, state: r.pick(['answered', 'needs', 'working'] as const), updatedAt: iso(now()) } : t))
        : [...ts, (() => { const t = newThread(r, own); return { ...t, title: resultOn(on.title), tasks: [own], state: r.pick(['answered', 'answered', 'needs'] as const), reply: 'It is done and live.', reply_by: `task:${own}`, replyAt: iso(now()), updatedAt: iso(now()) } as OrgThread })()]))
      return `own thread of ${own}`
    }
    case 11: {
      let sid = sessions.get(task)
      if (!sid) { sid = `sess-${task}`; sessions.set(task, sid); await createSessionRecord(sid, task, 'Orchard', '/tmp') }
      await updateSessionRecord(sid, { [r.chance(0.5) ? 'humanInputAt' : 'chatInputAt']: iso(now()) } as never)
      return `he wrote to ${task}`
    }
    case 12: {
      const which = r.int(3)
      const on = r.chance(0.6)
      if (which === 0) setThreadsPopUp(on)
      else if (which === 1) setOneCard(on)
      else setAskThreads(on)
      return `switch ${['threads_pop_up', 'threads_one_card', 'ask_threads'][which]} ${on}`
    }
    case 13: {
      const by = r.pick([3_600_000, DAY, 3 * DAY, 8 * DAY])
      offset += by
      return `clock +${by / 3_600_000}h`
    }
    case 14: {
      // A task moves in the tree: into a node's team or out of one (a task far away joins a team).
      const moved = r.pick([...TREE.filter((id) => id !== 'orchard-a'), ...ids.far])
      const to = r.pick([ids.vp, ids.mill, 'orchard-a'])
      await updateTaskRaw(moved, { parent_task_id: to, project: to === ids.mill ? 'Mill' : 'Orchard' } as never)
      return `${moved} moved under ${to}`
    }
    case 15: {
      // An answer for him recorded on a task (a lead answered in his place): fresh, or near its 7-day hold.
      const ask = r.pick(ASKS)
      const at = iso(now() - r.pick([0, 6 * DAY, 7 * DAY - 3_600_000]))
      answered.set(task, { key: exactWords(ask), ask, at })
      await updateTaskRaw(task, { asks_answered: [{ key: exactWords(ask), ask, text: 'Go with the first one.', by: ids.vp, byTitle: 'Orchard VP', at }] } as never)
      return `${task} answered "${ask}" at ${at}`
    }
    case 16: {
      // That answer taken back (sessions/ask-withdraw.ts): the ask is his again.
      if (!answered.size) return 'no answer to take back'
      const back = r.pick([...answered.keys()])
      const a = answered.get(back)!
      answered.delete(back)
      await updateTaskRaw(back, { asks_withdrawn: [{ key: a.key, ask: a.ask, text: 'Go with the first one.', answeredBy: ids.vp, answeredByTitle: 'Orchard VP', answeredAt: a.at, by: 'human', byTitle: 'You', at: iso(now()), needsAgain: true, told: 'not' }] } as never)
      return `${back}'s answer taken back`
    }
    case 17: {
      // A task added under a node, asking him; or one of those deleted.
      if (added.length && r.chance(0.5)) {
        const gone = added.splice(r.int(added.length), 1)[0]!
        await deleteTask(gone)
        return `${gone} deleted`
      }
      const id = `added-${++addedSeq}`
      const under = r.pick([ids.vp, ids.mill, 'orchard-a'])
      const at = iso(now())
      await addTasksBulk([{ id, title: `Task ${id}`, project: under === ids.mill ? 'Mill' : 'Orchard', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, parent_task_id: under, user_status: { state: 'needs', source: 'session', ask: r.pick(ASKS), at } } as never])
      added.push(id)
      return `${id} added under ${under}`
    }
    case 18: {
      // Another process writes the store: a task completed or reopened, or moved to another lead.
      if (r.chance(0.5)) {
        const done = r.chance(0.5)
        foreign('UPDATE tasks SET phase = ?, status = ? WHERE id = ?', done ? 'COMPLETE' : 'IN_PROGRESS', done ? 'done' : 'todo', task)
        return `another process ${done ? 'completes' : 'reopens'} ${task}`
      }
      const to = r.pick([ids.vp, ids.mill, 'orchard-a'].filter((id) => id !== task))
      foreign('UPDATE tasks SET parent_task_id = ? WHERE id = ?', to, task)
      return `another process moves ${task} under ${to}`
    }
    case 19: {
      // A status pass's write that changes only what no view reads (its time, its check): a new row, the same view.
      const cur = (await taskStoreSnapshot()).find((t) => t.id === task)
      const us = (cur?.user_status ?? { state: 'working', source: 'session' }) as Record<string, unknown>
      await updateTaskRaw(task, { user_status: { ...us, at: iso(now() - r.int(1000)), checkedAt: iso(now()) } } as never)
      return `${task} status re-checked, nothing read changed`
    }
    case 20: {
      // A report's ask, which the rows around are read for (status_report), changed or cleared.
      const ask = r.pick(ASKS)
      // Its last ask kept on a report with none now (ask-decision.ts stampAskDecision), in needs or not;
      // and asking him through a source no pointer folds (a letter, a prompt), whose ask a report backs.
      const last = r.chance(0.5) ? { last_ask: { id: `ask-${ASKS.indexOf(ask)}`, ask, at: iso(now() - DAY) } } : {}
      const how = r.int(3)
      await updateTaskRaw(task, { status_report: how === 0 ? { state: 'needs', ask, ask_id: `ask-${ASKS.indexOf(ask)}`, at: iso(now()), ask_options: [{ label: 'Yes' }, { label: 'Later' }] } : { state: how === 1 ? 'needs' : 'working', at: iso(now()), ...last } } as never)
      if (r.chance(0.4)) await updateTaskRaw(task, { user_status: { state: 'needs', source: r.pick(['letter', 'prompt', 'thread'] as const), ask, at: iso(now()) } } as never)
      return `${task} report says ${ask}`
    }
    case 21: {
      // His answer recorded on a task, or one withdrawn: read on the rows around (same-ask.ts answersOf, withdrawnAtOf).
      // Cleared again as often, so the run's few asks are not all settled for good.
      const ask = r.pick(ASKS)
      const how = Math.min(r.int(4), 2)
      await updateTaskRaw(task, (how === 0
        ? { ask_answered: { key: exactWords(ask), ask, at: iso(now()) } }
        : how === 1 ? { asks_withdrawn: [{ key: exactWords(ask), ask, text: 'Go with the first one.', by: 'human', byTitle: 'You', at: iso(now()), needsAgain: true, told: 'not' }] }
          : { ask_answered: null, asks_withdrawn: null }) as never)
      return how === 2 ? `${task} answers and withdrawals cleared` : `${task} answer or withdrawal of "${ask}" recorded`
    }
    default:
      return 'nothing'
  }
}

type View = Awaited<ReturnType<typeof nodeView>>

async function fresh(node: string, carry: boolean): Promise<View> {
  return nodeView(node, sortedThreads((await readThreads(node)).threads), undefined, { carry })
}

/** Plain data: a view as JSON reads it, so frozen and unfrozen copies compare by value. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))

beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(now)
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await seedBoard()
}, 60_000)
afterEach(() => { setThreadsPopUp(false); setOneCard(false); setAskThreads(false) })
afterAll(async () => {
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the shared view always equals a fresh computation', () => {
  // What the view adds beyond the stored threads, over all the runs: one run may turn threads_pop_up
  // off early and never back on (seed 1 since 2026-12-17), and so reach no carried result.
  const added = { carriedOrHeld: 0, did: [] as string[] }
  for (const seed of [1, 7, 2026]) {
    it(`seed ${seed}: 120 random writes, every node after every step`, async () => {
      _forgetNodeViewsForTesting()
      const r = rng(seed)
      setThreadsPopUp(true); setOneCard(true)
      for (const node of NODES) await setThreads(node, () => Array.from({ length: 4 }, () => newThread(r, node)))
      await seedPairs()
      const s0 = nodeViewStats()
      const seen = { askedIn: 0, heldAsk: 0, carried: 0 }
      const did: string[] = []
      for (let i = 0; i < 120; i++) {
        did.push(await step(r))
        for (const node of NODES) {
          for (const carry of [true, false]) {
            const kept = await nodeThreadsView(node, { carry })
            const want = await fresh(node, carry)
            expect(plain(kept), `seed ${seed} step ${i} (${did[i]}): ${node} carry=${carry}`).toEqual(plain(want))
            seen.askedIn += want.threads.filter((t) => t.askedIn).length
            seen.heldAsk += want.threads.filter((t) => t.heldAsk).length
            seen.carried += want.carried.length
            await recordAroundReads(node, carry)
          }
        }
      }
      // Every field the computation read off a row around a node is one a kept view compares.
      expect(uncoveredReads(), `seed ${seed}: fields read off rows around, missing from AROUND_ROW_FIELDS`).toEqual([])
      expect(readPaths.seen.has('user_status.state'), 'the reads were recorded').toBe(true)
      const s = nodeViewStats()
      // Not a run of misses: most reads were served kept, after a check of every input.
      expect(s.hits - s0.hits).toBeGreaterThan(200)
      expect(s.computed - s0.computed).toBeGreaterThan(50)
      // And the run reached what the view adds, not only the stored threads.
      expect(seen.askedIn).toBeGreaterThan(0)
      added.carriedOrHeld += seen.carried + seen.heldAsk
      added.did.push(...did)
    }, 240_000)
  }
  it('the runs together reached a carried or a held result, and made every kind of write', () => {
    expect(added.carriedOrHeld).toBeGreaterThan(0)
    for (const kind of [/ answered "/, /'s answer taken back$/, / deleted$/, / added under /, /^another process /]) {
      expect(added.did.some((d) => kind.test(d)), `a step ${kind}`).toBe(true)
    }
  })
})

/** The file and line of the first frame in src/ of a stack, past the spy itself. */
function srcFrame(stack: string): string {
  for (const line of stack.split('\n').slice(1)) {
    const m = /\/src\/([^\s:()]+\.ts):(\d+)/.exec(line)
    if (m) return `${m[1]}:${m[2]}`
  }
  return 'outside src'
}

/**
 * Where the time may be read while the view computes: node-view-compute.ts (to start its clock, and
 * the pointer reads' own 2 s keep), and inside a read of another node's Threads (readThreads: its
 * file checks, the letters' language, the I/O log; past an await its stack starts in the file
 * read), an input the shared view keeps by identity, not by time. And a log line's own stamp
 * (logging/logger.ts): it decides nothing, and a line the store logs meanwhile (a reload after
 * another process wrote it, as the run makes) lands in the window. And the list of a node's threads as
 * every reader shares it (threads-store.ts sharedShown): which closed cards are in sight, a new list when one goes.
 */
const CLOCK_READERS = /^core\/org\/node-view-compute\.ts:|^utils\/json-kept\.ts:|^core\/observability\/json-io\.ts:|^logging\/logger\.ts:/
const IN_THREADS_READ = /at readThreads \(\S*\/src\/core\/org\/threads-store\.ts:/
const SHARED_LIST = /^\s*at sharedShown \(\S*\/src\/core\/org\/threads-store\.ts:/m
const readerOf = (stack: string): string | null => (IN_THREADS_READ.test(stack) || SHARED_LIST.test(stack) ? null : srcFrame(stack))

describe('only the view\'s clock reads the time while a view is computed', () => {
  it('Date.now and new Date() are read nowhere else in computeNodeView, on every node of a busy run', async () => {
    _forgetNodeViewsForTesting()
    const r = rng(99)
    setThreadsPopUp(true); setOneCard(true)
    for (const node of NODES) await setThreads(node, () => Array.from({ length: 6 }, () => newThread(r, node)))
    await seedPairs()
    for (let i = 0; i < 60; i++) await step(r)
    setThreadsPopUp(true); setOneCard(true)
    const RealDate = Date
    const reads: string[] = []
    let watching = false
    vi.spyOn(Date, 'now').mockImplementation(() => { const f = watching && readerOf(new Error().stack ?? ''); if (f) reads.push(f); return now() })
    const Watched = new Proxy(RealDate, {
      construct(target, args, newTarget) {
        const f = watching && args.length === 0 && readerOf(new Error().stack ?? '')
        if (f) reads.push(`new Date() at ${f}`)
        return Reflect.construct(target, args, newTarget)
      },
    })
    let added = 0
    try {
      globalThis.Date = Watched as DateConstructor
      for (const node of NODES) {
        for (const carry of [true, false]) {
          const threads = sortedThreads((await readThreads(node)).threads)
          const tasks = await taskStoreSnapshot()
          watching = true
          const { view } = await computeNodeView(node, threads, tasks, { carry })
          watching = false
          added += view.threads.filter((t) => t.askedIn || t.heldAsk).length + view.carried.length
        }
      }
    } finally {
      watching = false
      globalThis.Date = RealDate
      vi.spyOn(Date, 'now').mockImplementation(now)
    }
    expect(added, 'the run reached what the view adds').toBeGreaterThan(0)
    expect([...new Set(reads.filter((f) => !CLOCK_READERS.test(f)))]).toEqual([])
  }, 240_000)
})

describe('each input: a change of it makes the view again, a change of anything else keeps it', () => {
  const m = (id: string, at: string) => [{ id: `tm-${id}`, at, text: `About ${id}`, via: 'chat' }]
  const computed = () => nodeViewStats().computed
  const SOON = 20_000
  /** One read of the VP's view: whether it was computed, and that it is the fresh one. */
  async function read(): Promise<boolean> {
    // Past the file store's racy window (json-kept.ts): a file written this last 100 ms is parsed again on each read, a new list.
    offset += 150
    const c0 = computed()
    const kept = await nodeThreadsView(ids.vp)
    expect(plain(kept)).toEqual(plain(await fresh(ids.vp, true)))
    return computed() > c0
  }
  /** The VP reading every input: a pointer to a task's ask, a result below it carries, a held result near its 7 days, a snooze, a quiet task's ask. */
  /**
   * `near`: the one clock boundary placed SOON ahead; every other time is far from its own. Within a
   * minute: the threads store drops a node's shared list after a minute with no read (a new list
   * would make the view again for another reason), so the clock's own check is what is tested.
   */
  async function scene(near?: 'held' | 'recent' | 'snooze'): Promise<void> {
    _forgetNodeViewsForTesting()
    setThreadsPopUp(true); setOneCard(true); setAskThreads(false)
    const at = iso(now() - 2 * DAY)
    const heldAt = iso(near === 'held' ? now() - 7 * DAY + SOON : now() - 2 * DAY)
    const oldAt = iso(near === 'recent' ? now() - 14 * DAY + SOON : now() - 3 * DAY)
    // He put the result below aside until soon: it is no carried result until then (shownToHim).
    // Put aside after its answer came (news since would end the snooze, thread-view.ts snoozedNow).
    const resultSnooze = near === 'snooze' ? { snoozed: { until: iso(now() + SOON), at: iso(now()), by: 'human' }, replyAt: iso(now() - 60_000), updatedAt: iso(now() - 60_000) } : {}
    await updateTaskRaw('scene-b', { title: 'Task orchard-b', phase: 'IN_PROGRESS', status: 'todo', user_status: { state: 'needs', source: 'session', ask: ASKS[0], at: iso(now() - DAY) } } as never)
    await updateTaskRaw('scene-c', { title: 'Task orchard-c', phase: 'IN_PROGRESS', status: 'todo', user_status: { state: 'working', source: 'session', at: iso(now() - DAY) } } as never)
    await updateTaskRaw('scene-e', { title: 'Task orchard-e', phase: 'IN_PROGRESS', status: 'todo', user_status: { state: 'working', source: 'session', at: iso(now() - 3 * DAY) } } as never)
    await setThreads(ids.vp, () => [
      { id: 'th-pointer', title: 'Supplier pick', state: 'needs', ask: ASKS[0], tasks: ['scene-b'], askOwner: { task: 'scene-b', ask: ASKS[0], at, by: `task:${ids.vp}` }, messages: m('pointer', at), createdAt: at, updatedAt: at },
      { id: 'th-carry', title: TITLES[0], state: 'pending', tasks: ['scene-c'], messages: m('carry', at), createdAt: at, updatedAt: at },
      { id: 'th-held', title: TITLES[3], state: 'answered', reply: 'The roof is repaired.', reply_by: `task:${ids.vp}`, replyAt: heldAt, tasks: ['scene-d'], messages: m('held', at), createdAt: heldAt, updatedAt: heldAt },
      { id: 'th-old', title: TITLES[4], state: 'working', tasks: [near === 'recent' ? 'scene-c' : 'scene-old'], messages: m('old', oldAt), createdAt: oldAt, updatedAt: oldAt },
      { id: 'th-snoozed', title: TITLES[2], state: 'needs', ask: ASKS[2], tasks: ['scene-f'], snoozed: { until: iso(now() + 30 * DAY), at, by: 'human' }, messages: m('snoozed', at), createdAt: at, updatedAt: at },
      { id: 'th-quiet', title: 'Budget sign-off', state: 'needs', ask: ASKS[1], tasks: ['scene-e'], askOwner: { task: 'scene-e', ask: ASKS[1], at, by: `task:${ids.vp}` }, messages: m('quiet', at), createdAt: at, updatedAt: at },
    ] as never)
    await setThreads('scene-c', () => [{ id: 'th-result', title: resultOn(TITLES[0]), state: 'answered', reply: 'It is done and live.', reply_by: 'task:scene-c', replyAt: iso(now()), tasks: ['scene-c'], messages: m('result', iso(now() - 60_000)), createdAt: iso(now() - 60_000), updatedAt: iso(now()), ...resultSnooze }] as never)
    await setThreads('scene-d', () => [])
    expect(await read(), 'the first read computes').toBe(true)
    expect(await read(), 'the second is kept').toBe(false)
    const view = await fresh(ids.vp, true)
    // The scene reaches what each input feeds ('recent': a second card of that task holds the pairing until it is past the window).
    expect(view.threads.find((t) => t.id === 'th-pointer')?.askedIn?.task).toBe('scene-b')
    expect(view.carried.map((c) => c.thread.id)).toEqual(near === 'snooze' || near === 'recent' ? [] : ['th-result'])
  }
  let flip = 0
  const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>, ('held' | 'recent' | 'snooze')?]> = [
    ['the node\'s threads (a write)',
      () => setThreads(ids.vp, (ts) => ts.map((t) => (t.id === 'th-carry' ? { ...t, title: `${TITLES[0]} again` } : t))),
      () => setThreads(ids.mill, (ts) => [...ts.filter((t) => t.id !== 'th-mill-x'), { id: 'th-mill-x', title: `Mill ${flip++}`, state: 'working', tasks: ['mill-a'], messages: m(`mill-${flip}`, iso(now())), createdAt: iso(now()), updatedAt: iso(now()) } as never])],
    ['the node\'s threads file edited outside (a sync pull)',
      async () => {
        const file = path.join(WALNUT_HOME, 'org', 'threads', `${ids.vp}.json`)
        const raw = JSON.parse(await fsp.readFile(file, 'utf8'))
        raw.threads.find((t: { id: string }) => t.id === 'th-carry').title = `${TITLES[0]}, pulled`
        await fsp.writeFile(file, JSON.stringify(raw, null, 2) + '\n')
        offset += 150
      },
      async () => {
        const file = path.join(WALNUT_HOME, 'org', 'threads', `${ids.mill}.json`)
        const raw = JSON.parse(await fsp.readFile(file, 'utf8'))
        raw.pulled = flip++
        await fsp.writeFile(file, JSON.stringify(raw, null, 2) + '\n')
        offset += 150
      }],
    ['a switch (threads_pop_up)', async () => setThreadsPopUp(false), async () => setThreadsPopUp(true)],
    ['the clock past the held result\'s 7 days', async () => { offset += 25_000 }, async () => { offset += 1_000 }, 'held'],
    ['the clock past the subject window\'s 14 days', async () => { offset += 25_000 }, async () => { offset += 1_000 }, 'recent'],
    ['the clock past a snooze\'s end', async () => { offset += 25_000 }, async () => { offset += 1_000 }, 'snooze'],
    ['a task row around the node (its ask)',
      () => updateTaskRaw('scene-b', { user_status: { state: 'needs', source: 'session', ask: ASKS[3], at: iso(now()) } } as never),
      () => updateTaskRaw('scene-far-a', { title: `Far ${flip++}` } as never)],
    ['a task row around the node (its ask), beside a new row of it that reads the same (a status re-check)',
      () => updateTaskRaw('scene-b', { user_status: { state: 'needs', source: 'session', ask: ASKS[2], at: iso(now()) } } as never),
      () => updateTaskRaw('scene-b', { user_status: { state: 'needs', source: 'session', ask: ASKS[0], at: iso(now() - flip++ * 1000), checkedAt: iso(now()) } } as never)],
    ['the tasks around the node (a task far away joins its team)',
      () => updateTaskRaw('scene-far', { parent_task_id: ids.vp, project: 'Orchard' } as never),
      () => updateTaskRaw('scene-far-a', { title: `Far ${flip++}` } as never)],
    ['the node\'s own row',
      () => updateTaskRaw(ids.vp, { title: `Orchard VP ${flip++}` } as never),
      () => updateTaskRaw('scene-far-b', { title: `Far ${flip++}` } as never)],
    ['another node\'s threads it read (the carried result)',
      () => setThreads('scene-c', (ts) => ts.map((t) => ({ ...t, state: 'working', updatedAt: iso(now()) }))),
      () => setThreads('mill-b', () => [{ id: 'th-mill-b', title: `Mill b ${flip++}`, state: 'working', tasks: ['mill-b'], messages: m('mill-b', iso(now())), createdAt: iso(now()), updatedAt: iso(now()) }] as never)],
    ['his word to a quiet task the view names',
      async () => { await createSessionRecord('sess-scene-e', 'scene-e', 'Orchard', '/tmp').catch(() => undefined); await updateSessionRecord('sess-scene-e', { humanInputAt: iso(now()) } as never) },
      async () => { await createSessionRecord(`sess-far-${flip}`, 'scene-far-a', 'Elsewhere', '/tmp'); await updateSessionRecord(`sess-far-${flip++}`, { humanInputAt: iso(now()) } as never) }],
  ]
  // Every field of a row around the node that a view compares (node-view-compute.ts AROUND_ROW_FIELDS),
  // changed alone from a row where it counts: the view is made again, and equals a fresh one (read()
  // compares them); a change of its time alone, or of a field no view reads, keeps it.
  it('every field of a row around the node: a change of it makes the view again, a change of its time alone keeps it', async () => {
    await scene()
    const asking = { title: 'Task orchard-b', parent_task_id: ids.vp, phase: 'IN_PROGRESS', status: 'todo', router_area_id: null, session_id: null, session_ids: null, status_report: null, ask_answered: null, asks_answered: null, asks_withdrawn: null, user_status: { state: 'needs', source: 'session', ask: ASKS[0], at: iso(now() - DAY) } }
    // Stopped asking: the answers, withdrawals, report and sessions are read for it (his word to it settles the ask).
    const quiet = { ...asking, user_status: { state: 'working', source: 'session', at: iso(now() - DAY) } }
    const withdrawal = { key: exactWords(ASKS[0]), ask: ASKS[0], text: 'Go with the first one.', by: 'human', byTitle: 'You', at: iso(now()), needsAgain: true, told: 'not' }
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>, boolean]> = [
      ['title', asking, { title: 'Task orchard-b renamed' }, true],
      ['phase and status', asking, { phase: 'COMPLETE', status: 'done' }, true],
      ['status done alone', asking, { status: 'done' }, true],
      ['phase from one open phase to another', asking, { phase: 'NEED_ACTION', status: 'in_progress' }, false],
      ['router_area_id', asking, { router_area_id: 'area-elsewhere' }, true],
      ['parent_task_id', asking, { parent_task_id: 'orchard-a' }, true],
      ['user_status.state', asking, { user_status: { state: 'working', source: 'session', at: iso(now() - DAY) } }, true],
      ['user_status.source', asking, { user_status: { state: 'needs', source: 'report', ask: ASKS[0], at: iso(now() - DAY) } }, true],
      ['user_status.ask', asking, { user_status: { state: 'needs', source: 'session', ask: ASKS[3], at: iso(now() - DAY) } }, true],
      ['user_status.decision', asking, { user_status: { state: 'needs', source: 'session', ask: ASKS[0], decision: { id: 'ask-9', key: 'ask-9' }, at: iso(now() - DAY) } }, true],
      ['user_status.choice', { ...asking, user_status: { state: 'needs', source: 'choice', ask: ASKS[0], choice: { id: 'o1', board: 'b1' }, at: iso(now() - DAY) } },
        { user_status: { state: 'needs', source: 'choice', ask: ASKS[0], choice: { id: 'o2', board: 'b1' }, at: iso(now() - DAY) } }, true],
      ['session_id', quiet, { session_id: 'sess-scene-b' }, true],
      ['session_ids', quiet, { session_ids: ['sess-scene-b-2'] }, true],
      ['status_report', quiet, { status_report: { state: 'needs', ask: ASKS[0], ask_id: 'ask-0', at: iso(now()), ask_options: [{ label: 'Yes' }] } }, true],
      ['ask_answered', quiet, { ask_answered: { key: exactWords(ASKS[0]), ask: ASKS[0], at: iso(now()) } }, true],
      ['asks_answered', quiet, { asks_answered: [{ key: exactWords(ASKS[0]), ask: ASKS[0], text: 'Go with the first one.', by: ids.vp, byTitle: 'Orchard VP', at: iso(now()) }] }, true],
      ['asks_withdrawn', quiet, { asks_withdrawn: [withdrawal] }, true],
      ['a report from needs with no ask to working, its last ask the same (askBehindPrompt)',
        { ...asking, user_status: { state: 'needs', source: 'letter', ask: ASKS[0], at: iso(now() - DAY) }, status_report: { state: 'needs', at: iso(now() - DAY), last_ask: { id: 'ask-0', ask: ASKS[0], at: iso(now() - DAY) } } },
        { status_report: { state: 'working', at: iso(now() - DAY), last_ask: { id: 'ask-0', ask: ASKS[0], at: iso(now() - DAY) } } }, true],
      ['a report\'s time alone, with no ask', { ...quiet, status_report: { state: 'working', at: iso(now() - DAY) } }, { status_report: { state: 'working', at: iso(now()) } }, false],
      ['user_status.at alone', asking, { user_status: { state: 'needs', source: 'session', ask: ASKS[0], at: iso(now() - 5_000), checkedAt: iso(now()) } }, false],
      ['a field no view reads (due_date)', asking, { due_date: '2027-01-01' }, false],
    ]
    for (const [field, from, patch, makesAgain] of cases) {
      // A completed row is written back open (reopenTerminal): the terminal guard keeps raw writes from reopening it.
      await updateTaskRaw('scene-b', from as never, { reopenTerminal: true })
      await read()
      expect(await read(), `${field}: kept before the change`).toBe(false)
      await updateTaskRaw('scene-b', patch as never, { reopenTerminal: true })
      expect(await read(), `${field}: ${makesAgain ? 'made again' : 'kept'} after the change`).toBe(makesAgain)
    }
    // The scene's other cases read scene-b as scene() leaves it: every field set here goes back.
    await updateTaskRaw('scene-b', { ...asking, due_date: null } as never, { reopenTerminal: true })
    expect((await taskStoreSnapshot()).find((t) => t.id === 'scene-b')?.phase).toBe('IN_PROGRESS')
  }, 120_000)

  for (const [input, change, other, near] of cases) {
    it(input, async () => {
      await scene(near)
      await other()
      expect(await read(), `${input}: kept over a change of something else`).toBe(false)
      await change()
      expect(await read(), `${input}: made again once it changed`).toBe(true)
      expect(await read(), `${input}: and kept after that`).toBe(false)
    }, 60_000)
  }
})
