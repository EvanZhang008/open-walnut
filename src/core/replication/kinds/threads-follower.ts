/**
 * The follower's side of the `threads` copy kind (threads.ts, rows: threads-wire.ts), on a host replica.
 *
 *   cache/replica/threads.json                     the round's state: each row's hash
 *   cache/replica/threads/<task>/node.json         the node row: its threads and the hash of each part
 *   cache/replica/threads/<task>/<thread>.<n>.<hash>.json   one part, under its own hash
 *
 * Never the folder the leader keeps the originals in (org/threads-store.ts): every write, rename and
 * removal of this kind goes through one door (copyFolder), a follower's alone, that follows every link
 * to where the folder really is and refuses the leader's own. A removal takes file by file, only names
 * this kind writes, and the folder once it is empty: whatever a link put in its place, a file of anyone
 * else's stays.
 *
 * A node is read by its node row: a part that came for the next version sits beside the ones in use
 * until that version's node row lands with every part it names here, which then drops the files nobody
 * names. So a round cut half way (the leader fell asleep), or one that lacks a part (it changed since the
 * manifest), leaves the version before it whole; such a node row is not stored, and is asked for again.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../../constants.js'
import { log } from '../../../logging/index.js'
import { isFollower } from '../../server-role.js'
import type { ThreadsFile } from '../../org/thread-types.js'
import { NOTHING_HELD, copyRoundAsOf, createRowSetFollower, serialChain, writeCopyFile, type RowSetFollower, type RowSetState } from '../kind-follower.js'
import { sha12 } from '../kind.js'
import { copyRefusal, copyStateFile, keepsCopies, markCopyOff } from './gate.js'
import {
  COPIED_TASK_ID_RE, THREADS_KIND_NAME, THREADS_SCHEMA_VERSION, isPartRow, isThreadsRow, taskOfKey, threadOfParts, threadsRowKey, type ThreadNodeRow, type ThreadPartRow, type ThreadsRow,
} from './threads-wire.js'

/** The half rule's floor, in rows; `pruned` below says when it applies at all. */
export const THREADS_REMOVAL_FLOOR = 20
/** Nodes kept parsed, the last read ones. */
const KEPT_NODES = 40

const root = (): string => path.join(WALNUT_HOME, 'cache', 'replica', 'threads')
const nodeDir = (taskId: string): string => path.join(root(), taskId)
const partFile = (thread: string, i: number | string, hash: string): string => `${thread}.${i}.${hash}.json`
/** The names this kind writes in a node's folder (fileOfKey), and a write a crash cut off (utils/fs.ts writeTextFile). */
const OWN_FILE = /^(?:node\.json|th-[a-f0-9]{6,32}\.\d+\.[0-9a-f]{12}\.json|\.open-walnut-[0-9a-f]+\.tmp)$/

let rounds: RowSetState | null = null
let loading: Promise<RowSetState> | null = null
/** The leader's clock at the last round proven whole, as the state file keeps it (0: none). */
let wholeAt = 0
let serial = serialChain()
let follower: RowSetFollower | null = null

/** A copied node as readers get it: its threads, and the ones too large to be here. */
export interface CopiedNode { file: ThreadsFile; version: string; absent: readonly string[] }
const parsed = new Map<string, CopiedNode>()

/** The file a row's key names at `hash`, in its node's folder. */
function fileOfKey(key: string, hash: string): string {
  const [, thread, i] = key.split('/')
  return thread === undefined ? 'node.json' : partFile(thread, i!, hash)
}

async function load(): Promise<RowSetState> {
  // One reading, whoever asks first: a second one would put the state before a round over the round's.
  return rounds ?? (loading ??= readState().finally(() => { loading = null }))
}

