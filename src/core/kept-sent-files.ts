/**
 * What a person sent is kept across a reboot (src/lib/kept-sent-dirs.ts says where the bytes are and
 * why): the pictures they attach (IMAGES_DIR) and the oversized pastes they send (PASTES_DIR). One
 * list of those folders, one piece of code; each has its kept dir, its link, its repair on a miss in
 * its route and its entry in the home manifest.
 *
 *   keepSentFolders()        at every server start, before it listens (raced against a deadline):
 *                            the kept dir is made, what the scratch dir still holds is moved in (a
 *                            release before this one wrote there, or the old release came back
 *                            after a reboot), and the scratch path is made a link to it. A name
 *                            both places have keeps the kept file; the scratch one is left beside
 *                            it under a name that says so. Nothing is removed unless its bytes are
 *                            in the kept dir (observability/kept-move.ts).
 *   startKeptSentFilesUpkeep every 6 h: the same again (a link the system's temp cleanup took, a
 *                            real dir an older release made), the cache folders kept out of Time
 *                            Machine, and the partial copies of a crashed move older than 24 h
 *                            removed (the one thing removed here, by its exact name pattern). Every
 *                            5 min a cheap check (one lstat and stat per folder) repairs a link that
 *                            is gone, for the readers no route covers (an agent reading the path a
 *                            message names; the process manager's `image.save`).
 *   repairSentFolder()       for a reader that found nothing, or a writer about to save: makes the
 *                            link again when it is gone or points at nothing. Concurrent callers
 *                            share one repair and each looks again after it; a pause of 30 s
 *                            follows a repair that was really attempted, never a link found intact.
 *   withRepairedFolder()     a writer's wrapper: the folder checked first, and one retry after a
 *                            repair when the write fails with EEXIST or ENOENT.
 *
 * Nothing ages the kept dirs: a picture or a paste a message names may be the only copy, and so
 * may a mirror under `remote/` or `mobile/`. (`drawings/` under the picture dir is aged by its own
 * sweep, core/drawings/render-file.ts: renders, not what a person sent.) A scratch path that is already a link to another
 * live folder (a second server whose home differs, on the same log dir) is that folder's store
 * and is never re-pointed.
 *
 * Failure never stops the server and never loses a write: where the kept dir cannot be made or the
 * link cannot be placed, one warning says so and the real scratch dir is used, as before.
 * Everything here is async: a folder of a year of pictures is never read on the event loop.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { IMAGES_DIR, KEPT_IMAGES_DIR, KEPT_PASTES_DIR, PASTES_DIR } from '../constants.js'
import { SENT_KINDS, type SentKind } from '../lib/kept-sent-dirs.js'
import { withDeadline } from '../lib/with-deadline.js'
import { log } from '../logging/index.js'
import { prepareKeptFolder, sweepPartFiles } from './observability/kept-move.js'
import { excludeFromTimeMachine } from './observability/time-machine.js'

export { SENT_KINDS, type SentKind }

/** The folders of the picture dir that are caches, fetched or drawn again: kept out of Time Machine, not out of the store. */
export const PICTURE_CACHE_FOLDERS = ['remote', 'mobile', 'drawings'] as const
/** A reader or a writer waits this long for a repair; after it the repair goes on in the background. */
export const REPAIR_DEADLINE_MS = 2_000
/** The start waits this long for the move; after it the server listens and the move goes on. */
export const START_DEADLINE_MS = 15_000
const UPKEEP_EVERY_MS = 6 * 60 * 60 * 1000
/** How often a link that is gone is looked for between route calls. */
export const LINK_CHECK_EVERY_MS = 5 * 60 * 1000
/** The pause after a repair attempt; four times longer after each attempt that left the folder not a live link, up to the upkeep's own pace. */
export const REPAIR_PAUSE_MS = 30 * 1000
const REPAIR_PAUSE_MAX_MS = UPKEEP_EVERY_MS

export interface SentPlaces { scratch: string; kept: string }

/** What a test replaces: the places, the move, and the Time Machine call. */
export interface SentDeps {
  places?: Partial<Record<SentKind, SentPlaces>>
  keep?: (kind: SentKind, places?: SentPlaces) => Promise<string>
  exclude?: (dir: string) => Promise<boolean>
}

