/**
 * config.yaml's text kept in memory between reads, for the few reads named to take it: a kept read
 * (getConfigKept, config-kept.ts, and the experiment switches made with `kept`) makes no file call
 * while the text is vouched for. Every other read of config.yaml reads the file, as it always did.
 *
 * Why (2026-12-19, real use): on a host where every open of a file waited, a person's send waited
 * for each read of config.yaml its hints and its thread filing made (the hints' config, the letter
 * language, the threads switches), and GET /api/hosts/status for its own one. Those reads, and only
 * those, are named in tests/core/config-kept-guard.test.ts, each with what it reads and why it may
 * answer a text a few watch polls old (the bound is below).
 *
 * Who vouches that the kept text is still the file (configMemoryCheck):
 *   'watch'  the leader server's config watch (config-file-watch.ts) stats the file every poll and
 *            drops the text the moment the stamp it sees is not the kept text's. A kept read takes the
 *            text with no file call while the watch polls: past POLLS_MISSED polls with none (counted
 *            from when each poll's stat was issued, on a monotonic clock), a kept read goes to the
 *            file, said once. Every SELF_CHECK_MS a self-check, off any request path, reads the file
 *            and logs an error when the kept text was not the file.
 *   'stat'   every kept read stats the file once and takes the text while its identity is the one
 *            read: a test process's default, so tests run the same keep, take and drop code.
 *   'off'    every read reads the file (a process with no watch: the CLI, a follower).
 * The text goes the moment this process writes the file (announceConfigWritten, config-store.ts) or
 * any read of the file finds another text (noteConfigRead). Only a good text read whole, unchanged
 * while read and last changed at least STAMP_SETTLED_MS (file-stamp.ts) before the read, is kept; a missing, empty or
 * unparseable file never is. A read that began before a drop never keeps what it read.
 *
 * Staleness, kept reads only: after an edit made outside this process, a kept read in 'watch' mode
 * can answer the text from before it until a watch stat issued after the edit has answered, or until
 * any other read of the file sees the edit. Normally that is under one poll (2 s) plus a stat; when
 * stats are slow or the event loop is blocked it is up to POLLS_MISSED polls plus a stat (about 6 s
 * plus a stat), since a kept read trusts the text until POLLS_MISSED polls pass with none answered.
 * A read or poll that sees another file moves the generation, so a read still running that opened
 * the file before the edit never keeps its older text.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { performance } from 'node:perf_hooks'
import { log } from '../logging/index.js'
import { parseConfigMapping, readConfigText, statFileId, type ConfigText } from './config-file-io.js'
import { sameStamp, stampSettled, STAMP_SETTLED_MS, type FileStamp } from './file-stamp.js'

export type ConfigMemoryCheck = 'watch' | 'stat' | 'off'

const TEST_PROCESS = !!(process.env.VITEST || process.env.VITEST_WORKER_ID || process.env.NODE_ENV === 'test')
/** A text is kept only when its file was last changed this long before the read (file-stamp.ts; tests shorten it). */
let settledMs = STAMP_SETTLED_MS
/** Polls the watch may miss before its word no longer counts. */
export const POLLS_MISSED = 3
/** How often the watch's self-check compares the kept text with the file. */
export const SELF_CHECK_MS = 10 * 60_000

type KeptText = ConfigText & { id: FileStamp; content: string }
let held: { file: string; gen: number; text: KeptText } | null = null
let gen = 0
/** The file's identity as the newest read or poll to answer saw it (undefined: none yet; null: no file). */
let lastSeen: FileStamp | null | undefined
let watch: { pollMs: number; lastPollAt: number } | null = null
let override: ConfigMemoryCheck | null = null
let lost = false
/** The watch's clock: monotonic, so a wall clock set back never stretches the time a poll vouches. */
let clock: () => number = () => performance.now()

/** The reads made for a kept reader (getConfigKept, a `kept` switch): the only ones that take the kept text. */
const keptReads = new AsyncLocalStorage<true>()

/** Run `fn` with its config reads allowed to take the kept text (config-kept.ts). */
export function withConfigReadKept<T>(fn: () => Promise<T>): Promise<T> {
  return keptReads.run(true, fn)
}

/** Is this read one for a kept reader? */
export function readingConfigKept(): boolean {
  return keptReads.getStore() === true
}

/** How kept text is vouched for in this process now. */
export function configMemoryCheck(): ConfigMemoryCheck {
  return override ?? (TEST_PROCESS ? 'stat' : watch ? 'watch' : 'off')
}

/** The watch's clock, for the moment a poll's stat is issued (config-file-watch.ts). */
export function configMemoryClock(): number {
  return clock()
}

/** Drop the kept text: this process wrote the file, the watch or a read saw another, or a check found it differ. */
export function forgetConfigMemory(): void {
  gen++
  held = null
}

/**
 * A read or a poll answered and saw the file as `id`. Another identity than the last one seen drops
 * the kept text and moves the generation, held or not: a read still running that opened the file
 * before (an older text) then never keeps what it read.
 */
function noteSeen(id: FileStamp | null): void {
  if (lastSeen === undefined || !sameStamp(id, lastSeen)) forgetConfigMemory()
  lastSeen = id
}