async function readState(): Promise<RowSetState> {
  let s: RowSetState = { asOf: 0, at: 0, order: [], hashes: {} }
  let whole = 0
  try {
    const raw = JSON.parse(await fsp.readFile(copyStateFile(THREADS_KIND_NAME), 'utf8')) as Partial<RowSetState> & { v?: number; whole?: number }
    if (raw?.v === 1 && raw.hashes && typeof raw.hashes === 'object') {
      whole = Number(raw.whole) || 0
      // The last whole round's clock, not the last manifest's: one cut half way before this start holds no more than that.
      s = { asOf: whole, at: Number(raw.at) || 0, order: [], hashes: raw.hashes }
    }
  } catch { /* none yet */ }
  // Only what is on disk is held: a row whose file went is asked for again.
  const files = new Map<string, Set<string>>()
  for (const key of Object.keys(s.hashes)) {
    const task = taskOfKey(key)
    if (!files.has(task)) files.set(task, new Set(COPIED_TASK_ID_RE.test(task) ? await fsp.readdir(nodeDir(task)).catch(() => []) : []))
    if (!files.get(task)!.has(fileOfKey(key, s.hashes[key]!))) delete s.hashes[key]
  }
  wholeAt = whole
  rounds = s
  return s
}

async function save(): Promise<void> {
  if (!rounds) return
  await copyFolder()
  wholeAt = threadsCopyAsOf() ?? 0
  await writeCopyFile(copyStateFile(THREADS_KIND_NAME), { v: 1, asOf: rounds.asOf, whole: wholeAt, at: rounds.at, hashes: rounds.hashes })
}

/** Where `p` really is, every link followed; the part of it that is not there yet as its name says. */
async function realOf(p: string): Promise<string> {
  try { return await fsp.realpath(p) } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(p) === p) throw err
    return path.join(await realOf(path.dirname(p)), path.basename(p))
  }
}
const isIn = (p: string, dir: string): boolean => p === dir || p.startsWith(dir + path.sep)

/**
 * The one door to a write, a rename or a removal of this kind: the copy's folder, or a node's in it, as
 * the path it really is. Refused anywhere but on a follower, for a name that is no task id, for a copy
 * folder that is (or holds, or is inside) the folder a leader keeps its Threads in, this home's or
 * another's, for one that a link of its own leads anywhere else (`cache` alone may be a link: a cache on
 * another disk), and for a node's folder that a link leads out of the copy.
 */
async function copyFolder(taskId?: string): Promise<string> {
  if (!isFollower()) throw new Error('threads copy: only a follower writes or removes a copy')
  if (taskId !== undefined && !COPIED_TASK_ID_RE.test(taskId)) throw new Error(`threads copy: not a task id: ${taskId}`)
  const { threadsDir } = await import('../../org/threads-sync.js')
  const [home, originals] = await Promise.all([realOf(root()), realOf(threadsDir())])
  if (isIn(home, originals) || isIn(originals, home) || `${home}${path.sep}`.includes(path.join(path.sep, path.relative(WALNUT_HOME, threadsDir()), path.sep))) {
    throw new Error(`threads copy: ${root()} leads to the leader's own Threads (${home})`)
  }
  if (home !== path.join(await realOf(path.join(WALNUT_HOME, 'cache')), 'replica', 'threads')) throw new Error(`threads copy: ${root()} is a link (to ${home}), not the copy's own folder`)
  if (taskId === undefined) return home
  const dir = path.join(home, taskId)
  if (await realOf(dir) !== dir) throw new Error(`threads copy: ${nodeDir(taskId)} is not a folder of the copy`)
  return dir
}

/**
 * Remove this host's copy of one node, and never anything else: the files this kind names, one by one,
 * never a tree. The folder stays when something of another's is in it (said once each time).
 */
export async function removeCopiedNode(taskId: string): Promise<void> {
  const dir = await copyFolder(taskId)
  parsed.delete(taskId)
  const here = await fsp.readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return []; throw err })
  for (const e of here) if (e.isFile() && OWN_FILE.test(e.name)) await fsp.rm(path.join(dir, e.name), { force: true })
  await fsp.rmdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return
    if (err.code !== 'ENOTEMPTY' && err.code !== 'EEXIST') throw err
    log.session.warn('threads copy: a removed copy left a folder with files that are not its own', { taskId })
  })
}

