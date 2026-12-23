/**
 * The entries of an export, and which of them this app never had (pure). An entry is known by its
 * version, a hash of what it holds and of when it was written: the same words typed again later in
 * the same box are another version, and move again.
 */
import { createHash } from 'node:crypto'
import { decode, line, type Encoded } from './codec'
import type { Export } from './file'
import { contentOf, draftOfBase, FILE_DRAFTS, isList, isTimes, isWords, parse, stampKey, STASH, timesIn } from './plan'
import type { MoveRecord } from './record'

/** One line of the export. `items`: the version of each thing in a list, which can be moved without the rest. */
export interface Line { text: string; version: string; items: string[]; at: string; kind: string; key?: unknown; value?: unknown; name?: string; what?: string }

export const versionOf = (text: string, stamp?: number): string => createHash('sha256').update(stamp === undefined ? text : `${text}\n${stamp}`, 'utf8').digest('hex')

/** The text of a file, whether in a stash or in the database: the console carries it from one to the other as it opens. */
function fileText(l: Line): string | null {
  const stash = l.kind === 'local' && String(l.key).startsWith(STASH)
  if (!stash && !(l.kind === 'record' && l.name === FILE_DRAFTS.name)) return null
  const key = stash ? String(l.key).slice(STASH.length) : l.key
  const v = (stash ? parse(String(l.value)) : decode(l.value as Encoded)) as { text?: unknown; updatedAt?: unknown } | undefined
  return typeof v?.text === 'string' && typeof v.updatedAt === 'number' ? line([l.at, key, v.text, v.updatedAt]) : null
}

export function readEntries(e: Export): Map<string, Line[]> {
  const out = new Map<string, Line[]>()
  for (const text of e.lines) {
    const l = { ...JSON.parse(text) as Line, text, version: '', items: [] }
    // Never written anywhere, and said by name like all that cannot be moved.
    if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(l.at)) Object.assign(l, { kind: 'unreadable', what: 'an entry of another site' })
    out.set(l.at, [...(out.get(l.at) ?? []), l])
  }
  for (const lines of out.values()) {
    const times = timesIn(lines.filter((l) => l.kind === 'local' && isTimes(String(l.key))).map((l) => String(l.value)))
    for (const l of lines) {
      const key = l.kind === 'local' ? String(l.key) : null
      const stamp = key === null ? undefined : times[stampKey(key)]
      l.version = versionOf(fileText(l) ?? l.text, stamp)
      const list = key !== null && isWords(key) ? parse(String(l.value)) : undefined
      if (isList(list)) l.items = list.map((v) => versionOf(line([l.at, key, contentOf(v)]), stamp))
    }
  }
  return out
}

/** Its version is recorded, or everything in its list is. */
export const isMoved = (l: Line, r: MoveRecord): boolean => r.moved.has(l.version) || (l.items.length > 0 && l.items.every((i) => r.moved.has(i)))
/** All that is not here, never was, and is no mere shape of a database. */
export const notMoved = (all: Iterable<Line[]>, r: MoveRecord): Line[] => [...all].flat().filter((l) => l.kind !== 'database' && !isMoved(l, r))

/** What is new among an address's entries, with what it needs beside it: its database, its draft's base, the times. */
export function wanted(all: Line[], record: MoveRecord): Line[] {
  const fresh = new Set(notMoved([all], record).filter((l) => l.kind !== 'unreadable'))
  if (fresh.size === 0) return []
  const keys = new Set([...fresh].filter((l) => l.kind === 'local').map((l) => l.key))
  const databases = new Set([...fresh].filter((l) => l.kind === 'record').map((l) => l.name))
  return all.filter((l) => fresh.has(l) || (l.kind === 'database' && databases.has(l.name))
    || (l.kind === 'local' && (isTimes(String(l.key)) || keys.has(draftOfBase(String(l.key))))))
}

/** The line as the page gets it: a list without the things moved before, which were sent or removed since if they are not here. */
export function lineToMove(l: Line, r: MoveRecord): string {
  if (!l.items.some((i) => r.moved.has(i))) return l.text
  const rest = (parse(String(l.value)) as unknown[]).filter((_v, i) => !r.moved.has(l.items[i]!))
  return line({ at: l.at, kind: l.kind, key: l.key, value: JSON.stringify(rest) })
}