interface SentFolder {
  places: () => SentPlaces
  /** The words of its log lines. */
  what: string
  /** Folders of the kept dir that are caches. */
  caches: readonly string[]
  /** Folders made in it once the link is healthy (a writer needs them, and `mkdir <dead link>/x` fails with ENOENT). */
  subfolders: readonly string[]
}

const FOLDERS: Record<SentKind, SentFolder> = {
  images: { places: () => ({ scratch: IMAGES_DIR, kept: KEPT_IMAGES_DIR }), what: 'pictures', caches: PICTURE_CACHE_FOLDERS, subfolders: ['remote'] },
  pastes: { places: () => ({ scratch: PASTES_DIR, kept: KEPT_PASTES_DIR }), what: 'pastes', caches: [], subfolders: [] },
}

/** This process's places for `kind`; null for places it cannot name (a test's partial constants). */
function ownPlaces(kind: SentKind): SentPlaces | null {
  try { return FOLDERS[kind].places() } catch { return null }
}
const samePath = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b)

const chains = new Map<string, Promise<unknown>>()
const warned = new Set<SentKind>()

function warnOnce(kind: SentKind, message: string, extra: Record<string, unknown>): void {
  if (warned.has(kind)) return
  warned.add(kind)
  log.web.warn(message, extra)
}

/**
 * Is the scratch path a link to a folder that exists? Its own kept dir, or another server's store
 * it was left pointing at. Missing, a link to nothing, and a real dir (a release that wrote there
 * again) are the ones that need the move.
 */
async function storeIsLive({ scratch }: SentPlaces): Promise<boolean> {
  const st = await fsp.lstat(scratch).catch(() => null)
  if (!st?.isSymbolicLink()) return false
  return (await fsp.stat(scratch).catch(() => null))?.isDirectory() === true
}

/**
 * Make the folder as the file header says. Answers the dir files are written to, which is the
 * scratch path either way (the kept dir through its link, or the real scratch dir when the link
 * could not be made); '' when there are no places to keep. Never throws; one at a time per folder.
 */
export function keepSentFolder(kind: SentKind, given?: SentPlaces): Promise<string> {
  const places = given ?? ownPlaces(kind)
  if (!places) return Promise.resolve('')
  const run = (chains.get(places.scratch) ?? Promise.resolve()).then(() => keepNow(kind, places), () => keepNow(kind, places))
  chains.set(places.scratch, run.catch(() => {}))
  return run
}

async function keepNow(kind: SentKind, places: SentPlaces): Promise<string> {
  const { scratch, kept } = places
  try {
    await keepWhole(kind, places)
  } catch (err) {
    warnOnce(kind, `kept ${FOLDERS[kind].what}: could not keep the scratch dir, they stay there until the next try`, { scratch, kept, error: String(err) })
  }
  // Only now, with the link as healthy as it is going to be: never `mkdir <link to nothing>/remote`.
  // A scratch path that is not there at all (no log dir to put the link in) is left alone.
  if (await fsp.stat(scratch).then(() => true, () => false)) {
    for (const sub of FOLDERS[kind].subfolders) await fsp.mkdir(path.join(scratch, sub), { recursive: true }).catch(() => {})
  }
  return scratch
}

async function keepWhole(kind: SentKind, places: SentPlaces): Promise<void> {
  const { scratch, kept } = places
  if (samePath(scratch, kept)) {
    await fsp.mkdir(scratch, { recursive: true })
    return
  }
  const place = await prepareKeptFolder(scratch, kept, FOLDERS[kind].what, { keepLiveLink: true })
  // Fell back to the scratch dir with our link still there and its target gone: a link to nothing
  // fails every save, so it goes and the scratch dir is real again, as before.
  if (samePath(place, scratch) && (await fsp.lstat(scratch).catch(() => null))?.isSymbolicLink() && !(await fsp.stat(scratch).catch(() => null))) {
    await fsp.unlink(scratch).catch(() => {})
    await fsp.mkdir(scratch, { recursive: true }).catch(() => {})
  }
  // prepareKeptFolder says itself that it fell back. A link that is not there with the kept dir
  // made is the other way it fails (a dir of another account, a file we cannot move).
  if (!samePath(place, scratch) && !(await storeIsLive(places))) {
    warnOnce(kind, `kept ${FOLDERS[kind].what}: the scratch dir could not be made a link to the kept dir; they stay in the scratch dir until the next try`, { scratch, kept })
  }
}

