/**
 * Every transaction on the Threads database's connection begins IMMEDIATE (threads-db.ts open): it
 * takes the write lock first, waiting up to the busy timeout.
 *
 * Why: the store's transactions read and then write (a node's rows or PRAGMA data_version, then the
 * changed rows). A deferred one takes the write lock at its first write, and there SQLite
 *  - does not wait (busy_timeout is not asked once a transaction is open): "database is locked", at
 *    once, when another connection holds the lock at that moment, as another process's write does;
 *  - refuses the write when another connection committed after the transaction's first read
 *    (SQLITE_BUSY_SNAPSHOT), and lets a transaction that had read nothing yet go on over that
 *    commit, from what the cache held before it: the other connection's rows are written over.
 * Measured 2026-12-18 (bun 1.4.4, SQLite 3.53.4): a lock held 300 ms by another thread refused the
 * deferred read-then-write in 0 ms; the immediate one waited and was stored.
 *
 * What is held here:
 *  - By source (the syntax tree): the one open asks for it; every transaction made on the
 *    connection is listed below as one that writes; none asks for another kind of BEGIN, and no
 *    statement begins or ends a transaction by hand. A new transaction, a new user of the
 *    connection, a `.deferred` or a hand-written BEGIN turns this red.
 *  - By behaviour, with another thread holding the write lock (as the task store's guard,
 *    tests/core/task-store-immediate-transactions.test.ts): each kind of write waits and is stored,
 *    and a read is not held.
 *  - No other connection can commit inside a write: its try is refused, the write's step runs once,
 *    and what was stored is all there. Random rounds of it against a model.
 *  - A lock kept for the whole busy timeout: the write is refused with a status (503), having read
 *    and written nothing; it is not made again, and lands when it is sent again.
 *  - The wait has a name in the blocking-call ledger.
 *
 * WHAT IS NOT HELD HERE: a commit of another process that lands BETWEEN two writes of this server,
 * on a node whose cache entry this server loaded in place or wrote itself. Such an entry is not
 * checked against the data version (only an entry a boot read made is: threads-boot-read.test.ts),
 * so the next write here starts from it. The random rounds therefore let the other connection try
 * only inside a write's transaction.
 *
 * What's real: the Threads database, threads-sync.ts, bun:sqlite's connections, the other thread's
 * lock. Made up: the nodes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'
import { Database as OtherConnection } from 'bun:sqlite'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-immediate-tx'))

/** Called when a file changed outside is merged with the node, after the node was read and before its rows are replaced. */
const merge = vi.hoisted(() => ({ during: null as null | (() => void) }))
vi.mock('../../../src/core/org/threads-merge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/threads-merge.js')>()
  const mergeThreadsConflict: typeof actual.mergeThreadsConflict = (...args) => { merge.during?.(); return actual.mergeThreadsConflict(...args) }
  return { ...actual, mergeThreadsConflict }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { blockingCallsWithin, installBlockingCallTiming, _resetBlockingCallsForTesting } from '../../../src/core/blocking-calls.js'