/**
 * The watch's poll answered: `stamp` is the file's identity as its stat saw it (null: no file, or the
 * stat failed), `issuedAt` when that stat was issued (configMemoryClock). The kept text goes unless it
 * is that file: compared with the kept text itself, not with the poll before, so the first poll
 * checks too.
 */
export function noteConfigPoll(stamp: FileStamp | null, issuedAt = clock()): void {
  if (watch && issuedAt > watch.lastPollAt) watch.lastPollAt = issuedAt
  if (lost) {
    lost = false
    log.session.info('config memory: the config.yaml watch polls again')
  }
  noteSeen(stamp)
  if (held && !sameStamp(stamp, held.text.id)) forgetConfigMemory()
}

/** The config watch starts (config-file-watch.ts, before its first stat): kept text is vouched for by its polls. Returns its stop. */
export function startConfigMemoryWatch(pollMs: number): () => void {
  const mine = { pollMs, lastPollAt: clock() }
  watch = mine
  lost = false
  const timer = setInterval(() => { void checkConfigMemory() }, SELF_CHECK_MS)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    if (watch === mine) watch = null
    forgetConfigMemory()
  }
}

/** Is the watch still polling? Past POLLS_MISSED polls with none issued, no: said once per such stretch. */
function watchPolls(): boolean {
  if (!watch) return false
  const sinceMs = clock() - watch.lastPollAt
  if (sinceMs <= POLLS_MISSED * watch.pollMs) return true
  if (!lost) {
    lost = true
    log.session.warn('config memory: the config.yaml watch has not polled; reading the file until it does', { sinceMs: Math.round(sinceMs), pollMs: watch.pollMs })
  }
  return false
}

/** Keep `text` for later kept reads when it may be kept: read whole and settled, a mapping, nothing dropped since `start`. */
function keepIfGood(file: string, text: ConfigText, start: number, readAt: number): void {
  const id = text.id
  if (gen === start && text.state === 'ok' && !text.changing && id && text.content !== null
    && stampSettled(id, readAt, settledMs)
    // A text that does not parse as a mapping is the file's answer, never kept (the parse is shared by content).
    && parseConfigMapping(text.content, { shared: true }).doc !== null) {
    held = { file, gen: start, text: { ...text, id, content: text.content } }
  }
}

/**
 * Any read of the file (readConfigDoc's plain reads): a text that is not the kept one drops it, so
 * no kept read answers older than what this process has read; a good one is kept in its place.
 */
export async function readConfigTextNoted(file: string): Promise<ConfigText> {
  if (configMemoryCheck() === 'off') return readConfigText(file)
  return readAndNote(file)
}

/**
 * Read the file and note what it saw. Unless something dropped the kept text or saw another file
 * while this read ran, compare with the kept text and keep the new one: this read is then the newest.
 */
async function readAndNote(file: string): Promise<ConfigText> {
  const start = gen
  const readAt = Date.now()
  const text = await readConfigText(file)
  const newest = gen === start
  noteSeen(text.id)
  if (newest) {
    noteConfigRead(file, text)
    keepIfGood(file, text, gen, readAt)
  }
  return text
}

/** A read of the file answered `text`: the kept text goes unless it is that text. */
export function noteConfigRead(file: string, text: ConfigText): void {
  if (!held || held.file !== file) return
  if (!text.id || !sameStamp(text.id, held.text.id) || text.content !== held.text.content) forgetConfigMemory()
}

/** config.yaml's text for a kept read: the kept text while it is vouched for, else the file's (kept when it may be). */
export async function configTextFor(file: string): Promise<ConfigText> {
  const check = configMemoryCheck()
  if (check === 'off') return readConfigText(file)
  const start = gen
  const kept = held && held.file === file && held.gen === start ? held.text : null
  if (kept) {
    if (check === 'watch' && watchPolls()) return kept
    if (check === 'stat') {
      const id = await statFileId(file)
      if (id && sameStamp(id, kept.id) && gen === start) return kept
    }
  }
  return readAndNote(file)
}

/**
 * Compare the kept text with the file (the watch's self-check): one that is not the file is dropped,
 * with an error line, so the log says whether a kept read answered a stale config. Never throws.
 */
export async function checkConfigMemory(): Promise<'same' | 'differs' | 'none'> {
  const kept = held
  if (!kept || kept.gen !== gen) return 'none'
  try {
    const now = await readConfigText(kept.file)
    if (held !== kept) return 'none'
    if (now.id && sameStamp(now.id, kept.text.id) && now.content === kept.text.content) return 'same'
    log.session.error('config memory: the kept config.yaml text was not the file; dropped it')
    forgetConfigMemory()
    return 'differs'
  } catch {
    return 'none'
  }
}

/**
 * Tests: choose how kept text is vouched for (null: as this process would), the clock the watch's
 * polls are timed by, and how long ago a file must have changed to be kept (a test's file was written
 * a moment ago; its own checks then stand in for the settle).
 */
export function _setConfigMemoryForTest(check: ConfigMemoryCheck | null, opts: { clock?: () => number; settledMs?: number } = {}): void {
  override = check
  clock = opts.clock ?? (() => performance.now())
  settledMs = opts.settledMs ?? STAMP_SETTLED_MS
  lost = false
  lastSeen = undefined
  forgetConfigMemory()
}
