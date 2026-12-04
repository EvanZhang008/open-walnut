/**
 * How often a trigger check's call got the same designed answer, kept on disk so a server restart
 * (a deploy every 20 minutes on a busy day) never starts the count again: the streak a check builds
 * over an hour must outlive the servers it spans (check-call-refused.ts noteCheckCallAnsweredAgain).
 *
 * One entry per trigger, op and answer: when its streak began, its last answer, how many, and when
 * its task was last told. A gap longer than STREAK_GAP_MS between two answers ends the streak (the
 * check stopped asking, or got another answer between). File: <home>/local/check-answer-repeats.json,
 * this machine's (the home manifest's `local`, per-machine); written a moment after a change, whole,
 * through a temporary file.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'

export interface Streak { first: number; last: number; n: number; toldAt?: number }

/** Two answers further apart than this are two streaks: a check that asks less often is never counted. */
export const STREAK_GAP_MS = 35 * 60_000
const KEYS_MAX = 500
const WRITE_AFTER_MS = 2_000

const file = () => path.join(WALNUT_HOME, 'local', 'check-answer-repeats.json')
let streaks: Map<string, Streak> | null = null
let loading: Promise<Map<string, Streak>> | null = null
let writeTimer: ReturnType<typeof setTimeout> | null = null

function valid(v: unknown): v is Streak {
  const s = v as Streak
  return !!s && Number.isFinite(s.first) && Number.isFinite(s.last) && Number.isInteger(s.n) && s.n > 0
    && (s.toldAt === undefined || Number.isFinite(s.toldAt))
}

async function load(): Promise<Map<string, Streak>> {
  if (streaks) return streaks
  loading ??= fsp.readFile(file(), 'utf8').then((raw) => {
    const m = new Map<string, Streak>()
    const o = JSON.parse(raw) as Record<string, unknown>
    for (const [k, v] of Object.entries(o && typeof o === 'object' ? o : {})) if (valid(v) && m.size < KEYS_MAX) m.set(k, v)
    return m
  }).catch(() => new Map<string, Streak>()).then((m) => { streaks ??= m; return streaks })
  return loading
}

function write(): Promise<void> {
  const m = streaks
  if (!m) return Promise.resolve()
  const tmp = `${file()}.${process.pid}.tmp`
  return fsp.mkdir(path.dirname(file()), { recursive: true })
    .then(() => fsp.writeFile(tmp, JSON.stringify(Object.fromEntries(m))))
    .then(() => fsp.rename(tmp, file()))
    .catch(() => fsp.rm(tmp, { force: true }).catch(() => {}))
}

function writeSoon(): void {
  if (writeTimer) return
  writeTimer = setTimeout(() => { writeTimer = null; void write() }, WRITE_AFTER_MS)
  writeTimer.unref?.()
}

/** Write what waits to be written now (a test, or a server on its way out). */
export function flushAnswerRepeats(): Promise<void> {
  if (!writeTimer) return Promise.resolve()
  clearTimeout(writeTimer); writeTimer = null
  return write()
}

/** One more answer under `key` at `now`: the streak it is part of now (a copy). */
export async function countAnswer(key: string, now: number): Promise<Streak> {
  const m = await load()
  const was = m.get(key)
  const s: Streak = was && now - was.last <= STREAK_GAP_MS && now >= was.last
    ? { ...was, last: now, n: was.n + 1 }
    : { first: now, last: now, n: 1, ...(was?.toldAt !== undefined ? { toldAt: was.toldAt } : {}) }
  if (!m.has(key) && m.size >= KEYS_MAX) {
    for (const [k, v] of m) if (now - v.last > STREAK_GAP_MS && (v.toldAt === undefined || now - v.toldAt > 7 * 86_400_000)) m.delete(k)
    if (m.size >= KEYS_MAX) return s
  }
  m.set(key, s)
  writeSoon()
  return { ...s }
}

/** Mark `key` told at `now` (kept with its streak). */
export async function markTold(key: string, now: number): Promise<void> {
  const m = await load()
  const s = m.get(key)
  if (!s) return
  m.set(key, { ...s, toldAt: now })
  writeSoon()
}

/** Test seam: forget what is in memory (the file stays; a test's home is its own). */
export function _resetAnswerRepeatsForTesting(): void {
  streaks = null; loading = null
  if (writeTimer) { clearTimeout(writeTimer); writeTimer = null }
}
