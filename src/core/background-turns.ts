/**
 * Background turns after a wake: the jobs that were due while the machine slept take turns instead
 * of all starting in the same seconds.
 *
 * Every background clock re-arms a timer after each run, and on the Mac every deadline that passed
 * while it slept fires the moment it wakes. 2026-12-12, a wake after two hours asleep: six periodic
 * jobs opened their sections in the first 4 s (two of them on 15 and 30 minute cadences), host
 * reconnects and turn ends added more, and the loop was held about 34 s in the next three minutes,
 * blocks of up to 6.7 s, while the app the user had just opened waited 34 s on its first answers.
 *
 * The rule, for every job that asks `backgroundTurn(name)` (runPeriodic asks for each of its ticks):
 *  - outside a wake window it answers at once, synchronously, with a release that does nothing:
 *    the normal path adds no delay and no await;
 *  - a wake opens a window. The window is opened by the first job that asks after it, from the
 *    sleep ledger's own wall-against-monotonic look (lib/sleep-ledger.ts lastWokeAt, synchronous),
 *    so it does not wait for the event-loop probe to notice the sleep: the due timers fire first.
 *    Every ask, every grant and the window's own timers look for a newer wake FIRST: a sleep after
 *    a dark wake (the Mac dark-wakes for 4 to 22 s about every minute on battery) carries the queue
 *    over, and the quiet and the window's end count from the latest wake;
 *  - in the window no job starts in the first WAKE_QUIET_MS; then one at a time, in TURN_ORDER,
 *    TURN_GAP_MS after the previous one ended. A turn held past TURN_CAP_MS lets the next one go
 *    (one stuck job never holds the rest). Each grant also waits until the app has been quiet (no
 *    request of it in flight, none started or ended) for APP_IDLE_MS, at most APP_WAIT_MAX_MS: the
 *    user's first requests are answered first.
 *    A job that already had a turn in this window and asks again (a 30 s clock) queues behind every
 *    job still waiting for its first. The same name asking while it still waits shares that ask.
 *    A grant runs from its own timer, so the job starts in a fresh turn of the loop;
 *  - the window closes when the last held job's turn ended and nobody waits; at WAKE_WINDOW_MAX_MS
 *    after the latest wake the jobs still waiting start one TURN_GAP_MS apart (never together),
 *    without waiting for the app or for each other, and the window closes once the last of them
 *    started (a later ask is the normal path again).
 *    One log line a window, once its jobs ended (or LOG_WAIT_MAX_MS after it closed), gives the
 *    latest wake, each job's wait since it and its run time, and when and why the window closed.
 *
 * Only a wake opens a window, never a server start (production restarts about hourly, and test
 * servers run their jobs as before): a wake this process did not see (one read back from the
 * ledger's file at boot) opens none. User requests never wait on a turn.
 *
 * Windows open only in a process whose server turned them on (enableWakeTurns, at startServer
 * outside vitest, or with ServerOptions.wakeTurns): a test that moves a fake Date while the
 * monotonic clock runs on reads as a sleep to the ledger, and its jobs must run as they always did.
 * WALNUT_WAKE_TURNS=0 turns them off on a server; each wake then logs that they are off.
 *
 * A leaf module (the sleep ledger and the logger only): any clock may ask without an import cycle.
 * A job that writes leader data asks homeWritesStopped() again once its turn is granted (a switch's
 * stop may have begun while it waited). The guard is tests/core/background-turns-wake.test.ts;
 * every clock's wake class is in tests/core/leader/switch/clock-wake-table.ts.
 */

import { log } from '../logging/index.js'
import { lastWokeAt, sleepIntervals, sleepLedgerNow } from '../lib/sleep-ledger.js'

/** After a wake, no held job starts this long. */
export const WAKE_QUIET_MS = 20_000
/** Between the end of one turn and the start of the next (and between two starts after the cap). */
export const TURN_GAP_MS = 2_000
/** A turn held this long lets the next one start. */
export const TURN_CAP_MS = 30_000
/** This long after the latest wake, the jobs still waiting start one gap apart. */
export const WAKE_WINDOW_MAX_MS = 3 * 60_000
/** A grant waits until the app has been quiet this long (appRequestQuietMs)... */
export const APP_IDLE_MS = 1_000
/** ...but never longer than this. */
export const APP_WAIT_MAX_MS = 10_000
/** An app request still open after this long no longer counts as one the person waits on (a lost end, a hung read). */
export const APP_IN_FLIGHT_STALE_MS = 2 * 60_000
/** The window's line waits for its jobs' run times at most this long after it closed. */
export const LOG_WAIT_MAX_MS = 10 * 60_000
/** The server switch that turns the windows off. */
export const WAKE_TURNS_ENV = 'WALNUT_WAKE_TURNS'

