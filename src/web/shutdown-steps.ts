/**
 * Every awaited step of stopServer() runs here, with a budget.
 *
 * The signal shutdown force-exits after SHUTDOWN_BAIL_MS (commands/web.ts, 7 s),
 * so one step that waits on outside work (a background pass, a network call, a
 * plugin) ends the whole teardown there, with every later step undone. That
 * happened twice: 2026-11-10, the HTTP close waited on long polls (http-close.ts);
 * 2026-11-12, the external session importer's stop waited on an import pass that
 * a deploy's smoke boot reached 13 s after its first tick began.
 *
 * When a bail waits (the signal shutdown, a restart into an update), a step gets
 * its own budget, capped by what is left of the steps' shared budget, then
 * shutdown moves on without it and says which step overran. The
 * bail's line names the step it caught, so the next hang reads from the trace.
 * Between steps (the synchronous stops, a GC pause) it names the last step that
 * ended and how long ago, and the HTTP close's grace shrinks to what the bail
 * still leaves (shutdownGraceMs): 2026-12-06, a deploy's teardown spent the
 * steps' budget, then about a second between steps (an 875 ms stall), and the
 * HTTP close's fixed 1 s drain ran into the bail with no step named.
 * The line also names the slowest stretch so far (` slowest=...`): a hold of the
 * loop thread delays the bail itself, so it lands in whatever runs next (2026-12-07:
 * `step="change watch" (5ms)`, after 5.7 s in the notes watcher's close between
 * steps; tree-watch.ts).
 * tests/web/shutdown-steps-ratchet.test.ts fails on an await in stopServer that
 * goes around this.
 */
import { log } from '../logging/index.js'
import { HTTP_DRAIN_GRACE_MS } from './http-close.js'

/**
 * What a bail leaves after the steps (ms): the HTTP close that ends stopServer
 * (its drain grace) and a margin for the close itself and the exit.
 */
export const SHUTDOWN_STEPS_RESERVE_MS = HTTP_DRAIN_GRACE_MS + 1_000

/** A step's own budget when it names none (ms). */
export const SHUTDOWN_STEP_DEFAULT_MS = 1_500

/** What a step after the HTTP close leaves before the bail, for the exit itself (ms). */
export const SHUTDOWN_EXIT_MARGIN_MS = 300

/**
 * What the HTTP close leaves before the bail (ms): the steps after it (the last
 * threads, held-notices and session audit writes, usually a few ms each) and the exit margin.
 */
export const SHUTDOWN_AFTER_CLOSE_KEEP_MS = 1_000

/** How long the HTTP close's step waits past its drain cut, for the close's own callback (ms). */
export const HTTP_CLOSE_AFTER_CUT_MS = 300

let startedAt: number | null = null
/** When the caller's bail fires; null when none waits. */
let bailAt: number | null = null
/** Time every step together may take; null when no bail waits (a test's in-process stop). */
let stepsBudgetMs: number | null = null
let current: { name: string; at: number } | null = null
/** The step that ended last and when, for a bail that lands between steps. */
let lastDone: { name: string; at: number } | null = null
/** The longest stretch so far: a step, or the synchronous code after one (`after "<step>"`). */
let slowest: { name: string; ms: number } | null = null
/** Where the stretch now running began: the last step's end, or the stop's start before the first. */
let stretchFrom: { name: string; at: number } | null = null
/** Steps that overran their budget, still running: name to its end. Cleared by beginShutdownSteps. */
const stillRunning = new Map<string, Promise<unknown>>()
/** The stop's unawaited work (shutdownWork), still running: name to its end. Cleared by beginShutdownWork. */
const workRunning = new Map<string, Promise<unknown>>()

/** The work of this stop not finished yet (steps that overran, shutdownWork): work of this server that may still write. */
export function shutdownStepsStillRunning(): string[] { return [...stillRunning.keys(), ...workRunning.keys()] }

/** A fresh record of the stop's unawaited work; stopServer calls it at its entry, before any shutdownWork. */
export function beginShutdownWork(): void { workRunning.clear() }

/**
 * A piece of the stop that it does not wait for (a module's timers stop, its last counts written), run
 * now. Counted with the steps still running until it ends, so a handover's `released` waits for it
 * (handover/server-glue.ts finishHandover). A throw is logged. tests/web/shutdown-steps-ratchet.test.ts
 * fails on stop work in stopServer that goes around this or a step.
 */
export function shutdownWork(name: string, run: () => unknown): void {
  let key = name
  for (let i = 2; workRunning.has(key); i++) key = `${name} #${i}`
  const work = Promise.resolve().then(run).then(
    () => {},
    (err) => { log.web.warn('shutdown work failed', { work: name, error: err instanceof Error ? err.message : String(err) }) },
  )
  workRunning.set(key, work)
  void work.then(() => { if (workRunning.get(key) === work) workRunning.delete(key) })
}

/** Wait up to `ms` for the stop's work still running (shutdownWork, steps that overran); answers what still runs then. */
export async function settleShutdownWork(ms: number): Promise<string[]> {
  if (stillRunning.size + workRunning.size > 0) {
    let timer: ReturnType<typeof setTimeout> | null = null
    await Promise.race([
      Promise.allSettled([...stillRunning.values(), ...workRunning.values()]),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) }),
    ])
    if (timer) clearTimeout(timer)
  }
  return shutdownStepsStillRunning()
}

function noteStretch(name: string, ms: number): void {
  if (!slowest || ms > slowest.ms) slowest = { name, ms }
}

