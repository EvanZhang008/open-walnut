/**
 * What becomes of each entry of the old app's store in this one (pure; tests/desktop/electron-move.test.ts).
 * One rule for two versions of the same words: the one with the later stamp is in place, the other
 * goes whole to a file, and the person is told. With no stamp on either, this app's stays. Drafts are
 * never joined; only lists without a time are, thing by thing. Planned again after the writes, every entry must
 * come out settled: that is the check.
 *
 * Every draft carries the time it was written (`walnut-drafts-meta`), and the page's own merge with
 * the server goes by it, so the times move with the words.
 */

import { line, type Encoded } from './codec'

/** When each draft, and each layout setting, was last written or removed. */
export const TIMES = ['walnut-drafts-meta', 'open-walnut-ui-prefs-sync-meta'] as const
/** Written after an origin's words, in the same store: found at the next start, they are on the disk. Never moved. */
export const MARK = 'walnut.moved-in'
const DRAFTS = ['draft:', 'side-thread-draft:']
const ATTACHMENTS = 'walnut.attachments:'
/** Text typed into a file as its page closed. The console puts it into FILE_DRAFTS as it opens, if it is the later one there. */
export const STASH = 'walnut-file-draft-stash:'
export const FILE_DRAFTS = { name: 'walnut-file-drafts', store: 'drafts' }
/** Words of the person outside the draft keys, and what they are called. Two versions of any other key: this app's stays. */
const WORDS: Record<string, string> = {
  [ATTACHMENTS]: 'files added to unsent words', 'walnut-failed-drafts': 'the list of refused messages', [STASH]: 'unsaved text of the file',
  'walnut-drawing:': 'a drawing', 'walnut:thread-question-unsaved.v1:': 'an unsaved question', 'open-walnut-diff-review:': 'review comments', 'walnut.backup.typed': 'the backup form',
}

const prefixOf = (key: string, list: readonly string[]): string | undefined => list.find((p) => key.startsWith(p))
export const isDraft = (key: string): boolean => prefixOf(key, DRAFTS) !== undefined
export const isWords = (key: string): boolean => isDraft(key) || prefixOf(key, Object.keys(WORDS)) !== undefined
export const isTimes = (key: string): boolean => (TIMES as readonly string[]).includes(key)
/**
 * The draft a `:base` key belongs to: the text its words were started from (BoardReplyDock.tsx). The
 * console drops the words when it is not the right one, so it goes where its draft goes.
 */
export const draftOfBase = (key: string): string | undefined => (isDraft(key) && key.endsWith(':base') ? key.slice(0, -':base'.length) : undefined)

/** The key whose time an entry goes by: the files and the base of a draft go by their draft's. */
export const stampKey = (key: string): string => (key.startsWith(ATTACHMENTS) ? key.slice(ATTACHMENTS.length) : draftOfBase(key) ?? key)

/** An entry by its kind and place, for the person: ids and paths, never words. */
export function nameOf(e: { at: string; kind: string; key?: unknown; name?: string; what?: string }): string {
  const key = typeof e.key === 'string' ? e.key : ''
  const words = prefixOf(key, Object.keys(WORDS))
  const what = e.kind === 'unreadable' ? e.what ?? 'an entry'
    : e.kind === 'record' ? (e.name === FILE_DRAFTS.name ? `unsaved text of the file ${key}` : `an entry of ${e.name}`)
    : isTimes(key) ? 'the times of the entries'
    : isDraft(key) ? `unsent words (${key.slice(key.indexOf(':') + 1)})`
    : words !== undefined ? `${WORDS[words]} ${key.slice(words.length)}`.trim()
    : `the setting ${key}`
  return `${what.replace(/\s+/g, ' ').slice(0, 200)}, at ${e.at.replace(/^https?:\/\//, '')}`
}

/**
 * Written here: `placed` (there was nothing), `joined` (a list with what both have), `replaced` (the
 * old app's is the later one, this app's goes to a file).
 * Nothing to write: `settled` (here already, whole), `aside` (this app's stays, the old one goes to
 * a file), `removed` (the box was sent or cleared here after the old app wrote it: the box stays empty,
 * and these words, which this app never had, go to a file), `older` (an earlier save of a
 * file's text whose later one moves too; the old app itself would drop it), `setting` (not words, and
 * this app has its own).
 */
