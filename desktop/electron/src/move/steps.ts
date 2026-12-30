/**
 * The steps of the move and their order; no Electron here (move-in.ts), so a test can stop them
 * anywhere (tests/desktop/electron-move-histories.test.ts). Any step can be the last one of a start:
 * a crash, a power cut, a quit. So what is still to do, and what the person has still to be told, is
 * worked out at each start from the files (the export, moved.log, state.json, other-versions/) and
 * never carried in a variable past the step that writes it down.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { compare, takenBack } from './both'
import { isMoved, knownFiles, lineToMove, lostWords, marksOf, notMoved, readEntries, wanted, type Line } from './entries'
import { dropAsides, dropDamaged, exportFile, giveUpDamaged, keepAsides, lastExport, readExport, readMoveState, saveMoveState, writePrivate } from './file'
import { notMovedYet, OLD_APP_OPEN, STARTS, type Notice } from './notice'
import type { Exported } from './old-store'
import type { Report } from './page'
import { isSettled, nameOf, timesIn, TIMES, type Aside } from './plan'
import { addToRecord, readRecord, recordSize, type MoveRecord } from './record'
import { oweCheck } from './server-check'

/** The checked export goes after this long; until then it is the way back for any word. */
const KEPT_MS = 30 * 86_400_000
/** What one call hands the page. */
const CHUNK = 4_000_000

export interface MovePage { call<T>(js: string): Promise<T>; close(): void }
export interface Host {
  /** The folder of the move. */
  dir: string
  /** The folder where the other app keeps the record of what it took in from this one; null: it takes nothing in. */
  other: string | null
  /** The file this app leaves for the other one, which it wrote itself; null: it leaves none. */
  own: string | null
  /** Whether the Mac was started since that file was written, and since `setAside`: a power cut may have taken what this app's store had then. */
  rebooted(setAside: number): boolean
  /** Which app the words come from: it is called by its name (notice.ts). */
  from: 'swift' | 'chromium'
  /** The old app's store, when this app took its place; null beside it, where only an export put into the folder by hand moves. */
  store: string | null
  /** How that store's files look now (storeSign); null with no store. */
  sign(): string | null
  exportStore(): Promise<{ result: Exported; report: string }>
  /** An empty page of this address, with page.ts in it. */
  openPage(origin: string): Promise<MovePage>
  /** Asks Chromium to put its store on the disk. */
  flush(): void
  /** Past the deadline, or the person quits: nothing more is written. */
  stopped(): boolean
  log(event: string, detail?: Record<string, unknown>): void
}

async function loadLines(page: MovePage, lines: string[]): Promise<void> {
  for (let i = 0; i < lines.length;) {
    const part: string[] = []
    for (let size = 0; i < lines.length && (part.length === 0 || size + lines[i]!.length < CHUNK); i++) { part.push(lines[i]!); size += lines[i]!.length }
    await page.call(`walnutMove.load(${JSON.stringify(part)})`)
  }
}

