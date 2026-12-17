/**
 * The failed store opens src/lib/store-open-failures.ts keeps, as tests read them
 * (tests/setup/store-open-late.ts). Read through its globalThis key: no import of the app, no side effects.
 */

export interface StoreOpenFailure { seq: number; store: string; file: string; error: string; at: number; stack: string }
interface Book { seq: number; recent: StoreOpenFailure[] }

const KEY = Symbol.for('open-walnut.storeOpenFailures')
const EXPECTED = Symbol.for('open-walnut.storeOpenFailuresExpected')
const g = globalThis as { [k: symbol]: unknown }

/** An open that failed because its folder or file was being removed or was gone. */
export const STORE_GONE = /disk I\/O error|SQLITE_IOERR|SQLITE_CANTOPEN|unable to open database file|ENOENT/

/** The seq of the last failed open of this process (0: none yet). */
export function storeOpenSeq(): number {
  return (g[KEY] as Book | undefined)?.seq ?? 0
}

/** The failed opens after `since` (a seq) that a removed folder caused. */
export function lateStoreOpens(since: number): StoreOpenFailure[] {
  return ((g[KEY] as Book | undefined)?.recent ?? []).filter((f) => f.seq > since && STORE_GONE.test(f.error))
}

/** This test breaks a store's open on purpose: what it logs is not work that outlived it. Reset at the next test's start. */
export function expectStoreOpenFailures(): void {
  g[EXPECTED] = true
}

export function storeOpenFailuresExpected(): boolean {
  return g[EXPECTED] === true
}

export function resetStoreOpenFailuresExpected(): void {
  g[EXPECTED] = false
}

export interface StoreWorkStart { store: string; origin: string; at: number; stack: string }
const STARTS = Symbol.for('open-walnut.storeWorkStarts')

/** The store work started on `store` in the `windowMs` before `at`, newest first (src/lib/store-open-failures.ts noteStoreWorkStart). */
export function storeWorkStartsBefore(store: string, at: number, windowMs: number, max: number): StoreWorkStart[] {
  return ((g[STARTS] as StoreWorkStart[] | undefined) ?? [])
    .filter((s) => s.store === store && s.at <= at && s.at > at - windowMs)
    .slice(-max)
    .reverse()
}
