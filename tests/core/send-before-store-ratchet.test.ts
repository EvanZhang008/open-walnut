/**
 * What a warm person's send does before its row is stored, counted, never timed: its hints
 * (prepareHintedSend) and the queue's part up to the store (sendMessageToSession, until the moment
 * it asks stillWanted, right before enqueueMessage), into a worker, a lead and the main agent.
 *
 *   io      every call of a node:fs function on a file of the Walnut home, and every SQLite
 *           statement, by file and statement (a task's id as its role): exactly today's. A lookup that reads a file or the
 *           database again, or a new one that does, fails here.
 *   board   every field read of a task the task store hands out through its five metered readers
 *           (taskStoreSnapshot, listTasks, taskStoreForReplica, the cached listTasksByIds and the exact-id
 *           getTask: task-manager.ts _meterHandedTasksForTest), through a proxy of each task, wherever it
 *           is read (a list filtered from the board too): within half a pass of the board of today's on
 *           the first board (one field more or less is no change; one pass more of the board is), about
 *           twice that on a board twice the size, and about the same on a board a tenth larger whose new
 *           tasks bring four times the projects. A scan of the board per project, or a new
 *           scan of the board, fails here.
 *   copies  the tasks the store copies out to the send (a copy is not frozen, the store's own rows are):
 *           no more than today's, on every board size. A lookup that copies the board, or a part of it, fails here.
 *   trees   a send builds the org tree once: before its row is stored for a lead or the main agent
 *           (their notes), after it for a worker (its lead's list of asks), never both. Counted at the
 *           moment the queue asks stillWanted, and, after the row, for the ask the send keeps.
 *
 * Each send is the route's (web/routes/session-chat.ts) from its hints on: prepareHintedSend, the queue,
 * then the commit that files the words and advances the hints, so the counted send follows one that
 * answered. The lead and the main agent keep a Brief (the brief hint reads the board for it); the lead's
 * team note lists what its worker's sends asked.
 *
 * 2026-12-21: in real use the twelve note lookups before a send's row is stored were the largest part
 * of a slow send. Measured on a board of a real user's size (8,930 tasks over 60 projects, in the dev
 * container): the lead's team note and the main agent's digest each built the org tree, whose pick of
 * a lead read every task once a project (about 90 ms), and another lookup copied every task.
 *
 * Not counted: calls on a file outside the home (the logs), on a file already open (a descriptor),
 * from a package under node_modules or a child process; reads of the board the store's own module
 * makes inside itself; the store's other readers (listTasksSlim, derivedFromTasks, queryTasks,
 * listOpenTaskViews, getChildTasks, getPinnedTasks, getBoardCounts, a getTask by prefix, an uncached
 * listTasksByIds: a new call of one still asks the database, which the io count sees; a second pass of
 * the board inside an existing derivedFromTasks callback is seen by nothing here); what the route
 * does before the hints (session-chat.ts: answerFollowUp, sameSendSettled, buildReferenceCards) and
 * the phone's and the companion's routes; the store's write of the row and what follows it.
 * Looked up but with nothing to say here: retiredLead and pendingRetiredLeadNote (no lead here handed its
 * project over; tests/core/org/send-readers-no-copy.test.ts holds retiredLead for one that did, and
 * tests/core/hot-paths-no-store-copy.test.ts both bodies), held notices, place and restart notes.
 * Kept JSON files are never racy here (json-kept.ts _setRacyMsForTest(0)): a send reads a Threads file
 * again only when it changed since the last read, as it does 100 ms or more after a write.
 *
 * A ratchet a land runs for any change to the server (WATCHED below).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'
import { landReach } from '../helpers/land-reach.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-send-before-store'))

/** The fs calls, kept where the fs mocks (hoisted above every import) reach them. */
const io = vi.hoisted(() => {
  const state = { on: false, counts: {} as Record<string, number>, classOf: ((): string | null => null) as (p: string) => string | null }
  const note = (fn: string, first: unknown): void => {
    if (!state.on) return
    const p = typeof first === 'string' ? first : first instanceof URL ? decodeURIComponent(first.pathname) : Buffer.isBuffer(first) ? first.toString() : null
    const kind = p === null ? null : state.classOf(p)
    if (kind) state.counts[`fs.${fn} ${kind}`] = (state.counts[`fs.${fn} ${kind}`] ?? 0) + 1
  }
  const counting = <T extends Record<string, unknown>>(real: T, nameOf: (fn: string) => string): T => {
    const out: Record<string, unknown> = { ...real }
    for (const [k, f] of Object.entries(real)) {
      if (typeof f !== 'function' || /^[A-Z]/.test(k)) continue
      const fn = f as (...a: unknown[]) => unknown
      const name = nameOf(k)
      const wrapped = (...a: unknown[]): unknown => { note(name, a[0]); return fn.apply(real, a) }
      for (const key of Reflect.ownKeys(fn)) {
        if (key !== 'length' && key !== 'name' && key !== 'prototype') Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(fn, key)!)
      }
      out[k] = wrapped
    }
    return out as T
  }
  return { state, counting }
})
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const promises = io.counting(real.promises as unknown as Record<string, unknown>, (fn) => fn)
  const wrapped = { ...io.counting(real as unknown as Record<string, unknown>, (fn) => (fn.endsWith('Sync') || !(fn in real.promises) ? fn : `${fn}.callback`)), promises }
  return { ...wrapped, default: wrapped }
})
vi.mock('node:fs/promises', async (orig) => {
  const wrapped = io.counting(await orig<Record<string, unknown>>(), (fn) => fn)
  return { ...wrapped, default: wrapped }
})