import { normalizeThreads, ThreadError, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb, loadNode, markDirty, replaceNode, setMeta, threadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { armThreadsBootRead } from '../../../src/core/org/threads-boot-arm.js'
import * as sync from '../../../src/core/org/threads-sync.js'
import { loadSources } from '../../helpers/source-files.js'
import { holdWriteLock, type WriteLockHolder } from '../../helpers/sqlite-write-lock-holder.js'
import { baseLoadNodes } from '../../helpers/threads-base-load.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const DB_FILE = 'src/core/org/threads-db.ts'
/** Every file that reaches the connection (it imports threads-db.ts). A new one is read for its transactions here first. */
const USERS = ['src/core/org/thread-holder-find.ts', 'src/core/org/threads-backend.ts', 'src/core/org/threads-sync.ts']
/**
 * Every transaction made on the connection, by the function that makes it. Each one writes:
 *  - markParents: the closed threads past their week that one in sight hangs under, marked until none is left;
 *  - dbRewriteNode: a node's threads as stored, some of them put anew (the change of the stored shape,
 *    thread-one-shape-run.ts), read and written under the one lock;
 *  - importAll: the one-time move of every node's file into the database;
 *  - mutateNow: a node's read-modify-write. Made in mutateNow itself, in no helper: the
 *    blocking-call ledger and the loop budget name a transaction by the function that makes it, and
 *    the loop budget's guard holds this one as `mutateNow threads-sync.ts`
 *    (tests/core/loop-sqlite-budget.test.ts BASELINE, a slow guard; the ledger test below asks for
 *    the same name in the quick tier);
 *  - putNow: one change made on many threads of a node, a few of them read and written in each;
 *  - syncFromJson: a file changed outside replaces its node's rows, merged first with the node as
 *    read inside the transaction when changes here waited.
 */
const WRITE_TRANSACTIONS: Record<string, string[]> = {
  'src/core/org/threads-backend.ts': ['importAll'],
  'src/core/org/threads-db.ts': ['markParents'],
  'src/core/org/threads-sync.ts': ['dbRewriteNode', 'mutateNow', 'putNow', 'syncFromJson'],
}
/**
 * Transactions on the connection that only read, each asking `.deferred` so it takes no write
 * lock: none today. What reads without one stays as it was: a node loaded in place and every other
 * SELECT run by itself, and the two reads on a worker thread (every node, and which nodes' bodies name an id), which has a read-only
 * connection of its own (src/lib/sqlite-read-worker.ts) that could not take the write lock.
 */
const READ_ONLY_TRANSACTIONS: Record<string, string[]> = {}

const parse = (rel: string): ts.SourceFile => ts.createSourceFile(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'), ts.ScriptTarget.ES2022, true)
function each(root: ts.Node, visit: (n: ts.Node) => void): void {
  const walk = (n: ts.Node): void => { visit(n); ts.forEachChild(n, walk) }
  walk(root)
}
/** The named function a node is written in. */
function madeIn(n: ts.Node): string {
  for (let p = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name && ts.isIdentifier(p.name)) return p.name.text
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer && (ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))) return p.name.text
  }
  return '(top level)'
}
/** The calls of a method named `name` in `sf`, each as the function it is made in. */
function methodCalls(sf: ts.SourceFile, names: readonly string[]): string[] {
  const found: string[] = []
  each(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && names.includes(n.expression.name.text)) found.push(madeIn(n))
  })
  return found.sort()
}