/**
 * Start the steps' clock; stopServer calls it first. With the caller's bail the
 * steps share what the bail leaves after SHUTDOWN_STEPS_RESERVE_MS; with none
 * (a test stopping a server in process, which then starts another on the same
 * data) every step is awaited to its end, as before.
 */
export function beginShutdownSteps(opts: { bailMs?: number; now?: number } = {}): void {
  startedAt = opts.now ?? Date.now()
  bailAt = opts.bailMs === undefined ? null : startedAt + opts.bailMs
  stepsBudgetMs = opts.bailMs === undefined ? null : Math.max(0, opts.bailMs - SHUTDOWN_STEPS_RESERVE_MS)
  current = null
  lastDone = null
  slowest = null
  stretchFrom = { name: 'the stop\'s start', at: startedAt }
  stillRunning.clear()
}

/**
 * The caller's bail fires `ms` later than these steps were told: a leader switch's
 * stop, whose bail `walnut web` widens by the commit window for the final batch
 * (commands/web.ts). stopServer calls it where that batch begins, so the steps
 * before it stay inside the usual bail and a step after it (the permit's release)
 * is budgeted against the bail that really waits, not one that already passed.
 * Called once per stop (a second call adds again). Nothing changes when no bail
 * waits. A signal that aborts the batch re-arms the caller's bail on its own
 * (SWITCH_ABORT_BAIL_MS); this clock is not told, and the batch ends at the abort.
 */
export function extendShutdownBail(ms: number): void {
  if (bailAt !== null && ms > 0) bailAt += ms
}

/**
 * A wait's own grace, cut to what the bail leaves after `keepMs` (never below 0);
 * `wantMs` itself when no bail waits. For a bounded wait that is no step's
 * budget (the HTTP close's drain), so it ends before the bail, not in it.
 */
export function shutdownGraceMs(wantMs: number, keepMs = SHUTDOWN_AFTER_CLOSE_KEEP_MS, now = Date.now()): number {
  if (bailAt === null) return wantMs
  return Math.max(0, Math.min(wantMs, bailAt - now - keepMs))
}

/** The step running now and how long it has run, for the bail's line. */
export function shutdownStepNow(now = Date.now()): { name: string; ms: number } | null {
  return current ? { name: current.name, ms: now - current.at } : null
}

/**
 * The bail line's tail: ` step="<name>" (<ms>ms)` during a step, ` after="<name>" (<ms>ms)`
 * between steps (how long since that step ended), '' before the first; then
 * ` slowest="<step>" (<ms>ms)` (or `"after <step>"`, the synchronous code after it)
 * when a stretch so far was longer than that.
 */
export function shutdownStepSuffix(now = Date.now()): string {
  const s = shutdownStepNow(now)
  const where = s ? ` step="${s.name}" (${s.ms}ms)` : lastDone ? ` after="${lastDone.name}" (${now - lastDone.at}ms)` : ''
  // Only a stretch longer than where the bail landed says something the line does not.
  const landed = s ? s.ms : lastDone ? now - lastDone.at : 0
  return slowest && slowest.ms > landed ? `${where} slowest=${JSON.stringify(slowest.name)} (${slowest.ms}ms)` : where
}

/**
 * Run one teardown step, waiting at most its budget. A step that throws is
 * logged and counts as done; one that overruns keeps running unawaited.
 * `afterClose`: a step after the HTTP close, whose budget comes out of the
 * reserve the steps leave (what the bail has left, less SHUTDOWN_EXIT_MARGIN_MS),
 * never out of the steps' shared budget, which is spent by then.
 */
export async function shutdownStep(
  name: string,
  run: () => unknown,
  opts: { budgetMs?: number; afterClose?: boolean } = {},
): Promise<void> {
  const now = Date.now()
  const left = opts.afterClose
    ? (bailAt === null ? null : bailAt - now - SHUTDOWN_EXIT_MARGIN_MS)
    : stepsBudgetMs === null || startedAt === null ? null : stepsBudgetMs - (now - startedAt)
  const budget = left === null ? null : Math.max(0, Math.min(opts.budgetMs ?? SHUTDOWN_STEP_DEFAULT_MS, left))
  if (stretchFrom) noteStretch(`after ${stretchFrom.name}`, now - stretchFrom.at)
  current = { name, at: now }
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const work = Promise.resolve().then(run).then(
      () => 'done' as const,
      (err) => {
        log.web.warn('shutdown step failed', { step: name, error: err instanceof Error ? err.message : String(err) })
        return 'done' as const
      },
    )
    const out = budget === null ? await work : await Promise.race([
      work,
      new Promise<'overran'>((resolve) => { timer = setTimeout(() => resolve('overran'), budget) }),
    ])
    if (out === 'overran') {
      // Keyed uniquely: two overran steps of one name are both waited for (the ratchet keeps names unique too).
      let key = name
      for (let i = 2; stillRunning.has(key); i++) key = `${name} #${i}`
      stillRunning.set(key, work)
      void work.then(() => { if (stillRunning.get(key) === work) stillRunning.delete(key) })
      log.web.warn('shutdown step overran its budget; shutdown goes on without it', {
        step: name, budgetMs: budget, stepsLeftMs: Math.max(0, left ?? 0),
      })
    }
  } finally {
    if (timer) clearTimeout(timer)
    const end = Date.now()
    noteStretch(name, end - now)
    current = null
    lastDone = { name, at: end }
    stretchFrom = lastDone
  }
}
