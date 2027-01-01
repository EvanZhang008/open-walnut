/**
 * The Threads store's boot read (threads-sync.ts): a server's first read of every node has its rows
 * read on a worker thread and decoded on the loop a thread at a time.
 *
 *  - The data is the same: every node as the load in place read it (tests/helpers/threads-base-load.ts,
 *    the load as it was before the boot read), and the cache keeps for a write what that load kept.
 *  - Before a node's turn its read, write or export waits for that node only, and a node waited for
 *    is decoded before the rest: the wait is the node's own threads, however many nodes there are
 *    (counted in threads decoded, never in time).
 *  - A change of a node made here while the read is under way (a write, a file changed outside
 *    taken in, closed parents marked) leaves that node to itself: the snapshot never replaces it.
 *  - A read that fails, a reopened database and a stopping server end it, and each node loads in
 *    place as before.
 *  - With the experiment off, or the database given up at its making ready, it is never started: a
 *    crash's changes go out to their files as before.
 *  - A store larger than the cache's bound: a node with no room is not kept, and none is pushed out for it.
 *  - While the start's hold says the server before this one still runs it is not started, and each
 *    node used loads in place.
 *  - Another connection's commit after the read began (another process: a stopping server's last
 *    writes): no node the read kept stands in for the rows as they are now. The read ends, every
 *    entry that is still the read's goes, and each node loads in place; a write of ours after it
 *    writes over nothing of the other's. A read asks once a turn of the loop; a write asks anew
 *    inside its transaction and an export anew for its text, also in the turn of a read (held with
 *    every look at a file answered in a microtask, so nothing gives the loop a turn in between);
 *    and every node's version mark moves, so a reader that kept one asks again.
 *  - Whoever waits for a node of the read's last slice goes on a turn of the loop after it.
 *
 * That a server's start arms it, where, and with which hold, is held on a real startServer
 * (tests/core/org/threads-boot-read-start.test.ts) and on its source (threads-boot-arm.test.ts).
 *
 * What's real: the Threads database, threads-sync.ts, the worker thread's read. The worker's
 * answer goes through a gate here (held back after the rows were read, or failed), and the decode's
 * slice is set to a turn a thread where a test counts turns.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Database as OtherConnection } from 'bun:sqlite'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-boot-read'))

/** The worker's read: counted, failed on demand, or its answer held back once the rows were read (tests/helpers/read-worker-gate.ts). */
const worker = vi.hoisted(() => ({ calls: [], rows: [], fail: null, held: null }) as import('../../helpers/read-worker-gate.js').WorkerGate)
vi.mock('../../../src/lib/sqlite-read-worker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/sqlite-read-worker.js')>()
  const { gatedRead } = await import('../../helpers/read-worker-gate.js')
  return { ...actual, readOffThread: gatedRead(actual.readOffThread, worker) }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { withReadScope } from '../../../src/core/read-scope.js'
import { CLOSED_KEEP_MS, closedSinceMs, normalizeThreads, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb, markDirty, nodeRow, NODE_ROWS_PER_MESSAGE, replaceNode, setMeta, threadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb, writeThreadsLeftovers } from '../../../src/core/org/threads-backend.js'
import { GATEWAY_HUB_TIMEOUT_MS } from '../../../src/providers/gateway-core.js'
import { armThreadsBootRead, THREADS_BOOT_HOLD_MAX_MS, threadsBootReadArmed } from '../../../src/core/org/threads-boot-arm.js'
import * as sync from '../../../src/core/org/threads-sync.js'
import { LEGACY_SHAPE_READ, LEGACY_SHAPE_STORED, putLegacyThreadShapes } from '../../helpers/real-size-home.js'
import { holdWorker, resetWorker } from '../../helpers/read-worker-gate.js'
import { baseLoadNodes, type BaseLoad } from '../../helpers/threads-base-load.js'

