/**
 * The unsent words of the installed Mac app, carried into this one, before the console's own code
 * runs. They live in that app's WebKit store on this Mac, and for many of them nowhere else.
 *
 *   native/old-app-store ──> moved-in/export.jsonl ──> an empty page of the console's address ──> read back
 *
 * The export only reads: the old app finds everything as it left it, and what is typed there later is
 * moved at the next start of this one. What was moved is in one record (record.ts), and is not
 * moved again. Chromium puts localStorage on the disk some seconds late, so each batch leaves a mark
 * after its words, which the next start looks for.
 */
import { app, BrowserWindow, dialog, session, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BACKGROUND, log } from '../shell-state'
import { asideKept, exportFile, exportOldStore, folder, keepAsides, otherVersions, readExport, readMoveState, saveMoveState, storeSign, type Export, type MoveState } from './file'
import type { Report } from './page'
import { draftOfBase, isSettled, nameOf, TIMES } from './plan'
import { addToRecord, readRecord, versionOf, type MoveRecord } from './record'

const oldStore = (): string => path.join(app.getPath('home'), 'Library/WebKit/com.local.walnut-desktop')
/** A page that hangs must not keep the console from opening. */
const DEADLINE_MS = 180_000
/** The checked export goes after this long; until then it is the way back for any word. */
const KEPT_MS = 30 * 86_400_000
/** What cannot be moved is tried at this many starts, then said, and the move is finished. */
const STARTS = 3
/** What one call hands the page. */
const CHUNK = 4_000_000

const script = (): string => path.join(__dirname, 'move-page.js')

interface MovePage { call<T>(js: string): Promise<T>; close(): void }
let open: MovePage | null = null
/** Past the deadline, or the person quits: nothing more is written. */
const stop = new AbortController()

/** An empty page at `origin`, which no server is asked for: the store is the origin's, the code is ours. */
async function openPage(origin: string): Promise<MovePage> {
  if (stop.signal.aborted) throw new Error('stopped')
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  const close = (): void => { if (!win.isDestroyed()) win.destroy() }
  const gone = new Promise<never>((_yes, no) => {
    win.webContents.once('render-process-gone', () => no(new Error('the page stopped')))
    win.once('closed', () => no(new Error('the page was closed')))
  })
  gone.catch(() => {})
  const call = <T>(js: string): Promise<T> => Promise.race([win.webContents.executeJavaScript(js) as Promise<T>, gone])
  open = { call, close }
  try {
    await Promise.race([win.loadURL(`${origin}/walnut-move-in`), gone])
    if (await call('document.title') !== 'walnut-move-in') throw new Error('another page answered')
    await call(fs.readFileSync(script(), 'utf8') + ';0')
    return open
  } catch (err) { close(); throw err }
}

/** One line of the export. `version`: its hash, by which the record knows it. */
interface Line { text: string; version: string; at: string; kind: string; key?: unknown; name?: string; what?: string }

function readEntries(e: Export): Map<string, Line[]> {
  const out = new Map<string, Line[]>()
  for (const text of e.lines) {
    const { at, kind, key, name, what } = JSON.parse(text) as Line
    if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(at)) throw new Error('an entry of another site')
    out.set(at, [...(out.get(at) ?? []), { text, version: versionOf(text), at, kind, key, name, what }])
  }
  return out
}

/** What is new among an address's entries, with what it needs beside it: its database, its draft's base, the times. */
function wanted(all: Line[], record: MoveRecord): Line[] {
  const fresh = new Set(all.filter((l) => l.kind !== 'database' && l.kind !== 'unreadable' && !record.moved.has(l.version)))
  if (fresh.size === 0) return []
  const keys = new Set([...fresh].filter((l) => l.kind === 'local').map((l) => l.key))
  const databases = new Set([...fresh].filter((l) => l.kind === 'record').map((l) => l.name))
  return all.filter((l) => fresh.has(l) || (l.kind === 'database' && databases.has(l.name))
    || (l.kind === 'local' && ((TIMES as readonly unknown[]).includes(l.key) || keys.has(draftOfBase(String(l.key))))))
}