/**
 * The board's reads: every field read of a task the store hands out, through a proxy of that task
 * (one per task object, so a list filtered or copied from the board still counts its reads). The
 * store hands its lists out through board.list (task-manager.ts _meterHandedTasksForTest): the same
 * list, the same list of proxies; a frozen list stays frozen.
 */
const board = (() => {
  const state = { on: false, reads: 0, copies: 0 }
  const tasks = new WeakMap<object, object>()
  const lists = new WeakMap<object, readonly object[]>()
  const task = <T extends object>(t: T): T => {
    let p = tasks.get(t)
    if (!p) {
      // A field the code names: not a symbol, not the `then` an await asks of any value it is handed.
      p = new Proxy(t, { get(target, key) { if (state.on && typeof key === 'string' && key !== 'then') state.reads++; return Reflect.get(target, key) } })
      tasks.set(t, p)
    }
    return p as T
  }
  const list = <T extends object>(l: readonly T[]): readonly T[] => {
    // A task copied out for this caller (listTasks, getTask) is not frozen; the store's own rows are.
    if (state.on) state.copies += l.filter((t) => !Object.isFrozen(t)).length
    // Only a frozen list is the same list later: one the store patches in place (taskStoreForReplica) is mapped again.
    if (!Object.isFrozen(l)) return l.map(task)
    let p = lists.get(l)
    if (!p) { p = Object.freeze(l.map(task)); lists.set(l, p) }
    return p as readonly T[]
  }
  return { state, list }
})()

import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js'
import { _meterHandedTasksForTest, addTask, addTasksBulk, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, listSessions } from '../../src/core/session-tracker.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { allFilingsSettled, unusedFilingReservations } from '../../src/core/org/thread-filings.js'
import { storeWork } from '../../src/lib/kept-work.js'
import { noteTeamAsk, pendingTeamAsks } from '../../src/core/org/team-asks.js'
import { _orgTreeBuildsForTest } from '../../src/core/org/org-tree.js'
import { setSqliteCallObserver } from '../../src/lib/sqlite.js'
import { _setConfigMemoryForTest, startConfigMemoryWatch } from '../../src/core/config-memory.js'
import { _setStampSettledForTest } from '../../src/core/file-stamp.js'
import { _setRacyMsForTest } from '../../src/utils/json-kept.js'
import { rng } from '../helpers/real-size-home.js'

/**
 * The tree whose every change this file is run for at a land (tests/helpers/land-reach.ts): a whole
 * top directory reaches every file under it, so this name stays a quoted word.
 */
const WATCHED = 'src'