const T0 = Date.now() - 2 * 86_400_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NO_FILE = { hash: null, mtime: null, size: null }
const on = () => true
const stats = () => sync._threadsLoadStatsForTesting()
const fileOf = (node: string) => path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`)
/** Turns of the loop: what a held read cannot use, and a free one would. */
const turns = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => { setImmediate(r) }) }

/** A node of `threads` threads, the first `closed` of them closed two days ago: two messages each, the second's answer the first's again (stored once). */
function node(name: string, threads = 4, closed = 0): ThreadsFile {
  const hex = Buffer.from(name).toString('hex').slice(0, 12)
  return normalizeThreads({
    version: 1, taskId: name,
    threads: Array.from({ length: threads }, (_, i) => ({
      id: `th-${hex}${i.toString(16).padStart(2, '0')}`, title: `Fence ${i} of the east field`, titled: true, state: i < closed ? 'answered' : 'pending',
      tasks: ['east-field'], tno: i + 1, createdAt: at(i), updatedAt: at(i + 3), reply: `Fence ${i}: 40 metres, \u6728\u6869 every two.`, replyAt: at(i + 3),
      ...(i < closed ? { closed: { how: 'acked', at: at(i + 4), by: 'human' } } : { watched: { at: at(i + 3), by: 'human' } }),
      messages: [
        {
          id: `tm-${i}-0`, at: at(i), text: `How long is fence ${i}?`, via: 'web', req: i * 2 + 1, round: 'A',
          answer: { text: `Fence ${i} is 40 metres.`, at: at(i + 1) }, answerFiled: `${at(i + 1)}:24`,
          replies: [{ name: 'A1', at: at(i + 1), filedAt: at(i + 1), kind: 'answer', text: `Fence ${i} is 40 metres.`, from: 'answer' }],
        },
        { id: `tm-${i}-1`, at: at(i + 2), text: 'And the gate?', via: 'chat', req: i * 2 + 2, reqNode: 'north-field', round: 'B', answer: { text: `Fence ${i} is 40 metres.`, at: at(i + 1) } },
        { id: `tm-${i}-2`, at: at(i + 3), text: 'ok, thanks', via: 'chat', reactsTo: { req: i * 2 + 2, reqNode: 'north-field' } },
      ],
    })),
  }, name)
}

/** node(name, 5, 2) with an open thread under each closed one, which the pass over closed threads marks once their week is over. */
function nodeWithParents(name: string): ThreadsFile {
  const file = node(name, 5, 2), [a, b] = file.threads
  const under = (i: number, parent: string) => { file.threads[i] = { ...file.threads[i]!, branchOf: { id: parent, by: 'human', at: at(20), via: 'moved' } } }
  under(2, a!.id)
  under(3, b!.id)
  return file
}

/** The third of `name`'s five threads, closed eight days ago. */
const PAST_WEEK = 2
/**
 * A node of five threads, the third closed eight days ago: past its week, so no load reads it, and
 * its row keeps its place. The places a load finds then have a gap
 * (0, 1, 3, 4), which is what a write compares its own places with.
 */
function nodePastWeek(name: string): ThreadsFile {
  const file = node(name, 5)
  const { watched: _watched, ...t } = file.threads[PAST_WEEK]!
  file.threads[PAST_WEEK] = { ...t, state: 'answered', closed: { how: 'acked', at: new Date(Date.now() - 8 * 86_400_000).toISOString(), by: 'human' } }
  return file
}

/** A home holding `files`, as a home that runs on the database, then a restart. */
async function home(files: ThreadsFile[], after?: () => Promise<void> | void): Promise<void> {
  // The files the test before still writes are written first: none lands in the new home.
  await sync.flushThreadsExports()
  sync._forgetThreadsSyncForTesting()
  closeThreadsDb()
  await fsp.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true })
  _resetThreadsBackendForTesting(true)
  const h = threadsDb()
  h.transaction(() => {
    for (const f of files) replaceNode(f.taskId, f, NO_FILE)
    setMeta('imported_at', at(0))
  })()
  await after?.()
  await restart()
}

/** A restart after a clean stop (every changed node in its file): nothing kept in memory, a new connection, the database ready. */
async function restart(): Promise<void> {
  await sync.flushThreadsExports()
  sync._forgetThreadsSyncForTesting()
  closeThreadsDb()
  _resetThreadsBackendForTesting(true)
  resetWorker(worker)
  expect(await useThreadsDb()).toBe(true)
}

const base = (...nodes: string[]): Map<string, BaseLoad> => baseLoadNodes(threadsDbPath(), nodes)
const untilOf = (file: ThreadsFile): number => file.threads.reduce((until, t) => { const ms = closedSinceMs(t); return ms === null ? until : Math.min(until, ms + CLOSED_KEEP_MS) }, Infinity)
/** A step that adds his message to the node's first thread. */
const addMessage = (cur: ThreadsFile): ThreadsFile => ({
  ...cur,
  threads: cur.threads.map((t, i) => (i === 0 ? { ...t, updatedAt: at(900), messages: [...t.messages, { id: 'tm-new', at: at(900), text: 'One more thing: the stile.', via: 'web' as const }] } : t)),
})
const rowsOf = (name: string) => ({
  threads: threadsDb().prepare('SELECT id, pos, state, closed, closed_at, created_at, updated_at, body FROM threads WHERE node = ? ORDER BY id').all(name),
  messages: threadsDb().prepare('SELECT thread_id, seq, id, at, body FROM thread_messages WHERE node = ? ORDER BY thread_id, seq').all(name),
})

/**
 * Another process's write, on a connection of its own: one more message at the end of `name`'s
 * first thread and that thread's body with its new time, in one commit, as a server files a reply.
 */
function writeFromOutside(name: string, id = 'tm-other'): void {
  const other = new OtherConnection(threadsDbPath(), { readwrite: true, create: false })
  try {
    other.exec('PRAGMA busy_timeout = 5000')
    const head = other.query('SELECT id, body FROM threads WHERE node = ? ORDER BY pos LIMIT 1').get(name) as { id: string; body: string }
    const seq = (other.query('SELECT COUNT(*) AS n FROM thread_messages WHERE node = ? AND thread_id = ?').get(name, head.id) as { n: number }).n
    other.transaction(() => {
      other.query('INSERT INTO thread_messages (node, thread_id, seq, id, at, body) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, head.id, seq, id, at(800), JSON.stringify({ id, at: at(800), text: 'Filed by the server before this one.', via: 'web' }))
      other.query('UPDATE threads SET updated_at = ?, body = ? WHERE node = ? AND id = ?')
        .run(at(800), JSON.stringify({ ...(JSON.parse(head.body) as object), updatedAt: at(800) }), name, head.id)
    })()
  } finally {
    other.close()
  }
}
/** The ids of the messages of `name`'s first thread, read from the file on a connection of its own. */
const firstThreadIds = (name: string): string[] => base(name).get(name)!.file.threads[0]!.messages.map((m) => m.id)
const saidWarn = (warn: { mock: { calls: unknown[][] } }, start: string) => warn.mock.calls.filter((c) => String(c[0]).startsWith(start))
const OTHER_WROTE = 'org threads: another connection wrote the database after the read of every node off the loop thread began'
const WAITED = 'org threads: a read or write of a node waited for the read of every node off the loop thread'

/**
 * The store's look at a node's file answered at once (the same answer, read synchronously): the
 * look then ends in a microtask, so a read, a write or an export goes from its start to its use of
 * the cache with no turn of the loop in between. What a test needs to put a commit of another
 * connection between two uses of one turn.
 */
function fileChecksInOneTurn(): void {
  vi.spyOn(fsp, 'stat').mockImplementation((async (p: Parameters<typeof fs.statSync>[0]) => fs.statSync(p)) as typeof fsp.stat)
}

const NODES = ['field-a', 'field-b', 'field-c', 'field-d', 'field-e']

beforeEach(() => {
  vi.restoreAllMocks()
})
afterEach(() => {
  resetWorker(worker)
  sync._setThreadsBootReadSliceForTesting(undefined)
  sync._setThreadsCacheBoundForTesting(undefined)
  sync._setThreadsSlowBootWaitForTesting(undefined)
})
afterAll(async () => {
  sync._forgetThreadsSyncForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the same data', () => {
  it('every node read through the boot read is the node as the load in place read it, the shapes a load fixes included, and the cache keeps what that load kept', async () => {
    await home([...NODES.map((n, i) => node(n, 4 + i, i)), node('field-old', 6, 2), nodePastWeek('field-week')], () => putLegacyThreadShapes('field-old'))
    const names = [...NODES, 'field-old', 'field-week', 'field-none']
    const want = base(...names)
    // The fixture holds a row no load reads: a thread closed past its week, its row still at its place, in the middle of its node.
    const stored = threadsDb().prepare('SELECT id, pos, closed, closed_at FROM threads WHERE node = ? ORDER BY pos').all('field-week') as Array<{ id: string; pos: number; closed: number; closed_at: number | null }>
    expect(stored.map((r) => r.pos)).toEqual([0, 1, 2, 3, 4])
    expect(stored[PAST_WEEK]!.closed).toBe(1)
    expect(stored[PAST_WEEK]!.closed_at).toBeLessThan(Date.now() - CLOSED_KEEP_MS)
    expect(want.get('field-week')!.pos).toEqual([0, 1, 3, 4])
    expect(want.get('field-week')!.file.threads.map((t) => t.id)).not.toContain(stored[PAST_WEEK]!.id)
    armThreadsBootRead()
    for (const name of names) expect(await sync.dbReadThreads(name), name).toStrictEqual(want.get(name)!.file)
    await sync._threadsBootReadInFlightForTesting()
    expect(worker.calls).toEqual([{ deadlineMs: sync.THREADS_BOOT_READ_DEADLINE_MS, chunkRows: NODE_ROWS_PER_MESSAGE }])
    // The worker read the rows a load reads and no other: neither the thread past its week nor its messages.
    const count = (sql: string, ...args: unknown[]): number => (threadsDb().prepare(sql).get(...(args as [])) as { n: number }).n
    expect(worker.rows).toEqual([[
      count('SELECT COUNT(*) AS n FROM threads') - 1,
      count('SELECT COUNT(*) AS n FROM thread_messages') - count('SELECT COUNT(*) AS n FROM thread_messages WHERE node = ? AND thread_id = ?', 'field-week', stored[PAST_WEEK]!.id),
    ]])
    expect(count('SELECT COUNT(*) AS n FROM thread_messages WHERE node = ? AND thread_id = ?', 'field-week', stored[PAST_WEEK]!.id)).toBeGreaterThan(0)
    // No node with rows was loaded in place (the one with none is: the worker's rows hold nothing of it).
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 7, left: 0, over: 0, failed: 0, inPlace: 1 })
    for (const name of [...NODES, 'field-old', 'field-week']) {
      const entry = sync._threadsCacheEntryForTesting(name)!
      expect(entry.texts, name).toEqual(want.get(name)!.texts)
      expect(entry.pos, name).toEqual(want.get(name)!.pos)
      expect(entry.until, name).toBe(untilOf(want.get(name)!.file))
    }
    // The fixture holds the five shapes, and no reader gets one.
    const raw = threadsDb().prepare('SELECT body FROM threads WHERE node = ? UNION ALL SELECT body FROM thread_messages WHERE node = ?').pluck().all('field-old', 'field-old') as string[]
    expect(raw.filter((b) => LEGACY_SHAPE_STORED.test(b)).length).toBe(5)
    expect(JSON.stringify(await sync.dbReadThreads('field-old'))).not.toMatch(LEGACY_SHAPE_READ)
    // The requests' fields are where they were.
    const first = (await sync.dbReadThreads('field-a')).threads[0]!
    expect(first.tno).toBe(1)
    expect(first.messages.map((m) => [m.req, m.reqNode, m.round, m.replies?.length, m.reactsTo, m.answerFiled !== undefined]))
      .toEqual([[1, undefined, 'A', 1, undefined, true], [2, 'north-field', 'B', undefined, undefined, false], [undefined, undefined, undefined, undefined, { req: 2, reqNode: 'north-field' }, false]])
    // The second message's answer was stored once and reads back whole.
    expect(first.messages[1]!.answer).toEqual(first.messages[0]!.answer)
  })

  it('a pass after it parses nothing again: each node\'s view is the one the boot read made', async () => {
    await home(NODES.map((n) => node(n)))
    armThreadsBootRead()
    const views = []
    for (const name of NODES) views.push(await sync.dbReadThreads(name))
    await sync._threadsBootReadInFlightForTesting()
    const parses = sync._threadViewParsesForTesting()
    for (const [i, name] of NODES.entries()) expect(await sync.dbReadThreads(name)).toBe(views[i])
    expect(sync._threadViewParsesForTesting()).toBe(parses)
    expect(stats().inPlace).toBe(0)
  })

  it('a write after the boot read gets the node a write after a read in place got, writes the same rows, and writes nothing when nothing changed', async () => {
    // Two nodes holding the same threads: one written after the boot read, one after a read in place.
    const twin = (name: string): ThreadsFile => ({ ...node('field-twin', 6, 2), taskId: name })
    await home([twin('field-x'), twin('field-y'), node('field-z')], async () => { await putLegacyThreadShapes('field-x', at(600)); await putLegacyThreadShapes('field-y', at(600)) })
    const want = base('field-x').get('field-x')!

    armThreadsBootRead()
    await sync.dbReadThreads('field-x')
    await sync._threadsBootReadInFlightForTesting()
    let seen = ''
    expect(await sync.dbMutateThreads('field-x', (cur) => { seen = JSON.stringify(cur.threads); return cur }, on)).toBe(true)
    expect(seen).toBe(`[${want.texts.join(',')}]`)
    expect(nodeRow('field-x')?.dirty).toBe(false)
    expect(base('field-x').get('field-x')!.texts).toEqual(want.texts)
    await sync.dbMutateThreads('field-x', addMessage, on)
    expect(stats().inPlace).toBe(0)

    await restart()
    await sync.dbReadThreads('field-y')
    let seenInPlace = ''
    await sync.dbMutateThreads('field-y', (cur) => { seenInPlace = JSON.stringify(cur.threads); return cur }, on)
    expect(nodeRow('field-y')?.dirty).toBe(false)
    await sync.dbMutateThreads('field-y', addMessage, on)
    expect(stats()).toMatchObject({ bootReads: 0, inPlace: 1 })

    expect(seenInPlace).toBe(seen)
    expect(rowsOf('field-x')).toEqual(rowsOf('field-y'))
    expect(JSON.stringify(rowsOf('field-x'))).toContain('One more thing: the stile.')
  })

  it('a write that is a node\'s first use at a start is made from the cache: the older shapes stay in the rows it does not write, where a write that loads the node itself stores them all again, and both read back the same', async () => {
    const twin = (name: string): ThreadsFile => ({ ...node('field-twin', 6, 2), taskId: name })
    await home([twin('field-v'), twin('field-w'), node('field-z')], async () => { await putLegacyThreadShapes('field-v', at(600)); await putLegacyThreadShapes('field-w', at(600)) })
    /** How many of the node's rows still hold an older shape. */
    const older = (name: string): number => (threadsDb().prepare('SELECT body FROM threads WHERE node = ? UNION ALL SELECT body FROM thread_messages WHERE node = ?').pluck().all(name, name) as string[])
      .filter((b) => LEGACY_SHAPE_STORED.test(b)).length
    expect([older('field-v'), older('field-w')]).toEqual([5, 5])

    // As a server, and nothing read the node before: the write waits for the node's turn in the boot
    // read and is made from the cache, as a write after a read is. It writes the thread it changed
    // (and of that one only the rows whose text changed), so every older shape is still stored.
    armThreadsBootRead()
    await sync.dbMutateThreads('field-v', addMessage, on)
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ bootReads: 1, inPlace: 0 })
    expect(older('field-v')).toBe(5)

    // No server, and nothing read the node before: the write loads the node itself, finds every thread
    // that reads otherwise than its rows hold it changed, and stores those again.
    await restart()
    await sync.dbMutateThreads('field-w', addMessage, on)
    expect(stats()).toMatchObject({ bootReads: 0, inPlace: 1 })
    expect(older('field-w')).toBe(0)

    // Read back after a restart, the two nodes hold the same threads, field by field, and no older shape.
    await restart()
    const v = await sync.dbReadThreads('field-v')
    const w = await sync.dbReadThreads('field-w')
    expect(v.threads).toStrictEqual(w.threads)
    expect(v.threads[0]!.messages.at(-1)!.id).toBe('tm-new')
    expect(JSON.stringify(v)).not.toMatch(LEGACY_SHAPE_READ)
    expect(JSON.stringify(w)).not.toMatch(LEGACY_SHAPE_READ)
  })
})

describe('who starts it', () => {
  it('a process that is no server loads each node in place, with no worker', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    for (const name of NODES) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    expect(worker.calls).toEqual([])
    expect(stats()).toMatchObject({ bootReads: 0, seeded: 0, inPlace: NODES.length })
  })

  it('a server\'s start arms it once: the first read starts it, and a second start reads again and keeps what the cache holds', async () => {
    await home(NODES.map((n) => node(n)))
    armThreadsBootRead()
    expect(threadsBootReadArmed()).toBe(true)
    const first = await sync.dbReadThreads('field-c')
    expect(threadsBootReadArmed()).toBe(false)
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 5, decoded: 20 })
    armThreadsBootRead()
    expect(await sync.dbReadThreads('field-c')).toBe(first)
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ bootReads: 2, seeded: 5, decoded: 20, left: 5, inPlace: 0 })
  })

  it('while the start\'s hold says the server before this one still runs, no read of every node starts and each node used loads in place; once it is gone the next use starts the read', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    const info = vi.spyOn(log.task, 'info')
    let runs = true
    armThreadsBootRead({ holdWhile: () => runs })
    expect(await sync.dbReadThreads('field-a')).toStrictEqual(want.get('field-a')!.file)
    expect(await sync.dbMutateThreads('field-b', addMessage, on)).toBe(true)
    await sync.flushThreadsExports()
    expect(worker.calls).toEqual([])
    expect(stats()).toMatchObject({ bootReads: 0, seeded: 0, inPlace: 2 })
    expect(stats().held).toBeGreaterThanOrEqual(2)
    expect(threadsBootReadArmed()).toBe(true)
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('org threads: the server this one took over from still runs')).length).toBe(1)
    // It is gone: the next use of a node starts the read, and the two nodes loaded in place stay as they are.
    runs = false
    expect(await sync.dbReadThreads('field-c')).toStrictEqual(want.get('field-c')!.file)
    await sync._threadsBootReadInFlightForTesting()
    expect(worker.calls.length).toBe(1)
    expect(threadsBootReadArmed()).toBe(false)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 3, left: 2, inPlace: 2, stale: 0 })
    expect((await sync.dbReadThreads('field-b')).threads[0]!.messages.at(-1)!.id).toBe('tm-new')
    expect(await sync.dbReadThreads('field-e')).toStrictEqual(want.get('field-e')!.file)
    expect(stats().inPlace).toBe(2)
  })

  it('a hold that outlasts its bound gives the read up for this start: every node loads in place, said once, with how long it held, the start\'s word on who held it and the loads in place so far', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    const warn = vi.spyOn(log.task, 'warn')
    let runs = true
    let asked = 0
    armThreadsBootRead({ holdWhile: () => runs, heldBy: () => { asked++; return { peerPid: 4242, peerAnswers: runs } } })
    // Two nodes used inside the bound: each loads in place, and nothing is said of who holds.
    for (const name of ['field-d', 'field-e']) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    expect(asked).toBe(0)
    const late = Date.now() + THREADS_BOOT_HOLD_MAX_MS + 1_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(late)
    try {
      expect(await sync.dbReadThreads('field-a')).toStrictEqual(want.get('field-a')!.file)
    } finally {
      clock.mockRestore()
    }
    expect(threadsBootReadArmed()).toBe(false)
    // Gone at last: nothing is armed any more.
    runs = false
    for (const name of NODES) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    expect(worker.calls).toEqual([])
    expect(stats()).toMatchObject({ bootReads: 0, seeded: 0, inPlace: NODES.length })
    const said = saidWarn(warn, 'org threads: the server this one took over from still runs after the wait for it')
    expect(said.length).toBe(1)
    expect(asked).toBe(1)
    // The two loads before the give-up; the node whose use gave up loads after the line.
    expect(said[0]![1]).toMatchObject({ node: 'field-a', peerPid: 4242, peerAnswers: true, loadsInPlace: 2, usesHeld: 2 })
    expect((said[0]![1] as { heldMs: number }).heldMs).toBeGreaterThanOrEqual(THREADS_BOOT_HOLD_MAX_MS)
  })

  it('a start that cannot ask the database for its data version starts no read, says so, and each node loads in place', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    const warn = vi.spyOn(log.task, 'warn')
    const pragma = vi.spyOn(threadsDb(), 'pragma').mockImplementationOnce(() => { throw new Error('disk I/O error') })
    armThreadsBootRead()
    expect(await sync.dbReadThreads('field-a')).toStrictEqual(want.get('field-a')!.file)
    pragma.mockRestore()
    expect(threadsBootReadArmed()).toBe(false)
    expect(worker.calls).toEqual([])
    expect(stats()).toMatchObject({ bootReads: 0, failed: 1, seeded: 0, inPlace: 1 })
    const said = saidWarn(warn, 'org threads: the read of every node off the loop thread was not started, the database could not be asked')
    expect(said.length).toBe(1)
    expect(said[0]![1]).toEqual({ error: 'disk I/O error' })
    for (const name of NODES) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    expect(stats().inPlace).toBe(NODES.length)
  })
})

describe('with the experiment off', () => {
  it('a crash\'s changes go out to their file by a load in place, as before: no read of every node starts, and the arm stays for a database that is used', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    // A crash: the node's change is in the database and not in its file. The experiment is then turned off, and the server starts.
    markDirty('field-e')
    sync._forgetThreadsSyncForTesting()
    closeThreadsDb()
    _resetThreadsBackendForTesting(false)
    armThreadsBootRead()
    await writeThreadsLeftovers()
    expect(JSON.parse(await fsp.readFile(fileOf('field-e'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(want.get('field-e')!.file)))
    expect(nodeRow('field-e')?.dirty).toBe(false)
    // The one node loaded in place, no worker, and nothing kept of the nodes nobody reads.
    expect(worker.calls).toEqual([])
    expect(stats()).toMatchObject({ bootReads: 0, seeded: 0, inPlace: 1 })
    expect(sync._threadsBootReadInFlightForTesting()).toBeNull()
    for (const name of NODES.filter((n) => n !== 'field-e')) expect(sync._threadsCacheEntryForTesting(name), name).toBeUndefined()
    expect(threadsBootReadArmed()).toBe(true)

    // Turned on in the same process: the first read of a node starts the read of every node.
    _resetThreadsBackendForTesting(true)
    expect(await useThreadsDb()).toBe(true)
    expect(await sync.dbReadThreads('field-a')).toStrictEqual(want.get('field-a')!.file)
    await sync._threadsBootReadInFlightForTesting()
    expect(worker.calls.length).toBe(1)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 4, left: 1, inPlace: 1 })
  })
})

describe('with the experiment on and the database given up', () => {
  it('a making ready that failed sends a crash\'s changes to their file by a load in place: no read of every node starts', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    // A crash: the node's change is in the database and not in its file. Then the server starts.
    markDirty('field-e')
    sync._forgetThreadsSyncForTesting()
    closeThreadsDb()
    _resetThreadsBackendForTesting(true)
    // The making ready fails at its first look for the nodes a crash left, once: the database is given up for this open.
    const h = threadsDb()
    const prepare = h.prepare.bind(h)
    let failed = 0
    vi.spyOn(h, 'prepare').mockImplementation(((sql: string) => {
      if (failed === 0 && /FROM thread_nodes WHERE dirty = 1/.test(sql)) { failed++; throw new Error('database is locked') }
      return prepare(sql)
    }) as typeof h.prepare)
    const warn = vi.spyOn(log.task, 'warn')
    armThreadsBootRead()
    expect(await useThreadsDb()).toBe(false)
    expect(failed).toBe(1)
    expect(saidWarn(warn, 'org threads: the database is not used; Threads stay in their JSON files').length).toBe(1)
    // The crash's node went out to its file, loaded in place: no worker, and nothing kept of the nodes nobody reads.
    expect(JSON.parse(await fsp.readFile(fileOf('field-e'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(want.get('field-e')!.file)))
    expect(nodeRow('field-e')?.dirty).toBe(false)
    expect(worker.calls).toEqual([])
    expect(stats()).toMatchObject({ bootReads: 0, seeded: 0, inPlace: 1 })
    expect(sync._threadsBootReadInFlightForTesting()).toBeNull()
    for (const name of NODES.filter((n) => n !== 'field-e')) expect(sync._threadsCacheEntryForTesting(name), name).toBeUndefined()
  })
})

describe('a store larger than the cache\'s bound', () => {
  it('the nodes are decoded biggest first, one with no room left is not kept, and no node is pushed out for it: the one a reader was given first stays', async () => {
    const sizes: Array<[string, number]> = [['plot-02', 2], ['plot-04', 4], ['plot-06', 6], ['plot-08', 8], ['plot-10', 10], ['plot-12', 12]]
    await home(sizes.map(([name, threads]) => node(name, threads)))
    const want = base(...sizes.map(([name]) => name))
    const chars = (name: string): number => want.get(name)!.texts.reduce((sum, t) => sum + t.length, 0)
    // Room for the four biggest, and one char short of the smallest beside them.
    sync._setThreadsCacheBoundForTesting(chars('plot-12') + chars('plot-10') + chars('plot-08') + chars('plot-06') + chars('plot-02') - 1)
    const warn = vi.spyOn(log.task, 'warn')
    const held = holdWorker(worker)
    armThreadsBootRead()
    // A reader waits for a node of the middle: it goes into the cache first, the place the bound empties first.
    const read = sync.dbReadThreads('plot-06')
    await held.snapshot
    held.release()
    expect(await read).toStrictEqual(want.get('plot-06')!.file)
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: 4, over: 2, inPlace: 0 })
    expect(stats().order).toEqual(['plot-06', 'plot-12', 'plot-10', 'plot-08'])
    for (const name of ['plot-06', 'plot-08', 'plot-10', 'plot-12']) expect(sync._threadsCacheEntryForTesting(name), name).toBeDefined()
    for (const name of ['plot-02', 'plot-04']) expect(sync._threadsCacheEntryForTesting(name), name).toBeUndefined()
    const said = warn.mock.calls.filter((c) => String(c[0]).startsWith('org threads: the store is larger than the cache of loaded nodes'))
    expect(said.length).toBe(1)
    expect(said[0]![1]).toMatchObject({ nodes: 2, chars: chars('plot-02') + chars('plot-04') })
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('org threads: the cache of loaded nodes is full'))).toEqual([])

    // A kept node reads from the cache. A node left out reads the same by a load in place, which
    // pushes the node used longest ago out, and that is said.
    expect(await sync.dbReadThreads('plot-12')).toStrictEqual(want.get('plot-12')!.file)
    expect(stats().inPlace).toBe(0)
    expect(await sync.dbReadThreads('plot-02')).toStrictEqual(want.get('plot-02')!.file)
    expect(stats().inPlace).toBe(1)
    const full = warn.mock.calls.filter((c) => String(c[0]).startsWith('org threads: the cache of loaded nodes is full'))
    expect(full.length).toBe(1)
    expect(full[0]![1]).toMatchObject({ for: 'plot-02', letGo: 1 })
  })
})

describe('before a node\'s turn', () => {
  it('a read waits for its node, then gets it whole', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base('field-d').get('field-d')!
    const held = holdWorker(worker)
    armThreadsBootRead()
    let answered = false
    const read = sync.dbReadThreads('field-d').then((file) => { answered = true; return file })
    await held.snapshot
    await turns(5)
    expect(answered).toBe(false)
    expect(stats()).toMatchObject({ seeded: 0, inPlace: 0 })
    held.release()
    expect(await read).toStrictEqual(want.file)
    expect(stats().inPlace).toBe(0)
  })

  it('a write waits for its node: its step gets every thread, and the rows after it are whole', async () => {
    await home(NODES.map((n) => node(n, 5, 1)))
    const before = base('field-b').get('field-b')!
    const held = holdWorker(worker)
    armThreadsBootRead()
    let got: string[] | null = null
    const write = sync.dbMutateThreads('field-b', (cur) => { got = cur.threads.map((t) => JSON.stringify(t)); return addMessage(cur) }, on)
    await held.snapshot
    await turns(5)
    expect(got).toBeNull()
    held.release()
    expect(await write).toBe(true)
    // The step read the node from the cache, whole: every thread, as the load in place read it.
    expect(got).toEqual(before.texts)
    expect(stats().inPlace).toBe(0)
    const after = base('field-b').get('field-b')!
    expect(after.file.threads.map((t) => t.id)).toEqual(before.file.threads.map((t) => t.id))
    expect(after.file.threads[0]!.messages.map((m) => m.id)).toEqual([...before.file.threads[0]!.messages.map((m) => m.id), 'tm-new'])
    expect(after.texts.slice(1)).toEqual(before.texts.slice(1))
    // And what a reader gets next is what is stored.
    expect(await sync.dbReadThreads('field-b')).toEqual(after.file)
  })

  it('an export of a node a crash left dirty waits for its node, and loads nothing in place', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base('field-e').get('field-e')!
    // A crash: the node's change is in the database and not in its file.
    markDirty('field-e')
    // A start: armed first, then the store made ready, which sends the dirty node to its file.
    sync._forgetThreadsSyncForTesting()
    closeThreadsDb()
    _resetThreadsBackendForTesting(true)
    const held = holdWorker(worker)
    armThreadsBootRead()
    expect(await useThreadsDb()).toBe(true)
    await held.snapshot
    await turns(5)
    expect(stats()).toMatchObject({ bootReads: 1, inPlace: 0 })
    await expect(fsp.access(fileOf('field-e'))).rejects.toThrow()
    held.release()
    await sync.flushThreadsExports()
    expect(JSON.parse(await fsp.readFile(fileOf('field-e'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(want.file)))
    expect(nodeRow('field-e')?.dirty).toBe(false)
    expect(stats().inPlace).toBe(0)
  })

  it.each([6, 12])('a node waited for is decoded before the rest: with %i nodes its reader waits for its own threads only', async (count) => {
    const names = Array.from({ length: count }, (_, i) => `plot-${String(i).padStart(2, '0')}`)
    await home(names.map((n) => node(n, 3)))
    // A turn of the loop after every thread, and each file check made before the read asks: what is counted is the decode alone.
    sync._setThreadsBootReadSliceForTesting(0)
    const last = names[names.length - 1]!
    const held = holdWorker(worker)
    armThreadsBootRead()
    const waited = await withReadScope(async () => {
      await sync.dbPrefetchFileChecks([names[1]!, last])
      const read = sync.dbReadThreads(last).then(() => stats())
      await held.snapshot
      held.release()
      const atLast = await read
      // Asked while the read is under way, with every node between them still to decode: it goes next.
      const atSecond = await sync.dbReadThreads(names[1]!).then(() => stats())
      return { atLast, atSecond }
    })
    expect({ decoded: waited.atLast.decoded, order: waited.atLast.order }).toEqual({ decoded: 3, order: [last] })
    expect({ decoded: waited.atSecond.decoded, order: waited.atSecond.order }).toEqual({ decoded: 6, order: [last, names[1]] })
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: count, decoded: count * 3, inPlace: 0 })
    // The rest biggest first, and these are all one size: in node order.
    expect(stats().order.slice(2)).toEqual(names.filter((n) => n !== last && n !== names[1]))
  })
})

describe('whoever waits for a node of the read\'s last slice', () => {
  it('goes on one turn of the loop after that slice, not in the slice\'s own hold', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    // One slice for the whole decode. Its gate runs right before it, in the same turn: an immediate
    // set there has run once a turn of the loop passed after the slice began.
    let slices = 0
    let turnAfterSlice = false
    sync._setThreadsBootReadSliceForTesting(60_000, async () => { slices++; setImmediate(() => { turnAfterSlice = true }) })
    // The reader's own look at its file ends in a microtask, so it goes on in the turn it is let go in.
    fileChecksInOneTurn()
    armThreadsBootRead()
    const got = await sync.dbReadThreads('field-c')
    const wentOnATurnLater = turnAfterSlice
    expect(got).toStrictEqual(want.get('field-c')!.file)
    expect(wentOnATurnLater).toBe(true)
    await sync._threadsBootReadInFlightForTesting()
    expect(slices).toBe(1)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 5, inPlace: 0 })
  })
})

describe('a node changed here while the read is under way is left to itself', () => {
  it('a write already under way when the read starts', async () => {
    await home(NODES.map((n) => node(n)))
    // The write's file check is held, so its transaction lands after the worker read its rows.
    let letGo!: () => void
    const check = new Promise<void>((r) => { letGo = r })
    const stat = fsp.stat.bind(fsp)
    vi.spyOn(fsp, 'stat').mockImplementation((async (p: Parameters<typeof fsp.stat>[0], ...rest: unknown[]) => {
      if (String(p) === fileOf('field-b')) await check
      return (stat as (...a: unknown[]) => unknown)(p, ...rest)
    }) as never)
    const write = sync.dbMutateThreads('field-b', addMessage, on)
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-a')
    await held.snapshot
    letGo()
    expect(await write).toBe(true)
    held.release()
    await read
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: 4, left: 1 })
    expect(stats().order).not.toContain('field-b')
    const stored = base('field-b').get('field-b')!
    expect(sync._threadsCacheEntryForTesting('field-b')!.texts).toEqual(stored.texts)
    const got = await sync.dbReadThreads('field-b')
    expect(got).toEqual(stored.file)
    expect(got.threads[0]!.messages.at(-1)!.id).toBe('tm-new')
  })

  it('a file changed outside, taken in', async () => {
    await home(NODES.map((n) => node(n)))
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-a')
    await held.snapshot
    const outside = node('field-c', 2)
    await fsp.mkdir(path.dirname(fileOf('field-c')), { recursive: true })
    await fsp.writeFile(fileOf('field-c'), JSON.stringify(outside))
    await sync.syncFromJson('field-c')
    held.release()
    await read
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: 4, left: 1 })
    const got = await sync.dbReadThreads('field-c')
    expect(got.threads.length).toBe(2)
    expect(got).toEqual(base('field-c').get('field-c')!.file)
  })

  it('the closed parents marked by the pass', async () => {
    await home(NODES.map(nodeWithParents))
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-a')
    await held.snapshot
    expect(await sync.dbMarkParents('field-d', Date.now() + 30 * 86_400_000)).toBe(2)
    held.release()
    await read
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: 4, left: 1 })
    const got = await sync.dbReadThreads('field-d')
    expect(got.threads.length).toBe(5)
    expect(got.threads.filter((t) => t.holds)).toHaveLength(2)
    expect(got).toStrictEqual(base('field-d').get('field-d')!.file)
  })

  it('while the rows are decoded: a node half decoded that the pass over closed threads changes is dropped whole, and a write of a node not yet decoded waits for it and gets it next', async () => {
    const names = ['plot-a', 'plot-b', 'plot-c', 'plot-d']
    await home(names.map(nodeWithParents))
    const before = base(...names)
    // A turn of the loop after every thread, and the decode held before its fourth: plot-a, first in node order, has three of its five.
    let slices = 0
    let reached!: () => void
    let letOn!: () => void
    const atFourth = new Promise<void>((r) => { reached = r })
    const hold = new Promise<void>((r) => { letOn = r })
    sync._setThreadsBootReadSliceForTesting(0, async () => { if (++slices === 4) { reached(); await hold } })
    armThreadsBootRead()
    // Started by a read of a node with no thread: nobody waits for a node, so the decode goes in node order.
    expect((await sync.dbReadThreads('plot-none')).threads).toEqual([])
    await atFourth
    expect(stats()).toMatchObject({ decoded: 3, seeded: 0 })
    // The pass marks plot-a's two closed threads, both among the three decoded.
    expect(await sync.dbMarkParents('plot-a', Date.now() + 30 * 86_400_000)).toBe(2)
    // A write of plot-c, which the decode has not come to.
    let got: string[] | null = null
    const write = sync.dbMutateThreads('plot-c', (cur) => { got = cur.threads.map((t) => JSON.stringify(t)); return addMessage(cur) }, on)
    await turns(5)
    expect(got).toBeNull()
    letOn()
    expect(await write).toBe(true)
    expect(got).toEqual(before.get('plot-c')!.texts)
    await sync._threadsBootReadInFlightForTesting()
    // plot-c went next, and plot-a never went in from the snapshot: its three decoded threads went with it.
    expect(stats()).toMatchObject({ seeded: 3, left: 1, decoded: 3 + 15 })
    expect(stats().order).toEqual(['plot-c', 'plot-b', 'plot-d'])
    const a = await sync.dbReadThreads('plot-a')
    expect(a.threads.length).toBe(5)
    expect(a.threads.filter((t) => t.holds)).toHaveLength(2)
    expect(a).toEqual(base('plot-a').get('plot-a')!.file)
    expect((await sync.dbReadThreads('plot-c')).threads[0]!.messages.at(-1)!.id).toBe('tm-new')
    expect(await sync.dbReadThreads('plot-b')).toStrictEqual(before.get('plot-b')!.file)
  })
})

describe('a boot read that does not finish', () => {
  it('the worker\'s read fails while a read waits: each node loads in place, the same data, with one warning that says how long it waited', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    const warn = vi.spyOn(log.task, 'warn')
    const held = holdWorker(worker)
    worker.fail = new Error('the database read did not finish in 15000 ms')
    armThreadsBootRead()
    let answered = false
    const read = sync.dbReadThreads('field-a').then((file) => { answered = true; return file })
    await held.snapshot
    await turns(5)
    expect(answered).toBe(false)
    held.release()
    expect(await read).toStrictEqual(want.get('field-a')!.file)
    for (const name of NODES) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    expect(stats()).toMatchObject({ bootReads: 1, failed: 1, seeded: 0, inPlace: NODES.length })
    const said = warn.mock.calls.filter((c) => String(c[0]).startsWith('org threads: the read of every node off the loop thread failed'))
    expect(said.length).toBe(1)
    expect(said[0]![1]).toMatchObject({ error: 'the database read did not finish in 15000 ms', waiting: 1 })
    expect((said[0]![1] as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(0)
    // Given up for this start: no second worker.
    expect(worker.calls.length).toBe(1)
  })

  it('the worker\'s bound is three times its own wait on a busy file, and shorter than the wait of a relayed call', async () => {
    // The read worker waits 5 s on a busy file (src/lib/sqlite-read-worker.ts busyTimeout): with a
    // bound no longer than that, a busy file would end the read as late, never as busy.
    const source = await fsp.readFile(path.resolve(import.meta.dirname, '../../../src/lib/sqlite-read-worker.ts'), 'utf8')
    const busyWaits = [...source.matchAll(/busyTimeout: ([\d_]+)/g)].map((m) => Number(m[1]!.replace(/_/g, '')))
    expect(busyWaits.length).toBeGreaterThan(0)
    expect(sync.THREADS_BOOT_READ_DEADLINE_MS).toBeGreaterThanOrEqual(3 * Math.max(...busyWaits))
    // A session's Threads call relayed through the gateway gives up at this and may be sent again: a
    // write still waiting for the worker then would land beside its repeat. Whoever moves either
    // number past the other fails here.
    expect(sync.THREADS_BOOT_READ_DEADLINE_MS).toBeLessThan(GATEWAY_HUB_TIMEOUT_MS)
  })

  it('a worker that does not start: the same', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    worker.fail = new Error('the worker did not start')
    armThreadsBootRead()
    for (const name of NODES) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    expect(await sync.dbMutateThreads('field-a', addMessage, on)).toBe(true)
    expect(stats()).toMatchObject({ bootReads: 1, failed: 1, seeded: 0 })
  })

  it('a row that does not parse: its node is left to its reader, which fails as before, and the others are in the cache', async () => {
    await home(NODES.map((n) => node(n)), () => { threadsDb().prepare(`UPDATE threads SET body = '{"id": cut short' WHERE node = 'field-c' AND pos = 1`).run() })
    const want = base(...NODES.filter((n) => n !== 'field-c'))
    expect(() => base('field-c')).toThrow(SyntaxError)
    armThreadsBootRead()
    for (const name of NODES.filter((n) => n !== 'field-c')) expect(await sync.dbReadThreads(name)).toStrictEqual(want.get(name)!.file)
    await expect(sync.dbReadThreads('field-c')).rejects.toThrow(SyntaxError)
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: 4, left: 1 })
    expect(stats().order).not.toContain('field-c')
  })

  it('the database opened again during the read: nothing of the old file is kept, and whoever waits goes on', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-a')
    await held.snapshot
    // A new open of the file (a test's wiped home is how it happens): what the sync kept is forgotten at its next call.
    closeThreadsDb()
    expect(await sync.dbReadThreads('field-b')).toStrictEqual(want.get('field-b')!.file)
    expect(await read).toStrictEqual(want.get('field-a')!.file)
    held.release()
    await turns(5)
    expect(stats()).toMatchObject({ seeded: 0, inPlace: 2 })
    expect(sync._threadsCacheEntryForTesting('field-c')).toBeUndefined()
  })

  it('the server stops during the read: whoever waits goes on, and nothing more is put in the cache', async () => {
    await home(NODES.map((n) => node(n)))
    const want = base(...NODES)
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-a')
    await held.snapshot
    await sync.stopThreadsExports()
    expect(await read).toStrictEqual(want.get('field-a')!.file)
    held.release()
    await turns(5)
    expect(stats()).toMatchObject({ seeded: 0, inPlace: 1 })
    expect(sync._threadsBootReadInFlightForTesting()).toBeNull()
  })
})

describe('a read or write that waited long for its node is said', () => {
  it('nothing is said of a wait under the bound; over it, the first three of a read are said with how long, and the read\'s last line counts them all', async () => {
    await home(NODES.map((n) => node(n)))
    const warn = vi.spyOn(log.task, 'warn')
    const info = vi.spyOn(log.task, 'info')
    const lastLine = () => info.mock.calls.filter((c) => c[0] === 'org threads: every node read off the loop thread').at(-1)?.[1] as { slowWaits: number; longestWaitMs: number }
    // The bound as a server has it (a second): these waits are far under it.
    armThreadsBootRead()
    await Promise.all(NODES.map((name) => sync.dbReadThreads(name)))
    await sync._threadsBootReadInFlightForTesting()
    expect(saidWarn(warn, WAITED)).toEqual([])
    expect(lastLine()).toMatchObject({ slowWaits: 0, longestWaitMs: 0 })

    // A restart, with every wait counted as long: five uses wait behind the held worker.
    await restart()
    sync._setThreadsSlowBootWaitForTesting(0)
    const held = holdWorker(worker)
    armThreadsBootRead()
    const reads = [...NODES.slice(0, 4).map((name) => sync.dbReadThreads(name)), sync.dbMutateThreads('field-e', addMessage, on)]
    await held.snapshot
    await turns(3)
    held.release()
    await Promise.all(reads)
    await sync._threadsBootReadInFlightForTesting()
    const said = saidWarn(warn, WAITED)
    expect(said.length).toBe(3)
    expect(said.map((c) => (c[1] as { node: string }).node)).toEqual(['field-a', 'field-b', 'field-c'])
    for (const c of said) expect((c[1] as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(0)
    expect(lastLine().slowWaits).toBe(5)
    expect(lastLine().longestWaitMs).toBeGreaterThanOrEqual(0)
    expect(stats().inPlace).toBe(0)
  })
})

describe('another connection writes the database after the read began', () => {
  it('between the worker\'s snapshot and the decode: nothing of the snapshot is kept, every node reads as it is now, and a write of ours keeps the other\'s message', async () => {
    await home(NODES.map((n) => node(n)))
    const before = firstThreadIds('field-c')
    const warn = vi.spyOn(log.task, 'warn')
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-b')
    await held.snapshot
    // The rows are read. Another process then files a message into field-c.
    writeFromOutside('field-c')
    const want = base(...NODES)
    expect(want.get('field-c')!.file.threads[0]!.messages.map((m) => m.id)).toEqual([...before, 'tm-other'])
    held.release()
    expect(await read).toStrictEqual(want.get('field-b')!.file)
    expect(sync._threadsBootReadInFlightForTesting()).toBeNull()
    // The node the other process wrote is not the snapshot's: its message is there.
    expect(await sync.dbReadThreads('field-c')).toStrictEqual(want.get('field-c')!.file)
    for (const name of NODES) expect(await sync.dbReadThreads(name), name).toStrictEqual(want.get(name)!.file)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 0, stale: 1, dropped: 0, inPlace: NODES.length })
    expect(worker.calls.length).toBe(1)
    const said = saidWarn(warn, OTHER_WROTE)
    expect(said.length).toBe(1)
    expect(said[0]![1]).toMatchObject({ when: 'while the nodes were put in the cache', dropped: 0, underWay: true })
    // Our write of the same thread goes after the other's message, never over it.
    expect(await sync.dbMutateThreads('field-c', addMessage, on)).toBe(true)
    expect(firstThreadIds('field-c')).toEqual([...before, 'tm-other', 'tm-new'])
  })

  it('after every node was put in the cache: a write of ours to the thread the other connection wrote loads its node in place and keeps the other\'s message; every entry that is still the read\'s goes, whoever read it, and a node this server wrote since stays', async () => {
    await home(NODES.map((n) => node(n)))
    const before = firstThreadIds('field-c')
    const warn = vi.spyOn(log.task, 'warn')
    armThreadsBootRead()
    const first = await sync.dbReadThreads('field-a')
    await sync._threadsBootReadInFlightForTesting()
    // A write of ours: field-b's entry is this server's own from here on.
    expect(await sync.dbMutateThreads('field-b', addMessage, on)).toBe(true)
    expect(await sync.dbReadThreads('field-a')).toBe(first)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 5, inPlace: 0, stale: 0 })
    // The server before this one files its last message, after the read ended.
    writeFromOutside('field-c')
    // Our write of the same thread asks inside its transaction, and starts from the rows as they are.
    let got: string[] = []
    expect(await sync.dbMutateThreads('field-c', (cur) => { got = cur.threads[0]!.messages.map((m) => m.id); return addMessage(cur) }, on)).toBe(true)
    expect(got).toEqual([...before, 'tm-other'])
    expect(firstThreadIds('field-c')).toEqual([...before, 'tm-other', 'tm-new'])
    expect(stats()).toMatchObject({ stale: 1, dropped: 4, inPlace: 1 })
    const said = saidWarn(warn, OTHER_WROTE)
    expect(said.length).toBe(1)
    expect(said[0]![1]).toMatchObject({ when: 'at a use of a node it put in the cache', dropped: 4, underWay: false })
    // The read's other entries went with it, the one a reader had been given too; the node this server wrote is its own, and stays.
    for (const name of ['field-a', 'field-d', 'field-e']) expect(sync._threadsCacheEntryForTesting(name), name).toBeUndefined()
    expect(sync._threadsCacheEntryForTesting('field-b')).toBeDefined()
    const want = base(...NODES)
    for (const name of ['field-a', 'field-d', 'field-e']) expect(await sync.dbReadThreads(name), name).toStrictEqual(want.get(name)!.file)
    expect((await sync.dbReadThreads('field-b')).threads[0]!.messages.at(-1)!.id).toBe('tm-new')
    expect(stats()).toMatchObject({ stale: 1, inPlace: 4 })
  })

  it('a read in a later turn of the loop gets the rows as they are now', async () => {
    await home(NODES.map((n) => node(n)))
    const before = firstThreadIds('field-d')
    armThreadsBootRead()
    await sync.dbReadThreads('field-a')
    await sync._threadsBootReadInFlightForTesting()
    // A read asks once a turn of the loop: the other process commits in a turn after the last time anyone asked.
    await turns(1)
    writeFromOutside('field-d')
    expect((await sync.dbReadThreads('field-d')).threads[0]!.messages.map((m) => m.id)).toEqual([...before, 'tm-other'])
    expect(stats()).toMatchObject({ stale: 1, dropped: 5, inPlace: 1 })
  })

  it('a pass over every node asks once a turn of the loop, not once a node', async () => {
    await home(NODES.map((n) => node(n)))
    armThreadsBootRead()
    await sync.dbReadThreads('field-a')
    await sync._threadsBootReadInFlightForTesting()
    await turns(1)
    const pragma = vi.spyOn(threadsDb(), 'pragma')
    const asked = () => pragma.mock.calls.filter((c) => c[0] === 'data_version').length
    // One turn: every file check made before, so no read waits for anything between two nodes.
    await withReadScope(async () => {
      await sync.dbPrefetchFileChecks(NODES)
      await turns(1)
      const from = asked()
      for (const name of NODES) await sync.dbReadThreads(name)
      expect(asked() - from).toBe(1)
    })
    expect(stats()).toMatchObject({ stale: 0, inPlace: 0 })
  })

  it('a write in the same turn as a read asks anew, inside its transaction: a commit of another connection between the two is found, and the other\'s message is kept', async () => {
    await home(NODES.map((n) => node(n)))
    const before = firstThreadIds('field-c')
    armThreadsBootRead()
    await sync.dbReadThreads('field-a')
    await sync._threadsBootReadInFlightForTesting()
    await turns(1)
    fileChecksInOneTurn()
    // Each time the data version is asked: whether a transaction was open then.
    const handle = threadsDb()
    const ask = handle.pragma.bind(handle)
    const askedIn: boolean[] = []
    vi.spyOn(handle, 'pragma').mockImplementation(((source: string, options?: { simple?: boolean }) => {
      if (source === 'data_version') askedIn.push(handle.inTransaction)
      return ask(source, options)
    }) as typeof handle.pragma)
    // From here to the write's transaction nothing gives the loop a turn. A read sets the turn's number.
    await sync.dbReadThreads('field-b')
    expect(askedIn).toEqual([false])
    // Another process then files a message into field-c, and this server writes that thread.
    writeFromOutside('field-c')
    let got: string[] = []
    expect(await sync.dbMutateThreads('field-c', (cur) => { got = cur.threads[0]!.messages.map((m) => m.id); return addMessage(cur) }, on)).toBe(true)
    // The write asked again, with its transaction open, and started from the rows as they are.
    expect(askedIn).toEqual([false, true])
    expect(got).toEqual([...before, 'tm-other'])
    expect(firstThreadIds('field-c')).toEqual([...before, 'tm-other', 'tm-new'])
    expect(stats()).toMatchObject({ stale: 1, inPlace: 1 })
  })

  it('an export in the same turn as a read asks anew: the file it writes holds the other connection\'s message', async () => {
    await home(NODES.map((n) => node(n)))
    const before = firstThreadIds('field-c')
    armThreadsBootRead()
    // field-c was read: its entry holds the readers' view, which is what an export takes.
    await sync.dbReadThreads('field-c')
    await sync._threadsBootReadInFlightForTesting()
    expect(sync._threadsCacheEntryForTesting('field-c')?.view).toBeDefined()
    // A change of this server's waits to go out to field-c's file.
    markDirty('field-c')
    sync.scheduleExport('field-c', 60_000)
    await turns(1)
    fileChecksInOneTurn()
    // From here to the export's text nothing gives the loop a turn. A read sets the turn's number.
    await sync.dbReadThreads('field-a')
    // Another process files a message into field-c, and the export of field-c runs.
    writeFromOutside('field-c')
    await sync.flushNodeExport('field-c')
    const file = JSON.parse(await fsp.readFile(fileOf('field-c'), 'utf8')) as ThreadsFile
    expect(file.threads[0]!.messages.map((m) => m.id)).toEqual([...before, 'tm-other'])
    expect(nodeRow('field-c')?.dirty).toBe(false)
    expect(stats()).toMatchObject({ stale: 1 })
  })

  it('every node\'s version mark moves when the read\'s entries are let go: a reader that kept a mark asks again', async () => {
    await home(NODES.map((n) => node(n)))
    armThreadsBootRead()
    await sync.dbReadThreads('field-a')
    await sync._threadsBootReadInFlightForTesting()
    const marks = new Map<string, string>()
    for (const name of NODES) marks.set(name, await sync.dbThreadsVersion(name))
    // Nothing changed: equal marks, the same threads.
    for (const name of NODES) expect(await sync.dbThreadsVersion(name), name).toBe(marks.get(name))
    // Another process files a message into field-c; this server finds it at its next use of any node the read kept.
    writeFromOutside('field-c')
    await turns(1)
    await sync.dbReadThreads('field-a')
    expect(stats()).toMatchObject({ stale: 1 })
    for (const name of NODES) expect(await sync.dbThreadsVersion(name), name).not.toBe(marks.get(name))
  })

  it('while the nodes are decoded: the read ends at its next node, and the nodes it had kept go, the one its reader was given too', async () => {
    await home(NODES.map((n) => node(n)))
    const info = vi.spyOn(log.task, 'info')
    // A turn of the loop after every thread, and the decode held once two nodes are in the cache.
    let reached!: () => void
    let letOn!: () => void
    let held = false
    const atTwo = new Promise<void>((r) => { reached = r })
    const hold = new Promise<void>((r) => { letOn = r })
    sync._setThreadsBootReadSliceForTesting(0, async () => { if (!held && stats().seeded === 2) { held = true; reached(); await hold } })
    armThreadsBootRead()
    // field-a is waited for, so it goes first; field-b follows in node order.
    await sync.dbReadThreads('field-a')
    await atTwo
    expect(stats().order).toEqual(['field-a', 'field-b'])
    writeFromOutside('field-e')
    const want = base(...NODES)
    letOn()
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 2, stale: 1, dropped: 2, inPlace: 0 })
    // The read's last line is said for a read cut short too, with what it had done.
    expect(info.mock.calls.filter((c) => c[0] === 'org threads: every node read off the loop thread')).toEqual([])
    const cut = info.mock.calls.filter((c) => c[0] === 'org threads: the read of every node off the loop thread ended before its last node')
    expect(cut.length).toBe(1)
    expect(cut[0]![1]).toMatchObject({ nodes: 5, seeded: 2, over: 0, unread: 0 })
    for (const name of ['field-a', 'field-b']) expect(sync._threadsCacheEntryForTesting(name), name).toBeUndefined()
    for (const name of NODES) expect(await sync.dbReadThreads(name), name).toStrictEqual(want.get(name)!.file)
    expect(stats()).toMatchObject({ stale: 1, inPlace: NODES.length })
  })

  it('a commit of our own never ends the read or lets a node go', async () => {
    await home(NODES.map((n) => node(n)))
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-b')
    await held.snapshot
    // Our own writes while the rows wait: a row of the store's own, and a pass that marks nothing.
    setMeta('own-write', at(1))
    expect(await sync.dbMarkParents('field-a', Date.now())).toBe(0)
    held.release()
    await read
    await sync._threadsBootReadInFlightForTesting()
    expect(await sync.dbMutateThreads('field-c', addMessage, on)).toBe(true)
    for (const name of NODES) await sync.dbReadThreads(name)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 5, stale: 0, dropped: 0, inPlace: 0 })
  })
})

describe('a reader that goes round more nodes than the bound holds', () => {
  it('misses them once, then the bound has grown to hold them and no round loads again', async () => {
    const names = ['row-a', 'row-b', 'row-c', 'row-d', 'row-e', 'row-f']
    await home(names.map((n) => node(n, 5)))
    const want = base(...names)
    const chars = (name: string): number => want.get(name)!.texts.reduce((sum, t) => sum + t.length, 0)
    const all = names.reduce((sum, n) => sum + chars(n), 0)
    // Room for about half: every node of a round is gone again before the next round reaches it.
    sync._setThreadsCacheBoundForTesting(Math.floor(all / 2))
    const round = async (): Promise<number> => {
      const before = stats().inPlace
      for (const n of names) expect(await sync.dbReadThreads(n), n).toStrictEqual(want.get(n)!.file)
      return stats().inPlace - before
    }
    await round()
    await round()
    expect(await round(), 'a third round').toBe(0)
    expect(sync._threadsCacheBoundForTesting()).toBeGreaterThanOrEqual(all)
  })
})