export type Outcome = 'placed' | 'joined' | 'replaced' | 'settled' | 'aside' | 'removed' | 'older' | 'setting'
export const isSettled = (o: string): boolean => o !== 'placed' && o !== 'joined' && o !== 'replaced' && o !== 'failed'
export interface Aside { label: string; text: string }
/** What the two apps know of each other (both.ts). Records go by recordId. */
export interface Both {
  /** Entries here that the other app had just as they are: what it holds in their place comes after them, and they are no second version. */
  had: string[]
  hadRecords: string[]
  /** Its drafts that this app had just so. They are no second version either. */
  seen: string[]
  /** Sent, cleared or taken out there since. `things`: of a list, only these. `file`: it never saw these words. */
  gone: Array<{ key: string; things?: string[]; file?: boolean }>
  goneRecords: string[]
}
export const recordId = (database: string, store: string, key: Encoded): string => line([database, store, key])
export const NOTHING_KNOWN: Both = { had: [], hadRecords: [], seen: [], gone: [], goneRecords: [] }

export interface LocalPlan {
  /** What goes from here first: null for all of it, else what stays of a list. */
  ends: Array<[string, string | null]>
  /** Words first: if the store fills up, it is a setting that stays out. */
  writes: Array<[string, string]>
  outcomes: Outcome[]
  asides: Aside[]
  /** One of TIMES as it must be, null when it is so already. A key that was refused gets no time: a time with no words is a removal, and takes the server's copy too. */
  times(which: string, refused?: ReadonlySet<string>): string | null
}

type Times = Record<string, number>
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const isList = (v: unknown): v is Array<Record<string, unknown>> => Array.isArray(v) && v.every(isObject)
export function parse(text: string | null | undefined): unknown {
  try { return JSON.parse(text ?? '') } catch { return undefined }
}
const times = (text: string | null | undefined): Times => {
  const t = parse(text)
  return isObject(t) ? Object.fromEntries(Object.entries(t).filter(([, v]) => typeof v === 'number')) as Times : {}
}
/** The times of a store, from the values of TIMES. */
export const timesIn = (values: Array<string | null | undefined>): Times => Object.assign({}, ...values.map(times)) as Times
const updatedAt = (v: unknown): number => (isObject(v) && typeof v.updatedAt === 'number' ? v.updatedAt : 0)

/** Which thing a list's element is, so one held by both is not listed twice. */
function identity(v: unknown): string | undefined {
  if (!isObject(v)) return undefined
  const id = v.id ?? v.pageKey ?? v.uuid ?? (isObject(v.anchor) ? v.anchor.msgId : undefined)
  return typeof id === 'string' ? id : undefined
}
/** An element for comparing: a counted id (a review comment's) says nothing about it. */
export const contentOf = (v: unknown): string => JSON.stringify(isObject(v) && typeof v.id === 'number' ? { ...v, id: 0 } : v)

/** This app's list with what only the old one has, and whether every old element is in it. */
function union(mine: unknown[], old: unknown[]): { list: unknown[]; whole: boolean } {
  const list = [...mine]
  const have = new Set(list.map(contentOf))
  const ids = new Set(list.map(identity))
  let whole = true
  for (const v of old) {
    if (have.has(contentOf(v))) continue
    const id = identity(v)
    if (id !== undefined && ids.has(id)) { whole = false; continue }
    const counted = isObject(v) && typeof v.id === 'number'
    list.push(counted ? { ...v, id: Math.max(0, ...list.map((x) => isObject(x) && typeof x.id === 'number' ? x.id : 0)) + 1 } : v)
    have.add(contentOf(v))
  }
  return { list, whole }
}

