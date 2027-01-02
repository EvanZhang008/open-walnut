/**
 * The Threads database (experiment `threads_sqlite`, threads-backend.ts): `WALNUT_HOME/org/threads.sqlite`,
 * its own file, so its schema version never stops an older build from opening tasks.sqlite.
 *
 * Storage only. One row per thread (`threads`: the columns a query needs, the rest of the thread in
 * `body` with `messages` left as `[]` so its key keeps its place), one row per message
 * (`thread_messages`, in order by `seq`), one row per node (`thread_nodes`: what its JSON file held
 * when this store last read or wrote it, and whether a change still waits to go out to it), and
 * `meta` (the import mark). Every call touches one node's rows; only the one-time import
 * (threads-backend.ts) runs over every node, once, and a server's first read of every node
 * (readEveryNodeOffThread), on a worker thread.
 *
 * A read leaves out a closed thread past its week (CLOSED_KEEP_MS). Its rows stay for good, and as
 * they are never loaded, the closed threads kept cost a read nothing more than their own rows.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database, { type Database as DatabaseType } from '../../lib/sqlite.js'
import { reopenIfWiped } from '../../lib/sqlite-wiped.js'
import { readOffThread } from '../../lib/sqlite-read-worker.js'
import { WALNUT_HOME } from '../../constants.js'
import { withoutOpeningTagsIn } from './thread-open-tags.js'
import { withLiveRe } from './thread-box-follow-up.js'
import { CLOSED_KEEP_MS, closedKept, closedSinceMs, liftLegacyWatch, ThreadError, withoutErrorAnswer, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js'
import { normalizeRequestFields } from './thread-requests.js'
import { expandAnswerRefs, storedMessages } from './thread-answer-refs.js'

/**
 * The newest schema this build reads; a file a newer build wrote is refused (JSON is used then).
 * 2: a message row may hold its answer as `{ same: <message id> }` (thread-answer-refs.ts). A
 * version-1 build would hand that on as an answer with no text (its routes and the phone fail on
 * it), so it refuses the file and reads the JSON files, which keep every reply whole.
 */
export const THREADS_DB_VERSION = 2

export const threadsDbPath = (): string => path.join(WALNUT_HOME, 'org', 'threads.sqlite')

/** The ids merged into a card (OrgThread.was), as JSON; null for a body that is no JSON or holds no list there, so one bad row never stops the file from opening nor a look in it. */
const WAS = `CASE WHEN json_valid(body) THEN CASE json_type(body, '$.was') WHEN 'array' THEN json_extract(body, '$.was') END END`

const SCHEMA = `
CREATE TABLE IF NOT EXISTS threads (
  node TEXT NOT NULL,
  id TEXT NOT NULL,
  pos INTEGER NOT NULL,
  state TEXT NOT NULL,
  closed INTEGER NOT NULL,
  closed_at INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (node, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS threads_node_open ON threads(node, closed, closed_at);
CREATE INDEX IF NOT EXISTS threads_id ON threads(id);
CREATE INDEX IF NOT EXISTS threads_was ON threads(node, closed, closed_at, ${WAS}) WHERE ${WAS} IS NOT NULL;
CREATE TABLE IF NOT EXISTS thread_messages (
  node TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL,
  at TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (node, thread_id, seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS thread_nodes (
  node TEXT PRIMARY KEY,
  json_hash TEXT,
  json_mtime REAL,
  json_size INTEGER,
  dirty INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
`

let db: DatabaseType | null = null
let generation = 0

/** Which open of the file the handle is: state built on an earlier one (a test's wiped home) is stale. */
export function threadsDbGeneration(): number { return generation }

let closes = 0
/** How often it was closed. A write under way when it was belongs to nobody; one under way when the file was wiped still goes out, for it holds the only copy. */
export function threadsDbCloses(): number { return closes }

