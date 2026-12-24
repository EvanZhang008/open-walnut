/**
 * cron-jobs.json (the definitions of routines and triggers) and the steps beside it,
 * cron-jobs.steps.jsonl: what changed since the whole file was written. The two together are the
 * definitions, so every reader of cron-jobs.json goes through this module or definition-steps.ts, the
 * running server's half of it (tests/core/cron/definition-readers-guard.test.ts).
 *
 * Why (2026-12-23): the live server wrote the 1.4 MB file whole for each trigger added or removed,
 * about 450 times in 12 hours.
 *
 * One line a write: `{v, base, n, at, set, del}`: the ids removed, then each definition put in its
 * place, or at the end when it is new. A step counts only over the whole file it was written for
 * (`base`, a hash of that file's text) and in its place (`n`). So:
 *  - a whole file another writer put there (git-sync, an older Walnut, a restore) wins, and the steps
 *    beside it never touch it;
 *  - a line cut short by a crash, and all after it, is as if never written: its write never returned.
 *
 * Order of the writes. A whole file replaces the old one by rename and only then are the steps emptied:
 * a crash between leaves steps no whole file answers to. Steps that do not count are emptied BEFORE a
 * whole file is written, which could otherwise happen to have the text they were written for.
 * Order of the reads: the steps first, the whole file second. A whole file written between holds what
 * the steps said; the other way round, a reader could pair the old file with steps already emptied.
 *
 * Going back: an older Walnut reads cron-jobs.json alone. The engine writes it whole when it stops, and at
 * most STEPS_MAX_AGE_MS after the first waiting step (store.ts). A server that ended without that last write,
 * then an older Walnut on the same home, misses that much. It is not only a crash: a stop cut short (its time
 * limit, a kill), or one that could not get the store's lock in time or whose write failed, leaves the steps
 * waiting too (a later start of this version still reads them). Missed is: a trigger added in that time is
 * not there, one edited is as before, and one removed is back, with no run state, so it can check and fire again. Only triggers can: a routine's change is always
 * written whole (store.ts), so no routine or one-time reminder runs a second time that way. The older Walnut's
 * first write of the file ends the steps for good.
 *
 * Like the whole file's rename, an append is not fsynced: a power loss can take the last ones.
 *
 * This file imports nothing of Walnut: the ephemeral launcher and the leader switch load it before any server is there.
 */
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { CronJob } from './types.js'

export const CRON_JOBS_FILE = 'cron-jobs.json'
export const CRON_STEPS_FILE = 'cron-jobs.steps.jsonl'

export const STEP_FORMAT = 1
/** Below this the whole file costs about what an append does: no steps. */
export const STEPS_MIN_WHOLE_BYTES = 64 * 1024
/** The steps together stay under this share of the whole file. */
export const STEPS_MAX_SHARE = 0.5
/** The whole file is written at the latest this long after the first step that waits beside it. */
export const STEPS_MAX_AGE_MS = 30 * 60_000

/** What the two files hold, as one read or write of this process left them. */
export interface CronSteps {
  /** The whole file's name in its steps, and its size. */
  base: string
  wholeBytes: number
  /** The steps that count, when the first was written, the steps file's size, and whether every byte of it is a step that counts. */
  count: number
  firstAt: number
  bytes: number
  clean: boolean
}

/** The steps file could not be read: never taken for "no steps", which would lose the changes in it. */
export class CronStepsUnreadableError extends Error {}

export const cronStepsPath = (storePath: string): string => `${storePath.replace(/\.json$/, '')}.steps.jsonl`

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const idOf = (v: unknown): string | null => (isObject(v) && typeof v.id === 'string' && v.id ? v.id : null)

export const namedBy = (text: string): Pick<CronSteps, 'base' | 'wholeBytes'> => ({
  base: createHash('sha1').update(text).digest('hex'),
  wholeBytes: Buffer.byteLength(text),
})
/** The files right after `text` was written whole. */
export const wholeSteps = (text: string): CronSteps => ({ ...namedBy(text), count: 0, firstAt: 0, bytes: 0, clean: true })

interface Step { at: number; set: CronJob[]; del: string[] }