/** The later of two versions of one database record, or of one file's text: `old` only when its own time says so. */
export const laterRecord = (mine: unknown, old: unknown): 'mine' | 'old' => (updatedAt(old) > updatedAt(mine) ? 'old' : 'mine')
/** One text of one file, saved at two times, is one version. */
export const sameText = (a: unknown, b: unknown): boolean => isObject(a) && isObject(b) && typeof a.path === 'string' && a.path === b.path && typeof a.text === 'string' && a.text === b.text
/** The version not in place as a person can read it: a file's text by its path, else as it was kept. */
export const asideOf = (label: string, value: unknown, kept: string): Aside => (isObject(value) && typeof value.path === 'string' && typeof value.text === 'string' ? { label: value.path, text: value.text } : { label, text: kept })

/** The text of a file is in two places, a stash and FILE_DRAFTS: `here` and `old` look into the second by the first's key. */
export interface Filed { here(file: string): unknown; old(file: string): unknown }
const NOTHING_FILED: Filed = { here: () => undefined, old: () => undefined }

export function planLocal(old: ReadonlyArray<readonly [string, string]>, store: (key: string) => string | null, now = Date.now(), filed = NOTHING_FILED, both = NOTHING_KNOWN): LocalPlan {
  const ends = new Map<string, string | null>()
  /** What is here once the ends are done. */
  const here = (key: string): string | null => (ends.has(key) ? ends.get(key)! : store(key))
  const before = new Map(old)
  const oldTimes = timesIn(TIMES.map((k) => before.get(k)))
  const myTimes = timesIn(TIMES.map((k) => here(k)))
  const set: Times = {}
  const writes: Array<[string, string]> = []
  const asides: Aside[] = []
  const outcomes = new Map<string, Outcome>()

  /** Removed here after the old app wrote it: its server copy went too, and the old app would drop it. */
  const removedHere = (key: string): boolean => here(key) === null && oldTimes[key] !== undefined && (myTimes[key] ?? 0) > oldTimes[key]
  const place = (key: string, value: string): void => {
    writes.push([key, value])
    // With no time of its own and an old removal known here, it counts as written now, or the removal wins.
    const at = oldTimes[key] ?? (myTimes[key] !== undefined ? now : undefined)
    if (at !== undefined) set[key] = at
  }

  const aside = (a: Aside): void => { if (a.text.trim() !== '') asides.push(a) }

  for (const { key, things, file } of both.gone) {
    const mine = store(key)
    if (mine === null) continue
    if (things === undefined) {
      if (file) aside({ label: key, text: mine })
      ends.set(key, null)
      if (store(`${key}:base`) !== null) ends.set(`${key}:base`, null)
      continue
    }
    const list = parse(mine)
    const rest = isList(list) ? list.filter((v) => !things.includes(contentOf(v))) : []
    if (isList(list) && rest.length < list.length) ends.set(key, rest.length > 0 ? JSON.stringify(rest) : null)
  }

  const one = (key: string, value: string): Outcome => {
    let mine = here(key)
    let had = both.had.includes(key)
    const seen = both.seen.includes(key)
    if (mine === value) {
      // The same words, written later there. (So also after a stop between the words and their time.)
      if ((oldTimes[key] ?? 0) > (myTimes[key] ?? 0)) set[key] = oldTimes[key]!
      return 'settled'
    }
    if (key.startsWith(STASH)) {
      const file = key.slice(STASH.length)
      if (laterRecord(parse(value), filed.old(file)) === 'old') return 'older'
      const mineFiled = filed.here(file)
      if (mineFiled !== undefined && (mine === null || laterRecord(parse(mine), mineFiled) === 'old')) {
        mine = JSON.stringify(mineFiled)
        had = both.hadRecords.includes(recordId(FILE_DRAFTS.name, FILE_DRAFTS.store, file))
      }
    }
    if (mine === null) {
      if (removedHere(stampKey(key))) {
        if (isWords(key) && !seen) aside({ label: key, text: value })
        return 'removed'
      }
      place(key, value)
      return 'placed'
    }
    if (!isWords(key)) return 'setting'
    const [a, b] = [parse(mine), parse(value)]
    // A list with a time is a draft like any other: the server may have carried it there from here, and it was sent since.
    if (isList(a) && isList(b) && !isDraft(key)) {
      const { list, whole } = union(a, b)
      if (list.length > a.length) writes.push([key, JSON.stringify(list)])
      if (!whole) aside({ label: key, text: value })
      return list.length > a.length ? 'joined' : whole ? 'settled' : 'aside'
    }
    const file = key.startsWith(STASH)
    if (file && sameText(a, b)) return 'settled'
    const [theirAt, myAt] = [oldTimes[key] ?? updatedAt(b), myTimes[key] ?? updatedAt(a)]
    const later = theirAt > myAt || (had && theirAt === 0 && myAt === 0)
    if (!(later ? had : seen)) aside(file ? asideOf(key, later ? a : b, later ? mine : value) : { label: key, text: later ? mine : value })
    if (later) place(key, value)
    return later ? 'replaced' : 'aside'
  }

  const base = (key: string, value: string, draft: string): Outcome => {
    const mine = here(key)
    if (mine === value) {
      // A stop right after it was written left it without its time: the server's own, later one would lose to it.
      if ((oldTimes[key] ?? 0) > (myTimes[key] ?? 0)) set[key] = oldTimes[key]!
      return 'settled'
    }
    const its = outcomes.get(draft)
    // A key that only ends like one.
    if (its === undefined && here(draft) === null) return one(key, value)
    const old = its === 'placed' || its === 'replaced'
      // The same words in both: the base of the later ones. (So also after a stop between the two writes.)
      || (its === 'settled' && (mine === null || (oldTimes[draft] ?? 0) > (myTimes[draft] ?? 0)))
    if (!old) return 'setting'
    place(key, value)
    return 'placed'
  }

  for (const [key, value] of old) if (!isTimes(key) && draftOfBase(key) === undefined) outcomes.set(key, one(key, value))
  for (const [key, value] of old) {
    const draft = draftOfBase(key)
    if (draft !== undefined) outcomes.set(key, base(key, value, draft))
  }

  // The times: this app's, those of what was written, and the old app's removals of what this one knows nothing of.
  const timesOf = (which: string, refused: ReadonlySet<string> = new Set()): string | null => {
    const mine = times(here(which))
    const next = { ...mine }
    for (const [key, at] of Object.entries(times(before.get(which)))) if ((next[key] ?? 0) < at && here(key) === null && !before.has(key)) next[key] = at
    for (const [key, at] of Object.entries(set)) if ((which === TIMES[0]) === isDraft(key) && !refused.has(key)) next[key] = at
    return JSON.stringify(next) === JSON.stringify(mine) ? null : JSON.stringify(next)
  }
  for (const k of TIMES) if (before.has(k)) outcomes.set(k, timesOf(k) === null ? 'settled' : 'placed')
  writes.sort((x, y) => Number(isWords(y[0])) - Number(isWords(x[0])))
  return { ends: [...ends], writes, outcomes: old.map(([key]) => outcomes.get(key)!), asides, times: timesOf }
}