/**
 * The order held jobs get their turns in. A dead session's status is what the user reads first,
 * then other machines' data, then tasks that waited for a time. A name not listed goes after these,
 * and TURN_LAST after everything.
 */
export const TURN_ORDER = [
  'health-monitor.check', 'health-monitor.reaps', 'git-tick', 'wait-until', 'task-pods',
  'change-watch', 'pr-watch', 'budget-letters', 'history-ready', 'title-reconciler', 'private-holds', 'host-learning', 'pin-retirement',
] as const
/** Nobody reads what these do: the collectors, then the prunes of month-old rows, then work done ahead of its first use. */
export const TURN_LAST = ['usage-collect', 'workspace-merge-recheck', 'pod-closing', 'applied-ops-prune', 'handed-lines-prune', 'thread-benchmark', 'mirror-evict', 'plugin-packages'] as const

export type ReleaseTurn = () => void

/** The window's timings: the constants above, scaled down only by a test that measures real loop time. */
const DEFAULT_TIMING = {
  quietMs: WAKE_QUIET_MS, gapMs: TURN_GAP_MS, capMs: TURN_CAP_MS, windowMaxMs: WAKE_WINDOW_MAX_MS,
  appIdleMs: APP_IDLE_MS, appWaitMaxMs: APP_WAIT_MAX_MS, logWaitMaxMs: LOG_WAIT_MAX_MS,
}
let timing = { ...DEFAULT_TIMING }

const noRelease: ReleaseTurn = () => {}
/** A job asking again after its turn in this window ranks behind every first turn. */
const AGAIN = 1_000

/** A job's place in the order: its name, or the part before `:` (`history-ready:<host>`). */
function rankOf(name: string): number {
  const base = name.split(':')[0]!
  const at = (TURN_ORDER as readonly string[]).indexOf(base)
  if (at >= 0) return at
  const last = (TURN_LAST as readonly string[]).indexOf(base)
  return last >= 0 ? TURN_ORDER.length + 1 + last : TURN_ORDER.length
}

interface TurnRow { name: string; waitMs: number; runMs: number | null; overran: boolean; again: boolean }
interface Waiter {
  name: string; rank: number; seq: number; askedAt: number
  /** Every caller sharing this ask (the same name asked again while it waited); null: the server stopped. */
  grants: Array<(release: ReleaseTurn | null) => void>
}
interface Active { row: TurnRow; capTimer: ReturnType<typeof setTimeout> }
interface WakeWindow {
  /** The latest wake: the quiet and the cap count from it. */
  wokeAt: number
  /** The wakes this window lived through (each sleep after a dark wake carries it over). */
  wakes: number
  waiters: Waiter[]
  active: Active | null
  /** When the last turn ended (0 before the first). */
  lastEndAt: number
  /** When the last turn was granted (0 before the first): after the cap, starts are a gap apart. */
  lastGrantAt: number
  /** Since when the next grant waits for the app to go quiet, or null. */
  appWaitFrom: number | null
  /** Past the cap: the rest start one gap apart. */
  draining: boolean
  pump: ReturnType<typeof setTimeout> | null
  capTimer: ReturnType<typeof setTimeout> | null
  rows: TurnRow[]
  hadTurn: Set<string>
}

let win: WakeWindow | null = null
/** The last wake seen: a wake before this process started opens no window. */
let handledWake = sleepLedgerNow()
let lastAppRequestAt = -Infinity
let lastAppRequestEndAt = -Infinity
/** The app's requests in flight: id to when it started. */
const appInFlight = new Map<number, number>()
let appRequestSeq = 0
let seq = 0
let enabled = false
/** WALNUT_WAKE_TURNS=0 on a server: no window, a line a wake saying so. */
let switchedOff = false
/** When this server began looking (a wake before it is not one it lived through). */
let enabledAt = Infinity