async function loadLines(page: MovePage, lines: Line[]): Promise<void> {
  for (let i = 0; i < lines.length;) {
    const part: string[] = []
    for (let size = 0; i < lines.length && (part.length === 0 || size + lines[i]!.text.length < CHUNK); i++) { part.push(lines[i]!.text); size += lines[i]!.text.length }
    await page.call(`walnutMove.load(${JSON.stringify(part)})`)
  }
}

/** Looks for the marks of earlier batches at this address. True: one never reached the disk, and its entries may move again. */
async function checkMark(dir: string, page: MovePage, origin: string, record: MoveRecord): Promise<boolean> {
  const batches = [...record.pending].filter(([, p]) => p.origin === origin)
  if (batches.length === 0) return false
  const mark = await page.call<string | null>('walnutMove.mark()')
  const lost = batches.filter(([id]) => id !== mark)
  addToRecord(dir, record, [...lost.flatMap(([, p]) => p.versions.map((v) => `lost ${v}`)), ...batches.map(([id]) => `checked ${id}`)])
  await page.call('walnutMove.unmark()')
  if (lost.length > 0) log('drafts_lost_since', { entries: lost.reduce((n, [, p]) => n + p.versions.length, 0) })
  return lost.length > 0
}
async function checkMarks(dir: string, record: MoveRecord): Promise<boolean> {
  let lost = false
  for (const origin of new Set([...record.pending.values()].map((p) => p.origin))) {
    try {
      const page = await openPage(origin)
      try { lost = await checkMark(dir, page, origin, record) || lost } finally { page.close() }
    } catch (err) { if (stop.signal.aborted) throw err }
  }
  return lost
}

interface Tally { counts: Record<string, number>; problems: string[]; left: Map<string, string>; unchecked: boolean }

async function moveOrigin(dir: string, origin: string, all: Line[], record: MoveRecord, tally: Tally): Promise<void> {
  const batch = randomUUID()
  const run = (page: MovePage, write: boolean): Promise<Report> => page.call<Report>(`walnutMove.moveIn(${write}, ${JSON.stringify(batch)})`)
  let page = await openPage(origin)
  let lines: Line[]
  try {
    await checkMark(dir, page, origin, record)
    lines = wanted(all, record)
    await loadLines(page, lines)
    // The versions that will not be in place are files before anything is written over.
    const { asides } = await run(page, false)
    keepAsides(dir, asides)
    if (!asides.every((a) => asideKept(dir, a))) throw new Error('a second version was not kept')
    const moved = await run(page, true)
    const counted = lines.filter((l) => l.kind !== 'database')
    addToRecord(dir, record, [
      ...counted.filter((l, i) => moved.outcomes[i] !== 'failed' && !record.moved.has(l.version)).map((l) => `moved ${l.version} ${batch} ${origin}`),
      // With no room for its mark, the next start would take the batch for lost.
      ...(moved.marked ? [] : [`checked ${batch}`]),
    ])
    for (const o of moved.outcomes) tally.counts[o] = (tally.counts[o] ?? 0) + 1
    tally.problems.push(...moved.problems)
  } finally { page.close() }
  session.defaultSession.flushStorageData()

  // Read back by a page of its own.
  page = await openPage(origin)
  try {
    await loadLines(page, lines)
    const back = await run(page, false)
    const missing = lines.filter((l) => l.kind !== 'database').filter((_l, i) => !isSettled(back.outcomes[i]!))
    addToRecord(dir, record, missing.filter((l) => record.moved.has(l.version)).map((l) => `lost ${l.version}`))
    if (back.timesLeft) tally.problems.push('times not written')
    tally.problems.push(...back.problems)
  } finally { page.close() }
}

async function moveAll(dir: string, e: Export, record: MoveRecord): Promise<Tally> {
  const tally: Tally = { counts: {}, problems: [], left: new Map(), unchecked: false }
  for (const [origin, all] of readEntries(e)) {
    try { if (wanted(all, record).length > 0) await moveOrigin(dir, origin, all, record, tally) } catch (err) {
      if (stop.signal.aborted) throw err
      tally.unchecked = true
      tally.problems.push((err as Error).message)
    }
    for (const l of all) if (l.kind !== 'database' && !record.moved.has(l.version)) tally.left.set(l.version, nameOf(l))
  }
  log('drafts_moved', { entries: e.lines.length, counts: tally.counts, left: tally.left.size, problems: [...new Set(tally.problems)].slice(0, 10) })
  return tally
}

