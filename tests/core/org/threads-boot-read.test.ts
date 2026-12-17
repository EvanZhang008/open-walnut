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
 *    taken in, the sweep's delete) leaves that node to itself: the snapshot never replaces it.
 *  - A read that fails, a reopened database and a stopping server end it, and each node loads in
 *    place as before.
 *  - With the experiment off it is never started: a crash's changes go out to their files as before.
 *  - A store larger than the cache's bound: a node with no room is not kept, and none is pushed out for it.
 *
 * That a server's start arms it, and only once it holds the instance lock, is held on a real
 * startServer (tests/core/org/threads-boot-read-start.test.ts).
 *
 * What's real: the Threads database, threads-sync.ts, the worker thread's read. The worker's
 * answer goes through a gate here (held back after the rows were read, or failed), and the decode's
 * slice is set to a turn a thread where a test counts turns.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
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
import { BOOT_LOAD_DEADLINE_MS } from '../../../src/core/task-store-load.js'
import { armThreadsBootRead, threadsBootReadArmed } from '../../../src/core/org/threads-boot-arm.js'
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

/** The third of `name`'s five threads, closed eight days ago. */
const PAST_WEEK = 2
/**
 * A node of five threads, the third closed eight days ago: past its week, so no load reads it, and
 * its row keeps its place until the sweep deletes it. The places a load finds then have a gap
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

const NODES = ['field-a', 'field-b', 'field-c', 'field-d', 'field-e']

beforeEach(() => {
  vi.restoreAllMocks()
})
afterEach(() => {
  resetWorker(worker)
  sync._setThreadsBootReadSliceForTesting(undefined)
  sync._setThreadsCacheBoundForTesting(undefined)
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

  it('the sweep\'s delete', async () => {
    await home(NODES.map((n) => node(n, 5, 2)))
    const held = holdWorker(worker)
    armThreadsBootRead()
    const read = sync.dbReadThreads('field-a')
    await held.snapshot
    expect(await sync.dbDropExpired('field-d', Date.now() + 30 * 86_400_000)).toBe(2)
    held.release()
    await read
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ seeded: 4, left: 1 })
    const got = await sync.dbReadThreads('field-d')
    expect(got.threads.length).toBe(3)
    expect(got).toStrictEqual(base('field-d').get('field-d')!.file)
  })

  it('while the rows are decoded: a node half decoded that the sweep changes is dropped whole, and a write of a node not yet decoded waits for it and gets it next', async () => {
    const names = ['plot-a', 'plot-b', 'plot-c', 'plot-d']
    await home(names.map((n) => node(n, 5, 2)))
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
    // The sweep deletes plot-a's two closed threads, both among the three decoded.
    expect(await sync.dbDropExpired('plot-a', Date.now() + 30 * 86_400_000)).toBe(2)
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
    expect(a.threads.length).toBe(3)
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
    worker.fail = new Error('the database read did not finish in 30000 ms')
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
    expect(said[0]![1]).toMatchObject({ error: 'the database read did not finish in 30000 ms', waiting: 1 })
    expect((said[0]![1] as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(0)
    // Given up for this start: no second worker.
    expect(worker.calls.length).toBe(1)
  })

  it('the worker has as long as the task store\'s boot load, longer than its own wait on a busy file', () => {
    // One bound for the starts' reads off the loop. The read worker waits 5 s on a busy file
    // (src/lib/sqlite-read-worker.ts busyTimeout): with a bound no longer than that, a busy file
    // would end the read as late, never as busy.
    expect(sync.THREADS_BOOT_READ_DEADLINE_MS).toBe(BOOT_LOAD_DEADLINE_MS)
    expect(sync.THREADS_BOOT_READ_DEADLINE_MS).toBeGreaterThan(5_000)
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