function open(): DatabaseType {
  fs.mkdirSync(path.dirname(threadsDbPath()), { recursive: true })
  // Every transaction of this connection begins IMMEDIATE. Each one writes, and most read first (a
  // node's rows, PRAGMA data_version). A deferred transaction that read first takes the write lock
  // at its first write, where SQLite does not wait (busy_timeout is not asked once a transaction
  // is open): "database is locked", at once, when another connection holds the lock at that
  // moment (another process's write: measured 2026-12-18, refused in 0 ms where a transaction
  // that wrote first waited 345 ms and was stored), and SQLITE_BUSY_SNAPSHOT when another
  // connection committed after that read. At BEGIN it waits, up to busy_timeout, and then nothing
  // another connection commits can come between what the transaction reads and what it writes.
  // As the task store (task-db.ts, which measured the refusal under a WAL checkpoint on a worker
  // thread; a probe of this store's write did not: none of 45,304 under one and three threads
  // checkpointing). A transaction that only reads would ask `.deferred` and be listed in the
  // guard: tests/core/org/threads-db-immediate-transactions.test.ts.
  const handle = new Database(threadsDbPath(), { immediateTransactions: true })
  try {
    const version = handle.pragma('user_version', { simple: true }) as number
    if (version > THREADS_DB_VERSION) throw new Error(`Threads database schema ${version} is newer than supported schema ${THREADS_DB_VERSION}; use a newer Walnut build.`)
    handle.pragma('journal_mode = WAL')
    handle.pragma('busy_timeout = 5000')
    handle.pragma('synchronous = NORMAL')
    handle.exec(SCHEMA)
    if (version < THREADS_DB_VERSION) handle.pragma(`user_version = ${THREADS_DB_VERSION}`)
    return handle
  } catch (err) {
    try { handle.close() } catch { /* the open failed anyway */ }
    throw err
  }
}

/** The shared handle, opened on first use. Throws when the file cannot be opened (the caller stays on JSON). */
export function threadsDb(): DatabaseType {
  if (db) {
    const live = reopenIfWiped(threadsDbPath(), db, open, (old) => old.close())
    if (live !== db) { db = live; generation += 1 }
    return db
  }
  db = open()
  generation += 1
  return db
}

export function closeThreadsDb(): void {
  if (!db) return
  try { db.close() } catch { /* already closed */ }
  db = null
  // What was begun on this open is stale from here, not from the next open on.
  generation += 1
  closes += 1
}

