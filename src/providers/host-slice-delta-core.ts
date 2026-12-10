/**
 * A host's read copy sent as what changed ('host-slice-delta-v1'): the rows of the copy the daemon
 * holds that stay, by position, and the rows that are new or changed, whole. Shared by the server
 * (DaemonConnection.pushHostSlice, which builds it) and the daemon (cmdHostSlice, which makes the
 * copy from it); no imports beyond node's, so the daemon build carries it as is.
 *
 * 2026-12-09, the network drill (scripts/net-sim/): a busy Walnut sent its host the whole copy
 * (about 0.9 MB gzipped: 200 tasks, their sessions, 20 team Boards) for every new session and
 * every few minutes of task churn, about half of all it sent up the link (5.2 of 10.4 MB in
 * 270 s); on a 256 kbit/s uplink each copy held the link for 30 s. A description edit changes one
 * row of 200, a Board edit one Board of 20.
 *
 * The daemon checks the copy it makes is the one the server named (the same hash the server's
 * buildHostSlice writes, host-slice.ts): any difference (a row the daemon changed while the server
 * was away, a copy it no longer holds) is answered `applied: false`, and the whole copy follows.
 */
import { createHash } from 'node:crypto'

/** The rows of one list: a run of the held copy's rows (`[start, count]`), or new rows whole. */
export type SliceListPart = [number, number] | { add: unknown[] }

export interface HostSliceDelta {
  /** The hash of the copy this is made against (the one the daemon must hold). */
  base: string
  /** The hash of the copy it makes. */
  hash: string
  asOf: number
  home: string
  host: string
  sessions: SliceListPart[]
  tasks: SliceListPart[]
  requests: SliceListPart[]
  boards: SliceListPart[]
  boardOf: Record<string, string>
}

/** The lists a copy carries, in the order its body is written (host-slice.ts buildHostSlice). */
export const SLICE_LISTS = ['sessions', 'tasks', 'requests', 'boards'] as const
type SliceList = typeof SLICE_LISTS[number]

/** A copy as both sides read it: the fields the delta covers. */
export interface SliceShape {
  hash: string
  asOf: number
  home: string
  host: string
  sessions: unknown[]
  tasks: unknown[]
  requests: unknown[]
  boards?: unknown[]
  boardOf?: Record<string, string>
}

/** What the server keeps of a copy the daemon took: each row's own hash, per list. */
export interface SliceKeys {
  hash: string
  lists: Record<SliceList, string[]>
}

/** Parts in one delta at most: more is a copy that changed through and through (sent whole). */
export const SLICE_DELTA_MAX_PARTS = 20_000

/** The hash the server's buildHostSlice gives a copy's body (host-slice.ts): the first 16 hex of its sha1. */
export function sliceBodyHash(bodyJson: string): string {
  return createHash('sha1').update(bodyJson).digest('hex').slice(0, 16)
}

/** A row's own hash: what tells the same row in two copies. */
function rowKey(row: unknown): string {
  return createHash('sha1').update(JSON.stringify(row) ?? 'null').digest('base64').slice(0, 16)
}

/** Keys already made, by copy: a push reads them for its probe, its delta and its whole copy alike. */
const keysOf = new WeakMap<object, SliceKeys>()

/** The keys of a copy, to make the next one's delta against. A copy is never changed once built: made once per copy. */
export function sliceKeys(slice: SliceShape): SliceKeys {
  const known = keysOf.get(slice)
  if (known && known.hash === slice.hash) return known
  const lists = {} as Record<SliceList, string[]>
  for (const name of SLICE_LISTS) lists[name] = (slice[name] ?? []).map(rowKey)
  const keys = { hash: slice.hash, lists }
  keysOf.set(slice, keys)
  return keys
}

/**
 * The delta that makes `next` from the copy `held` names, and `next`'s own keys (for the delta after
 * it). Rows kept go as runs of their positions in the held copy; every other row goes whole.
 */