/** The step on `line`, or null when it is none, or not number `n` over the whole file `base`. */
function stepOf(line: string, base: string, n: number): Step | null {
  let s: unknown
  try { s = JSON.parse(line) } catch { return null }
  if (!isObject(s) || s.v !== STEP_FORMAT || s.base !== base || s.n !== n || typeof s.at !== 'number' || !Array.isArray(s.set) || !Array.isArray(s.del)) return null
  if (!s.set.every((j) => idOf(j) !== null) || !s.del.every((id) => typeof id === 'string')) return null
  return { at: s.at, set: s.set as CronJob[], del: s.del as string[] }
}

/** `store` (the whole file `named` names) with the steps of `stepsText` that count. The store itself when none does. */
export function applySteps<T>(store: T, named: Pick<CronSteps, 'base' | 'wholeBytes'>, stepsText: string): { store: T; steps: CronSteps } {
  const steps: CronSteps = { ...named, count: 0, firstAt: 0, bytes: Buffer.byteLength(stepsText), clean: true }
  if (!stepsText) return { store, steps }
  const jobs: unknown[] | null = isObject(store) && Array.isArray(store.jobs) ? store.jobs : null
  const byId = new Map<string, unknown>()
  for (const j of jobs ?? []) { const id = idOf(j); if (id !== null) byId.set(id, j) }
  // No step is ever written over a list whose ids do not name its rows (store.ts).
  if (!jobs || byId.size !== jobs.length) return { store, steps: { ...steps, clean: false } }
  for (let at = 0; at < stepsText.length;) {
    const nl = stepsText.indexOf('\n', at)
    const step = nl < 0 ? null : stepOf(stepsText.slice(at, nl), named.base, steps.count + 1)
    if (!step) { steps.clean = false; break }
    for (const id of step.del) byId.delete(id)
    for (const job of step.set) byId.set(job.id, job)
    if (steps.count === 0) steps.firstAt = step.at
    steps.count += 1
    at = nl + 1
  }
  return { store: steps.count ? { ...store, jobs: [...byId.values()] } : store, steps }
}

// ── A home no server runs on, and commands: synchronous, and nothing of Walnut loaded ──

/** readCronDefinitions for a command or a home that is not running. */
export function readCronDefinitionsSync(storePath: string): unknown {
  return readSync(storePath).store
}

function readSync(storePath: string): { store: unknown; steps: CronSteps } {
  let stepsText = ''
  try { stepsText = fs.readFileSync(cronStepsPath(storePath), 'utf-8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const text = fs.readFileSync(storePath, 'utf-8')
  return applySteps(JSON.parse(text) as unknown, namedBy(text), stepsText)
}

/** Whether anything waits in the steps file (steps that count or not). Synchronous: git-sync's last look before it replaces the whole file. */
export function cronStepsWaitSync(storePath: string): boolean {
  try { return fs.statSync(cronStepsPath(storePath)).size > 0 } catch { return false }
}

function emptyStepsSync(storePath: string): void {
  const file = cronStepsPath(storePath)
  if (!cronStepsWaitSync(storePath)) return
  try { fs.truncateSync(file, 0) } catch { fs.rmSync(file) }
}

/** foldCronSteps for a home no server runs on (a promoted copy, a snapshot): before anything edits its cron-jobs.json. */
export function foldCronStepsSync(storePath: string): void {
  if (!cronStepsWaitSync(storePath) || !fs.existsSync(storePath)) return
  let read: ReturnType<typeof readSync>
  try { read = readSync(storePath) } catch (err) {
    if (err instanceof SyntaxError) return // no JSON: left for the caller's own read to say so
    throw err
  }
  if (read.steps.count) writeWholeSync(storePath, `${JSON.stringify(read.store, null, 2)}\n`) // as the engine writes it (utils/fs.ts jsonFileText)
  else emptyStepsSync(storePath)
}

/** Replace the whole file of a home no server runs on; `text` holds all of the definitions. */
export function writeWholeSync(storePath: string, text: string): void {
  const tmp = path.join(path.dirname(storePath), `.open-walnut-${randomBytes(8).toString('hex')}.tmp`)
  try {
    const mode = fs.existsSync(storePath) ? fs.statSync(storePath).mode & 0o7777 : 0o600
    const fd = fs.openSync(tmp, 'w', 0o600)
    try { fs.writeFileSync(fd, text); fs.fchmodSync(fd, mode); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, storePath)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
  emptyStepsSync(storePath)
}
