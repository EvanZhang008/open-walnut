/**
 * The half of the move that runs in a page of the console's origin, where the browser's own store
 * can be read and written: `send` in the old app's WebKit (native/old-app-store.swift), the rest in
 * this app's Chromium (move-in.ts). The page is empty: none of the console's code runs beside it.
 */
import { decode, encode, line, type Encoded } from './codec'
import { applyPlan, asideOf, draftOfBase, FILE_DRAFTS, isDraft, isTimes, isWords, laterRecord, MARK, NOTHING_KNOWN, parse, planLocal, recordId, sameText, STASH, TIMES, timesIn, type Aside, type Both, type Outcome } from './plan'

interface StoreShape { name: string; keyPath: string | string[] | null; autoIncrement: boolean; indexes: Array<{ name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }> }
export type Entry =
  | { at: string; kind: 'local'; key: string; value: string }
  | { at: string; kind: 'database'; name: string; version: number; stores: StoreShape[] }
  | { at: string; kind: 'record'; name: string; store: string; key: Encoded; value: Encoded }
  /** `name`: of the database, and with `store` and `key` of one record in it. */
  | { at: string; kind: 'unreadable'; what: string; why: string; name: string; store?: string; key?: Encoded }
  | { at: string; kind: 'both'; both: Both }

/** Copies of what the server or a disk holds, made again by themselves. Every other database moves. */
const CACHES = ['walnut-filecontent-cache', 'walnut-history-cache', 'walnut-dirlist-cache']
const isCache = (name: string): boolean => CACHES.some((c) => name.startsWith(c))

const wait = <T>(r: IDBRequest<T>): Promise<T> => new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error) })
/** Opens a database as it is, or with the stores it needs; never one that was not asked for. */
function openDatabase(name: string, version?: number, stores: StoreShape[] = []): Promise<IDBDatabase> {
  return new Promise((yes, no) => {
    const r = indexedDB.open(name, version)
    r.onupgradeneeded = () => {
      if (version === undefined) return r.transaction!.abort()
      for (const s of stores) {
        if (r.result.objectStoreNames.contains(s.name)) continue
        const store = r.result.createObjectStore(s.name, { keyPath: s.keyPath, autoIncrement: s.autoIncrement })
        for (const i of s.indexes) store.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry })
      }
    }
    r.onsuccess = () => yes(r.result)
    r.onerror = () => no(r.error)
    r.onblocked = () => no(new Error('in use'))
  })
}
const shapes = (db: IDBDatabase): StoreShape[] => [...db.objectStoreNames].map((name) => {
  const s = db.transaction(name).objectStore(name)
  return { name, keyPath: s.keyPath, autoIncrement: s.autoIncrement, indexes: [...s.indexNames].map((n) => { const i = s.index(n); return { name: n, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry } }) }
})

/** What a report may say of a key: its kind, never its words or which thing it belongs to. */
export const family = (key: string): string => (isDraft(key) ? 'draft' : isWords(key) ? key.split(':')[0]! : 'setting')