/** Looks for the marks of earlier batches at this address. One that is not there never reached the disk: its entries are lost, and may move again. */
async function checkMark(h: Host, page: MovePage, origin: string, all: Line[], record: MoveRecord): Promise<void> {
  const batches = [...record.pending].filter(([, p]) => p.origin === origin)
  if (batches.length === 0) return
  const mark = await page.call<string | null>('walnutMove.mark()')
  const lost = batches.filter(([id]) => id !== mark).flatMap(([, p]) => p.versions)
  // Some of the words may be there without the rest.
  if (lost.length > 0) {
    oweCheck(h.dir, origin, all.filter((l) => lost.includes(l.version) || l.items.some((v) => lost.includes(v))))
    // The export is gone through again, for what ended there is no entry of it. Written first: only this start knows of the loss.
    saveMoveState(h.dir, { ...readMoveState(h.dir), id: undefined })
  }
  addToRecord(h.dir, record, [...lost.map((v) => `lost ${v}`), ...batches.map(([id]) => `checked ${id}`)])
  if (lost.length > 0) h.log('drafts_lost_since', { versions: lost.length })
  await page.call('walnutMove.unmark()')
}
/** Both looks at what is in the store. What went from it since this app's own last file, and nothing says why, counts as lost, and is a file until it is back. */
async function lookHere(h: Host, page: MovePage, origin: string, all: Line[], record: MoveRecord, own: Own): Promise<{ here: Line[]; files: Aside[] }> {
  await checkMark(h, page, origin, all, record)
  const here = readEntries({ lines: await page.call<string[]>('walnutMove.hold()') }).get(origin) ?? []
  // In the store after all (a database is on the disk at once), whatever the mark says: what goes from here later was sent.
  const back = h.other === null ? [] : here.flatMap((l) => [l.version, ...l.items]).filter((v) => record.lost.has(v))
  addToRecord(h.dir, record, back.map((v) => `had ${v}`))
  const { versions, asides } = takenBack(own.get(origin) ?? [], here)
  const lost = [...new Set(versions)].filter((v) => !record.lost.has(v))
  if (lost.length > 0) {
    keepAsides(h.dir, asides)
    addToRecord(h.dir, record, lost.map((v) => `lost ${v}`))
    h.log('words_taken_back', { versions: lost.length })
  }
  // Once for each start of the Mac. With an address that did not open, the next start looks again.
  own.toLookAt.delete(origin)
  if (own.size > 0 && own.toLookAt.size === 0) fs.rmSync(path.join(h.dir, SET_ASIDE), { force: true })
  return { here, files: lost.length > 0 ? asides : [] }
}
/**
 * The entries of an address in the file this app wrote last, and nothing unless a power cut may have come after it: the store is put on
 * the disk before each file (keep-words.ts), so after a mere crash what is missing in it was sent.
 */
class Own extends Map<string, Line[]> { readonly toLookAt = new Set(this.keys()) }
const SET_ASIDE = 'own-before-start.jsonl'
function ownFile(h: Host): Own {
  const aside = path.join(h.dir, SET_ASIDE)
  try {
    // Set aside first: this start may not get to look at it, and the next save takes its place.
    if (h.own !== null && h.rebooted(readMoveState(h.dir).setAside ?? 0)) {
      writePrivate(aside, fs.readFileSync(h.own, 'utf8'))
      saveMoveState(h.dir, { ...readMoveState(h.dir), setAside: Date.now() })
    }
    const own = new Own(fs.existsSync(aside) ? readEntries(readExport(aside)) : [])
    if (own.size === 0) fs.rmSync(aside, { force: true })
    return own
  } catch (err) {
    if (h.stopped()) throw err
    h.log('own_file_not_read', { error: (err as Error).message })
    return new Own()
  }
}

async function checkMarks(h: Host, entries: Map<string, Line[]>, record: MoveRecord, own: Own): Promise<void> {
  for (const origin of new Set([...[...record.pending.values()].map((p) => p.origin), ...own.keys()])) {
    try {
      const page = await h.openPage(origin)
      try { await lookHere(h, page, origin, entries.get(origin) ?? [], record, own) } finally { page.close() }
    } catch (err) { if (h.stopped()) throw err } // Its batch stays unchecked, or its entries lost: both in the record.
  }
}

interface Tally { counts: Record<string, number>; problems: string[]; left: Map<string, string>; unchecked: boolean }

/** The other app's side of an address: its record as it was when its export was made, and the mark in its store. */
interface There { record(origin: string): MoveRecord | null; mark(origin: string): string | null; own: Own }