/** A server's start (web/server.ts, outside vitest, or ServerOptions.wakeTurns): from now on a wake opens a window. */
export function enableWakeTurns(): void {
  if (enabled || switchedOff) return
  handledWake = enabledAt = sleepLedgerNow()
  if (process.env[WAKE_TURNS_ENV] === '0') { switchedOff = true; return }
  enabled = true
}

/**
 * The server stopped: no window from here on, and every job still waiting for its turn is told so
 * (its ask resolves null: the job does not run; withBackgroundTurn skips it).
 */
export function disableWakeTurns(): void {
  const w = win
  win = null
  enabled = false
  switchedOff = false
  enabledAt = Infinity
  if (!w) return
  if (w.capTimer) clearTimeout(w.capTimer)
  if (w.pump) clearTimeout(w.pump)
  if (w.active) clearTimeout(w.active.capTimer)
  for (const waiter of w.waiters) for (const grant of waiter.grants) grant(null)
  w.waiters = []
}

/**
 * The last wake this server lived through (wall clock), or undefined: for a job that spreads its own
 * work after one (change-watch's reads). Undefined where windows are off.
 */
export function lastWakeLivedThrough(): number | undefined {
  if (!enabled) return undefined
  const woke = lastWokeAt()
  return woke !== undefined && woke > enabledAt ? woke : undefined
}

function unref(t: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  if (typeof t === 'object' && t && 'unref' in t) t.unref()
  return t
}

function armCap(w: WakeWindow, now: number): void {
  if (w.capTimer) clearTimeout(w.capTimer)
  w.capTimer = unref(setTimeout(() => {
    w.capTimer = null
    // A grant waiting for the app goes now: past the cap the rest start one gap apart.
    if (w.pump) { clearTimeout(w.pump); w.pump = null }
    look()
    pump()
  }, Math.max(1, w.wokeAt + timing.windowMaxMs - now)))
}

/**
 * Look for a newer wake, then for the cap. A newer wake opens a window, or carries the open one over
 * (its queue kept, its quiet and cap from the new wake). Called first by every ask, grant and timer:
 * a timer that slept through a sleep fires at the wake, before anything else looks.
 */
function look(): void {
  const now = sleepLedgerNow()
  const woke = lastWokeAt()
  if (woke !== undefined && woke > handledWake) {
    // Every sleep since the last wake looked at (a dark wake nobody asked in is still one).
    const wakes = Math.max(1, sleepIntervals(handledWake, woke).length)
    handledWake = woke
    if (now - woke < timing.windowMaxMs) {
      if (win) {
        win.wokeAt = woke
        win.wakes += wakes
        win.draining = false
        win.appWaitFrom = null
        if (win.pump) { clearTimeout(win.pump); win.pump = null }
      } else {
        win = {
          wokeAt: woke, wakes, waiters: [], active: null, lastEndAt: 0, lastGrantAt: 0, appWaitFrom: null,
          draining: false, pump: null, capTimer: null, rows: [], hadTurn: new Set(),
        }
      }
      armCap(win, now)
    }
  }
  if (win && !win.draining && now - win.wokeAt >= timing.windowMaxMs) win.draining = true
}

function fmtRow(r: TurnRow): string {
  const run = r.runMs === null ? 'still running' : `run=${Math.round(r.runMs)}ms`
  return `${r.name}${r.again ? ' (again)' : ''} wait=${Math.round(r.waitMs)}ms ${run}${r.overran ? ' (over the cap)' : ''}`
}

function closeWindow(w: WakeWindow, why: 'turns' | 'cap'): void {
  if (win === w) win = null
  if (w.capTimer) clearTimeout(w.capTimer)
  if (w.pump) clearTimeout(w.pump)
  const closedAt = sleepLedgerNow()
  // The line waits for the run times of the jobs still running, LOG_WAIT_MAX_MS at most.
  let logged = false
  const write = (): void => {
    if (logged) return
    logged = true
    log.web.info('after a wake: background jobs took their turns', {
      wokeAt: new Date(w.wokeAt).toISOString(),
      wakes: w.wakes,
      closedAfterMs: Math.round(closedAt - w.wokeAt),
      closedBy: why === 'turns' ? 'every held job had its turn' : 'the window cap (the rest started one gap apart)',
      turns: w.rows.map(fmtRow),
    })
  }
  if (w.rows.every((r) => r.runMs !== null)) { write(); return }
  const giveUp = unref(setTimeout(write, timing.logWaitMaxMs))
  const poll = (): void => {
    if (logged) return
    if (w.rows.every((r) => r.runMs !== null)) { clearTimeout(giveUp); write(); return }
    unref(setTimeout(poll, 1_000))
  }
  poll()
}