/** Everything this origin holds, one line of JSON each, to `post`; with `wordsOnly`, not the settings. Reads only. */
export async function send(post: (text: string) => unknown, wordsOnly = false): Promise<{ entries: number; unreadable: number; sizes: Record<string, { count: number; characters: number }> }> {
  const at = location.origin
  const out = { entries: 0, unreadable: 0, sizes: {} as Record<string, { count: number; characters: number }> }
  const put = async (e: Entry, group: string): Promise<void> => {
    const text = line(e)
    const size = (out.sizes[group] ??= { count: 0, characters: 0 })
    size.count++
    size.characters += text.length
    if (e.kind === 'unreadable') out.unreadable++
    else if (e.kind !== 'database') out.entries++
    await post(text)
  }
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!
    if (wordsOnly && !isWords(key) && !isTimes(key)) continue
    await put({ at, kind: 'local', key, value: localStorage.getItem(key)! }, family(key))
  }
  for (const { name, version } of await indexedDB.databases()) {
    if (!name || isCache(name)) continue
    let db: IDBDatabase
    try { db = await openDatabase(name) } catch (err) { await put({ at, kind: 'unreadable', what: `the database ${name}`, why: String(err), name }, 'unreadable'); continue }
    const stores = shapes(db)
    await put({ at, kind: 'database', name, version: version ?? db.version, stores }, 'database')
    for (const { name: store } of stores) {
      let keys: IDBValidKey[]
      try { keys = await wait(db.transaction(store).objectStore(store).getAllKeys()) } catch (err) { await put({ at, kind: 'unreadable', what: `the database ${name}`, why: String(err), name }, 'unreadable'); continue }
      for (const key of keys) {
        try {
          const value: unknown = await wait(db.transaction(store).objectStore(store).get(key))
          await put({ at, kind: 'record', name, store, key: await encode(key), value: await encode(value) }, name)
        } catch (err) { await put({ at, kind: 'unreadable', what: `an entry of ${name}${typeof key === 'string' ? ` (${key})` : ''}`, why: String(err), name, store, key: await encode(key) }, 'unreadable') }
      }
    }
    db.close()
  }
  return out
}

/** The words this origin holds, as `send` has them. */
export async function hold(): Promise<string[]> {
  const lines: string[] = []
  await send((text) => { lines.push(text) }, true)
  return lines
}

let entries: Entry[] = []
/** The lines of this origin, in as many calls as it takes. */
export function load(lines: string[]): void { for (const l of lines) entries.push(JSON.parse(l) as Entry) }

type Record_ = Extract<Entry, { kind: 'record' }>
export interface Report {
  /** What became of each entry, in the order they were loaded (databases left out). */
  outcomes: Array<Outcome | 'failed'>
  asides: Aside[]
  /** The times are not all in the store. */
  timesLeft: boolean
  /** The reasons of what failed, without a word of it. */
  problems: string[]
}

const local = { get: (k: string) => localStorage.getItem(k), set: (k: string, v: string) => localStorage.setItem(k, v), remove: (k: string) => localStorage.removeItem(k) }

/** What to do with everything loaded; with `write`, also does it. */
export async function moveIn(write: boolean, mark: string): Promise<Report> {
  const report: Report = { outcomes: [], asides: [], timesLeft: false, problems: [] }
  const mine = entries.filter((e) => e.kind === 'local')
  // The same file's text may be in the store and in the database, in either app.
  const filed = new Map<string, unknown>()
  const filedOld = new Map(entries.flatMap((e) => (e.kind === 'record' && e.name === FILE_DRAFTS.name ? [[String(decode(e.key)), decode(e.value)] as const] : [])))
  const stashed = mine.filter((e) => e.key.startsWith(STASH)).map((e) => e.key.slice(STASH.length))
  if (stashed.length > 0 && (await indexedDB.databases()).some((d) => d.name === FILE_DRAFTS.name)) {
    const db = await openDatabase(FILE_DRAFTS.name)
    for (const file of stashed) filed.set(file, await wait(db.transaction(FILE_DRAFTS.store).objectStore(FILE_DRAFTS.store).get(file)))
    db.close()
  }

  const both = entries.find((e) => e.kind === 'both')?.both ?? NOTHING_KNOWN
  const plan = planLocal(mine.map((e) => [e.key, e.value] as const), local.get, Date.now(), { here: (f) => filed.get(f), old: (f) => filedOld.get(f) }, both)
  report.asides = plan.asides
  let refused = new Map<string, string>()
  if (write) {
    // Its room is taken first. With none, nothing moves: no later start could tell that the words reached the disk.
    localStorage.setItem(MARK, '-'.repeat(mark.length))
    refused = applyPlan(plan, local)
    for (const [key, why] of refused) report.problems.push(`${family(key)}: ${why}`)
  }
  report.timesLeft = TIMES.some((k) => plan.times(k) !== null)
  const locals = plan.outcomes.map((o, i) => (refused.has(mine[i]!.key) ? 'failed' : o))

  if (write) for (const id of both.goneRecords) await endRecord(id)
  const records: Array<Outcome | 'failed'> = []
  const dbs = new Map<string, IDBDatabase | Error | null>()
  for (const e of entries) {
    if (e.kind !== 'database') continue
    try { dbs.set(e.name, await databaseFor(e, write)) } catch (err) { dbs.set(e.name, err as Error) }
  }
  for (const e of entries) {
    if (e.kind !== 'record') continue
    try {
      const db = dbs.get(e.name)
      if (db === undefined) throw new Error('its database is not in the file')
      if (db instanceof Error) throw db
      records.push(await moveRecord(db, e, write, report, both))
    } catch (err) { records.push('failed'); report.problems.push(`${e.name}: ${String(err)}`) }
  }
  for (const db of dbs.values()) if (db && !(db instanceof Error)) db.close()
  if (write) localStorage.setItem(MARK, mark)

  // Back in the order they came.
  let l = 0, r = 0
  report.outcomes = entries.filter((e) => e.kind === 'local' || e.kind === 'record').map((e) => (e.kind === 'local' ? locals[l++]! : records[r++]!))
  return report
}

