/**
 * The bounds on the data home's rebuildable and scratch stores that have no better place to hold
 * them: each is a cache or a log this server can make again or do without. Nothing here is the
 * user's own data, and a store that holds any of it is never added.
 *
 * Started with every task-dir sweep round (core/task-dir-sweep.ts, every 6 hours) on the leader,
 * and at each start of a follower, which has no such round. No round waits for it: a store on a disk
 * that stopped answering is given up after STORE_MS, and the next one goes on. On this server's
 * own WALNUT_HOME only. The logs of host_exec runs are the process manager's to bound
 * (providers/host-exec-limits.ts); so are the archives of its own binaries, at each upload
 * (providers/daemon-gz-cache.ts).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { HOOK_LOG_FILE, WALNUT_HOME } from '../constants.js'
import { DAY_MS, limitFolder, type Removed } from '../lib/folder-limit.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import { homeWritesStopped } from '../lib/leader-clocks.js'
import { log } from '../logging/index.js'
import { trimServiceLog } from '../providers/service-log-trim.js'
import { writeTextFile } from '../utils/fs.js'
import { removeOldHelpers } from './helper-generations.js'
import { sweepWriteTemps } from './tmp-sweep.js'

const MiB = 1024 * 1024
/** A session's file list or change captions, kept this long after someone last looked at them. */
export const SESSION_CACHE_KEEP_MS = 180 * DAY_MS
export const SESSION_CHANGES_MAX_BYTES = 512 * MiB
export const DIFF_SUMMARIES_MAX_BYTES = 256 * MiB
export const HOOK_ERRORS_MAX_BYTES = MiB
export const HOOK_ERRORS_KEEP_BYTES = MiB / 2

/** How long one store may take: the longest, the temps' walk, takes seconds, then waits five minutes. */
const STORE_MS = 15 * 60_000

const NONE: Removed = { files: 0, bytes: 0 }
/** `<session>[@<host>].json` as both caches name it, and the temp of a write a crash cut. */
const SESSION_CACHE_FILE = /^[A-Za-z0-9._@-]+\.json(?:\.tmp-\d+(?:-\d+)?)?$/

/** Lists of changed files (names and counts), computed again from the session's own history while that is there (core/session-changes.ts). */
export function limitSessionChanges(home = WALNUT_HOME, maxBytes = SESSION_CHANGES_MAX_BYTES): Promise<Removed> {
  return limitFolder({ dir: path.join(home, 'cache', 'session-changes'), mine: (n) => SESSION_CACHE_FILE.test(n), maxAgeMs: SESSION_CACHE_KEEP_MS, maxBytes })
}

/** Captions of changes, asked of the model again when someone opens one that went (core/diff-summary.ts). */
export function limitDiffSummaries(home = WALNUT_HOME, maxBytes = DIFF_SUMMARIES_MAX_BYTES): Promise<Removed> {
  return limitFolder({ dir: path.join(home, 'cache', 'diff-summaries'), mine: (n) => SESSION_CACHE_FILE.test(n), maxAgeMs: SESSION_CACHE_KEEP_MS, maxBytes })
}

/**
 * The hooks' error log keeps its newest lines. Each line is also in the structured log, and every
 * hook opens the file for its one line, so a new file in its place takes the next one.
 */
export async function cutHookErrors(file = HOOK_LOG_FILE, max = HOOK_ERRORS_MAX_BYTES, keep = HOOK_ERRORS_KEEP_BYTES): Promise<Removed> {
  const st = await fsp.lstat(file).catch(() => null)
  if (!st?.isFile() || st.size <= max) return NONE
  const fh = await fsp.open(file, 'r')
  let tail: string
  try {
    const buf = Buffer.alloc(Math.min(keep, st.size))
    const { bytesRead } = await fh.read(buf, 0, buf.length, st.size - buf.length)
    tail = buf.toString('utf8', buf.subarray(0, bytesRead).indexOf(10) + 1, bytesRead)
  } finally { await fh.close() }
  await writeTextFile(file, tail)
  return { files: 1, bytes: st.size - Buffer.byteLength(tail) }
}

/**
 * The output of a server a leader switch started (core/leader/switch/side.ts): the server appends
 * to it for as long as it runs. Its newest part stays as `<log>.1`, as a service's own log does.
 * The switch's records beside it are small, one set per switch, and stay.
 */
export async function trimSwitchLogs(home = WALNUT_HOME, max?: number, keep?: number): Promise<Removed> {
  const out: Removed = { files: 0, bytes: 0 }
  for (const mode of ['leader', 'trial']) {
    const file = path.join(home, 'local', 'leader-switch', `server-${mode}.log`)
    const st = await fsp.lstat(file).catch(() => null)
    if (!st?.isFile() || !(await trimServiceLog(file, max, keep))) continue
    out.files++
    out.bytes += st.size - ((await fsp.lstat(`${file}.1`).catch(() => null))?.size ?? 0)
  }
  return out
}

let walkedAt = 0
let walking = false
/** The write temps' walk reads every folder of the home, for a few small files: once a day is enough, and none while one is still waiting for a disk that went away. */
async function walkDaily(): Promise<Removed> {
  if (walking || Date.now() - walkedAt < DAY_MS - 60 * 60_000) return NONE
  walkedAt = Date.now()
  walking = true
  try { return await sweepWriteTemps(WALNUT_HOME, { stop: homeWritesStopped }) } finally { walking = false }
}

const STORES: ReadonlyArray<readonly [string, () => Promise<Removed>]> = [
  ['cache/session-changes', () => limitSessionChanges()],
  ['cache/diff-summaries', () => limitDiffSummaries()],
  ['cache/walnut-* helpers', () => removeOldHelpers()],
  ['hook-errors.log', () => cutHookErrors()],
  ['local/leader-switch', () => trimSwitchLogs()],
  ['write temps', () => walkDaily()],
]

/** The answer of `work`, or an error once `ms` of awake time passed: a read of a disk that went away never answers. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setAwakeTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)
    work.then(resolve, reject).finally(() => timer.clear())
  })
}

let inFlight: Promise<void> | null = null

/** Every store once, one after another. Never rejects; a call while one runs joins it. */
export function limitHomeStores(stores = STORES, storeMs = STORE_MS): Promise<void> {
  inFlight ??= (async () => {
    for (const [store, limit] of stores) {
      // A switch's stop has begun: this home is written no more.
      if (homeWritesStopped()) return
      try {
        const { files, bytes } = await withDeadline(limit(), storeMs)
        if (files > 0) log.session.info('home store bounded', { store, removed: files, bytes })
      } catch (err) {
        log.session.warn('home store not bounded', { store, error: err instanceof Error ? err.message : String(err) })
      }
    }
  })().finally(() => { inFlight = null })
  return inFlight
}