export function diffHostSlice(held: SliceKeys, next: SliceShape): { delta: HostSliceDelta; keys: SliceKeys } {
  const keys = sliceKeys(next)
  const parts = {} as Record<SliceList, SliceListPart[]>
  for (const name of SLICE_LISTS) {
    // A row's first place in the held copy (two equal rows are the same row either way).
    const at = new Map<string, number>()
    held.lists[name].forEach((k, i) => { if (!at.has(k)) at.set(k, i) })
    const rows = next[name] ?? []
    const out: SliceListPart[] = []
    keys.lists[name].forEach((k, i) => {
      const was = at.get(k)
      const last = out[out.length - 1]
      if (was === undefined) {
        if (last && !Array.isArray(last)) last.add.push(rows[i])
        else out.push({ add: [rows[i]] })
      } else if (Array.isArray(last) && last[0] + last[1] === was) last[1]++
      else out.push([was, 1])
    })
    parts[name] = out
  }
  return {
    delta: {
      base: held.hash, hash: next.hash, asOf: next.asOf, home: next.home, host: next.host,
      sessions: parts.sessions, tasks: parts.tasks, requests: parts.requests, boards: parts.boards,
      boardOf: next.boardOf ?? {},
    },
    keys,
  }
}

/** Why a delta made no copy: the daemon then answers `applied: false` and the server sends it whole. */
export type SliceDeltaRefusal = 'not_held' | 'malformed' | 'mismatch'

/**
 * The copy `delta` makes from `held`, checked against the hash it names; or why it makes none. The
 * body is written in buildHostSlice's order (home, host, sessions, tasks, requests, boards,
 * boardOf), so the same rows give the same hash on both sides.
 */
export function applyHostSliceDelta<S extends SliceShape>(held: S | undefined, delta: unknown): { slice: S & { v: 1 } } | { refused: SliceDeltaRefusal } {
  if (!delta || typeof delta !== 'object') return { refused: 'malformed' }
  const d = delta as Partial<HostSliceDelta>
  if (typeof d.base !== 'string' || typeof d.hash !== 'string' || typeof d.home !== 'string' || typeof d.host !== 'string'
    || typeof d.asOf !== 'number' || !d.boardOf || typeof d.boardOf !== 'object' || Array.isArray(d.boardOf)) return { refused: 'malformed' }
  if (!held || held.hash !== d.base) return { refused: 'not_held' }
  let partCount = 0
  const lists = {} as Record<SliceList, unknown[]>
  for (const name of SLICE_LISTS) {
    const parts = d[name]
    if (!Array.isArray(parts)) return { refused: 'malformed' }
    partCount += parts.length
    if (partCount > SLICE_DELTA_MAX_PARTS) return { refused: 'malformed' }
    const from = held[name] ?? []
    const rows: unknown[] = []
    for (const part of parts) {
      if (Array.isArray(part)) {
        const [start, count] = part as unknown[]
        if (!Number.isInteger(start) || !Number.isInteger(count) || (start as number) < 0 || (count as number) < 1
          || (start as number) + (count as number) > from.length) return { refused: 'malformed' }
        for (let i = start as number; i < (start as number) + (count as number); i++) rows.push(from[i])
      } else if (part && typeof part === 'object' && Array.isArray((part as { add?: unknown }).add)) {
        for (const row of (part as { add: unknown[] }).add) rows.push(row)
      } else return { refused: 'malformed' }
    }
    lists[name] = rows
  }
  const body = { home: d.home, host: d.host, sessions: lists.sessions, tasks: lists.tasks, requests: lists.requests, boards: lists.boards, boardOf: d.boardOf }
  if (sliceBodyHash(JSON.stringify(body)) !== d.hash) return { refused: 'mismatch' }
  return { slice: { v: 1, ...body, hash: d.hash, asOf: d.asOf } as unknown as S & { v: 1 } }
}