async function moveOrigin(h: Host, origin: string, all: Line[], record: MoveRecord, tally: Tally, there: There): Promise<void> {
  const batch = randomUUID()
  const run = (page: MovePage, write: boolean): Promise<Report> => page.call<Report>(`walnutMove.moveIn(${write}, ${JSON.stringify(batch)})`)
  let page = await h.openPage(origin)
  let texts: string[]
  let files: Aside[]
  /** The entries the page answers for, and which versions of each this batch put into the record. */
  let counted: Line[]
  const mine = new Map<Line, string[]>()
  try {
    const look = await lookHere(h, page, origin, all, record, there.own)
    const { here } = look
    files = look.files
    const theirs = there.record(origin)
    const { both, versions, ends } = compare(all, here, { mine: record, theirs, mark: there.mark(origin) })
    const known = knownFiles(all, { ...record, moved: new Set([...record.moved, ...[...theirs?.moved ?? []].filter((v) => !record.lost.has(v))]) }, timesIn([here.find((l) => l.key === TIMES[0])?.value as string | undefined]))
    keepAsides(h.dir, known.asides)
    addToRecord(h.dir, record, [...versions, ...known.versions].map((v) => `had ${v}`))
    const lines = wanted(all, record)
    counted = lines.filter((l) => l.kind !== 'database')
    texts = [...lines.map((l) => lineToMove(l, record)), JSON.stringify({ at: origin, kind: 'both', both })]
    await loadLines(page, texts)
    keepAsides(h.dir, (await run(page, false)).asides)
    oweCheck(h.dir, origin, lines)
    addToRecord(h.dir, record, [...new Set(counted.flatMap((l) => [l.version, ...l.items, ...l.bare]))].filter((v) => !record.moved.has(v) && !record.tried.has(v)).map((v) => `trying ${v}`))
    const moved = await run(page, true)
    // The same as before the writes, unless a database was not there to be looked into.
    keepAsides(h.dir, moved.asides)
    counted.forEach((l, i) => { if (moved.outcomes[i] !== 'failed') mine.set(l, [l.version, ...l.items, ...l.bare].filter((v) => !record.moved.has(v))) })
    addToRecord(h.dir, record, [...new Set([...[...mine.values()].flat(), ...ends])].map((v) => `moved ${origin} ${batch} ${v}`))
    for (const o of moved.outcomes) tally.counts[o] = (tally.counts[o] ?? 0) + 1
    tally.problems.push(...moved.problems)
  } finally { page.close() }
  h.flush()

  // Read back by a page of its own.
  page = await h.openPage(origin)
  try {
    await loadLines(page, texts)
    const back = await run(page, false)
    addToRecord(h.dir, record, counted.filter((_l, i) => !isSettled(back.outcomes[i]!)).flatMap((l) => (mine.get(l) ?? []).map((v) => `lost ${v}`)))
    if (back.timesLeft) tally.problems.push('times not written')
    tally.problems.push(...back.problems)
    if (files.length > 0) {
      // Of what counted as lost, some is here again, and needs no file.
      const still = takenBack(there.own.get(origin) ?? [], readEntries({ lines: await page.call<string[]>('walnutMove.hold()') }).get(origin) ?? []).asides
      keepAsides(h.dir, still)
      dropAsides(h.dir, files.filter((a) => !still.some((b) => b.label === a.label && b.text === a.text)))
    }
  } finally { page.close() }
}

async function moveAll(h: Host, entries: Map<string, Line[]>, record: MoveRecord, there: There): Promise<Tally> {
  const tally: Tally = { counts: {}, problems: [], left: new Map(), unchecked: false }
  for (const [origin, all] of entries) {
    try { if (wanted(all, record).length > 0 || there.mark(origin) !== null) await moveOrigin(h, origin, all, record, tally, there) } catch (err) {
      if (h.stopped()) throw err
      tally.unchecked = true
      tally.problems.push((err as Error).message)
    }
  }
  for (const l of notMoved(entries.values(), record)) tally.left.set(l.version, nameOf(l))
  h.log('drafts_moved', { entries: [...entries.values()].flat().length, counts: tally.counts, left: tally.left.size, problems: [...new Set(tally.problems)].slice(0, 10) })
  return tally
}

/** Nothing could be moved at this start. Said at the first and at the last try (notice.ts has the last). `begun`: the store was read, and it is the entries that did not move. */
export function failedStart(h: Host, begun: boolean): Notice {
  const { tries = 0, ...state } = readMoveState(h.dir)
  if (tries + 1 < STARTS) {
    saveMoveState(h.dir, { ...state, tries: tries + 1 })
    return tries > 0 ? null : notMovedYet(h.from)
  }
  const { e } = begun ? lastExport(h.dir, () => {}) : { e: null }
  saveMoveState(h.dir, {
    ...state, at: Date.now(), gaveUp: true,
    ...(e ? { told: notMoved(readEntries(e).values(), readRecord(h.dir)).map((l) => l.version) } : {}),
    // Until that store changes (signed now, after our own reads of it); then it is tried again.
    ...(!begun && h.store !== null ? { store: h.sign() ?? undefined } : {}),
  })
  giveUpDamaged(h.dir)
  return null
}