/** Null: it is not here yet, and nothing is to be written. */
async function databaseFor(e: Extract<Entry, { kind: 'database' }>, write: boolean): Promise<IDBDatabase | null> {
  const here = (await indexedDB.databases()).find((d) => d.name === e.name)
  if (!here && !write) return null
  // The console opens it with its own version: one raised without need could never be opened again.
  if (write && (here?.version ?? 0) < e.version) return openDatabase(e.name, e.version, e.stores)
  return openDatabase(e.name)
}

/** Deletes a record that was saved or discarded in the other app. Its database is here, or the record would not be. */
async function endRecord(id: string): Promise<void> {
  const [name, store, key] = JSON.parse(id) as [string, string, Encoded]
  const db = await openDatabase(name)
  try {
    const t = db.transaction(store, 'readwrite', { durability: 'strict' })
    const done = finished(t)
    t.objectStore(store).delete(decode(key) as IDBValidKey)
    await done
  } finally { db.close() }
}
const finished = (t: IDBTransaction): Promise<void> => new Promise((yes, no) => { t.oncomplete = () => yes(); t.onabort = () => no(t.error); t.onerror = () => no(t.error) })

async function moveRecord(db: IDBDatabase | null, e: Record_, write: boolean, report: Report, both: Both): Promise<Outcome> {
  const key = decode(e.key) as IDBValidKey
  // A look before the writes says what they will do, so that what they push aside is a file first.
  const there = db !== null && (write || db.objectStoreNames.contains(e.store))
  let mine: unknown = there ? await wait(db.transaction(e.store).objectStore(e.store).get(key)) : undefined
  const old = decode(e.value)
  let had = both.hadRecords.includes(recordId(e.name, e.store, e.key))
  if (e.name === FILE_DRAFTS.name) {
    // The console puts a stash over an earlier record as it opens.
    const theirs = entries.find((x) => x.kind === 'local' && x.key === STASH + String(key))
    if (theirs?.kind === 'local' && laterRecord(old, parse(theirs.value)) === 'old') return 'older'
    const stash = parse(localStorage.getItem(STASH + String(key)))
    if (stash !== undefined && (mine === undefined || laterRecord(mine, stash) === 'old')) { mine = stash; had = both.had.includes(STASH + String(key)) }
    if (sameText(mine, old)) return 'settled'
  }
  const mineText = mine === undefined ? null : line(await encode(mine))
  const oldText = line(e.value)
  if (mineText === oldText) return 'settled'
  const inPlace = mine === undefined ? 'old' : laterRecord(mine, old)
  if (mine !== undefined && !(inPlace === 'old' && had)) report.asides.push(asideOf(`${e.name}/${e.store}`, inPlace === 'old' ? mine : old, inPlace === 'old' ? mineText! : oldText))
  if (inPlace === 'mine') return 'aside'
  if (write && db) {
    // Strict: on the disk before it counts as written.
    const t = db.transaction(e.store, 'readwrite', { durability: 'strict' })
    const store = t.objectStore(e.store)
    const done = finished(t)
    if (store.keyPath === null) store.put(old, key)
    else store.put(old)
    await done
  }
  return mine === undefined ? 'placed' : 'replaced'
}

