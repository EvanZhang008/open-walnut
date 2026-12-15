/**
 * Work a module starts and nobody awaits: a timer or a next-turn callback still waiting to start it
 * (`armed`, each with what cancels it) and the work running. Each kind is kept under its own
 * globalThis key (`open-walnut.keptWork.<name>`), so a test's end cancels what waits and waits out
 * what runs (tests/setup/kept-work-end.ts) without importing the app, and nothing one test set off
 * runs in the next or after its teardown removed the store.
 *
 * 2026-12-15: a turn's chat read (thread-answers.ts) armed by one test ran in the next and filed an
 * answer that test checked was not filed; a runner's drain after an ACP attach
 * (claude-code-session.ts) opened sessions.sqlite while the probe harness removed it ("session-db
 * open failed ... disk I/O error").
 */

export interface KeptWork {
  /** Work still waiting to start, by its handle: each entry cancels it. */
  readonly armed: Map<object, () => void>
  /** Work running. */
  readonly running: Set<Promise<unknown>>
}

export const KEPT_WORK_PREFIX = 'open-walnut.keptWork.'

/** The kept work of kind `name`, the same object for every module instance in this process. */
export function keptWork(name: string): KeptWork {
  const g = globalThis as { [k: symbol]: KeptWork | undefined }
  return (g[Symbol.for(KEPT_WORK_PREFIX + name)] ??= { armed: new Map(), running: new Set() })
}

/** `work`, counted as running until it settles. */
export function keepRunning<T>(w: KeptWork, work: Promise<T>): Promise<T> {
  w.running.add(work)
  void work.finally(() => w.running.delete(work)).catch(() => {})
  return work
}

/**
 * Run `start` after `delayMs` (unref'd; on the next turn of the loop when `delayMs` is null), its
 * promise kept running. Returns what cancels it while it still waits (a no-op once it started).
 */
export function armKept(w: KeptWork, delayMs: number | null, start: () => Promise<unknown>): () => void {
  const handle = {}
  const fire = (): void => {
    if (!w.armed.delete(handle)) return
    void keepRunning(w, Promise.resolve().then(start)).catch(() => {})
  }
  let cancel: () => void
  if (delayMs === null) {
    const i = setImmediate(fire)
    cancel = () => { clearImmediate(i); w.armed.delete(handle) }
  } else {
    const t = setTimeout(fire, delayMs)
    t.unref?.()
    cancel = () => { clearTimeout(t); w.armed.delete(handle) }
  }
  w.armed.set(handle, cancel)
  return cancel
}
