/**
 * Where a trigger's check runs, after a switch between machines (promote.ts, run before the path
 * rewrite, beside the sessions' hosts: session-hosts.ts).
 *
 * A check names the daemon that runs it by host: no host (unset, '' or `__local__`) is the leader's own
 * daemon. Its script and folder are that machine's files. So in the promoted home:
 *
 *   - a check of the old leader's own daemon names the old machine's host row (`oldMachine`): the old
 *     machine is a host of the new leader now, its daemon still has the script where the check says;
 *   - a check that names the new machine's own row (`newMachine`) is `__local__`: that daemon is the
 *     new leader's own now.
 *
 * Any other host is another machine's and stays. Without the old machine's host key nothing moves
 * (there is no row to name), and with one key for both machines there is nothing to swap.
 *
 * A check whose script or folder is in the old DATA home (`run` names a path in it, or `cwd` is it or under it)
 * stays `__local__`, as a session in the data home does (home-sessions.ts): the data home moves with the leader,
 * the path rewrite makes its paths the new home's, and the check runs on the new leader's own daemon. A check
 * under a task's folder (the account root) or anywhere else is the old machine's file and moves.
 *
 * `oldMachine` is the row the new leader's config keeps for the old machine (oldMachineRowKey,
 * machine-facts.ts), which may be under another name than its host key.
 *
 * The paths of a check on a host are that host's own: the path rewrite (home-path-rules.ts,
 * `cron-home-places`) leaves them alone, so this step runs first, and the check keeps the old
 * home's path on the old machine, where the old home stays as it was.
 *
 * Run once per switch: the swap is not its own inverse. The checks it moves are written down first
 * (`local/leader-switch/check-hosts-<switch>.json`), then changed, then the record is marked done, so a
 * promotion resumed after a kill gives what one run gives and moves nothing it did not name.
 */
import fs from 'node:fs'
import path from 'node:path'
import { jsonFileText } from '../../../utils/fs.js'
import { CRON_JOBS_FILE, foldCronStepsSync, writeWholeSync } from '../../cron/definition-steps-file.js'
import { findRoots, writeAtomic, type PathRoot } from './home-paths.js'
import { homeSpellings, relInHome } from './home-sessions.js'

/** The store this step changes. */
export const CHECK_HOSTS_FILE = CRON_JOBS_FILE
const LOCAL = '__local__'

export interface CheckHostsMove {
  /** The old leader machine's host key, as the new leader's config names it in hosts. */
  oldMachine?: string
  /** The new leader machine's host key, when the config gives it one. */
  newMachine?: string
  /** The old leader's data home, as its data names it: a check that works in it stays `__local__`. */
  homeFrom?: string
}

export interface CheckHostsResult {
  toOldMachine: number
  toOwnDaemon: number
  /**
   * Checks that stay local because their script is in the data home, but whose folder (`cwd`) is outside it and does not
   * exist on this machine (an old-machine-only place, nothing rewrites it): they would fail every round here. Reported,
   * never changed or moved: the person fixes the folder, or moves the check to the old machine's row.
   */
  cwdMissing: { id: string; cwd: string }[]
  alreadyDone: boolean
}

/** Tests only: where a kill lands. */
export interface CheckHostsHooks {
  afterRecord?: () => void
  afterWrite?: () => void
}

interface CheckHostsRecord {
  v: 1
  oldMachine: string
  newMachine: string | null
  /** The ids of the checks that moved to the old machine's row, and of those that became `__local__`. */
  toOld: string[]
  toLocal: string[]
  /** The stay-local checks whose folder is on the old machine only (CheckHostsResult.cwdMissing). */
  cwdMissing?: { id: string; cwd: string }[]
  at: string
  done?: true
}

/** The record of switch `switchId`'s check-hosts step in `home`. */
export function checkHostsFile(home: string, switchId: string): string {
  return path.join(home, 'local', 'leader-switch', `check-hosts-${switchId}.json`)
}

function readRecord(file: string): CheckHostsRecord | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CheckHostsRecord> | null
    return v && v.v === 1 && Array.isArray(v.toOld) && Array.isArray(v.toLocal) ? v as CheckHostsRecord : null
  } catch { return null }
}

/** Whether this step finished for `switchId` in `home`. */
export function checkHostsMarked(home: string, switchId: string): boolean {
  return readRecord(checkHostsFile(home, switchId))?.done === true
}