export function getMeta(key: string): string | undefined {
  return (threadsDb().prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
}

export function setMeta(key: string, value: string): void {
  threadsDb().prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

/** What a node's JSON file held when this store last read or wrote it (null hash: no file yet). */
export interface JsonMark { hash: string | null; mtime: number | null; size: number | null }
export interface NodeRow extends JsonMark { dirty: boolean }

export function nodeRow(node: string): NodeRow | undefined {
  // Prepared once per handle (statements): every read of a node's threads asks for its row
  // (threads-sync.ts syncFromJson), so one Threads read of a lead with many tasks below asks many
  // times, and preparing the same statement each time would be a large share of that read's cost.
  const r = statements(threadsDb()).nodeRow.get(node) as
    { json_hash: string | null; json_mtime: number | null; json_size: number | null; dirty: number } | undefined
  return r && { hash: r.json_hash, mtime: r.json_mtime, size: r.json_size, dirty: r.dirty === 1 }
}

export function setJsonMark(node: string, mark: JsonMark, opts: { clearDirty?: boolean } = {}): void {
  threadsDb().prepare(`INSERT INTO thread_nodes (node, json_hash, json_mtime, json_size, dirty) VALUES (?, ?, ?, ?, 0)
    ON CONFLICT(node) DO UPDATE SET json_hash = excluded.json_hash, json_mtime = excluded.json_mtime, json_size = excluded.json_size${opts.clearDirty ? ', dirty = 0' : ''}`)
    .run(node, mark.hash, mark.mtime, mark.size)
  threadsDb().prepare('DELETE FROM meta WHERE key = ?').run(ownWriteKey(node))
}

const ownWriteKey = (node: string): string => `own-write:${node}`

/**
 * The hash of the text this store is about to write to a node's file, kept until the file's mark is
 * (setJsonMark). A process that ends between the two finds its own older text there at the next start:
 * known by this, it is no change from outside, and what was changed here since stays.
 */
export function noteOwnWrite(node: string, hash: string): void { setMeta(ownWriteKey(node), hash) }
export function isOwnWrite(node: string, hash: string): boolean { return getMeta(ownWriteKey(node)) === hash }

export function markDirty(node: string): void {
  threadsDb().prepare('INSERT INTO thread_nodes (node, dirty) VALUES (?, 1) ON CONFLICT(node) DO UPDATE SET dirty = 1').run(node)
}

export function dbNodes(): string[] {
  return threadsDb().prepare('SELECT node FROM thread_nodes ORDER BY node').pluck().all() as string[]
}

export function dirtyNodes(): string[] {
  return threadsDb().prepare('SELECT node FROM thread_nodes WHERE dirty = 1 ORDER BY node').pluck().all() as string[]
}

/**
 * One loaded thread: the object handed out, its place, and the text it was read from: `body` and
 * `msgs` from the rows, or `full` (the whole thread's JSON) from threads-sync.ts's cache. A write
 * compares with these texts, never with the object, which the mutation may have changed in place.
 */
interface Loaded { thread: OrgThread; pos: number; body?: string; msgs?: string[]; full?: string; orig?: OrgThread; stored?: string[] }
/** A node as loaded: its file and what each thread was read from, for the write that follows (writeNode). */
export interface NodeSnapshot { file: ThreadsFile; rows: Map<string, Loaded> }

const bodyText = (t: OrgThread): string => JSON.stringify({ ...t, messages: [] })
const original = (l: Loaded): OrgThread => (l.orig ??= JSON.parse(l.full!) as OrgThread)
const bodyOf = (l: Loaded): string => (l.body ??= bodyText(original(l)))
const messageCount = (l: Loaded): number => (l.msgs ? l.msgs.length : original(l).messages.length)
/** A message's row as stored: each reply once (thread-answer-refs.ts), so the rows compare as written. */
const storedTexts = (t: OrgThread): string[] => storedMessages(t.messages).map((m) => JSON.stringify(m))
const messageOf = (l: Loaded, seq: number): string | undefined => {
  if (l.msgs) return l.msgs[seq]
  return (l.stored ??= storedTexts(original(l)))[seq]
}

/**
 * `t` is the thread as it was loaded: the same object and the same text (a mutation that changed the
 * object in place reads as changed). Its text when unchanged, else null.
 */
export function unchangedText(snap: NodeSnapshot, t: OrgThread): string | null {
  const l = snap.rows.get(t.id)
  if (!l || l.thread !== t) return null
  const text = JSON.stringify(t)
  if (l.full !== undefined) return text === l.full ? text : null
  if (bodyText(t) !== l.body || t.messages.length !== l.msgs!.length) return null
  const rows = storedTexts(t)
  return rows.every((m, i) => m === l.msgs![i]) ? text : null
}

/**
 * A snapshot of a node's threads parsed from a copy of what is stored (threads-sync.ts keeps one per
 * node): each thread's text and stored place (`pos`; a write leaves them 0..n-1, a load may find
 * gaps where a closed thread past its week stands).
 */
export function snapshotOf(file: ThreadsFile, pos: readonly number[], texts: readonly string[]): NodeSnapshot {
  return { file, rows: new Map(file.threads.map((thread, i) => [thread.id, { thread, pos: pos[i], full: texts[i] }])) }
}

/** Each thread's stored place, in the snapshot's order. */
export const positionsOf = (snap: NodeSnapshot): number[] => snap.file.threads.map((t) => snap.rows.get(t.id)!.pos)

const keepFrom = (all: boolean): number => (all ? Number.MIN_SAFE_INTEGER : Date.now() - CLOSED_KEEP_MS)

/** A thread's row as a load reads it. */
export interface ThreadRow { id: string; pos: number; body: string }
/** The rows a load decodes: a node's thread rows in their order, and each thread's message rows in theirs. */
export interface NodeRows { heads: readonly ThreadRow[]; byThread: ReadonlyMap<string, string[]> }

/** A message row's body under its thread, in the order the rows are read (seq order within a thread): the one grouping every load uses. */
function putMessageRow(byThread: Map<string, string[]>, tid: string, body: string): void {
  const list = byThread.get(tid)
  if (list) list.push(body); else byThread.set(tid, [body])
}

/** The node's rows read here, on the calling thread. */
function readNodeRows(node: string, from: number): NodeRows {
  const h = threadsDb()
  const heads = h.prepare(`SELECT id, pos, body FROM threads WHERE node = ? AND (closed = 0 OR closed_at IS NULL OR closed_at >= ?) ORDER BY pos`)
    .all(node, from) as ThreadRow[]
  const byThread = new Map<string, string[]>()
  if (!heads.length) return { heads, byThread }
  const msgs = h.prepare(`SELECT m.thread_id AS tid, m.body AS body FROM thread_messages m
    JOIN threads t ON t.node = m.node AND t.id = m.thread_id
    WHERE m.node = ? AND (t.closed = 0 OR t.closed_at IS NULL OR t.closed_at >= ?) ORDER BY m.thread_id, m.seq`)
    .all(node, from) as Array<{ tid: string; body: string }>
  for (const m of msgs) putMessageRow(byThread, m.tid, m.body)
  return { heads, byThread }
}

/** Rows per message from the worker of readEveryNodeOffThread: about 1 MB of a heavy store, a few ms for the loop to take. */
export const NODE_ROWS_PER_MESSAGE = 200

/**
 * The rows of every node, as readNodeRows reads one node's (the same two statements without the
 * node, so in node order), read on a worker thread from one snapshot of the file
 * (sqlite-read-worker.ts): a server's first read of every node (threads-sync.ts, the boot read).
 * On the Mac's server of 2026-12-17 that is 1,904 thread rows and 2,287 message rows, 19.7 MB of
 * JSON in 227 nodes, one node 3.7 MB of it: read node by node on the loop it held it 250 to 701 ms
 * at each of 12 starts, single statements 23 to 198 ms. A node with no thread row is not in the answer.
 * `deadlineMs`: a worker with no answer by then is ended and the read rejects (sqlite-read-worker.ts).
 */
export async function readEveryNodeOffThread(deadlineMs: number): Promise<Map<string, NodeRows>> {
  const from = keepFrom(false)
  const read = await readOffThread(threadsDb(), [
    { sql: 'SELECT node, id, pos, body FROM threads WHERE (closed = 0 OR closed_at IS NULL OR closed_at >= ?) ORDER BY node, pos', args: [from] },
    { sql: `SELECT m.node AS node, m.thread_id AS tid, m.body AS body FROM thread_messages m
      JOIN threads t ON t.node = m.node AND t.id = m.thread_id
      WHERE (t.closed = 0 OR t.closed_at IS NULL OR t.closed_at >= ?) ORDER BY m.node, m.thread_id, m.seq`, args: [from] },
  ], { deadlineMs, chunkRows: NODE_ROWS_PER_MESSAGE })
  const heads = read[0] as Array<{ node: string; id: string; pos: number; body: string }>
  const msgs = read[1] as Array<{ node: string; tid: string; body: string }>
  const nodes = new Map<string, { heads: ThreadRow[]; byThread: Map<string, string[]> }>()
  for (const r of heads) {
    const n = nodes.get(r.node)
    if (n) n.heads.push(r); else nodes.set(r.node, { heads: [r], byThread: new Map() })
  }
  for (const m of msgs) {
    const byThread = nodes.get(m.node)?.byThread
    if (byThread) putMessageRow(byThread, m.tid, m.body)
  }
  return nodes
}

/** A lookup by the words of a body gives up then, and its caller reads node by node (thread-holder-find.ts). */
const NAMING_DEADLINE_MS = 10_000

/**
 * For each id, the nodes with a thread whose body names it (OrgThread.was: a thread merged across
 * nodes is named only there). No index covers a body, so every row is read: on a worker thread, as
 * on the loop one lookup held a busy server's every route for 230 to 460 ms.
 */
export async function nodesNamingOffThread(ids: readonly string[]): Promise<Map<string, string[]>> {
  const read = await readOffThread(threadsDb(), ids.map((id) => (
    { sql: 'SELECT DISTINCT node FROM threads WHERE instr(body, ?) > 0', args: [id] })), { deadlineMs: NAMING_DEADLINE_MS })
  return new Map(ids.map((id, i) => [id, (read[i] as Array<{ node: string }>).map((r) => r.node)]))
}

/**
 * A node's threads in their order, as the JSON file held them. `all`: the closed ones past their
 * week too (the import's check reads everything it wrote). `rows`: the node's rows read already
 * (readEveryNodeOffThread), or some of its threads' (each thread is decoded by itself, so the boot
 * read decodes a node a thread at a time); nothing is read here then.
 */
export function loadNode(node: string, opts: { all?: boolean; rows?: NodeRows } = {}): NodeSnapshot {
  const { heads, byThread } = opts.rows ?? readNodeRows(node, keepFrom(!!opts.all))
  const rows = new Map<string, Loaded>()
  if (!heads.length) return { file: { version: 1, taskId: node, threads: [] }, rows }
  const threads: OrgThread[] = []
  for (const r of heads) {
    // A pin stored before it became a watch reads as one. It is stored as one when a write changes its
    // thread, or when a write loads the node itself (a process that is no server): a server's writes
    // are made from the cache and store only the threads they change (threads-sync.ts mutateNow).
    const thread = liftLegacyWatch(JSON.parse(r.body) as OrgThread)
    const texts = byThread.get(r.id) ?? []
    // A reply stored once reads back under every message it answers (thread-answer-refs.ts).
    // An answer stored as an engine's error line reads as none (threads-model.ts withoutErrorAnswer). A reply is
    // read in today's shape, whatever build stored it, as a file's is (thread-requests.ts saysAsKept).
    thread.messages = expandAnswerRefs(texts.map((t) => JSON.parse(t) as ThreadMessage)).map((m) => normalizeRequestFields(withoutErrorAnswer(m)))
    if (thread.opener) thread.opener = normalizeRequestFields(thread.opener)
    // A raw opening tag stored before the readers took inline ones reads as none (thread-open-tags.ts).
    withoutOpeningTagsIn(thread)
    // A box id naming nothing on its thread any more goes, the message still reading nothing (thread-box-follow-up.ts withLiveRe), as the file's normalizer does.
    const live = withLiveRe(thread)
    if (live !== thread) thread.messages = live.messages
    rows.set(r.id, { thread, pos: r.pos, body: r.body, msgs: texts })
    threads.push(thread)
  }
  return { file: { version: 1, taskId: node, threads }, rows }
}

/**
 * A node as its rows hold it, in the files' format and through no reader but the one that puts a shared answer back
 * under its messages: what a copy kept before a change of every thread must be (thread-one-shape-run.ts).
 */
export function storedNode(node: string): { version: 1; taskId: string; threads: unknown[] } {
  const { heads, byThread } = readNodeRows(node, keepFrom(true))
  return { version: 1, taskId: node, threads: heads.map((r) => ({ ...JSON.parse(r.body) as object, id: r.id, messages: expandAnswerRefs((byThread.get(r.id) ?? []).map((t) => JSON.parse(t) as ThreadMessage)) })) }
}

/** One thread of storedNode as a load reads it. */
export function readStored(node: string, t: { id: string; messages: readonly unknown[] }): OrgThread | undefined {
  const rows = { heads: [{ id: t.id, pos: 0, body: JSON.stringify({ ...t, messages: [] }) }], byThread: new Map([[t.id, t.messages.map((m) => JSON.stringify(m))]]) }
  return loadNode(node, { rows }).file.threads[0]
}

/** A thread of the node by its id, in sight or not. Undefined when the node stores none. */
export function storedThread(node: string, id: string): OrgThread | undefined {
  const h = threadsDb()
  const head = h.prepare('SELECT id, pos, body FROM threads WHERE node = ? AND id = ?').get(node, id) as ThreadRow | undefined
  if (!head) return undefined
  const msgs = h.prepare('SELECT body FROM thread_messages WHERE node = ? AND thread_id = ? ORDER BY seq').pluck().all(node, id) as string[]
  return loadNode(node, { rows: { heads: [head], byThread: new Map([[id, msgs]]) } }).file.threads[0]
}

/** The ids of the node's closed threads past their week, which a read leaves out. */
export function pastWeekIds(node: string): string[] {
  return threadsDb().prepare('SELECT id FROM threads WHERE node = ? AND closed = 1 AND closed_at < ? ORDER BY pos').pluck().all(node, keepFrom(false)) as string[]
}

/** Of those, the ids of the threads one of `ids` was merged into, by one look in the index of merged ids: no body is read for it. */
export function pastWeekHolding(node: string, ids: ReadonlySet<string>): string[] {
  const rows = threadsDb().prepare(`SELECT id, ${WAS} AS was FROM threads WHERE node = ? AND closed = 1 AND closed_at < ? AND ${WAS} IS NOT NULL`).all(node, keepFrom(false)) as Array<{ id: string; was: string }>
  return rows.filter((r) => { return (JSON.parse(r.was) as unknown[]).some((id) => ids.has(id as string)) }).map((r) => r.id)
}

/** Whether the node stores a closed thread past its week, which a read leaves out. */
export function holdsPastWeek(node: string): boolean {
  return threadsDb().prepare('SELECT 1 FROM threads WHERE node = ? AND closed = 1 AND closed_at < ? LIMIT 1').get(node, keepFrom(false)) !== undefined
}

/** Everything a node holds, closed threads past their week included: what the import compares with its file, and what goes out to it. */
export function readNodeForCheck(node: string): ThreadsFile {
  return loadNode(node, { all: true }).file
}

/**
 * The stored close time: none for an open thread, and none for a closed one still holding a reply of
 * his on its way, or one its node closed as finished that he has not read (closedKept), so no read
 * leaves it out past its week until his words went or he read it; the next write of it, when they did, stores its time again (writeNode).
 */
const closedAt = closedSinceMs

type Statements = ReturnType<typeof prepareStatements>
const prepared = new WeakMap<DatabaseType, Statements>()

function statements(h: DatabaseType): Statements {
  let s = prepared.get(h)
  if (!s) { s = prepareStatements(h); prepared.set(h, s) }
  return s
}

function prepareStatements(h: DatabaseType) {
  return {
    upsertThread: h.prepare(`INSERT INTO threads (node, id, pos, state, closed, closed_at, created_at, updated_at, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(node, id) DO UPDATE SET pos = excluded.pos, state = excluded.state, closed = excluded.closed, closed_at = excluded.closed_at,
        created_at = excluded.created_at, updated_at = excluded.updated_at, body = excluded.body`),
    setPos: h.prepare('UPDATE threads SET pos = ? WHERE node = ? AND id = ?'),
    upsertMessage: h.prepare(`INSERT INTO thread_messages (node, thread_id, seq, id, at, body) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(node, thread_id, seq) DO UPDATE SET id = excluded.id, at = excluded.at, body = excluded.body`),
    dropMessagesFrom: h.prepare('DELETE FROM thread_messages WHERE node = ? AND thread_id = ? AND seq >= ?'),
    dropThread: h.prepare('DELETE FROM threads WHERE node = ? AND id = ?'),
    nodeRow: h.prepare('SELECT json_hash, json_mtime, json_size, dirty FROM thread_nodes WHERE node = ?'),
  }
}

/** The rows of `t` at its place, over what was loaded of it (`prev`): only the texts that changed. Whether anything was written. */
function putThread(s: Statements, node: string, prev: Loaded | undefined, t: OrgThread, pos: number): boolean {
  let wrote = false
  const body = bodyText(t)
  if (!prev || bodyOf(prev) !== body || prev.pos !== pos || closedKept(prev.thread) !== closedKept(t)) {
    s.upsertThread.run(node, t.id, pos, t.state, t.closed ? 1 : 0, closedAt(t), t.createdAt, t.updatedAt, body)
    wrote = true
  }
  storedTexts(t).forEach((text, seq) => {
    const m = t.messages[seq]
    if (prev && messageOf(prev, seq) === text) return
    s.upsertMessage.run(node, t.id, seq, m.id, m.at, text)
    wrote = true
  })
  if (!prev || messageCount(prev) > t.messages.length) {
    if (s.dropMessagesFrom.run(node, t.id, t.messages.length).changes) wrote = true
  }
  return wrote
}
/** One thread of `snap`, written at the place it has; the node's others are not looked at. Call it inside a transaction. */
export function writeThread(node: string, snap: NodeSnapshot, t: OrgThread): void {
  const prev = snap.rows.get(t.id)!
  if (putThread(statements(threadsDb()), node, prev, t, prev.pos)) markDirty(node)
}

/**
 * Write `next` over what `snap` loaded: only the threads and messages whose text changed. `unchanged`:
 * the ids the caller already found unchanged (unchangedText); without it each is checked here. A
 * thread gone from `next` is deleted with its messages; rows `snap` never loaded (closed past their
 * week) stay. Returns whether anything was written. Call it inside a transaction.
 */
export function writeNode(node: string, snap: NodeSnapshot, next: ThreadsFile, unchanged?: ReadonlySet<string>): boolean {
  const s = statements(threadsDb())
  let wrote = false
  const seen = new Set<string>()
  next.threads.forEach((t, pos) => {
    if (seen.has(t.id)) throw new ThreadError('bad_input', 500, `Thread ${t.id} is twice on this node.`)
    seen.add(t.id)
    const prev = snap.rows.get(t.id)
    if (prev && (unchanged ? unchanged.has(t.id) : unchangedText(snap, t) !== null)) {
      if (prev.pos !== pos) { s.setPos.run(pos, node, t.id); wrote = true }
      return
    }
    if (putThread(s, node, prev, t, pos)) wrote = true
  })
  for (const id of snap.rows.keys()) {
    if (seen.has(id)) continue
    s.dropThread.run(node, id)
    s.dropMessagesFrom.run(node, id, 0)
    wrote = true
  }
  if (wrote) markDirty(node)
  return wrote
}

/**
 * `file` in place of the rows of a node a read sees (the import, and a JSON file changed outside). A closed thread past its week
 * that the file does not hold stays: an older build drops it from the file. Call it inside a transaction.
 */
export function replaceNode(node: string, file: ThreadsFile, mark: JsonMark): void {
  const h = threadsDb()
  h.prepare('DELETE FROM threads WHERE node = ? AND (closed = 0 OR closed_at IS NULL OR closed_at >= ?)').run(node, keepFrom(false))
  h.prepare('DELETE FROM thread_messages WHERE node = ? AND thread_id NOT IN (SELECT id FROM threads WHERE node = ?)').run(node, node)
  writeNode(node, { file: { version: 1, taskId: node, threads: [] }, rows: new Map() }, file)
  setJsonMark(node, mark, { clearDirty: true })
}

/**
 * A closed thread past its week that a thread in sight hangs under, marked so that a read takes it
 * (`holds`: thread-layers.ts parentsKept), by the links threads-week.ts reads: a row stored before a
 * write marked it, or by an older release. Its week starts when the last one leaves. How many.
 */
export function markParents(node: string, now = Date.now()): number {
  const h = threadsDb()
  const cut = now - CLOSED_KEEP_MS
  const mark = h.prepare(`UPDATE threads SET closed_at = NULL, body = json_set(body, '$.holds', json('true'))
    WHERE node = ? AND closed = 1 AND closed_at < ? AND id IN (SELECT json_extract(body, '$.branchOf.id') FROM threads
      WHERE node = ? AND (closed = 0 OR closed_at IS NULL OR closed_at >= ?))`)
  return h.transaction(() => {
    let marked = 0
    // A parent marked now holds its own parent.
    for (let n = -1; n !== 0; marked += n) n = mark.run(node, cut, node, cut).changes
    return marked
  })()
}
