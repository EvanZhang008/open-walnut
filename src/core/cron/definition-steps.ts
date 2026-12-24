/**
 * The running server's half of cron-jobs.json and the steps beside it: its reads, the append of one step
 * and the write of the whole file. The format, and why it holds: definition-steps-file.ts.
 */
import { constants as fsConstants } from 'node:fs'
import fsp from 'node:fs/promises'
import { jsonFileText, readJsonFileAndText, writeJsonText } from '../../utils/fs.js'
import { deepFreeze, readJsonFileShaped } from '../../utils/json-kept.js'
import { enterWrite, gated, writesHeld } from '../../utils/write-gate.js'
import { noteDiskAppend } from '../observability/disk-writes.js'
import {
  CronStepsUnreadableError, STEPS_MAX_AGE_MS, STEPS_MAX_SHARE, STEPS_MIN_WHOLE_BYTES, STEP_FORMAT, applySteps, cronStepsPath, namedBy, wholeSteps,
  type CronSteps,
} from './definition-steps-file.js'
import type { CronStoreFile } from './types.js'

// ── Reads ──

async function stepsTextOf(storePath: string): Promise<string> {
  try { return await fsp.readFile(cronStepsPath(storePath), 'utf-8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw new CronStepsUnreadableError(`${cronStepsPath(storePath)} cannot be read: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * The definitions as the engine reads them: readJsonFile's rules for the whole file (a missing one is
 * the fallback, a corrupt one is healed from history or throws). `steps` is null when the whole file's
 * text is not known (missing, healed): the next write is whole.
 */
export async function readCronStore(
  storePath: string, fallback: CronStoreFile, options: { readErrors?: 'fallback' | 'throw' } = {},
): Promise<{ store: CronStoreFile; steps: CronSteps | null }> {
  const stepsText = await stepsTextOf(storePath)
  const { value, text } = await readJsonFileAndText<CronStoreFile>(storePath, fallback, options)
  return text === null ? { store: value, steps: null } : applySteps(value, namedBy(text), stepsText)
}

/** The definitions as they are on disk, for a reader outside the engine. Throws when the file is missing or no JSON. */
export async function readCronDefinitions(storePath: string): Promise<unknown> {
  const stepsText = await stepsTextOf(storePath)
  const text = await fsp.readFile(storePath, 'utf-8')
  return applySteps(JSON.parse(text) as unknown, namedBy(text), stepsText).store
}

let lastKept: { whole: object; stepsText: string; store: CronStoreFile } | null = null

/**
 * The definitions for a reader that looks often and changes nothing: the whole file's parse is kept while
 * that file is unchanged (utils/json-kept.ts), frozen and shared, so a definition no step touched is the
 * same object read after read. A missing file is an empty list; one that cannot be read throws.
 */
export async function readCronDefinitionsKept(storePath: string): Promise<CronStoreFile> {
  const stepsText = await stepsTextOf(storePath)
  const whole = await readJsonFileShaped(
    storePath, { version: 2, jobs: [] },
    (raw, text) => ({ store: deepFreeze(raw as CronStoreFile), named: text === null ? null : namedBy(text) }),
    { readErrors: 'throw' },
  )
  if (!stepsText || !whole.named) return whole.store
  if (lastKept?.whole !== whole || lastKept.stepsText !== stepsText) {
    lastKept = { whole, stepsText, store: deepFreeze(applySteps(whole.store, whole.named, stepsText).store) }
  }
  return lastKept.store
}

// ── Writes ──

/** What the files hold now; null when no step can count: nothing waits, or there is no whole file, or one that is no JSON. */
async function stepsOnDisk(storePath: string): Promise<CronSteps | null> {
  const stepsText = await stepsTextOf(storePath)
  if (!stepsText) return null
  try {
    const text = await fsp.readFile(storePath, 'utf-8')
    return applySteps(JSON.parse(text) as unknown, namedBy(text), stepsText).steps
  } catch (err) {
    if (err instanceof SyntaxError || (err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Empty the steps file (kept, at no bytes: a copy of the home that lists it finds it). */
async function emptySteps(storePath: string): Promise<void> {
  const file = cronStepsPath(storePath)
  try {
    if ((await fsp.stat(file)).size > 0) await fsp.truncate(file, 0).catch(() => fsp.rm(file))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

/**
 * Write the whole file with `write`, its new text holding all of the definitions, and end the steps
 * beside it. `held`: what the files hold now, when the caller knows; else they are read.
 */
export async function replaceCronWhole(storePath: string, held: CronSteps | null, write: () => Promise<unknown>): Promise<void> {
  const known = held ?? await stepsOnDisk(storePath)
  if (!known?.count) await emptySteps(storePath)
  await write()
  await emptySteps(storePath)
}

/** Remove both files. */
export async function removeCronDefinitions(storePath: string): Promise<void> {
  await fsp.rm(storePath, { force: true })
  await fsp.rm(cronStepsPath(storePath), { force: true })
}

/**
 * Write the whole file with its waiting steps in it, when there are any. The caller holds the store's
 * file lock. What the files hold then; null when nothing waited.
 */
export async function foldCronSteps(storePath: string): Promise<CronSteps | null> {
  if (!(await fsp.stat(cronStepsPath(storePath)).then((s) => s.size > 0, () => false))) return null
  const { store, steps } = await readCronStore(storePath, { version: 2, jobs: [] }, { readErrors: 'throw' })
  if (!steps?.count) {
    await emptySteps(storePath)
    return steps && { ...steps, bytes: 0, clean: true }
  }
  const text = jsonFileText(store)
  await replaceCronWhole(storePath, steps, () => writeJsonText(storePath, text))
  return wholeSteps(text)
}

/** One step: the changed and new definitions as JSON, new ones last and in order, and the ids removed. */
export interface CronChange { set: string[]; del: string[] }

/**
 * Append `change` to the steps of the whole file `held` names. Null when the whole file is to be written
 * instead: it is small, the steps are many or old, or the append failed (nothing of it counts then).
 * `unchanged` is asked right before the append, with a pull's hold on the home waited out: false when
 * another writer changed the files since `held`.
 */
export async function appendCronStep(storePath: string, held: CronSteps, change: CronChange, unchanged: () => Promise<boolean>): Promise<CronSteps | null> {
  const now = Date.now()
  const first = held.count === 0
  const age = first ? 0 : now - held.firstAt
  if (held.wholeBytes < STEPS_MIN_WHOLE_BYTES || (!first && !held.clean) || age < 0 || age >= STEPS_MAX_AGE_MS) return null
  const head = JSON.stringify({ v: STEP_FORMAT, base: held.base, n: held.count + 1, at: now, del: change.del })
  const line = `${head.slice(0, -1)},"set":[${change.set.join(',')}]}\n`
  const before = first ? 0 : held.bytes
  const bytes = before + Buffer.byteLength(line)
  if (bytes > held.wholeBytes * STEPS_MAX_SHARE) return null
  const file = cronStepsPath(storePath)
  // The same two gates a whole write goes through (write-gate.ts): the standby copy's moment, and a pull
  // that is replacing the whole file.
  return await gated(async () => {
    const release = await enterWrite()
    let handle: fsp.FileHandle | undefined
    try {
      // A pull that still holds after the longest wait may be about to replace the whole file, and would not see
      // a step beside it: a whole write it does see.
      if (writesHeld() || !await unchanged()) return null
      // The first step starts the file anew; a later one goes on the file that is there, never on a new one.
      handle = await fsp.open(file, first ? 'w' : fsConstants.O_WRONLY | fsConstants.O_APPEND, 0o600)
      try { await handle.writeFile(line) } catch (err) {
        await handle.truncate(before).catch(() => {})
        throw err
      }
      noteDiskAppend(file, bytes - before)
      return { ...held, count: held.count + 1, firstAt: first ? now : held.firstAt, bytes, clean: true }
    } catch {
      return null
    } finally {
      await handle?.close().catch(() => {})
      release()
    }
  })
}