async function readNodeRow(taskId: string): Promise<ThreadNodeRow | null> {
  try {
    const raw: unknown = JSON.parse(await fsp.readFile(path.join(nodeDir(taskId), 'node.json'), 'utf8'))
    return isThreadsRow(raw) && !isPartRow(raw) && raw.t === taskId ? raw : null
  } catch { return null }
}

/**
 * Store a node row, once every part it names is here, and drop the files of the node it does not name.
 * False, and nothing touched, while one is missing: the version before it stays the one that is read.
 */
async function storeNodeRow(dir: string, row: ThreadNodeRow): Promise<boolean> {
  const named = new Set(row.threads.flatMap(([th, parts]) => parts.map((h, i) => partFile(th, i, h))))
  const here = await fsp.readdir(dir).catch(() => [] as string[])
  const missing = named.size - here.filter((f) => named.has(f)).length
  if (missing > 0) {
    log.session.info('threads copy: a node came without all its parts, the version before it stays', { taskId: row.t, missing })
    return false
  }
  await writeCopyFile(path.join(dir, 'node.json'), row)
  for (const f of here) if (f !== 'node.json' && !named.has(f) && OWN_FILE.test(f)) await fsp.rm(path.join(dir, f), { force: true })
  return true
}

async function apply({ rows, removeIds }: { rows?: readonly ThreadsRow[]; removeIds?: readonly string[] }): Promise<{ skipped: readonly string[] }> {
  // A node's own key takes its folder; a part's file goes with the next node row (storeNodeRow).
  for (const key of removeIds ?? []) if (!key.includes('/')) await removeCopiedNode(key)
  const skipped: string[] = []
  for (const r of rows ?? []) {
    const dir = await copyFolder(r.t)
    if (isPartRow(r)) await writeCopyFile(path.join(dir, partFile(r.th, r.i, sha12(JSON.stringify(r)))), r)
    else if (!(await storeNodeRow(dir, r))) skipped.push(threadsRowKey(r))
  }
  return { skipped }
}

/**
 * Rows that go because their task moved away or is no longer named: no loss of the leader's, so none
 * waits on the half rule, unless the leader does not know its own (kinds/threads.ts `window`): it holds
 * fewer nodes in all than this host has copies of threads (its Threads are lost), or its task list names
 * the task of fewer than half of them (the list is lost or half read, and "no longer named" says nothing).
 */
async function pruned(removeIds: readonly string[], at: { window: unknown }): Promise<ReadonlySet<string>> {
  const w = at.window as { nodes?: unknown; known?: unknown } | null | undefined
  const nodes = Number(w?.nodes), known = Number(w?.known)
  const here = new Set(Object.keys((await load()).hashes).filter((k) => k.includes('/')).map(taskOfKey)).size
  return Number.isInteger(nodes) && nodes > 0 && nodes >= here && known * 2 >= nodes ? new Set(removeIds) : new Set()
}

