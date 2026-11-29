/**
 * How a placed plugin's write crosses to the leader when it does not fit one request of the backend
 * door (BACKEND_LEADER_MAX_BODY, 1 MB), shared by the replica's side (plugin-write-forward.ts,
 * plugin-sync-writes.ts) and the leader's (backend-leader-writes.ts):
 *
 *   - A list the call takes item by item (a bulk pull's updates) is split into requests under the
 *     limit, in order (`chunksUnder`).
 *   - Any other big write goes as staged parts: its arguments as JSON text, cut into parts of
 *     PART_CHARS, each sent with `write/part` under the write's op id; the write itself then names
 *     how many parts it has. The leader keeps the parts in memory for STAGE_IDLE_MS since the last
 *     one, at most MAX_STAGED_CHARS for one write (a 50 MB notes.writeFile in base64 fits).
 *   - Bytes (notes.writeFile) cross as base64 (`{ $bytes }`), for the calls in BYTES_ARGS only.
 */
import { BACKEND_LEADER_MAX_BODY } from './backend-leader-door.js'

/** The most one request of a write carries before its arguments go as parts (room left for the envelope). */
export const SEND_LIMIT = BACKEND_LEADER_MAX_BODY - 64 * 1024

/** One staged part's text. */
export const PART_CHARS = 512 * 1024

/** The most one staged write may hold, and all staged writes together. */
export const MAX_STAGED_CHARS = 72 * 1024 * 1024
export const MAX_STAGED_TOTAL_CHARS = 2 * MAX_STAGED_CHARS

/** How long the leader keeps the parts of a write with none arriving. */
export const STAGE_IDLE_MS = 2 * 60_000

/** The argument positions that carry bytes, by call. */
const BYTES_ARGS: Record<string, number> = { 'notes.writeFile': 1 }

export const jsonSize = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8')

/** The arguments as they cross: bytes as base64. */
export function encodeArgs(call: string, args: unknown[]): unknown[] {
  const at = BYTES_ARGS[call]
  if (at === undefined || !(args[at] instanceof Uint8Array)) return args
  const out = [...args]
  out[at] = { $bytes: Buffer.from(args[at] as Uint8Array).toString('base64') }
  return out
}

/** The arguments as the implementation takes them: base64 back to bytes. */
export function decodeArgs(call: string, args: unknown[]): unknown[] {
  const at = BYTES_ARGS[call]
  const v = at === undefined ? undefined : args[at] as { $bytes?: unknown } | undefined
  if (at === undefined || !v || typeof v !== 'object' || typeof v.$bytes !== 'string') return args
  const out = [...args]
  out[at] = new Uint8Array(Buffer.from(v.$bytes, 'base64'))
  return out
}

/** `items` cut into runs, in order, each of whose JSON stays under `limit` (an item bigger alone is a run of its own). */
export function chunksUnder<T>(items: readonly T[], limit: number): T[][] {
  const out: T[][] = []
  let run: T[] = []
  let size = 2
  for (const item of items) {
    const n = jsonSize(item) + 1
    if (run.length && size + n > limit) { out.push(run); run = []; size = 2 }
    run.push(item)
    size += n
  }
  if (run.length) out.push(run)
  return out
}

/** The arguments' JSON text cut into parts. */
export function partsOf(args: unknown[]): string[] {
  const text = JSON.stringify(args)
  const parts: string[] = []
  for (let i = 0; i < text.length; i += PART_CHARS) parts.push(text.slice(i, i + PART_CHARS))
  return parts.length ? parts : ['[]']
}