/** When each draft here was last written or removed. */
export const times = (): Record<string, number> => timesIn([localStorage.getItem(TIMES[0])])
/** The unsent words in these boxes, and the times: what the server's entries are held against. */
export function words(boxes: string[]): { words: Record<string, string>; times: Record<string, number> } {
  const at = times()
  // The page stopped between a note's base and the note: the console would hold the server's note against this base, and drop it.
  for (const k of boxes) {
    const note = draftOfBase(k)
    if (note !== undefined && boxes.includes(note) && localStorage.getItem(note) === null && at[k] === undefined) localStorage.removeItem(k)
  }
  return { words: Object.fromEntries(boxes.flatMap((k) => { const v = localStorage.getItem(k); return v === null ? [] : [[k, v]] })), times: at }
}

export const mark = (): string | null => localStorage.getItem(MARK)
/** Seen. What stays says that this store is the one words were moved to: gone with the store, nothing missing there counts as sent (both.ts). */
export const unmark = (): void => localStorage.setItem(MARK, '-')

/** What is here now, for telling whether it changed: the words, and all. Files by their size, so none is read. */
export async function sign(): Promise<{ words: string; all: string }> {
  const [words, rest]: [string[], string[]] = [[], []]
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!
    if (key !== MARK) (isWords(key) || key === TIMES[0] ? words : rest).push(`${JSON.stringify(key)} ${JSON.stringify(localStorage.getItem(key))}`)
  }
  for (const { name } of await indexedDB.databases()) {
    if (!name || isCache(name)) continue
    // One that cannot be read is in the file by name (`send`), and holds nothing else up.
    let db: IDBDatabase
    try { db = await openDatabase(name) } catch { words.push(`${name} not opened`); continue }
    for (const s of db.objectStoreNames) {
      try {
        const store = db.transaction(s).objectStore(s)
        const [keys, values] = await Promise.all([wait(store.getAllKeys()), wait(store.getAll() as IDBRequest<unknown[]>)])
        words.push(`${name}/${s} ${JSON.stringify([keys, values], (_k, v: unknown) => (v instanceof Blob ? ['file', v.size, v.type] : v))}`)
      } catch { words.push(`${name}/${s} not read`) }
    }
    db.close()
  }
  const hash = async (list: string[]): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(list.sort().join('\n'))))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const w = await hash(words)
  return { words: w, all: await hash([w, ...rest]) }
}

export interface Kept { words: string; all: string; lines?: string[] }
/** What is here, unless it is as `last` says; `calm`: only the words count, and only while the page has nothing else to do. */
export async function keep(last: { words?: string; all?: string }, calm: boolean): Promise<Kept | null> {
  if (calm && !document.hidden && !await new Promise<boolean>((yes) => { requestIdleCallback(() => yes(true)); setTimeout(() => yes(false), 5000) })) return null
  const now = await sign()
  if (calm ? now.words === last.words : now.all === last.all) return now
  const lines: string[] = []
  await send((text) => { lines.push(text) })
  return { ...now, lines }
}

Object.assign(globalThis, { walnutMove: { send, hold, keep, load, moveIn, words, times, mark, unmark } })