export function threadsFollower(): RowSetFollower {
  follower ??= keepingClock(createRowSetFollower<ThreadsRow>({
    kind: THREADS_KIND_NAME,
    schemaVersion: THREADS_SCHEMA_VERSION,
    label: 'threads copy',
    log: log.session,
    removalFloor: THREADS_REMOVAL_FLOOR,
    ordered: false,
    digest: true,
    serial: (fn) => serial(fn),
    // Said here too, not only at the door (index.ts): the companion never holds a person's Threads.
    refuse: async () => (keepsCopies(THREADS_KIND_NAME) ? copyRefusal() : { status: 404, error: 'unknown_kind' }),
    load,
    save,
    isRow: isThreadsRow,
    key: threadsRowKey,
    localKeys: async () => Object.keys((await load()).hashes),
    apply,
    // Nothing is held: what this host wrote away is shown over the copy, never in it.
    held: async () => NOTHING_HELD,
    // A node the leader could not read keeps its parts with it.
    keptBy: (key, keep) => keep.has(taskOfKey(key)),
    pruned,
    changed: () => {},
    purge: async () => {
      const names = (await fsp.readdir(root(), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && COPIED_TASK_ID_RE.test(e.name)).map((e) => e.name)
      for (const n of names) await removeCopiedNode(n)
      await copyFolder()
      await markCopyOff(THREADS_KIND_NAME)
      rounds = null
      wholeAt = 0
      parsed.clear()
      return { removed: names.length }
    },
  }))
  return follower
}

/** A round is proven whole after its state was saved: saved once more, so the clock a restart reads is that round's and no later one's. */
function keepingClock(f: RowSetFollower): RowSetFollower {
  const kept = async (step: ReturnType<RowSetFollower['step']>): Promise<Awaited<typeof step>> => {
    const r = await step
    if ((copyRoundAsOf(THREADS_KIND_NAME) ?? 0) > wholeAt) await serial(save)
    return r
  }
  return { ...f, sync: (b) => kept(f.sync(b)), put: (b) => kept(f.put(b)), step: (op, b) => kept(f.step(op, b)) }
}

// --- Reading the copy ---

/** The nodes this host holds a copy of. */
export async function copiedThreadNodes(): Promise<string[]> {
  if (!keepsCopies(THREADS_KIND_NAME)) return []
  return Object.keys((await load()).hashes).filter((k) => !k.includes('/'))
}

/** When the copy was last whole (the leader's clock), or null: never. */
export function threadsCopyAsOf(): number | null {
  return copyRoundAsOf(THREADS_KIND_NAME) ?? (wholeAt || null)
}

/**
 * The same for the writes that wait for this copy (replica/overlay.ts threadsAsOf): null only when this
 * host is known to hold none, undefined until its state was read, 0 for a copy whose first round was cut.
 */
export function threadsCopyClock(): number | null | undefined {
  if (!keepsCopies(THREADS_KIND_NAME)) return null
  if (!rounds) { void load().catch(() => {}); return undefined }
  return threadsCopyAsOf() ?? (Object.keys(rounds.hashes).length ? 0 : null)
}

/** A node's version here with no read of its threads, or null: no copy of it. */
export async function copiedThreadsVersion(taskId: string): Promise<string | null> {
  if (!keepsCopies(THREADS_KIND_NAME)) return null
  return (await load()).hashes[taskId] ?? null
}

/** A node's threads as the last node row names them; the same object while it stands. Null: no copy of it here. */
export async function readCopiedNode(taskId: string): Promise<CopiedNode | null> {
  // A node row landing between two reads drops the parts of the version before it: read again.
  for (let tries = 0; tries < 3; tries++) {
    const version = await copiedThreadsVersion(taskId)
    if (version === null) return null
    const had = parsed.get(taskId)
    if (had?.version === version) { parsed.delete(taskId); parsed.set(taskId, had); return had }
    const made = await assemble(taskId)
    if (!made) continue
    parsed.set(taskId, made)
    while (parsed.size > KEPT_NODES) parsed.delete(parsed.keys().next().value as string)
    return made
  }
  log.session.warn('threads copy: a node\'s copy could not be read', { taskId })
  return null
}

async function assemble(taskId: string): Promise<CopiedNode | null> {
  const row = await readNodeRow(taskId)
  if (!row) return null
  const threads: unknown[] = []
  for (const [thread, hashes] of row.threads) {
    const parts: ThreadPartRow[] = []
    for (const [i, h] of hashes.entries()) {
      // One part is one small parse, with the disk read between: the loop runs on however large the node is.
      try { parts.push(JSON.parse(await fsp.readFile(path.join(nodeDir(taskId), partFile(thread, i, h)), 'utf8')) as ThreadPartRow) } catch { return null }
    }
    threads.push(threadOfParts(parts))
  }
  const { threadsFromCopy } = await import('../../org/threads-store.js')
  return { file: await threadsFromCopy(taskId, { version: 1, taskId, threads }), version: sha12(JSON.stringify(row)), absent: row.absent ?? [] }
}

/** Tests only. */
export function _resetThreadsCopyForTesting(): void {
  rounds = null
  loading = null
  wholeAt = 0
  follower = null
  serial = serialChain()
  parsed.clear()
}
