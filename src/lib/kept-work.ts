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
  /** Where work running was started (a test's name, see KEPT_WORK_ORIGIN), when it is known. */
  readonly origin: WeakMap<Promise<unknown>, string>
}

export const KEPT_WORK_PREFIX = 'open-walnut.keptWork.'

/**
 * A globalThis key a test setup sets to the name of the test running now (tests/setup/kept-work-end.ts),
 * so work that outlives its test is named by the test that set it off. Unset in a server: no names kept.
 */
export const KEPT_WORK_ORIGIN = Symbol.for('open-walnut.keptWorkOrigin')

function originNow(): string | undefined {
  const o = (globalThis as { [k: symbol]: unknown })[KEPT_WORK_ORIGIN]
  if (typeof o !== 'string') return undefined
  // And the frames that started it, so work that outlives its test names its caller, not only the test.
  const frames = (new Error().stack ?? '').split('\n').slice(1).map((l) => l.trim())
    .filter((l) => l.startsWith('at ') && !l.includes('kept-work.')).slice(0, 3)
    .map((l) => l.replace(/\(?\/[^\s()]*\/(src|tests)\//, '$1/').replace(/\)$/, ''))
  return frames.length > 0 ? `${o}, from ${frames.join(' < ')}` : o
}

/**
 * The clock a test's settle of a module's running work waits on. A teardown passes the real one it
 * took before any test could fake timers (tests/helpers/end-kept-work.ts realClock); the default reads
 * the globals when it is called.
 */
export interface SettleClock { now(): number; sleep(ms: number): Promise<void> }
export function globalClock(): SettleClock {
  return { now: () => Date.now(), sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)) }
}

/** The kept work of kind `name`, the same object for every module instance in this process. */
export function keptWork(name: string): KeptWork {
  const g = globalThis as { [k: symbol]: KeptWork | undefined }
  return (g[Symbol.for(KEPT_WORK_PREFIX + name)] ??= { armed: new Map(), running: new Set(), origin: new WeakMap() })
}

/** `work`, counted as running until it settles. */
export function keepRunning<T>(w: KeptWork, work: Promise<T>, origin: string | undefined = originNow()): Promise<T> {
  w.running.add(work)
  if (origin !== undefined) w.origin.set(work, origin)
  void work.finally(() => w.running.delete(work)).catch(() => {})
  return work
}

/**
 * Run `start` after `delayMs` (unref'd; on the next turn of the loop when `delayMs` is null), its
 * promise kept running. Returns what cancels it while it still waits (a no-op once it started or
 * was cancelled). `onCancel` runs once when it is cancelled, by its owner or by anyone holding the
 * table (a test's end): the owner forgets the timer there, so a later arm is not refused for a
 * timer that no longer exists.
 */
export function armKept(w: KeptWork, delayMs: number | null, start: () => Promise<unknown>, onCancel?: () => void): () => void {
  const handle = {}
  const origin = originNow()
  const fire = (): void => {
    if (!w.armed.delete(handle)) return
    void keepRunning(w, Promise.resolve().then(start), origin).catch(() => {})
  }
  let clear: () => void
  if (delayMs === null) {
    const i = setImmediate(fire)
    clear = () => clearImmediate(i)
  } else {
    const t = setTimeout(fire, delayMs)
    t.unref?.()
    clear = () => clearTimeout(t)
  }
  const cancel = (): void => {
    if (!w.armed.delete(handle)) return
    clear()
    onCancel?.()
  }
  w.armed.set(handle, cancel)
  return cancel
}

/** The kept work of store writes nobody awaits, one kind for every module (keepStoreWork, and armKept for a later one). */
export function storeWork(): KeptWork {
  return keptWork('storeWork')
}

/**
 * Store work nobody awaits (a session record field saved off a stream, a stale row a sweep stops,
 * a task's phase moved at a turn's start, a queue row settled), kept running until it settles, so a
 * test's end waits it out before its store goes. 2026-12-16: saveLifecyclePid's write
 * (claude-code-session.ts) opened sessions.sqlite as user-line-marker-rows.test.ts's teardown removed
 * it. host-run-work-teardown-guard.test.ts finds such work left bare (tests/helpers/kept-work-scan.ts).
 */
export function keepStoreWork<T>(work: Promise<T>): Promise<T> {
  return keepRunning(storeWork(), work)
}

/** A start armed now that runs once something else is ready (armWait). */
export interface ArmedWait {
  /** Run `start` kept, unless a test's end cancelled the wait meanwhile (then nothing runs). */
  run<T>(start: () => Promise<T>): Promise<T | undefined>
  /** The thing it waited for failed: forget the wait. */
  drop(): void
  /** It still waits: neither run, dropped, nor cancelled by a test's end. */
  pending(): boolean
}

/**
 * Work that waits for something else first (a session's id, from its start): armed from this call,
 * so a test's end cancels it while it waits, and kept running once `run` starts it. Nothing but a
 * test's end cancels it; in a server it runs as it would without this. 2026-12-16: a task link that
 * waited for a session's id (claude-code-session.ts, after sessionReady) ran tests later in
 * claude-code-session.test.ts and opened tasks.sqlite as a later teardown removed it.
 */
export function armWait(w: KeptWork): ArmedWait {
  const handle = {}
  const origin = originNow()
  w.armed.set(handle, () => { w.armed.delete(handle) })
  return {
    run: <T>(start: () => Promise<T>): Promise<T | undefined> => {
      if (!w.armed.delete(handle)) return Promise.resolve(undefined)
      return keepRunning(w, (async () => start())(), origin)
    },
    drop: () => { w.armed.delete(handle) },
    pending: () => w.armed.has(handle),
  }
}