/** What the person is told, once the console's window is there; nothing when all went well. */
export type Notice = { kind: string; message: string; detail: string; show?: string } | null

/** Nothing of the old store could be moved at this start. Said at the first and at the last try. */
function failedStart(dir: string, replaces: boolean): Notice {
  const { tries = 0, ...state } = readMoveState(dir)
  if (tries + 1 >= STARTS) {
    // Until that store changes (signed now, after our own reads of it); then it is tried again.
    saveMoveState(dir, { ...state, keep: true, at: Date.now(), ...(replaces ? { store: storeSign(oldStore()) ?? undefined } : {}) })
    return { kind: 'gave-up', message: 'The unsent drafts of the old Walnut app could not be moved.', detail: `Walnut tried at ${STARTS} starts. They are still in the old app, which keeps them in the folder shown here.`, show: replaces ? oldStore() : dir }
  }
  saveMoveState(dir, { ...state, tries: tries + 1 })
  return tries > 0 ? null : { kind: 'not-moved', message: 'The unsent drafts of the old Walnut app were not moved yet.', detail: 'Nothing is lost: the old app still has them. Walnut tries again the next time it opens.' }
}

/** The end of a pass: finished, or tried again at the next start, or given up on by name. */
function finish(dir: string, tally: Tally, newAsides: number): Notice {
  const { tries = 0, ...state } = readMoveState(dir)
  const told = state.told ?? []
  const news = [...tally.left].filter(([version]) => !told.includes(version))
  const left = news.length > 0 || (tally.unchecked && tally.left.size === 0)
  const others: Notice = newAsides === 0 ? null
    : { kind: 'other-versions', message: `${newAsides} ${newAsides === 1 ? 'draft was' : 'drafts were'} different in the two Walnut apps.`, detail: 'The later version is in Walnut. The other one is kept whole as a text file.', show: otherVersions(dir) }
  if (left && tries + 1 < STARTS) {
    saveMoveState(dir, { ...state, tries: tries + 1 })
    return others
  }
  saveMoveState(dir, { ...state, at: Date.now(), keep: tally.left.size > 0, told: [...told, ...news.map(([version]) => version)] })
  if (news.length === 0) return others
  const names = [...new Set(news.map(([, name]) => name))]
  fs.writeFileSync(path.join(dir, 'not-moved.txt'), names.join('\n') + '\n', { mode: 0o600 })
  return {
    kind: 'left-behind', message: `${names.length} ${names.length === 1 ? 'entry' : 'entries'} of the old Walnut app could not be moved.`, show: dir,
    detail: [...names.slice(0, 5), ...(names.length > 5 ? [`and ${names.length - 5} more, listed in not-moved.txt`] : []), '', 'The old app still has them. Everything else was moved.', ...(others ? ['', others.message, others.detail] : [])].join('\n'),
  }
}

const damagedFile = (dir: string): string => path.join(dir, 'export.damaged.jsonl')
/** The last export, or null. One that is damaged is set aside: `damaged` says so. */
function lastExport(dir: string): { e: Export | null; damaged: boolean } {
  const file = exportFile(dir)
  if (!fs.existsSync(file)) return { e: null, damaged: false }
  try { return { e: readExport(file), damaged: false } } catch (err) {
    log('export_damaged', { error: (err as Error).message })
    fs.renameSync(file, damagedFile(dir))
    return { e: null, damaged: true }
  }
}

const OLD_APP_OPEN: Notice = { kind: 'old-app-open', message: 'Your unsent drafts are still in the old Walnut app.', detail: 'Quit the old Walnut app, then open this one again: they are moved as it starts.' }