describe('the Threads database\'s transactions, read as source', () => {
  it('the one open of the database asks for IMMEDIATE transactions, and no other file opens it', async () => {
    const opens: ts.NewExpression[] = []
    each(parse(DB_FILE), (n) => { if (ts.isNewExpression(n) && n.expression.getText() === 'Database') opens.push(n) })
    expect(opens.length).toBe(1)
    const [file, options] = opens[0]!.arguments ?? []
    expect(file?.getText()).toBe('threadsDbPath()')
    expect(madeIn(opens[0]!)).toBe('open')
    const immediate = !!options && ts.isObjectLiteralExpression(options)
      && options.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'immediateTransactions' && p.initializer.kind === ts.SyntaxKind.TrueKeyword)
    expect(immediate, `${DB_FILE} opens the database with immediateTransactions: true`).toBe(true)

    const sources = await loadSources(ROOT, ['src'])
    // Who reaches the connection, and who knows the file's path (to open a connection of its own).
    expect(sources.filesWith(/threads-db\.js['"]/).filter((f) => f !== DB_FILE)).toEqual(USERS)
    expect(sources.filesWith(/\bthreadsDbPath\b/)).toEqual(['src/core/org/threads-backend.ts', DB_FILE])
    for (const rel of USERS) expect(sources.code(rel), rel).not.toMatch(/new Database\(/)
    // The two readers off the loop thread (readEveryNodeOffThread, nodesNamingOffThread), and their connection read only: it cannot take the write lock.
    expect(sources.code(DB_FILE)).toMatch(/import \{ readOffThread \} from '\.\.\/\.\.\/lib\/sqlite-read-worker\.js'/)
    expect(sources.code(DB_FILE).match(/\breadOffThread\(/g)?.length).toBe(2)
    const workerOpens = sources.code('src/lib/sqlite-read-worker.ts').match(/new Database\([^)]*\)/g) ?? []
    expect(workerOpens.length).toBeGreaterThan(0)
    for (const open of workerOpens) expect(open).toContain('readonly: true')
  })

  it('every transaction made on the connection is listed as one that writes; none asks for another kind of BEGIN, and none is begun or ended by hand', () => {
    const made: Record<string, string[]> = {}
    const otherKinds: Record<string, string[]> = {}
    const byHand: string[] = []
    for (const rel of [DB_FILE, ...USERS]) {
      const sf = parse(rel)
      const transactions = methodCalls(sf, ['transaction'])
      if (transactions.length) made[rel] = transactions
      const kinds = methodCalls(sf, ['deferred', 'exclusive', 'immediate'])
      if (kinds.length) otherKinds[rel] = kinds
      each(sf, (n) => {
        const text = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) ? n.text : null
        if (text !== null && /^\s*(?:BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/.test(text)) byHand.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`)
      })
    }
    // A new transaction begins IMMEDIATE (the open's option). One that writes: list it above. One
    // that only reads must not take the write lock: call it with `.deferred` and list it as read only.
    expect(made).toEqual(WRITE_TRANSACTIONS)
    expect(otherKinds).toEqual(READ_ONLY_TRANSACTIONS)
    expect(byHand, 'a transaction of the Threads database begun or ended by a statement of its own').toEqual([])
  })
})

const T0 = Date.now() - 2 * 86_400_000
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString()
const NO_FILE = { hash: null, mtime: null, size: null }
const on = (): boolean => true
const stats = () => sync._threadsLoadStatsForTesting()
const fileOf = (name: string): string => path.join(WALNUT_HOME, 'org', 'threads', `${name}.json`)
const saidWarn = (warn: { mock: { calls: unknown[][] } }, start: string) => warn.mock.calls.filter((c) => String(c[0]).startsWith(start))

/** A node of `threads` open threads with one message each; `pastWeek`: its last thread closed eight days ago, for the sweep to delete. */
function node(name: string, threads = 2, pastWeek = false): ThreadsFile {
  const hex = Buffer.from(name).toString('hex').slice(0, 12)
  return normalizeThreads({
    version: 1, taskId: name,
    threads: Array.from({ length: threads }, (_, i) => ({
      id: `th-${hex}${i.toString(16).padStart(2, '0')}`, title: `Fence ${i} of the east field`, titled: true, tasks: ['east-field'], tno: i + 1,
      createdAt: at(i), updatedAt: at(i + 3),
      ...(pastWeek && i === threads - 1
        ? { state: 'answered', reply: 'It is 40 metres.', replyAt: at(i + 3), closed: { how: 'acked', at: new Date(Date.now() - 8 * 86_400_000).toISOString(), by: 'human' } }
        : { state: 'pending' }),
      messages: [{ id: `tm-${i}-0`, at: at(i), text: `How long is fence ${i}?`, via: 'web' }],
    })),
  }, name)
}

/** A home holding `files` in the database, then a restart: nothing kept in memory, a new connection. */
async function home(files: ThreadsFile[]): Promise<void> {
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
  sync._forgetThreadsSyncForTesting()
  closeThreadsDb()
  _resetThreadsBackendForTesting(true)
  expect(await useThreadsDb()).toBe(true)
}

/** A step that adds his message `id` to the node's first thread. */
const addMessage = (id: string) => (cur: ThreadsFile): ThreadsFile => ({
  ...cur,
  threads: cur.threads.map((t, i) => (i === 0 ? { ...t, updatedAt: at(900), messages: [...t.messages, { id, at: at(900), text: 'One more thing: the stile.', via: 'web' as const }] } : t)),
})
/** The node as stored, read on a connection of its own: its thread ids, and the message ids of its first thread. */
const stored = (name: string): ThreadsFile => baseLoadNodes(threadsDbPath(), [name]).get(name)!.file
const idsOf = (name: string): string[] => stored(name).threads[0]!.messages.map((m) => m.id)

/**
 * Another process's try to file a message into `name`'s first thread, on a connection of its own
 * that does not wait for a lock: one more message at the end and the thread's body with its new
 * time, in one commit, as a server files a reply. Whether it was stored.
 */
function tryWriteFromOutside(name: string, id: string): boolean {
  const other = new OtherConnection(threadsDbPath(), { readwrite: true, create: false })
  try {
    other.exec('PRAGMA busy_timeout = 0')
    const head = other.query('SELECT id, body FROM threads WHERE node = ? ORDER BY pos LIMIT 1').get(name) as { id: string; body: string }
    const seq = (other.query('SELECT COUNT(*) AS n FROM thread_messages WHERE node = ? AND thread_id = ?').get(name, head.id) as { n: number }).n
    other.transaction(() => {
      other.query('INSERT INTO thread_messages (node, thread_id, seq, id, at, body) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, head.id, seq, id, at(800), JSON.stringify({ id, at: at(800), text: 'Filed by the server before this one.', via: 'web' }))
      other.query('UPDATE threads SET updated_at = ?, body = ? WHERE node = ? AND id = ?')
        .run(at(800), JSON.stringify({ ...(JSON.parse(head.body) as object), updatedAt: at(800) }), name, head.id)
    })()
    return true
  } catch (err) {
    if (String((err as { code?: unknown } | null)?.code ?? '').startsWith('SQLITE_BUSY')) return false
    throw err
  } finally {
    other.close()
  }
}

/**
 * How long the other thread keeps the lock after this thread said it is about to write: longer
 * than the steps a write takes before its transaction (its look at the node's file, a copy set
 * aside before a merge) on a loaded machine, so a deferred transaction still meets the lock held.
 * A machine slower than that makes these cases pass on a deferred transaction too, never fail.
 */
const HOLD_MS = 1_000
let holder: WriteLockHolder | null = null

beforeEach(() => {
  vi.restoreAllMocks()
})
afterEach(async () => {
  merge.during = null
  await holder?.end()
  holder = null
})
afterAll(async () => {
  sync._forgetThreadsSyncForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a write of the Threads store while another connection holds the write lock', () => {
  it('a write of a node the boot read kept, which asks the data version before it writes, waits for the lock and is stored', async () => {
    await home([node('field-a'), node('field-b')])
    armThreadsBootRead()
    await sync.dbReadThreads('field-a')
    await sync._threadsBootReadInFlightForTesting()
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 2, inPlace: 0 })
    holder = await holdWriteLock(threadsDbPath(), HOLD_MS)
    holder.aboutToWrite()
    expect(await sync.dbMutateThreads('field-b', addMessage('tm-new'), on)).toBe(true)
    // It ended after the other thread's hold, and from the read's own entry: nothing was let go or loaded.
    expect(holder.lettingGo()).toBe(true)
    expect(stats()).toMatchObject({ stale: 0, inPlace: 0 })
    expect(idsOf('field-b')).toEqual(['tm-0-0', 'tm-new'])
  })

  it('a write that loads its node inside its transaction waits and is stored, and the wait has a name in the blocking-call ledger: a transaction made in mutateNow of threads-sync.ts, as before, off the CPU', async () => {
    await home([node('field-a')])
    installBlockingCallTiming()
    try {
      holder = await holdWriteLock(threadsDbPath(), HOLD_MS)
      const from = performance.now()
      holder.aboutToWrite()
      expect(await sync.dbMutateThreads('field-a', addMessage('tm-new'), on)).toBe(true)
      expect(holder.lettingGo()).toBe(true)
      expect(stats().inPlace).toBe(1)
      expect(idsOf('field-a')).toEqual(['tm-0-0', 'tm-new'])
      const calls = blockingCallsWithin(from, performance.now(), 50)?.calls ?? []
      const waited = calls.find((c) => c.kind === 'sqlite' && c.what === 'transaction')
      console.log(`[threads write lock] the ledger's entry for a write that waited ${HOLD_MS} ms for the lock: ${JSON.stringify(waited)}`)
      // The name every Threads write had before the lock was taken at BEGIN, and the one the loop
      // budget's BASELINE holds: a helper around the transaction would give the call another name.
      expect(waited?.site ?? '').toMatch(/^mutateNow threads-sync\.ts:\d+ < dbMutateThreads threads-sync\.ts:\d+/)
      expect(waited!.maxMs).toBeGreaterThanOrEqual(HOLD_MS / 2)
      // Where the runtime gives a thread's CPU time: a wait for the lock, not work.
      if (waited!.wait) expect(waited!.wait.cpuMs).toBeLessThan(waited!.maxMs / 2)
    } finally {
      _resetBlockingCallsForTesting()
    }
  })

  it('the pass that marks a closed parent past its week waits and marks it', async () => {
    const file = node('field-w', 3, true), parent = file.threads[2]!
    file.threads[0] = { ...file.threads[0]!, branchOf: { id: parent.id, by: 'human', at: at(1), via: 'moved' } }
    await home([file])
    const seen = (): string[] => loadNode('field-w').file.threads.map((t) => t.id)
    expect(seen()).not.toContain(parent.id)
    holder = await holdWriteLock(threadsDbPath(), HOLD_MS)
    holder.aboutToWrite()
    expect(await sync.dbMarkParents('field-w', Date.now())).toBe(1)
    expect(holder.lettingGo()).toBe(true)
    expect(seen()).toContain(parent.id)
  })

  it('a file changed outside while changes here waited, merged with the node as read inside the transaction, waits and is taken in', async () => {
    await home([node('field-m')])
    markDirty('field-m')
    const outside = node('field-m', 3)
    await fsp.mkdir(path.dirname(fileOf('field-m')), { recursive: true })
    await fsp.writeFile(fileOf('field-m'), JSON.stringify(outside, null, 2) + '\n')
    holder = await holdWriteLock(threadsDbPath(), HOLD_MS)
    holder.aboutToWrite()
    await sync.syncFromJson('field-m')
    expect(holder.lettingGo()).toBe(true)
    expect(stored('field-m').threads.map((t) => t.id)).toEqual(outside.threads.map((t) => t.id))
  })

  it('a transaction made on the connection itself, whatever is added later: refused at once when it asks to be deferred (so these cases do test the kind of BEGIN), and as the open makes it, it waits and is stored', async () => {
    await home([node('field-a')])
    const h = threadsDb()
    const moved = (): number => (h.prepare('SELECT COUNT(*) AS n FROM threads WHERE node = ? AND updated_at = ?').get('field-a', at(999)) as { n: number }).n
    const run = h.transaction(() => {
      h.prepare('SELECT COUNT(*) AS n FROM threads WHERE node = ?').get('field-a')
      h.prepare('UPDATE threads SET updated_at = ? WHERE node = ?').run(at(999), 'field-a')
    })
    holder = await holdWriteLock(threadsDbPath(), HOLD_MS)
    holder.aboutToWrite()
    expect(() => run.deferred()).toThrow(/database is locked/)
    expect(holder.lettingGo()).toBe(false)
    expect(moved()).toBe(0)
    run()
    expect(holder.lettingGo()).toBe(true)
    expect(moved()).toBe(2)
  })

  it('a read is not held: a node read in place, and the read of every node on its worker thread, end while the lock is held', async () => {
    await home([node('field-a'), node('field-b'), node('field-c')])
    const want = baseLoadNodes(threadsDbPath(), ['field-a', 'field-b', 'field-c'])
    // Never told to let go before the test ends.
    holder = await holdWriteLock(threadsDbPath(), HOLD_MS)
    expect(await sync.dbReadThreads('field-a')).toStrictEqual(want.get('field-a')!.file)
    expect(stats()).toMatchObject({ bootReads: 0, inPlace: 1 })
    armThreadsBootRead()
    expect(await sync.dbReadThreads('field-b')).toStrictEqual(want.get('field-b')!.file)
    await sync._threadsBootReadInFlightForTesting()
    expect(await sync.dbReadThreads('field-c')).toStrictEqual(want.get('field-c')!.file)
    expect(stats()).toMatchObject({ bootReads: 1, seeded: 2, left: 1, inPlace: 1, failed: 0, stale: 0 })
    expect(holder.lettingGo()).toBe(false)
  })
})

describe('another connection tries to commit inside a write\'s transaction', () => {
  it.each([
    ['from the cache', false],
    ['loaded inside its transaction', true],
  ])('a write that starts %s: the other connection\'s try is refused, the step runs once, and the write is stored', async (_how, dropped) => {
    await home([node('field-a')])
    await sync.dbReadThreads('field-a')
    if (dropped) sync._dropThreadsCacheForTesting('field-a')
    let runs = 0
    let others: boolean | undefined
    expect(await sync.dbMutateThreads('field-a', (cur) => {
      runs++
      others = tryWriteFromOutside('field-a', 'tm-other')
      return addMessage('tm-new')(cur)
    }, on)).toBe(true)
    expect(runs).toBe(1)
    expect(others).toBe(false)
    expect(idsOf('field-a')).toEqual(['tm-0-0', 'tm-new'])
    expect((await sync.dbReadThreads('field-a')).threads[0]!.messages.map((m) => m.id)).toEqual(['tm-0-0', 'tm-new'])
  })

  it('a file changed outside merged with changes here: no commit comes between the merge\'s read of the node and the rows it replaces', async () => {
    await home([node('field-m')])
    markDirty('field-m')
    const outside = node('field-m', 3)
    await fsp.mkdir(path.dirname(fileOf('field-m')), { recursive: true })
    await fsp.writeFile(fileOf('field-m'), JSON.stringify(outside, null, 2) + '\n')
    let tried = 0
    let others: boolean | undefined
    merge.during = () => { tried++; others = tryWriteFromOutside('field-m', 'tm-other') }
    await sync.syncFromJson('field-m')
    expect(tried).toBe(1)
    expect(others).toBe(false)
    expect(stored('field-m').threads.map((t) => t.id)).toEqual(outside.threads.map((t) => t.id))
    expect(idsOf('field-m')).toEqual(['tm-0-0'])
  })

  /** A seeded generator (mulberry32): the same rounds for the same seed. */
  function random(seed: number): () => number {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const SEEDS = Number(process.env.THREADS_WRITE_LOCK_SEEDS ?? 12)
  const ROUNDS = 24

  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))('random rounds, seed %i: this server and another connection write one thread, the other in the middle of this server\'s transactions; the rows read at the end are the model\'s, in the order of the commits', async (seed) => {
    const rnd = random(seed)
    await home([node('field-r')])
    const model = ['tm-0-0']
    const refused: unknown[] = []
    let stepRefusals = 0
    // Half the seeds start from an entry a boot read made.
    if (rnd() < 0.5) {
      armThreadsBootRead()
      await sync.dbReadThreads('field-r')
      await sync._threadsBootReadInFlightForTesting()
    }
    const check = async (where: string): Promise<void> => {
      expect(idsOf('field-r'), `the rows, ${where}`).toEqual(model)
      expect((await sync.dbReadThreads('field-r')).threads[0]!.messages.map((m) => m.id), `this server's read, ${where}`).toEqual(model)
    }
    for (let round = 0; round < ROUNDS; round++) {
      // What the write finds of the node: the entry its last use left, none (it loads the node inside its transaction), or one a reader was given.
      const entry = rnd()
      if (entry < 0.3) sync._dropThreadsCacheForTesting('field-r')
      else if (entry < 0.5) await sync.dbReadThreads('field-r')
      const tries = rnd() < 0.6
      const refuses = rnd() < 0.15
      let others = false
      const done = await sync.dbMutateThreads('field-r', (cur) => {
        // The other process files its message now: after this write read the node, before it stored a row.
        if (tries) others = tryWriteFromOutside('field-r', `tm-other-${round}`)
        if (refuses) throw new ThreadError('bad_input', 400, 'The step refuses this write.')
        return addMessage(`tm-ours-${round}`)(cur)
      }, on).then((ok) => ok, (err: unknown) => { refused.push(err); return false })
      // In the order of the commits: the other connection's, when it got in, came first.
      if (others) model.push(`tm-other-${round}`)
      if (done) model.push(`tm-ours-${round}`)
      if (refuses) stepRefusals++
      if (rnd() < 0.25) await check(`after round ${round} of seed ${seed}`)
    }
    await check(`at the end of seed ${seed}`)
    // No write failed but by its own step.
    expect(refused.length).toBe(stepRefusals)
    for (const err of refused) expect(err).toMatchObject({ status: 400 })
  })
})

describe('a lock another connection keeps for the whole busy timeout', () => {
  it('the write is refused with a status, having read and written nothing; it is not made again, and lands when it is sent again', async () => {
    await home([node('field-a')])
    const warn = vi.spyOn(log.task, 'warn')
    const WAIT_MS = 150
    threadsDb().pragma(`busy_timeout = ${WAIT_MS}`)
    const begun = vi.spyOn(threadsDb(), 'transaction')
    const other = new OtherConnection(threadsDbPath(), { readwrite: true, create: false })
    let runs = 0
    let refusal: unknown
    const from = performance.now()
    try {
      other.exec('BEGIN IMMEDIATE')
      refusal = await sync.dbMutateThreads('field-a', (cur) => { runs++; return addMessage('tm-new')(cur) }, on).then(() => null, (err: unknown) => err)
    } finally {
      const waitedMs = performance.now() - from
      other.exec('ROLLBACK')
      other.close()
      threadsDb().pragma('busy_timeout = 5000')
      // It waited its busy timeout (SQLITE_BUSY at BEGIN), not refused at once.
      expect(waitedMs).toBeGreaterThanOrEqual(WAIT_MS * 0.8)
    }
    expect(refusal).toBeInstanceOf(ThreadError)
    expect(refusal).toMatchObject({ status: 503, code: 'bad_input', message: sync.THREADS_DB_BUSY })
    expect(String((refusal as Error).message)).not.toMatch(/database is locked/)
    expect(runs).toBe(0)
    expect(begun.mock.calls.length).toBe(1)
    expect(stats().inPlace).toBe(0)
    expect(idsOf('field-a')).toEqual(['tm-0-0'])
    const said = saidWarn(warn, 'org threads: a write waited for the database\'s write lock until the wait ran out')
    expect(said.length).toBe(1)
    expect(said[0]![1]).toMatchObject({ node: 'field-a', code: 'SQLITE_BUSY' })
    expect((said[0]![1] as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(WAIT_MS * 0.8)
    // Sent again once the other connection let go: stored, from the rows as they are.
    expect(await sync.dbMutateThreads('field-a', addMessage('tm-new'), on)).toBe(true)
    expect(idsOf('field-a')).toEqual(['tm-0-0', 'tm-new'])
  })
})
