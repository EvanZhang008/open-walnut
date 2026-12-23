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
import { isMoved, lineToMove, notMoved, readEntries, wanted, type Line } from './entries'
import { asideKept, dropDamaged, exportFile, giveUpDamaged, keepAsides, lastExport, newOthers, otherVersions, readExport, readMoveState, saveMoveState, type Exported } from './file'
import type { Report } from './page'
import { isSettled, nameOf } from './plan'
import { addToRecord, readRecord, type MoveRecord } from './record'

/** The checked export goes after this long; until then it is the way back for any word. */
const KEPT_MS = 30 * 86_400_000
/** What cannot be moved is tried at this many starts, then said, and the move is finished. */
export const STARTS = 3
/** What one call hands the page. */
const CHUNK = 4_000_000

export interface MovePage { call<T>(js: string): Promise<T>; close(): void }
export interface Host {
  /** The folder of the move. */
  dir: string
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

/** What the person is told, once the console's window is there; nothing when all went well. `seen`: they were. */
export type Notice = { kind: string; message: string; detail: string; show?: string; seen?: () => void } | null

async function loadLines(page: MovePage, lines: string[]): Promise<void> {
  for (let i = 0; i < lines.length;) {
    const part: string[] = []
    for (let size = 0; i < lines.length && (part.length === 0 || size + lines[i]!.length < CHUNK); i++) { part.push(lines[i]!); size += lines[i]!.length }
    await page.call(`walnutMove.load(${JSON.stringify(part)})`)
  }
}

/** Looks for the marks of earlier batches at this address. One that is not there never reached the disk: its entries are lost, and may move again. */
async function checkMark(h: Host, page: MovePage, origin: string, record: MoveRecord): Promise<void> {
  const batches = [...record.pending].filter(([, p]) => p.origin === origin)
  if (batches.length === 0) return
  const mark = await page.call<string | null>('walnutMove.mark()')
  const lost = batches.filter(([id]) => id !== mark).flatMap(([, p]) => p.versions)
  addToRecord(h.dir, record, [...lost.map((v) => `lost ${v}`), ...batches.map(([id]) => `checked ${id}`)])
  if (lost.length > 0) h.log('drafts_lost_since', { versions: lost.length })
  await page.call('walnutMove.unmark()')
}
async function checkMarks(h: Host, record: MoveRecord): Promise<void> {
  for (const origin of new Set([...record.pending.values()].map((p) => p.origin))) {
    try {
      const page = await h.openPage(origin)
      try { await checkMark(h, page, origin, record) } finally { page.close() }
    } catch (err) { if (h.stopped()) throw err } // Its batch stays unchecked, or its entries lost: both in the record.
  }
}

interface Tally { counts: Record<string, number>; problems: string[]; left: Map<string, string>; unchecked: boolean }

/** The versions that will not be in place are files, or nothing goes on. */
function keepAll(h: Host, asides: Report['asides']): void {
  keepAsides(h.dir, asides)
  if (!asides.every((a) => asideKept(h.dir, a))) throw new Error('a second version was not kept')
}

async function moveOrigin(h: Host, origin: string, all: Line[], record: MoveRecord, tally: Tally): Promise<void> {
  const batch = randomUUID()
  const run = (page: MovePage, write: boolean): Promise<Report> => page.call<Report>(`walnutMove.moveIn(${write}, ${JSON.stringify(batch)})`)
  let page = await h.openPage(origin)
  let texts: string[]
  /** The entries the page answers for, and which versions of each this batch put into the record. */
  let counted: Line[]
  const mine = new Map<Line, string[]>()
  try {
    await checkMark(h, page, origin, record)
    const lines = wanted(all, record)
    counted = lines.filter((l) => l.kind !== 'database')
    texts = lines.map((l) => lineToMove(l, record))
    await loadLines(page, texts)
    keepAll(h, (await run(page, false)).asides)
    const moved = await run(page, true)
    // The same as before the writes, unless a database was not there to be looked into.
    keepAll(h, moved.asides)
    counted.forEach((l, i) => { if (moved.outcomes[i] !== 'failed') mine.set(l, [l.version, ...l.items].filter((v) => !record.moved.has(v))) })
    addToRecord(h.dir, record, [...new Set([...mine.values()].flat())].map((v) => `moved ${origin} ${batch} ${v}`))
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
  } finally { page.close() }
}

async function moveAll(h: Host, entries: Map<string, Line[]>, record: MoveRecord): Promise<Tally> {
  const tally: Tally = { counts: {}, problems: [], left: new Map(), unchecked: false }
  for (const [origin, all] of entries) {
    try { if (wanted(all, record).length > 0) await moveOrigin(h, origin, all, record, tally) } catch (err) {
      if (h.stopped()) throw err
      tally.unchecked = true
      tally.problems.push((err as Error).message)
    }
  }
  for (const l of notMoved(entries.values(), record)) tally.left.set(l.version, nameOf(l))
  h.log('drafts_moved', { entries: [...entries.values()].flat().length, counts: tally.counts, left: tally.left.size, problems: [...new Set(tally.problems)].slice(0, 10) })
  return tally
}

/** Nothing could be moved at this start. Said at the first and at the last try. `begun`: the store was read, and it is the entries that did not move. */
export function failedStart(h: Host, begun: boolean): Notice {
  const { tries = 0, ...state } = readMoveState(h.dir)
  if (tries + 1 < STARTS) {
    saveMoveState(h.dir, { ...state, tries: tries + 1 })
    return tries > 0 ? toTell(h) : { kind: 'not-moved', message: 'The unsent drafts of the old Walnut app were not moved yet.', detail: 'Nothing is lost: the old app still has them. Walnut tries again the next time it opens.' }
  }
  const { e } = begun ? lastExport(h.dir, () => {}) : { e: null }
  saveMoveState(h.dir, {
    ...state, at: Date.now(), gaveUp: true,
    ...(e ? { told: notMoved(readEntries(e).values(), readRecord(h.dir)).map((l) => l.version) } : {}),
    // Until that store changes (signed now, after our own reads of it); then it is tried again.
    ...(!begun && h.store !== null ? { store: h.sign() ?? undefined } : {}),
  })
  giveUpDamaged(h.dir)
  return toTell(h)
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

/** What the files say the person was not told yet. It counts as told once they saw it, not when it was written. */
function toTell(h: Host): Notice {
  const { dir } = h
  const { unsaid = [], gaveUp, toldFiles = [] } = readMoveState(dir)
  const files = newOthers(dir, toldFiles)
  const parts: Array<NonNullable<Notice>> = []
  if (gaveUp) parts.push({ kind: 'gave-up', message: 'The unsent drafts of the old Walnut app could not be moved.', detail: `Walnut tried at ${STARTS} starts. They are still in the old app, which keeps them in the folder shown here.`, show: h.store ?? dir })
  if (unsaid.length > 0) {
    parts.push({
      kind: 'left-behind', message: `${unsaid.length} ${unsaid.length === 1 ? 'entry' : 'entries'} of the old Walnut app could not be moved.`, show: dir,
      detail: [...unsaid.slice(0, 5), ...(unsaid.length > 5 ? [`and ${unsaid.length - 5} more, listed in not-moved.txt`] : []), '', 'The old app still has them. Everything else was moved.'].join('\n'),
    })
  }
  if (files.length > 0) {
    parts.push({
      kind: 'other-versions', message: `${files.length} unsent ${files.length === 1 ? 'draft was' : 'drafts were'} kept as text files.`, show: otherVersions(dir),
      detail: 'The two Walnut apps held different words in the same place. The later ones are in Walnut, or were sent or cleared there. The others are kept whole in the folder shown here.',
    })
  }
  const [first, ...rest] = parts
  if (!first) return null
  return {
    ...first, detail: [first.detail, ...rest.flatMap((p) => ['', p.message, p.detail])].join('\n'),
    seen: () => {
      const { unsaid: names = [], gaveUp: _said, ...state } = readMoveState(dir)
      saveMoveState(dir, { ...state, unsaid: names.filter((n) => !unsaid.includes(n)), toldFiles: [...(state.toldFiles ?? []), ...files] })
    },
  }
}

const OLD_APP_OPEN: Notice = { kind: 'old-app-open', message: 'Your unsent drafts are still in the old Walnut app.', detail: 'Quit the old Walnut app, then open this one again: they are moved as it starts.' }

/** One start. `begin` is called once the entries are there and only the writing is left. */
export async function runMove(h: Host, begin: () => void): Promise<Notice> {
  const { dir } = h
  const record = readRecord(dir)
  await checkMarks(h, record)
  let state = readMoveState(dir)
  const last = lastExport(dir, (error) => h.log('export_damaged', { error }))
  let { e } = last
  let entries = e ? readEntries(e) : new Map<string, Line[]>()
  const told = new Set(state.told)
  let again = state.tries !== undefined || (e !== null && (e.id !== state.id || notMoved(entries.values(), record).some((l) => !told.has(l.version))))
  const sign = h.store === null ? null : h.sign()
  if (sign !== null && (sign !== state.store || state.tries !== undefined || last.damaged)) {
    const { result, report } = await h.exportStore()
    if (h.stopped()) throw new Error('stopped')
    h.log('old_store_exported', { result, report })
    if (result === 'old app open') return OLD_APP_OPEN
    if (result === 'failed') throw new Error('the old store could not be read')
    const made = result === 'nothing' ? null : readExport(exportFile(dir))
    if (made) { e = made; entries = readEntries(made) }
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
    finish(h, await moveAll(h, entries, record))
  } else if (state.at !== undefined && Date.now() - state.at > KEPT_MS && record.pending.size === 0 && [...entries.values()].flat().every((l) => l.kind === 'database' || isMoved(l, record))) {
    dropDamaged(dir)
    fs.rmSync(exportFile(dir))
  }
  return toTell(h)
}