async function run(dir: string, sign: string | null): Promise<Notice> {
  const record = readRecord(dir)
  const lost = await checkMarks(dir, record)
  let state = readMoveState(dir)
  const last = lastExport(dir)
  const { damaged } = last
  let { e } = last
  let again = lost || state.tries !== undefined || (!!e && e.id !== state.id)
  if (sign !== null && (sign !== state.store || state.tries !== undefined || damaged || (again && !e))) {
    // The tool cannot look into the app's archive, so the page's code is also a file beside it.
    const { result, report } = await exportOldStore(path.join(process.resourcesPath, 'old-app-store'), dir, path.join(process.resourcesPath, 'move-page.js'), stop.signal)
    if (stop.signal.aborted) throw new Error('stopped')
    log('old_store_exported', { result, report })
    if (result === 'old app open') return OLD_APP_OPEN
    if (result === 'failed') throw new Error('the old store could not be read')
    e = result === 'nothing' ? null : readExport(exportFile(dir))
    const entries = e?.lines.some((l) => (JSON.parse(l) as Line).kind !== 'database') === true
    // Every Walnut app keeps something there: a store with databases and no entry was not read.
    if (sign !== '' && !entries) throw new Error('nothing was read from a store that is not empty')
    again = true
    if (e) fs.rmSync(damagedFile(dir), { force: true })
    // Taken now: WebKit folds its log into the database when it opens one. Entries from a store whose
    // files are not where we look: no sign, so it is asked at every start.
    const after = storeSign(oldStore())
    state = { ...state, store: after === null || (after === '' && entries) ? undefined : after }
  } else if (damaged) throw new Error('the export is damaged')
  if (!e) { saveMoveState(dir, { ...state, tries: undefined }); return null }
  if (!again) {
    if (!state.keep && Date.now() - (state.at ?? 0) > KEPT_MS) fs.rmSync(exportFile(dir))
    return null
  }
  saveMoveState(dir, { ...state, id: e.id, tries: state.tries ?? 0 })
  const before = countFiles(otherVersions(dir))
  const tally = await moveAll(dir, e, record)
  return finish(dir, tally, countFiles(otherVersions(dir)) - before)
}
const countFiles = (dir: string): number => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).length } catch { return 0 } }

/**
 * Runs before the first window. Never throws and never holds the console back for long; what could
 * not be done is tried again at the next start. Returns what to tell the person. `replaces`: this
 * app took the old one's place, so it asks for that one's store; beside it, it only moves an export
 * that was put into its folder by hand.
 */
export async function moveDraftsIn(replaces: boolean): Promise<Notice> {
  const dir = folder(app.getPath('userData'))
  const sign = replaces ? storeSign(oldStore()) : null
  if (sign === null && !fs.existsSync(dir)) return null
  const { protocol } = session.defaultSession
  // The console's address answers with an empty page, whatever server runs there.
  protocol.handle('http', (r) => (new URL(r.url).pathname === '/walnut-move-in'
    ? new Response('<!doctype html><title>walnut-move-in</title>', { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } })
    : new Response(null, { status: 404 })))
  let timer: NodeJS.Timeout | undefined
  try {
    const stopped = new Promise<never>((_yes, no) => {
      stop.signal.addEventListener('abort', () => { open?.close(); no(new Error(String(stop.signal.reason))) })
      timer = setTimeout(() => stop.abort('took too long'), DEADLINE_MS)
    })
    const notice = await Promise.race([run(dir, sign), stopped])
    if (notice) log('drafts_notice', { kind: notice.kind })
    return notice
  } catch (err) {
    log('drafts_not_moved', { error: (err as Error).message })
    // A quit is no failure: the next start goes on.
    if (stop.signal.reason === QUIT) return null
    const notice = failedStart(dir, replaces)
    if (notice) log('drafts_notice', { kind: notice.kind })
    return notice
  } finally {
    clearTimeout(timer)
    protocol.unhandle('http')
  }
}

const QUIT = 'the app quits'
/** The person quits while it runs. What is recorded stays moved; the next start goes on from there. */
export const stopMove = (): void => stop.abort(QUIT)

export function tell(notice: Notice, win: BrowserWindow | null): void {
  if (!notice || BACKGROUND || !win) return
  const { message, detail, show } = notice
  void dialog.showMessageBox(win, { type: 'info', message, detail, buttons: show ? ['OK', 'Show Files'] : ['OK'], defaultId: 0, cancelId: 0 })
    .then((r) => { if (show && r.response === 1) void shell.openPath(show) })
}