/**
 * The start's move for every folder, awaited before the server listens, but not for longer than
 * `deadlineMs`: a slow disk or a year of files never keeps the server from listening. A move
 * that is late goes on in the background, and that is safe: moveOne (observability/kept-move.ts)
 * links a file into the kept dir before it unlinks the old name, so a writer that is late or a
 * move that is cut short never leaves a moment where neither place has the file. One warning
 * names the folders that were late. Answers those.
 */
export async function keepSentFolders(opts: SentDeps & { deadlineMs?: number } = {}): Promise<SentKind[]> {
  const keep = opts.keep ?? keepSentFolder
  const late: SentKind[] = []
  await Promise.all(SENT_KINDS.map(async (kind) => {
    const done = await withDeadline(keep(kind, opts.places?.[kind]).then(() => true, () => true), opts.deadlineMs ?? START_DEADLINE_MS, () => false)
    if (!done) late.push(kind)
  }))
  if (late.length > 0) log.web.warn('kept sent files: the start did not wait for the move, it goes on in the background', { folders: late })
  return late
}

interface RepairState { inflight: Promise<void> | null; inflightForced: boolean; last: number; pause: number }
const repairs = new Map<string, RepairState>()

export interface RepairOptions {
  /** The places to repair (a test's); the process's own by default. */
  at?: SentPlaces
  keep?: SentDeps['keep']
  /** The pause after a repair does not hold this one back (a writer whose save just failed). */
  force?: boolean
  /** The clock (a test's). */
  now?: () => number
}

/**
 * Make the link again when the folder's scratch path is gone, points at nothing, or is a real dir.
 * One repair at a time per folder: every caller that comes while it runs awaits the same one and
 * then looks for its file again. The 30 s pause starts when a repair is really attempted, not when
 * the link is found intact, and grows while attempts leave the folder as it was. A forced caller (a writer whose save just failed) never joins a run
 * that may have returned on the pause: it gets a real attempt, after the one in flight. Never rejects.
 */
export function repairSentFolder(kind: SentKind, opts: RepairOptions = {}): Promise<void> {
  const places = opts.at ?? ownPlaces(kind)
  if (!places || samePath(places.scratch, places.kept)) return Promise.resolve()
  let state = repairs.get(places.scratch)
  if (!state) repairs.set(places.scratch, (state = { inflight: null, inflightForced: false, last: 0, pause: REPAIR_PAUSE_MS }))
  const st = state
  if (st.inflight && (!opts.force || st.inflightForced)) return st.inflight
  const after = st.inflight ?? Promise.resolve()
  const run: Promise<void> = after.then(async () => {
    if (await storeIsLive(places)) { st.pause = REPAIR_PAUSE_MS; return }
    const now = opts.now ?? Date.now
    if (!opts.force && now() - st.last < st.pause) return
    st.last = now()
    await (opts.keep ?? keepSentFolder)(kind, places)
    // A folder the attempt left as it was (a file that cannot move, a full disk, another account's
    // dir) is not moved again on every check or save: each such attempt waits four times longer,
    // up to the upkeep's own 6 h, so one stuck file is not a rescan and a warning every 5 minutes.
    st.pause = (await storeIsLive(places)) ? REPAIR_PAUSE_MS : Math.min(st.pause * 4, REPAIR_PAUSE_MAX_MS)
  }).catch((err) => { log.web.warn('kept sent files: a repair failed', { kind, error: String(err) }) })
    .finally(() => { if (st.inflight === run) { st.inflight = null; st.inflightForced = false } })
  st.inflight = run
  st.inflightForced = !!opts.force
  return run
}

/** repairSentFolder for a route: it answers within `deadlineMs`, and the repair goes on after that. */
export function repairSentFolderWithin(kind: SentKind, opts: RepairOptions & { deadlineMs?: number } = {}): Promise<void> {
  return withDeadline(repairSentFolder(kind, opts), opts.deadlineMs ?? REPAIR_DEADLINE_MS, () => {
    log.web.warn('kept sent files: a repair is still running, the route answers without it', { kind })
  })
}

/**
 * A writer's wrapper around `op` (mkdir then write into the folder). The folder is checked first,
 * so a link the temp cleanup took is made again before `mkdir -p` makes a real scratch dir in its
 * place; and a write that fails with EEXIST (a link to nothing) or ENOENT repairs once and runs
 * `op` again.
 */
