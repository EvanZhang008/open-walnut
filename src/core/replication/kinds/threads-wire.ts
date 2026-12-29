/**
 * The rows of the `threads` copy kind, as both sides read them. A node's file can be many MB and a
 * host's link carries about 10 KB/s (kind.ts PUT_BATCH_BYTES), so a node never goes as one row:
 *
 *   part row   `<task>/<thread>/<n>`   the thread's messages, cut at THREAD_PART_BYTES in their order;
 *                                      part 0 also carries the thread without its messages (`head`).
 *                                      A message added to a long thread changes its last part and part 0
 *   node row   `<task>`                its threads in store order, each with the hash of every part
 *
 * A node's parts come before its node row in the manifest, so in every put. The host keeps each part
 * under its hash and reads a node by its node row alone (threads-follower.ts): the version it showed
 * stays whole until the node row of the next one lands, however the round was cut.
 */
import { sha12 } from '../kind.js'

export const THREADS_KIND_NAME = 'threads'
export const THREADS_SCHEMA_VERSION = 1
/** A part's messages as JSON: the next one starts past this (a single longer message is a part alone). */
export const THREAD_PART_BYTES = 96 * 1024
/** A part larger than this cannot cross the paced link in a put's time: its thread is named in `absent`. */
export const THREAD_PART_MAX_BYTES = 512 * 1024

/** A task id and a thread id are file names in the copy. */
export const COPIED_TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const COPIED_THREAD_ID_RE = /^th-[a-f0-9]{6,32}$/
const HASH_RE = /^[0-9a-f]{12}$/

type Obj = Record<string, unknown>
export interface ThreadPartRow { t: string; th: string; i: number; head?: Obj; messages: unknown[] }
/** `threads`: [thread id, the hash of each of its parts]. `absent`: threads too large to copy. */
export interface ThreadNodeRow { t: string; threads: Array<[string, string[]]>; absent?: string[] }
export type ThreadsRow = ThreadPartRow | ThreadNodeRow

export function isPartRow(r: ThreadsRow): r is ThreadPartRow {
  return 'th' in r
}

export function partKey(task: string, thread: string, i: number): string {
  return `${task}/${thread}/${i}`
}

export function threadsRowKey(r: ThreadsRow): string {
  return isPartRow(r) ? partKey(r.t, r.th, r.i) : r.t
}

/** The task a row (or its key) belongs to. */
export function taskOfKey(key: string): string {
  const at = key.indexOf('/')
  return at < 0 ? key : key.slice(0, at)
}

const obj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

export function isThreadsRow(v: unknown): v is ThreadsRow {
  if (!obj(v) || typeof v.t !== 'string' || !COPIED_TASK_ID_RE.test(v.t)) return false
  if (v.th !== undefined) {
    return typeof v.th === 'string' && COPIED_THREAD_ID_RE.test(v.th) && Number.isInteger(v.i) && (v.i as number) >= 0
      && Array.isArray(v.messages) && ((v.i === 0) === obj(v.head))
  }
  return Array.isArray(v.threads) && v.threads.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && COPIED_THREAD_ID_RE.test(x[0])
    && Array.isArray(x[1]) && x[1].length > 0 && x[1].every((h: unknown) => typeof h === 'string' && HASH_RE.test(h)))
    && (v.absent === undefined || (Array.isArray(v.absent) && v.absent.every((x) => typeof x === 'string' && COPIED_THREAD_ID_RE.test(x))))
}

/** A part with its hash and size. */
export interface ThreadPart { row: ThreadPartRow; hash: string; bytes: number }

const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r))

/** Whether the strings of `v` alone are longer than `max`: told with no copy of them, before a message is made JSON whole. */
function longerThan(v: unknown, max: number): boolean {
  let left = max
  const walk = (x: unknown): boolean => {
    if (typeof x === 'string') return (left -= x.length) < 0
    if (!x || typeof x !== 'object') return false
    for (const k in x) if (walk((x as Obj)[k])) return true
    return false
  }
  return walk(v)
}

/**
 * One thread as its part rows, a turn of the event loop after each: a thread of many MB never holds it
 * for longer than one part takes. Null: a part is too large to cross.
 */
export async function threadParts(task: string, thread: { id: string; messages: readonly unknown[] }): Promise<ThreadPart[] | null> {
  const { messages, ...head } = thread
  if (longerThan(head, THREAD_PART_MAX_BYTES)) return null
  const out: ThreadPart[] = []
  let row: ThreadPartRow = { t: task, th: thread.id, i: 0, head, messages: [] }
  let size = 0
  const cut = async (): Promise<boolean> => {
    const json = JSON.stringify(row)
    const bytes = Buffer.byteLength(json)
    if (bytes > THREAD_PART_MAX_BYTES) return false
    out.push({ row, hash: sha12(json), bytes })
    await nextTurn()
    return true
  }
  for (const m of messages) {
    if (longerThan(m, THREAD_PART_MAX_BYTES)) return null
    const more = JSON.stringify(m).length
    if (size > 0 && size + more > THREAD_PART_BYTES) {
      if (!(await cut())) return null
      row = { t: task, th: thread.id, i: out.length, messages: [] }
      size = 0
    }
    row.messages.push(m)
    size += more
  }
  return (await cut()) ? out : null
}

/** The thread its parts make, in order. */
export function threadOfParts(parts: readonly ThreadPartRow[]): Obj {
  return { ...parts[0]!.head, messages: parts.flatMap((p) => p.messages) }
}