type Job = { id?: unknown; check?: { host?: unknown; run?: unknown; cwd?: unknown } | null }

/** A check with no host, an empty one or `__local__` runs on the leader's own daemon (the one reading, here and in the rewrite rule). */
export const isLocalCheckHost = (host: unknown): boolean => typeof host !== 'string' || host === '' || host === LOCAL

/** Whether the check's script or folder is in the data home `spellings` name (a path in `run`, or `cwd` in it). */
function worksInHome(check: NonNullable<Job['check']>, spellings: readonly string[], roots: readonly PathRoot[]): boolean {
  if (typeof check.cwd === 'string' && relInHome(check.cwd, spellings) !== null) return true
  return typeof check.run === 'string' && findRoots(check.run, roots).length > 0
}

export function moveCheckHosts(home: string, switchId: string, move: CheckHostsMove, hooks: CheckHostsHooks = {}): CheckHostsResult {
  const none: CheckHostsResult = { toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [], alreadyDone: false }
  const { oldMachine, newMachine } = move
  if (!oldMachine || oldMachine === newMachine) return none
  const recordFile = checkHostsFile(home, switchId)
  let record = readRecord(recordFile)
  if (record?.done) return { ...none, cwdMissing: record.cwdMissing ?? [], alreadyDone: true }
  const file = path.join(home, CHECK_HOSTS_FILE)
  if (!fs.existsSync(file)) return none
  // The steps the old leader's engine left beside it (it stopped without its own stop: a takeover) go in first.
  foldCronStepsSync(file)
  let store: { jobs?: Job[] }
  try {
    const parsedStore = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!parsedStore || typeof parsedStore !== 'object' || Array.isArray(parsedStore)) throw new Error('not an object')
    store = parsedStore as { jobs?: Job[] }
  } catch (err) {
    throw new Error(`check hosts: ${file} cannot be read (${err instanceof Error ? err.message : String(err)}): the switch stops here`)
  }
  const jobs = Array.isArray(store.jobs) ? store.jobs : []
  if (!record) {
    // The checks as the copy holds them, read once: the swap below is decided from this, never from the file as a kill left it.
    const named = (j: Job): j is Job & { id: string; check: NonNullable<Job['check']> } => typeof j?.id === 'string' && !!j.check && typeof j.check === 'object'
    const spellings = move.homeFrom ? homeSpellings(move.homeFrom) : []
    const roots: PathRoot[] = spellings.map((from) => ({ kind: 'home', from, to: from }))
    record = {
      v: 1, oldMachine, newMachine: newMachine ?? null,
      toOld: jobs.filter(named).filter((j) => isLocalCheckHost(j.check.host) && !(spellings.length && worksInHome(j.check, spellings, roots))).map((j) => j.id),
      toLocal: newMachine ? jobs.filter(named).filter((j) => j.check.host === newMachine).map((j) => j.id) : [],
      cwdMissing: spellings.length ? jobs.filter(named).flatMap((j) => {
        const cwd = j.check.cwd
        // Local, its script in the data home (it follows the leader), its folder an absolute place outside the home that is not here.
        return isLocalCheckHost(j.check.host) && typeof j.check.run === 'string' && findRoots(j.check.run, roots).length > 0
          && typeof cwd === 'string' && path.isAbsolute(cwd) && relInHome(cwd, spellings) === null && !fs.existsSync(cwd) ? [{ id: j.id, cwd }] : []
      }) : [],
      at: new Date().toISOString(),
    }
    fs.mkdirSync(path.dirname(recordFile), { recursive: true })
    writeAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`)
  }
  hooks.afterRecord?.()
  const toOld = new Set(record.toOld)
  const toLocal = new Set(record.toLocal)
  let changed = false
  for (const j of jobs) {
    if (typeof j?.id !== 'string' || !j.check || typeof j.check !== 'object') continue
    const next = toOld.has(j.id) ? record.oldMachine : toLocal.has(j.id) ? LOCAL : undefined
    if (next !== undefined && j.check.host !== next) { j.check.host = next; changed = true }
  }
  if (changed) writeWholeSync(file, jsonFileText(store))
  hooks.afterWrite?.()
  writeAtomic(recordFile, `${JSON.stringify({ ...record, done: true }, null, 2)}\n`)
  return { toOldMachine: record.toOld.length, toOwnDaemon: record.toLocal.length, cwdMissing: record.cwdMissing ?? [], alreadyDone: false }
}
