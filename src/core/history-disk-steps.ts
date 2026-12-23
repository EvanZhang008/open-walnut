/**
 * How one session's saved history (history-disk-cache.ts) is written: the whole file once, then what
 * each later save changed, in steps beside it (row-steps.ts).
 *
 * Why (2026-12-22): it was written whole for each read that found the transcript grown, 4 to 5 MB for a
 * 20 MB transcript, though a turn adds a few rows at the end. The live server's log shows 217 such saves
 * in 3.3 hours only for the reads that resumed from the file, and no line named the bytes.
 *
 *  - `<sid>.json`: the whole history, as every version of Walnut reads it, with two more fields: `id`,
 *    this writing of it (what its steps name), and `h`, each row's hash.
 *  - `<sid>.steps`: the saves since, each with its own stamps (mtime, size, the read state).
 *
 * The whole file is written before the steps of the one before it go. An older Walnut reads `<sid>.json`
 * alone: the history as of its last whole write, which it checks against the transcript's mtime as it
 * does any entry; when it writes, its file has no `id` and the steps no longer count.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import { writeTextFile } from '../utils/fs.js'
import { registerMemoryHolder } from './observability/memory-ledger.js'
import { ROW_HASH_WORDS } from './sessions/host-history-delta.js'
import { HeldRowFiles, appendRowStep, packHashes, readRowSteps, rowLinesOf, unpackHashes, type HeldRows } from './row-steps.js'

/** Row hashes kept in memory for the files a step may be appended to (8 bytes a row). */
const HELD_ROWS_MAX = 400_000

/** The parts of the read state that seldom change between two saves and can be large (a rewound session's dead rows). */
const HEAVY = ['aboutChildren', 'deadUuids', 'queueDeadKeys'] as const

/** What a save holds beside its rows. */
export interface SavedMeta { cachedAt: string; mtimeMs?: number; size?: number; finishedAgentIds?: string[]; inc?: object }

/** `schema`: the one the whole file is stamped with; `file`: its inode and size; `heavy`: a digest of the HEAVY parts of the last save's read state. */
interface Held extends HeldRows { schema: unknown; file: string; heavy: string }
const held = new HeldRowFiles<Held>(HELD_ROWS_MAX)
registerMemoryHolder({ name: 'history-disk-cache.row-hashes', budgetBytes: HELD_ROWS_MAX * 8, read: () => held.use() })

/** The steps file beside a saved history. */
export const historyStepsFile = (file: string): string => file.replace(/\.json$/, '.steps')
const heavyOf = (inc: object | undefined): string => (inc ? crypto.createHash('sha1').update(JSON.stringify(HEAVY.map((k) => (inc as Record<string, unknown>)[k] ?? null))).digest('base64') : '')

async function fileId(file: string): Promise<{ id: string; bytes: number } | null> {
  const st = await fsp.stat(file).catch(() => null)
  return st ? { id: `${st.ino}:${st.size}`, bytes: st.size } : null
}

/** Whether both files are still the ones this process knows (another process of this Walnut may have written them). */
async function stillHeld(file: string, h: Held): Promise<boolean> {
  const [base, steps] = await Promise.all([fileId(file), fileId(historyStepsFile(file))])
  return base?.id === h.file && (h.steps === 0 || steps?.bytes === h.stepsBytes)
}

const ROWS_START = ',"messages":['
const HEAD_READ_BYTES = 256 * 1024

/**
 * What the files on disk hold, for a process that has not read them: from the fields before the rows
 * (the hashes are among them) and the steps, never the rows themselves. Null: an older Walnut's file,
 * or none.
 *
 * Why (2026-12-23): a session's first save after a start wrote its whole file again, about 2 MB, when
 * nothing had read it from disk first: 277 such writes, 560 MB, in ten hours with 39 starts.
 */
async function heldByFiles(file: string): Promise<Held | null> {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(file, 'r')
    const st = await handle.stat()
    // Cut short, its rows cannot be read: the save writes it whole.
    const tail = Buffer.alloc(2)
    await handle.read(tail, 0, 2, Math.max(0, st.size - 2))
    if (tail.toString() !== ']}') return null
    const parts: Buffer[] = []
    let head = Buffer.alloc(0)
    let end = -1
    for (let at = 0; end < 0 && at < st.size; at += parts.at(-1)!.length) {
      const chunk = Buffer.alloc(Math.min(HEAD_READ_BYTES, st.size - at))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, at)
      if (bytesRead === 0) return null
      parts.push(chunk.subarray(0, bytesRead))
      head = Buffer.concat(parts)
      end = head.indexOf(ROWS_START, Math.max(0, at - ROWS_START.length))
    }
    if (end < 0) return null
    // A `messages` inside another field ends the text early: not JSON, so not taken.
    const { schema, id, h, inc } = JSON.parse(`${head.toString('utf-8', 0, end)}}`) as Record<string, unknown>
    if (typeof id !== 'string' || typeof h !== 'string') return null
    const rows = Buffer.from(h, 'base64').length / (ROW_HASH_WORDS * 4)
    const hashes = Number.isInteger(rows) ? unpackHashes(h, rows) : null
    const got = hashes && await readRowSteps(historyStepsFile(file), id, new Array(rows).fill(null), hashes)
    if (!got?.clean || !got.hashes) return null
    let last = inc as Record<string, unknown> | undefined
    for (const rest of got.rests) last = incOf(rest, last)
    return { schema, base: id, file: `${st.ino}:${st.size}`, bytes: st.size, steps: got.rests.length, stepsBytes: got.stepsBytes, hashes: got.hashes, heavy: heavyOf(last) }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Save `rows` and `meta` to the session's files, `head` being what the whole file starts with. */