/** Grant the next turn when the window allows it, or arm a timer for when it will. */
function pump(): void {
  look()
  const w = win
  if (!w || w.pump) return
  const now = sleepLedgerNow()
  if (w.draining) {
    // Past the cap: the rest start one gap apart, whatever runs, and the window ends with the last of them.
    if (w.waiters.length === 0) { closeWindow(w, 'cap'); return }
    const at = w.lastGrantAt + timing.gapMs
    if (now >= at) { grantNext(w, now); return }
    w.pump = unref(setTimeout(() => { w.pump = null; pump() }, Math.max(1, at - now)))
    return
  }
  if (w.active) return
  if (w.waiters.length === 0) {
    const quietEnd = w.wokeAt + timing.quietMs
    if (now >= quietEnd) closeWindow(w, 'turns')
    // Nothing waits and the quiet runs on (a turn granted before a newer wake ended in it): the window
    // closes when the quiet ends, unless an ask comes first.
    else w.pump = unref(setTimeout(() => { w.pump = null; pump() }, Math.max(1, quietEnd - now)))
    return
  }
  let at = Math.max(w.wokeAt + timing.quietMs, w.lastEndAt + timing.gapMs, w.lastGrantAt + timing.gapMs)
  if (now >= at) {
    w.appWaitFrom ??= now
    // While a request is in flight its end is not known: look again an idle span later.
    const appQuietAt = now + timing.appIdleMs - appRequestQuietMs(now)
    const appGiveUpAt = w.appWaitFrom + timing.appWaitMaxMs
    if (now >= appQuietAt || now >= appGiveUpAt) { grantNext(w, now); return }
    at = Math.min(appQuietAt, appGiveUpAt)
  }
  w.pump = unref(setTimeout(() => { w.pump = null; pump() }, Math.max(1, at - now)))
}

function grantNext(w: WakeWindow, now: number): void {
  w.waiters.sort((a, b) => a.rank - b.rank || a.seq - b.seq)
  const waiter = w.waiters.shift()!
  w.appWaitFrom = null
  w.lastGrantAt = now
  const again = w.hadTurn.has(waiter.name)
  w.hadTurn.add(waiter.name)
  const row: TurnRow = { name: waiter.name, waitMs: now - Math.max(waiter.askedAt, w.wokeAt), runMs: null, overran: false, again }
  w.rows.push(row)
  const end = (): void => {
    if (w.active?.row !== row) return
    clearTimeout(w.active.capTimer)
    w.active = null
    w.lastEndAt = sleepLedgerNow()
    pump()
  }
  const capTimer = unref(setTimeout(() => { row.overran = true; end() }, timing.capMs))
  // After the cap the starts do not wait for each other: the last one granted is the one kept.
  if (w.active) clearTimeout(w.active.capTimer)
  w.active = { row, capTimer }
  let holders = waiter.grants.length
  for (const grant of waiter.grants) {
    let released = false
    grant(() => {
      if (released) return
      released = true
      if (--holders > 0) return
      row.runMs = sleepLedgerNow() - now
      end()
    })
  }
  if (w.draining) w.pump = unref(setTimeout(() => { w.pump = null; pump() }, timing.gapMs))
}

/**
 * Ask for a background job's turn. Outside a wake window: a release, synchronously (no delay).
 * In one: a promise of the release, granted by the rules above, or of null when the server stopped
 * while it waited (the job must not run then). Call the release when the job's run ends (a second
 * call does nothing).
 */
