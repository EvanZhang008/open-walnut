/**
 * The entries of an export, and which of them this app never had (pure). An entry is known by its
 * version, a hash of what it holds and of when it was written: the same words typed again later in
 * the same box are another version, and move again.
 */
import { createHash } from 'node:crypto'
import { decode, line, type Encoded } from './codec'
import type { Export } from './file'
import { contentOf, draftOfBase, FILE_DRAFTS, isDraft, isList, isTimes, isWords, MARK, parse, stampKey, STASH, timesIn, type Aside } from './plan'
import type { MoveRecord } from './record'

/**
 * One line of the export. `items`: the version of each thing in a list, which can be moved without the
 * rest (a draft moves whole). `bare`: the same without the draft's time, of the files beside a draft and of a draft itself. `wordsAt`: when the
 * words beside those files were written there, 0 with none.
 */
export interface Line { text: string; version: string; items: string[]; bare: string[]; wordsAt: number; at: string; kind: string; key?: unknown; value?: unknown; name?: string; store?: string; what?: string }

export const versionOf = (text: string, stamp?: number): string => createHash('sha256').update(stamp === undefined ? text : `${text}\n${stamp}`, 'utf8').digest('hex')

/** The text of a file, whether in a stash or in the database: the console carries it from one to the other as it opens. */
function fileText(l: Line): string | null {
  const stash = l.kind === 'local' && String(l.key).startsWith(STASH)
  if (!stash && !(l.kind === 'record' && l.name === FILE_DRAFTS.name)) return null
  const key = stash ? String(l.key).slice(STASH.length) : l.key
  const v = (stash ? parse(String(l.value)) : decode(l.value as Encoded)) as { text?: unknown; updatedAt?: unknown } | undefined
  return typeof v?.text === 'string' && typeof v.updatedAt === 'number' ? line([l.at, key, v.text, v.updatedAt]) : null
}

/** The mark of the last batch in the store the export is of, by address (page.ts). */
export function marksOf(e: Export): Map<string, string> {
  const marks = e.lines.filter((l) => l.includes(`"${MARK}"`)).map((l) => JSON.parse(l) as { at: string; kind: string; key?: unknown; value: string })
  return new Map(marks.filter((l) => l.kind === 'local' && l.key === MARK).map((l) => [l.at, l.value]))
}

export function readEntries(e: Pick<Export, 'lines'>): Map<string, Line[]> {
  const out = new Map<string, Line[]>()
  for (const text of e.lines) {
    const l = { ...JSON.parse(text) as Line, text, version: '', items: [], bare: [], wordsAt: 0 }
    // An address with nothing else left is still one: all that was there is gone.
    if (l.kind === 'local' && l.key === MARK) { out.set(l.at, out.get(l.at) ?? []); continue }
    // Never written anywhere, and said by name like all that cannot be moved.
    if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(l.at)) Object.assign(l, { kind: 'unreadable', what: 'an entry of another site' })
    const its = out.get(l.at)
    if (its) its.push(l)
    else out.set(l.at, [l])
  }
  for (const lines of out.values()) {
    const times = timesIn(lines.filter((l) => l.kind === 'local' && isTimes(String(l.key))).map((l) => String(l.value)))
    const worded = new Set(lines.filter((l) => l.kind === 'local' && String(l.value).trim() !== '').map((l) => String(l.key)))
    for (const l of lines) {
      const key = l.kind === 'local' ? String(l.key) : null
      const stamp = key === null ? undefined : times[stampKey(key)]
      l.version = versionOf(fileText(l) ?? l.text, stamp)
      // A write that ends between a draft and its time leaves it without one.
      if (key !== null && isDraft(key) && stamp !== undefined) l.bare = [versionOf(l.text)]
      const list = key !== null && isWords(key) && !isDraft(key) ? parse(String(l.value)) : undefined
      if (isList(list)) l.items = list.map((v) => versionOf(line([l.at, key, contentOf(v)]), stamp))
      if (isList(list) && stampKey(key!) !== key) {
        l.bare = list.map((v) => versionOf(line([l.at, key, contentOf(v)])))
        l.wordsAt = worded.has(stampKey(key!)) ? stamp ?? 0 : 0
      }
    }
  }
  return out
}

/** Its version is recorded, or everything in its list is. */
export const isMoved = (l: Line, r: MoveRecord): boolean => r.moved.has(l.version) || (l.items.length > 0 && l.items.every((i) => r.moved.has(i)))
/**
 * Files moved before that only look new: their draft has another time there because the server told the
 * old app that it was sent or cleared, which leaves the files where they were. With words beside them
 * there that are later than anything here, they are part of a new message, and are not in this list.
 * `asides`: the box here was written later than such new words, so those become a file, and these with them.
 */
export function knownFiles(all: Line[], r: MoveRecord, here: Record<string, number>): { versions: string[]; asides: Aside[] } {
  const out = { versions: [] as string[], asides: [] as Aside[] }
  for (const l of all) {
    const known = l.items.map((v, i) => !r.moved.has(v) && r.moved.has(l.bare[i] ?? ''))
    const draft = stampKey(String(l.key))
    if (!known.includes(true) || l.wordsAt > (here[draft] ?? 0)) continue
    out.versions.push(...l.items.filter((_v, i) => known[i]))
    const words = all.find((x) => x.kind === 'local' && x.key === draft)
    if (l.wordsAt > 0 && l.wordsAt !== here[draft] && words && !r.moved.has(words.version)) out.asides.push({ label: String(l.key), text: JSON.stringify((parse(String(l.value)) as unknown[]).filter((_v, i) => known[i])) })
  }
  return out
}

/** Words that were here and are not any more (a power cut), as the last export has them. */
export const lostWords = (all: Iterable<Line[]>, r: MoveRecord): Aside[] => notMoved(all, r)
  .filter((l) => l.kind === 'local' && isWords(String(l.key)) && String(l.value).trim() !== '' && [l.version, ...l.items].some((v) => r.lost.has(v)))
  .map((l) => ({ label: String(l.key), text: String(l.value) }))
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