const SID = {
  worker: '7c3e9f4a-5d6b-4c8a-9e0f-1a2b3c4d5e61',
  lead: '7c3e9f4a-5d6b-4c8a-9e0f-1a2b3c4d5e62',
  main: '7c3e9f4a-5d6b-4c8a-9e0f-1a2b3c4d5e63',
} as const
type Kind = keyof typeof SID
const KINDS: Kind[] = ['worker', 'lead', 'main']
const taskOf = {} as Record<Kind, string>

/** The first board: BOARD tasks over PROJECTS projects, a lead for every other one. */
const BOARD = 1_500
const PROJECTS = 10

let ssh: SshIsolation
let stopWatch = (): void => {}
const sql = { on: false, counts: {} as Record<string, number> }

/** A file of the home as the count names it: its path from the home (a temp file named by its target). */
function classOf(p: string): string | null {
  const at = path.resolve(p)
  if (!at.startsWith(`${WALNUT_HOME}${path.sep}`)) return null
  let rel = path.relative(WALNUT_HOME, at).replace(/\.tmp-[^/]*$/, '.tmp')
  for (const kind of KINDS) rel = rel.split(taskOf[kind]).join(`<${kind}>`)
  return rel
}

/** `count` tasks over the projects named `${prefix}0` to `${prefix}${projects - 1}`, a third of them open. */
function tasksFor(count: number, projects: number, prefix: string, seed: number): Array<Record<string, unknown>> {
  const r = rng(seed)
  const now = Date.now()
  return Array.from({ length: count }, (_, i) => {
    const open = r() < 0.34
    return {
      title: `${prefix} task ${i}`, project: `${prefix}${i % projects}`, status: open ? 'todo' : 'done', phase: open ? 'IN_PROGRESS' : 'COMPLETE',
      priority: 'none', source: 'local', category: '', created_at: new Date(now - (count - i) * 60_000).toISOString(),
      updated_at: new Date(now - (count - i) * 30_000).toISOString(), note: '', session_ids: [], tags: [],
    }
  })
}

beforeAll(async () => {
  _setConfigMemoryForTest('watch', { settledMs: 0 })
  stopWatch = startConfigMemoryWatch(60 * 60_000)
  _setStampSettledForTest(0)
  // A JSON file kept by its stamp is not kept when written in the last 100 ms (utils/json-kept.ts RACY_MS):
  // here none is racy, so whether a send reads a kept file again does not hang on how soon it came.
  _setRacyMsForTest(0)
  ssh = isolateFromRealSsh()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, 'org:\n  enabled: true\n')
  await addTasksBulk(tasksFor(BOARD, PROJECTS, 'p', 1) as never)
  // A lead for every other project, as a user's org has them.
  for (let i = 0; i < PROJECTS; i += 2) await addTask({ title: `Lead of p${i}`, project: `p${i}`, source: 'local', org_role: 'lead' } as never)
  taskOf.main = (await addTask({ title: 'Main agent', project: 'Org', source: 'local', org_role: 'main' } as never)).task.id
  taskOf.lead = (await addTask({ title: 'Orchard lead', project: 'Orchard', source: 'local', org_role: 'lead' } as never)).task.id
  taskOf.worker = (await addTask({ title: 'Prune the pears', project: 'Orchard', parent_task_id: taskOf.lead })).task.id
  await updateTask(taskOf.worker, { threads_on: true })
  // The lead's and the main agent's Brief, an hour old: the brief hint reads the board for what moved since (sessions/brief-fresh.ts).
  const at = new Date(Date.now() - 60 * 60_000).toISOString()
  await updateTaskRaw(taskOf.lead, { brief: { text: `## Working\n- <task-ref id="${taskOf.worker}"/> prunes the pears`, at } } as never, { emitEvent: false, source: 'test' })
  await updateTaskRaw(taskOf.main, { brief: { text: `## Working\n- <task-ref id="${taskOf.lead}"/> keeps the orchard`, at } } as never, { emitEvent: false, source: 'test' })
  for (const kind of KINDS) await createSessionRecord(SID[kind], taskOf[kind], kind === 'main' ? 'Org' : 'Orchard', WALNUT_HOME)
  // As on a server after its start: the whole session store is held (session-tracker.ts).
  await listSessions()
  _meterHandedTasksForTest(board.list)
  io.state.classOf = classOf
  setSqliteCallObserver({
    begin: () => null,
    end: (source, _t, _w, file) => {
      if (!sql.on) return
      const k = `sql ${path.basename(file)} ${source.replace(/\s+/g, ' ').trim()}`
      sql.counts[k] = (sql.counts[k] ?? 0) + 1
    },
  })
}, 240_000)

