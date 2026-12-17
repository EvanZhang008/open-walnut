/**
 * The last few failed opens of this process's SQLite stores (session-db.ts, task-db.ts), kept under
 * a globalThis key. A test whose run or teardown opened a store while its folder was being removed
 * fails on it (tests/setup/store-open-late.ts): work it set off and did not wait for, still running
 * after its teardown removed the store ("session-db open failed ... disk I/O error", 2026-12-15).
 * Only a failure writes here, so a healthy server never touches it.
 */

/** `stack`: the frames that asked for the open, so a test that fails on it names the work that outlived it. */
export interface StoreOpenFailure { seq: number; store: string; file: string; error: string; at: number; stack: string }
interface Book { seq: number; recent: StoreOpenFailure[] }

const KEY = Symbol.for('open-walnut.storeOpenFailures')
const KEEP = 20

export function noteStoreOpenFailure(store: string, file: string, err: unknown): void {
  const g = globalThis as { [k: symbol]: Book | undefined }
  const book = (g[KEY] ??= { seq: 0, recent: [] })
  book.seq += 1
  // Drop the Error line and this function's own frame.
  const stack = (new Error().stack ?? '').split('\n').slice(2, 14).map((l) => l.trim()).join('\n')
  book.recent.push({ seq: book.seq, store, file, error: String(err), at: performance.now(), stack })
  if (book.recent.length > KEEP) book.recent.shift()
}

/** Where a store's work started, while a test runs: a late open names the caller it came from. */
export interface StoreWorkStart { store: string; origin: string; at: number; stack: string }

const STARTS = Symbol.for('open-walnut.storeWorkStarts')
/** The test running now, as tests/setup/kept-work-end.ts sets it (src/lib/kept-work.ts KEPT_WORK_ORIGIN). */
const ORIGIN = Symbol.for('open-walnut.keptWorkOrigin')
const KEEP_STARTS = 300

/**
 * Note that work on `store` starts here, with its caller's frames, when a test runs (KEPT_WORK_ORIGIN
 * is set); a server keeps nothing. Called where a store's entries begin (session-tracker.ts
 * ensureSessionInit, task-manager.ts withWriteLock) and where kept work registers (kept-work.ts):
 * a write whose own frames end at processTicksAndRejections is named by the call that started it.
 */
export function noteStoreWorkStart(store: string): void {
  const g = globalThis as { [k: symbol]: unknown }
  const origin = g[ORIGIN]
  if (typeof origin !== 'string') return
  const list = ((g[STARTS] as StoreWorkStart[] | undefined) ?? (g[STARTS] = [])) as StoreWorkStart[]
  const stack = (new Error().stack ?? '').split('\n').slice(2, 12).map((l) => l.trim()).join('\n')
  list.push({ store, origin, at: performance.now(), stack })
  if (list.length > KEEP_STARTS) list.splice(0, list.length - KEEP_STARTS)
}