export async function writeHistoryFiles(file: string, head: { schema: number }, rows: readonly unknown[], meta: SavedMeta): Promise<void> {
  const now = await rowLinesOf(rows)
  const heavy = heavyOf(meta.inc)
  const h = held.get(file) ?? await heldByFiles(file)
  // A whole file of another schema is written anew: after a step it would keep its own, and every reader would drop the entry.
  if (h && h.schema === head.schema && await stillHeld(file, h)) {
    const { inc, ...stamps } = meta
    const light = inc && heavy === h.heavy
      ? { ...Object.fromEntries(Object.entries(inc).filter(([k]) => !(HEAVY as readonly string[]).includes(k))), heavyAsBefore: true } : inc
    const after = await appendRowStep(historyStepsFile(file), h, now, { ...stamps, ...(light ? { inc: light } : {}) })
    if (after) { held.set(file, { ...after, schema: h.schema, file: h.file, heavy }); return }
  }
  const id = crypto.randomBytes(9).toString('base64url')
  // The fields an older Walnut reads, where it reads them; the rows' text is the one hashed.
  const text = `${JSON.stringify({ ...head, ...meta, id, h: packHashes(now.hashes) }).slice(0, -1)},"messages":[${now.lines.join(',')}]}`
  held.delete(file)
  await writeTextFile(file, text)
  const written = await fileId(file)
  // The steps of the file before this one count no more (its `id` is gone): only their room is left to free.
  await fsp.rm(historyStepsFile(file), { force: true })
  if (written) held.set(file, { schema: head.schema, base: id, file: written.id, bytes: written.bytes, steps: 0, stepsBytes: 0, hashes: now.hashes, heavy })
}

/** The read state of a step: one that left out its heavy parts takes them from the save before it. */
function incOf(rest: Record<string, unknown>, before: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const inc = rest.inc as Record<string, unknown> | undefined
  if (!inc?.heavyAsBefore) return inc
  if (!before) return undefined
  const { heavyAsBefore: _as, ...light } = inc
  return { ...light, ...Object.fromEntries(HEAVY.filter((k) => before[k] !== undefined).map((k) => [k, before[k]])) }
}

/** The whole file's fields with every step after it applied; throws when the whole file is gone or not JSON. */
export async function readHistoryFiles(file: string): Promise<Record<string, unknown>> {
  const raw = await fsp.readFile(file, 'utf-8')
  const { id, h, ...whole } = (JSON.parse(raw) ?? {}) as Record<string, unknown>
  // Written by an older Walnut: whole as it is.
  if (typeof id !== 'string' || !Array.isArray(whole.messages)) return whole
  const got = await readRowSteps(historyStepsFile(file), id, whole.messages, unpackHashes(h, whole.messages.length))
  let inc = whole.inc as Record<string, unknown> | undefined
  for (const rest of got.rests) inc = incOf(rest, inc)
  // What a next save may add a step to: these files, read whole, unless a save of this process came meanwhile.
  if (got.clean && got.hashes && !held.has(file)) {
    const bytes = Buffer.byteLength(raw)
    const now = await fileId(file)
    if (now?.bytes === bytes && !held.has(file)) held.set(file, { schema: whole.schema, base: id, file: now.id, bytes, steps: got.rests.length, stepsBytes: got.stepsBytes, hashes: got.hashes, heavy: heavyOf(inc) })
  }
  const last = got.rests.at(-1)
  if (!last) return whole
  // Everything of a save but its rows is the last step's; the schema and what else a file says of itself, the whole file's.
  const { messages: _rows, cachedAt: _at, mtimeMs: _mtime, size: _size, finishedAgentIds: _ids, inc: _inc, ...self } = whole
  const { inc: _light, ...stamps } = last
  return { ...self, ...stamps, ...(inc ? { inc } : {}), messages: got.rows }
}

/** Both files of a session's saved history go. Never throws. */
export async function removeHistoryFiles(file: string): Promise<void> {
  held.delete(file)
  // The steps last: without the whole file they say nothing.
  await fsp.rm(file, { force: true }).catch(() => {})
  await fsp.rm(historyStepsFile(file), { force: true }).catch(() => {})
}

/** Tests: a new process knows no file. */
export function _forgetHistoryFilesForTesting(): void { held.clear() }