export function backgroundTurn(name: string): ReleaseTurn | Promise<ReleaseTurn | null> {
  if (switchedOff) { noteWakeWhileOff(); return noRelease }
  if (!enabled) return noRelease
  look()
  const w = win
  if (!w) return noRelease
  const now = sleepLedgerNow()
  return new Promise<ReleaseTurn | null>((grant) => {
    const waiting = w.waiters.find((x) => x.name === name)
    if (waiting) { waiting.grants.push(grant); return }
    const rank = rankOf(name) + (w.hadTurn.has(name) ? AGAIN : 0)
    w.waiters.push({ name, rank, seq: ++seq, askedAt: now, grants: [grant] })
    pump()
  })
}

/** WALNUT_WAKE_TURNS=0: one line a wake, so a wake's rush reads as what it is. */
function noteWakeWhileOff(): void {
  const woke = lastWokeAt()
  if (woke === undefined || woke <= handledWake) return
  handledWake = woke
  log.web.info('after a wake: background turns are off, every due job starts at once', { wokeAt: new Date(woke).toISOString(), env: `${WAKE_TURNS_ENV}=0` })
}

/**
 * Run `fn` in a background turn (at once outside a wake window: `fn` starts synchronously). When the
 * server stopped while it waited, `fn` does not run and the answer is undefined.
 */
export async function withBackgroundTurn<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const turn = backgroundTurn(name)
  const release = typeof turn === 'function' ? turn : await turn
  if (!release) return undefined
  try {
    return await fn()
  } finally {
    release()
  }
}

/**
 * A request from the app started (request-logger.ts): inside a wake window the next grant waits for
 * the app to go quiet. Answers its end, which the logger calls once the request ended (more calls do
 * nothing): the forced collection waits while one is in flight (observability/gc-nudge-gate.ts).
 */
export function noteAppRequest(): () => void {
  const at = sleepLedgerNow()
  dropStaleAppRequests(at)
  lastAppRequestAt = at
  const id = ++appRequestSeq
  appInFlight.set(id, at)
  let ended = false
  return () => {
    if (ended) return
    ended = true
    appInFlight.delete(id)
    // An end is an end even for a request already forgotten as stale: the app was busy until now.
    lastAppRequestEndAt = Math.max(lastAppRequestEndAt, sleepLedgerNow())
  }
}

/** Forget the requests open APP_IN_FLIGHT_STALE_MS (oldest first: the map keeps start order). */
function dropStaleAppRequests(now: number): void {
  for (const [id, at] of appInFlight) {
    if (now - at < APP_IN_FLIGHT_STALE_MS) return
    appInFlight.delete(id)
  }
}

/**
 * How long the app has been quiet at `now` (the ledger's wall clock): 0 while one of its requests is
 * in flight, else since the latest start or end of one (Infinity: none seen). A request open
 * APP_IN_FLIGHT_STALE_MS no longer counts and is forgotten, so a lost end never holds it at 0. The
 * one reading of "the app is quiet": a wake window's grants and the forced collection both ask it.
 */
export function appRequestQuietMs(now: number = sleepLedgerNow()): number {
  dropStaleAppRequests(now)
  if (appInFlight.size > 0) return 0
  return Math.max(0, now - Math.max(lastAppRequestAt, lastAppRequestEndAt))
}

/** True while a wake window holds background jobs. */
export function wakeWindowOpen(): boolean {
  return win !== null
}

/** Tests: forget every window and wake (a wake before now opens none) and the app's last request; `on` turns windows on. */
export function __resetBackgroundTurnsForTest(on = false, opts: { switchedOff?: boolean } = {}): void {
  if (win) {
    if (win.capTimer) clearTimeout(win.capTimer)
    if (win.pump) clearTimeout(win.pump)
    if (win.active) clearTimeout(win.active.capTimer)
  }
  win = null
  handledWake = sleepLedgerNow()
  lastAppRequestAt = -Infinity
  lastAppRequestEndAt = -Infinity
  appInFlight.clear()
  seq = 0
  enabled = on && !opts.switchedOff
  switchedOff = !!opts.switchedOff
  enabledAt = on ? handledWake : Infinity
  timing = { ...DEFAULT_TIMING }
}

/** Tests that measure real loop time: the same rules on a shorter clock (reset by __resetBackgroundTurnsForTest). */
export function __setWakeTimingForTest(t: Partial<typeof DEFAULT_TIMING>): void {
  timing = { ...timing, ...t }
}