export interface Store { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

/** Does what the plan says. What the store has no room for stays as it was, and is returned. */
export function applyPlan(plan: LocalPlan, store: Store): Map<string, string> {
  const refused = new Map<string, string>()
  const all = new Map(plan.writes)
  const write = (key: string, value: string): boolean => {
    try { store.set(key, value); return true } catch (err) { refused.set(key, (err as Error).name); return false }
  }
  /** Words without their base are dropped by the console: both or neither, and the base first, should the page stop between them. */
  const withBase = (key: string, value: string, base: string): void => {
    const was = store.get(base)
    if (!write(base, all.get(base)!)) refused.set(key, refused.get(base)!)
    else if (!write(key, value)) {
      if (was === null) store.remove(base)
      else store.set(base, was)
      refused.set(base, refused.get(key)!)
    }
  }
  // Never longer than before, so there is room.
  for (const [key, value] of plan.ends) {
    if (value === null) store.remove(key)
    else store.set(key, value)
  }
  for (const [which, mine] of [[TIMES[0], true], [TIMES[1], false]] as const) {
    for (const [key, value] of plan.writes) {
      if (isWords(key) !== mine || all.has(draftOfBase(key) ?? '\0')) continue
      if (isDraft(key) && all.has(`${key}:base`)) withBase(key, value, `${key}:base`)
      else write(key, value)
    }
    const next = plan.times(which, new Set(refused.keys()))
    if (next !== null) write(which, next)
  }
  return refused
}
