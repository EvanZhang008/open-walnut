/**
 * The follower's side of the `threads` copy kind (threads.ts, rows: threads-wire.ts), on a host replica.
 *
 *   cache/replica/threads.json                     the round's state: each row's hash
 *   cache/replica/threads/<task>/node.json         the node row: its threads and the hash of each part
 *   cache/replica/threads/<task>/<thread>.<n>.<hash>.json   one part, under its own hash
 *
 * Never the folder the leader keeps the originals in (org/threads-store.ts): a removal here (removeCopiedNode) can only
 * ever take a copy. It runs on a follower alone, and only on a folder that is truly inside this one.
 *
 * A node is read by its node row: a part that came for the next version sits beside the ones in use
 * until that version's node row lands, which then drops the files nobody names. So a round cut half way
 * (the leader fell asleep) leaves the version before it whole.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../../constants.js'
import { log } from '../../../logging/index.js'
import { removeTree } from '../../../utils/remove-tree.js'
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

let rounds: RowSetState | null = null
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
  if (rounds) return rounds
  let s: RowSetState = { asOf: 0, at: 0, order: [], hashes: {} }
  try {
    const raw = JSON.parse(await fsp.readFile(copyStateFile(THREADS_KIND_NAME), 'utf8')) as Partial<RowSetState> & { v?: number }
    if (raw?.v === 1 && raw.hashes && typeof raw.hashes === 'object') s = { asOf: Number(raw.asOf) || 0, at: Number(raw.at) || 0, order: [], hashes: raw.hashes }
  } catch { /* none yet */ }
  // Only what is on disk is held: a row whose file went is asked for again.
  const files = new Map<string, Set<string>>()
  for (const key of Object.keys(s.hashes)) {
    const task = taskOfKey(key)
    if (!files.has(task)) files.set(task, new Set(COPIED_TASK_ID_RE.test(task) ? await fsp.readdir(nodeDir(task)).catch(() => []) : []))
    if (!files.get(task)!.has(fileOfKey(key, s.hashes[key]!))) delete s.hashes[key]
  }
  rounds = s
  return s
}

async function save(): Promise<void> {
  if (rounds) await writeCopyFile(copyStateFile(THREADS_KIND_NAME), { v: 1, asOf: rounds.asOf, at: rounds.at, hashes: rounds.hashes })
}

/**
 * Remove this host's copy of one node. Refused anywhere but on a follower, for a name that is no task
 * id, and for a folder that is not really inside the copy's own (a link that leads out of it): the
 * leader's own file of the task is out of its reach whatever it is given.
 */
export async function removeCopiedNode(taskId: string): Promise<void> {
  if (!isFollower()) throw new Error('threads copy: only a follower removes a copy')
  if (!COPIED_TASK_ID_RE.test(taskId)) throw new Error(`threads copy: not a task id: ${taskId}`)
  const dir = nodeDir(taskId)
  const home = await fsp.realpath(WALNUT_HOME)
  const real = await fsp.realpath(dir).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return null; throw err })
  parsed.delete(taskId)
  if (real === null) return
  if (real !== path.join(home, 'cache', 'replica', 'threads', taskId)) throw new Error(`threads copy: ${dir} is not a folder of the copy`)
  await removeTree(dir)
}

async function readNodeRow(taskId: string): Promise<ThreadNodeRow | null> {
  try {
    const raw: unknown = JSON.parse(await fsp.readFile(path.join(nodeDir(taskId), 'node.json'), 'utf8'))
    return isThreadsRow(raw) && !isPartRow(raw) && raw.t === taskId ? raw : null
  } catch { return null }
}

/** The files of a node's folder that its node row does not name go. */
async function sweepParts(row: ThreadNodeRow): Promise<void> {
  const named = new Set(['node.json', ...row.threads.flatMap(([th, parts]) => parts.map((h, i) => partFile(th, i, h)))])
  for (const f of await fsp.readdir(nodeDir(row.t)).catch(() => [] as string[])) {
    if (!named.has(f)) await fsp.rm(path.join(nodeDir(row.t), f), { force: true })
  }
}

async function apply({ rows, removeIds }: { rows?: readonly ThreadsRow[]; removeIds?: readonly string[] }): Promise<{ skipped: readonly string[] }> {
  // A node's own key takes its folder; a part's file goes with the next node row (sweepParts).
  for (const key of removeIds ?? []) if (!key.includes('/')) await removeCopiedNode(key)
  for (const r of rows ?? []) {
    if (isPartRow(r)) { await writeCopyFile(path.join(nodeDir(r.t), partFile(r.th, r.i, sha12(JSON.stringify(r)))), r); continue }
    await writeCopyFile(path.join(nodeDir(r.t), 'node.json'), r)
    await sweepParts(r)
  }
  return { skipped: [] }
}

/**
 * Rows that go because their task moved away or is no longer named: no loss of the leader's, so none
 * waits on the half rule, unless the leader holds fewer nodes in all than this host has copies of
 * threads (kinds/threads.ts `window`): that is a leader that lost its store.
 */
async function pruned(removeIds: readonly string[], at: { window: unknown }): Promise<ReadonlySet<string>> {
  const nodes = Number((at.window as { nodes?: unknown } | null | undefined)?.nodes)
  const here = new Set(Object.keys((await load()).hashes).filter((k) => k.includes('/')).map(taskOfKey)).size
  return Number.isInteger(nodes) && nodes > 0 && nodes >= here ? new Set(removeIds) : new Set()
}

export function threadsFollower(): RowSetFollower {
  follower ??= createRowSetFollower<ThreadsRow>({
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
      const names = (await fsp.readdir(root()).catch(() => [] as string[])).filter((n) => COPIED_TASK_ID_RE.test(n))
      for (const n of names) await removeCopiedNode(n)
      await markCopyOff(THREADS_KIND_NAME)
      rounds = null
      parsed.clear()
      return { removed: names.length }
    },
  })
  return follower
}

// --- Reading the copy ---

/** The nodes this host holds a copy of. */
export async function copiedThreadNodes(): Promise<string[]> {
  if (!keepsCopies(THREADS_KIND_NAME)) return []
  return Object.keys((await load()).hashes).filter((k) => !k.includes('/'))
}

/** When the copy was last whole (the leader's clock), or null: never. */
export function threadsCopyAsOf(): number | null {
  return copyRoundAsOf(THREADS_KIND_NAME)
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
  follower = null
  serial = serialChain()
  parsed.clear()
}