export async function withRepairedFolder<T>(kind: SentKind, op: () => Promise<T>, opts: RepairOptions & { deadlineMs?: number } = {}): Promise<T> {
  await repairSentFolderWithin(kind, opts)
  try {
    return await op()
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EEXIST' && code !== 'ENOENT') throw err
    await repairSentFolderWithin(kind, { ...opts, force: true })
    return op()
  }
}

/** What a test replaces: the places, the move, the Time Machine call, and the timer. */
export interface SentTimers {
  /** Like setTimeout; the handle's `unref` is called when it has one. Answers a function that cancels. */
  timer?: (fn: () => void, ms: number) => () => void
}

const realTimer = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return () => clearTimeout(t)
}

let cancelUpkeep: (() => void) | null = null
let cancelCheck: (() => void) | null = null

/** Keep the caches of the kept dir out of Time Machine: what a person sent is backed up, what is fetched or drawn again is not. */
async function excludeCaches(kind: SentKind, deps: SentDeps): Promise<void> {
  const places = deps.places?.[kind] ?? ownPlaces(kind)
  if (!places || samePath(places.scratch, places.kept)) return
  for (const name of FOLDERS[kind].caches) {
    const dir = path.join(places.kept, name)
    if ((await fsp.lstat(dir).catch(() => null))?.isDirectory()) await (deps.exclude ?? excludeFromTimeMachine)(dir)
  }
}

/** The partial copies a crashed move left, older than 24 h: the one thing the upkeep removes (kept-move.ts sweepPartFiles). */
async function sweepParts(kind: SentKind, deps: SentDeps): Promise<void> {
  const places = deps.places?.[kind] ?? ownPlaces(kind)
  if (!places || samePath(places.scratch, places.kept)) return
  const gone = await sweepPartFiles(places.kept)
  if (gone > 0) log.web.info('kept sent files: partial copies of a crashed move removed', { kind, files: gone })
}

/** One round: every folder kept again, the caches kept out of Time Machine, old partial copies swept. */
export async function keptSentFilesUpkeepOnce(deps: SentDeps = {}): Promise<void> {
  for (const kind of SENT_KINDS) {
    await (deps.keep ?? keepSentFolder)(kind, deps.places?.[kind])
    await excludeCaches(kind, deps)
    await sweepParts(kind, deps)
  }
}

/**
 * The cheap check between route calls: one lstat and stat per folder, and a repair only for one
 * that is not live (a link the temp cleanup took, which an agent reading the path a message names,
 * or the process manager's `image.save`, would otherwise meet for hours). Never rejects.
 */
export async function checkSentLinksOnce(deps: SentDeps = {}): Promise<void> {
  await Promise.all(SENT_KINDS.map((kind) => repairSentFolder(kind, { at: deps.places?.[kind], keep: deps.keep })))
}

/**
 * The round every 6 h and the link check every 5 min. Idempotent. The start's own keepSentFolders
 * is the first move, so the first thing this does is the Time Machine exclusion, never a second move.
 */
export function startKeptSentFilesUpkeep(deps: SentDeps & SentTimers = {}): void {
  if (cancelUpkeep) return
  const warn = (err: unknown) => log.web.warn('kept sent files: upkeep failed', { error: String(err) })
  const timer = deps.timer ?? realTimer
  const every = (ms: number, work: () => Promise<void>): (() => void) => {
    let cancel: () => void = () => {}
    let stopped = false
    const arm = () => {
      cancel = timer(() => { void work().catch(warn).finally(() => { if (!stopped) arm() }) }, ms)
    }
    arm()
    return () => { stopped = true; cancel() }
  }
  cancelUpkeep = every(UPKEEP_EVERY_MS, () => keptSentFilesUpkeepOnce(deps))
  cancelCheck = every(LINK_CHECK_EVERY_MS, () => checkSentLinksOnce(deps))
  void Promise.all(SENT_KINDS.map((kind) => excludeCaches(kind, deps))).catch(warn)
}

/** Test seam: stop the timers a test started. */
export function stopKeptSentFilesUpkeep(): void {
  cancelUpkeep?.()
  cancelCheck?.()
  cancelUpkeep = null
  cancelCheck = null
}

/** Test seam: forget the pauses, the warnings and any repair in flight. */
export function resetSentFilesStateForTest(): void {
  repairs.clear()
  chains.clear()
  warned.clear()
}