afterAll(async () => {
  _meterHandedTasksForTest(null)
  setSqliteCallObserver(null)
  stopWatch()
  _setConfigMemoryForTest(null)
  _setStampSettledForTest(null)
  _setRacyMsForTest(null)
  io.state.on = false
  io.state.classOf = () => null
  ssh.restore()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

interface Counted { io: Record<string, number>; reads: number; copies: number; trees: number }

/**
 * One person's send as the route runs it (web/routes/session-chat.ts): hints, the queue, then the
 * commit once the row is queued. Counted from the start of its hints to the moment the queue asks
 * whether the row is still wanted (right before the store), its trees too; then what it leaves
 * running is waited for, so the next send starts after this one ended.
 */
async function personSend(kind: Kind, text: string): Promise<Counted> {
  await allFilingsSettled()
  const trees0 = _orgTreeBuildsForTest()
  let trees = -1
  io.state.counts = {}; sql.counts = {}; board.state.reads = 0; board.state.copies = 0
  io.state.on = true; sql.on = true; board.state.on = true
  const stop = (): boolean => {
    if (io.state.on) trees = _orgTreeBuildsForTest() - trees0
    io.state.on = false; sql.on = false; board.state.on = false
    return true
  }
  let row: { id: string; message: string } | undefined
  try {
    const prepared = await prepareHintedSend(SID[kind], await getSessionByClaudeId(SID[kind]), text, { sentBy: 'person' })
    row = await sendMessageToSession(SID[kind], text, {
      source: 'ui', taskId: taskOf[kind], enqueueMessage: prepared.enqueueText, hinted: true, stillWanted: stop,
      ...(prepared.rowId ? { messageId: prepared.rowId } : {}),
    })
    // As the route does once the row is queued: files the words, keeps the user's ask, advances the hints.
    await prepared.commit()
  } finally { stop() }
  const counted = { io: { ...io.state.counts, ...sql.counts }, reads: board.state.reads, copies: board.state.copies, trees }
  expect(row?.message, `${kind}: the row holds the words sent`).toContain(text)
  // What the send leaves running: its filing, the user's ask it keeps (hint-send.ts; its file lock's release lists the
  // folder, which counted in the next send), and the worker's ask its lead's next note lists (team-asks.ts noteTeamAsk).
  await allFilingsSettled()
  await Promise.allSettled([...storeWork().running])
  const id = row!.id
  if (kind === 'worker') await vi.waitFor(async () => { expect((await pendingTeamAsks(taskOf.lead)).some((a) => a.messageId === id || a.messageIds?.includes(id))).toBe(true) }, { timeout: 20_000, interval: 20 })
  return counted
}

/** Two sends into `kind`; the second, warm, counted. */
async function warmSend(kind: Kind, n: number): Promise<Counted> {
  await personSend(kind, `Warm up the ${kind}, round ${n}`)
  // The counted send's own filing reservation is used, not ended by its 2 s timer (org/thread-filings.ts):
  // a warm send takes about 0.1 s. (The first, cold, warm-up of a run can take over 2 s; it is not held.)
  const unused = unusedFilingReservations()
  const counted = await personSend(kind, `Then the ${kind}, round ${n}`)
  expect(unusedFilingReservations() - unused, `${kind}: the counted send's filing reservation was used`).toBe(0)
  return counted
}

/** The first board's warm sends, made once for every case that reads them (each case can run alone). */
let firstSends: Promise<Record<Kind, Counted>> | null = null
function measured(): Promise<Record<Kind, Counted>> {
  firstSends ??= (async () => {
    const out = {} as Record<Kind, Counted>
    for (const kind of KINDS) out[kind] = await warmSend(kind, 1)
    console.log('send-before-store counted', JSON.stringify(out))
    return out
  })()
  return firstSends
}
/** How far a kind's reads may be from today's: half a pass of the first board (one pass more fails). */
const READS_SLACK = BOARD / 2

describe('a warm person\'s send, before its row is stored', () => {
  it('reads the files and the databases it reads today, and no more', async () => {
    const first = await measured()
    expect(Object.fromEntries(KINDS.map((k) => [k, first[k].io]))).toEqual(EXPECTED_IO)
  }, 120_000)

  it('reads the board as much as today', async () => {
    const first = await measured()
    for (const kind of KINDS) {
      expect(Math.abs(first[kind].reads - EXPECTED_READS[kind]), `${kind}: ${first[kind].reads} reads, today ${EXPECTED_READS[kind]}`).toBeLessThan(READS_SLACK)
    }
  }, 120_000)

  it('copies no more tasks than today', async () => {
    const first = await measured()
    for (const kind of KINDS) expect(first[kind].copies, `${kind}: tasks copied out to the send (today ${EXPECTED_COPIES[kind]})`).toBeLessThanOrEqual(EXPECTED_COPIES[kind])
  }, 120_000)

  it('keeps a Threads file it read across sends: the next send reads it only if it changed', async () => {
    const first = await measured()
    // The lead's team note read its worker's Threads file on the warm-up; nothing wrote it since.
    expect(first.lead.io['fs.stat org/threads/<worker>.json'], 'the lead asks the file\'s stamp').toBe(1)
    expect(first.lead.io['fs.readFile org/threads/<worker>.json'], 'and keeps what it read').toBeUndefined()
  }, 120_000)

  it('builds the org tree once a send: before the row is stored for a lead or the main agent, after it for a worker', async () => {
    const first = await measured()
    // After the row is stored the send keeps the user's ask for the team's lead (team-asks.ts noteTeamAsk,
    // never awaited there): run here as it runs there, awaited, once the sends above are settled.
    await allFilingsSettled()
    const after = {} as Record<Kind, number>
    for (const kind of KINDS) {
      const before = _orgTreeBuildsForTest()
      await noteTeamAsk(SID[kind], `One more word for the ${kind}`, `One more word for the ${kind}`, 'ui')
      after[kind] = _orgTreeBuildsForTest() - before
    }
    expect(Object.fromEntries(KINDS.map((k) => [k, first[k].trees + after[k]]))).toEqual({ worker: 1, lead: 1, main: 1 })
    expect(Object.fromEntries(KINDS.map((k) => [k, first[k].trees]))).toEqual({ worker: 0, lead: 1, main: 1 })
  }, 120_000)

  it('reads the board in one pass of its tasks, not one a project', async () => {
    const first = await measured()
    // Twice the tasks over the same projects: about twice the reads.
    await addTasksBulk(tasksFor(BOARD, PROJECTS, 'p', 2) as never)
    const twice = {} as Record<Kind, Counted>
    for (const kind of KINDS) twice[kind] = await warmSend(kind, 2)
    // A tenth more tasks, over new projects that make four times as many: about the same reads.
    await addTasksBulk(tasksFor(BOARD / 5, PROJECTS * 3, 'q', 3) as never)
    const spread = {} as Record<Kind, Counted>
    for (const kind of KINDS) spread[kind] = await warmSend(kind, 3)
    console.log('send-before-store reads', JSON.stringify({ first: KINDS.map((k) => first[k].reads), twice: KINDS.map((k) => twice[k].reads), spread: KINDS.map((k) => spread[k].reads) }))
    for (const kind of KINDS) {
      // What the store copies out does not grow with the board.
      expect(Math.max(twice[kind].copies, spread[kind].copies), `${kind}: copies on the larger boards`).toBeLessThanOrEqual(EXPECTED_COPIES[kind])
      expect(twice[kind].reads / first[kind].reads, `${kind}: twice the tasks`).toBeLessThan(2.3)
      expect(spread[kind].reads / twice[kind].reads, `${kind}: four times the projects`).toBeLessThan(1.3)
    }
  }, 360_000)
})

describe('a land that changes the server runs this file', () => {
  it('for a file this test never imports, anywhere under the watched tree', () => {
    for (const changed of [`${WATCHED}/core/a-file-added-tomorrow.ts`, `${WATCHED}/providers/deep/inside/another.ts`]) {
      expect(landReach(import.meta.filename, changed), changed).toBe('broad')
    }
  })
})

/**
 * Today's calls. Each read of the session record asks the store whether another connection wrote
 * (temp.session_rows_changed, data_version); each read of the task store asks data_version. The
 * existsSync rows are a test process's own: under vitest getDb checks its database file is still
 * there (lib/sqlite-wiped.ts), so they count getDb calls, not the disk a real send touches.
 */
const SESSION_READS = {
  'fs.existsSync sessions.sqlite': 48,
  'sql sessions.sqlite PRAGMA data_version': 12,
  'sql sessions.sqlite SELECT sid FROM temp.session_rows_changed': 12,
  'sql sessions.sqlite SELECT claude_session_id FROM sessions WHERE task_id = ?': 1,
}
const EXPECTED_IO: Record<Kind, Record<string, number>> = {
  worker: {
    ...SESSION_READS,
    // Its task keeps Threads, always with card lines and numbered requests (2026-12-25): one more look at its session's row.
    'fs.existsSync sessions.sqlite': 52,
    'sql sessions.sqlite PRAGMA data_version': 13,
    'sql sessions.sqlite SELECT sid FROM temp.session_rows_changed': 13,
    // Its session row, read from the database once.
    'sql sessions.sqlite SELECT * FROM sessions WHERE claude_session_id = ?': 1,
    'fs.existsSync tasks/tasks.sqlite': 9,
    'sql tasks.sqlite PRAGMA data_version': 9,
    // The ORG rules above it (org-rules-hint.ts), its lead's guidance (team-guidance-hint.ts), its Threads file (written by the warm-up's filing: read once, then kept by its stamp).
    'fs.readFile artifacts/nodes/<lead>/org-rules.md': 1,
    'fs.readFile artifacts/nodes/<main>/org-rules.md': 1,
    'fs.stat artifacts/nodes/<lead>/guidance.md': 1,
    'fs.stat org/threads/<worker>.json': 2,
    'fs.readFile org/threads/<worker>.json': 1,
  },
  lead: {
    ...SESSION_READS,
    'sql sessions.sqlite SELECT * FROM sessions WHERE claude_session_id = ?': 1,
    'fs.existsSync tasks/tasks.sqlite': 11,
    'sql tasks.sqlite PRAGMA data_version': 11,
    'fs.open config.yaml': 1,
    'fs.readFile artifacts/nodes/<lead>/org-rules.md': 1,
    'fs.readFile artifacts/nodes/<main>/org-rules.md': 1,
    'fs.stat artifacts/nodes/<main>/guidance.md': 1,
    'fs.stat org/threads/<lead>.json': 3,
    'fs.readFile org/threads/<lead>.json': 1,
    // Its team note (team-note.ts): what it was told, its team's asks, the asks kept per task, and the
    // worker's ask the worker's send kept (the user's ask; its thread kept since the warm-up read it).
    'fs.readFile org/team-notes.json': 1,
    'fs.readFile org/team-asks.json': 1,
    'fs.readdir user-asks': 1,
    'fs.readFile user-asks/<worker>.json': 1,
    'fs.stat org/threads/<worker>.json': 1,
  },
  main: {
    ...SESSION_READS,
    'fs.existsSync tasks/tasks.sqlite': 10,
    'sql tasks.sqlite PRAGMA data_version': 10,
    'fs.open config.yaml': 1,
    'fs.readFile artifacts/nodes/<main>/org-rules.md': 1,
    'fs.stat org/threads/<main>.json': 3,
    'fs.readFile org/threads/<main>.json': 1,
    // Its digest (org-store.ts): what it was told.
    'fs.readFile org/main-digest.json': 1,
  },
}
/** Today's copies (read at 694a71e9d7: the single tasks getTask copies out). Lower it when a lookup copies fewer; never raise it. */
const EXPECTED_COPIES: Record<Kind, number> = { worker: 7, lead: 6, main: 6 }
/** Today's reads of the board on the first board (2026-12-22; the lead's and Main's include their Brief's). */
const EXPECTED_READS: Record<Kind, number> = { worker: 7_684, lead: 48_995, main: 61_758 }