/** The end of a pass: finished, or tried again at the next start, or given up on by name. */
function finish(h: Host, tally: Tally): void {
  const { tries = 0, ...state } = readMoveState(h.dir)
  // What moved after all is not given up on: if a power cut takes it back, it moves again.
  const told = (state.told ?? []).filter((v) => tally.left.has(v))
  const news = [...tally.left].filter(([version]) => !told.includes(version))
  if ((news.length > 0 || (tally.unchecked && tally.left.size === 0)) && tries + 1 < STARTS) return saveMoveState(h.dir, { ...state, told, tries: tries + 1 })
  const unsaid = [...new Set([...(state.unsaid ?? []), ...news.map(([, name]) => name)])]
  if (news.length > 0) fs.writeFileSync(path.join(h.dir, 'not-moved.txt'), unsaid.join('\n') + '\n', { mode: 0o600 })
  saveMoveState(h.dir, { ...state, at: Date.now(), told: [...told, ...news.map(([version]) => version)], unsaid })
}

/** One start. `begin` is called once the entries are there and only the writing is left. Returns what no file says; toTell adds the rest. */
export async function runMove(h: Host, begin: () => void): Promise<Notice> {
  const { dir } = h
  const record = readRecord(dir)
  const last = lastExport(dir, (error) => h.log('export_damaged', { error }))
  let { e } = last
  let entries = e ? readEntries(e) : new Map<string, Line[]>()
  const own = ownFile(h)
  await checkMarks(h, entries, record, own)
  let state = readMoveState(dir)
  const told = new Set(state.told)
  let again = state.tries !== undefined || (e !== null && (e.id !== state.id || notMoved(entries.values(), record).some((l) => !told.has(l.version))))
  const sign = h.store === null ? null : h.sign()
  if (sign !== null && (sign !== state.store || state.tries !== undefined || last.damaged)) {
    // The next export takes the place of this one. If the old app dropped them since (the server told it to), these have no other copy.
    const lost = lostWords(entries.values(), record)
    keepAsides(dir, lost)
    const theirRecord = h.other === null ? undefined : recordSize(h.other)
    const { result, report } = await h.exportStore()
    if (h.stopped()) throw new Error('stopped')
    h.log('old_store_exported', { result, report })
    const made = result === 'written' ? readExport(exportFile(dir)) : null
    if (made) { e = made; entries = readEntries(made); state = { ...state, theirRecord } }
    if (result !== 'nothing') dropAsides(dir, lost.filter((a) => [...entries.values()].flat().some((l) => l.key === a.label && l.value === a.text)))
    if (result === 'old app open') return OLD_APP_OPEN
    if (result === 'failed') throw new Error('the old store could not be read')
    const some = made !== null && [...entries.values()].flat().some((l) => l.kind !== 'database')
    // Every Walnut app keeps something there: a store with databases and no entry was not read.
    if (sign !== '' && !some) throw new Error('nothing was read from a store that is not empty')
    again = true
    dropDamaged(dir)
    // Taken now: WebKit folds its log into the database when it opens one. Entries from a store whose
    // files are not where we look: no sign, so it is asked at every start.
    const after = h.sign()
    state = { ...state, store: after === null || (after === '' && some) ? undefined : after }
  } else if (last.damaged) throw new Error('the export is damaged')
  if (!e) saveMoveState(dir, { ...state, tries: undefined })
  else if (again) {
    saveMoveState(dir, { ...state, id: e.id, tries: state.tries ?? 0 })
    begin()
    const marks = marksOf(e)
    const { addresses } = e
    const theirs = (origin: string): MoveRecord | null => (h.other === null ? null : readRecord(h.other, (addresses ? addresses[origin]?.record : state.theirRecord) ?? 0))
    finish(h, await moveAll(h, entries, record, { record: theirs, mark: (origin) => marks.get(origin) ?? null, own }))
  } else if (state.at !== undefined && Date.now() - state.at > KEPT_MS && record.pending.size === 0 && [...entries.values()].flat().every((l) => l.kind === 'database' || isMoved(l, record))) {
    dropDamaged(dir)
    fs.rmSync(exportFile(dir))
  }
  return null
}
