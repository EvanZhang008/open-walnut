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
 *    so it does not wait for the event-loop probe to notice the sleep: the due timers fire first;
 *  - in the window no job starts in the first WAKE_QUIET_MS; then one at a time, in TURN_ORDER,
 *    TURN_GAP_MS after the previous one ended. A turn held past TURN_CAP_MS lets the next one go
 *    (one stuck job never holds the rest). Each grant also waits until no request from the app
 *    started for APP_IDLE_MS, at most APP_WAIT_MAX_MS: the user's first requests are answered first.
 *    A grant runs from its own timer, so the job starts in a fresh turn of the loop;
 *  - the window closes when the last held job's turn ended and nobody waits, or WAKE_WINDOW_MAX_MS
 *    after the wake, whichever is first (every job still waiting then starts at once). One log line
 *    a window says when it opened, each job's wait and run time, and when and why it closed.
 *
 * Only a wake opens a window, never a server start (production restarts about hourly, and test
 * servers run their jobs as before): a wake this process did not see (one read back from the
 * ledger's file at boot) opens none. User requests never wait on a turn.
 *
 * Windows open only in a process whose server turned them on (enableWakeTurns, at startServer
 * outside vitest): a test that moves a fake Date while the monotonic clock runs on reads as a sleep
 * to the ledger, and its jobs must run as they always did.
 *
 * A leaf module (the sleep ledger and the logger only): any clock may ask without an import cycle.
 * The guard is tests/core/background-turns-wake.test.ts; every clock's wake class is in
 * tests/core/leader/switch/clock-wake-table.ts.
 */

import { log } from '../logging/index.js'
import { lastWokeAt, sleepLedgerNow } from '../lib/sleep-ledger.js'

/** After a wake, no held job starts this long. */
export const WAKE_QUIET_MS = 20_000
/** Between the end of one turn and the start of the next. */
export const TURN_GAP_MS = 2_000
/** A turn held this long lets the next one start. */
export const TURN_CAP_MS = 30_000
/** The window closes this long after the wake at the latest. */
export const WAKE_WINDOW_MAX_MS = 3 * 60_000
/** A grant waits until no app request started for this long... */
export const APP_IDLE_MS = 1_000
/** ...but never longer than this. */
export const APP_WAIT_MAX_MS = 10_000

/**
 * The order held jobs get their turns in. A dead session's status is what the user reads first,
 * then other machines' data, then tasks that waited for a time. A name not listed goes after these,
 * and TURN_LAST after everything.
 */
export const TURN_ORDER = [
  'health-monitor.check', 'health-monitor.reaps', 'git-tick', 'wait-until',
  'change-watch', 'pr-watch', 'budget-letters', 'history-ready', 'title-reconciler', 'host-learning', 'pin-retirement',
] as const
export const TURN_LAST = ['usage-collect', 'workspace-merge-recheck'] as const

export type ReleaseTurn = () => void

/** The window's timings: the constants above, scaled down only by a test that measures real loop time. */
const DEFAULT_TIMING = {
  quietMs: WAKE_QUIET_MS, gapMs: TURN_GAP_MS, capMs: TURN_CAP_MS, windowMaxMs: WAKE_WINDOW_MAX_MS,
  appIdleMs: APP_IDLE_MS, appWaitMaxMs: APP_WAIT_MAX_MS,
}
let timing = { ...DEFAULT_TIMING }

const noRelease: ReleaseTurn = () => {}

function rankOf(name: string): number {
  const at = (TURN_ORDER as readonly string[]).indexOf(name)
  if (at >= 0) return at
  const last = (TURN_LAST as readonly string[]).indexOf(name)
  return last >= 0 ? TURN_ORDER.length + 1 + last : TURN_ORDER.length
}

interface Waiter { name: string; rank: number; seq: number; askedAt: number; grant: (release: ReleaseTurn) => void }
interface TurnRow { name: string; waitMs: number; runMs: number | null; overran: boolean }
interface Active { row: TurnRow; grantedAt: number; capTimer: ReturnType<typeof setTimeout> }
interface WakeWindow {
  wokeAt: number
  openedAt: number
  waiters: Waiter[]
  active: Active | null
  /** When the last turn ended (or 0 before the first). */
  lastEndAt: number
  /** Since when the next grant waits for the app to go quiet, or null. */
  appWaitFrom: number | null
  pump: ReturnType<typeof setTimeout> | null
  closeTimer: ReturnType<typeof setTimeout>
  rows: TurnRow[]
}

let win: WakeWindow | null = null
/** The last wake a window was opened for: a wake before this process started opens none. */
let handledWake = sleepLedgerNow()
let lastAppRequestAt = -Infinity
let seq = 0
let enabled = false

/** When this process started looking (a wake before it is not one this server lived through). */
let enabledAt = Infinity

/** A server's start (web/server.ts, outside vitest): from now on a wake opens a window. */
export function enableWakeTurns(): void {
  if (!enabled) handledWake = enabledAt = sleepLedgerNow()
  enabled = true
}

/**
 * The last wake this server lived through (wall clock), or undefined: for a job that spreads its own
 * work after one (change-watch's reads, the history-ready pass's start). Undefined where windows are off.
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

function openWindow(wokeAt: number, now: number): void {
  if (win) {
    // Another wake while one is open (a dark wake right after a wake): its quiet and its end count
    // from the new wake; the queue and the rows stay.
    win.wokeAt = wokeAt
    clearTimeout(win.closeTimer)
    win.closeTimer = unref(setTimeout(() => closeWindow('cap'), Math.max(0, wokeAt + timing.windowMaxMs - now)))
    return
  }
  win = {
    wokeAt, openedAt: now, waiters: [], active: null, lastEndAt: 0, appWaitFrom: null, pump: null, rows: [],
    closeTimer: unref(setTimeout(() => closeWindow('cap'), Math.max(0, wokeAt + timing.windowMaxMs - now))),
  }
}

function closeWindow(why: 'turns' | 'cap'): void {
  const w = win
  if (!w) return
  win = null
  clearTimeout(w.closeTimer)
  if (w.pump) clearTimeout(w.pump)
  const now = sleepLedgerNow()
  // Still waiting at the cap: they start now, as they would have without the window.
  for (const waiter of w.waiters.sort((a, b) => a.rank - b.rank || a.seq - b.seq)) {
    w.rows.push({ name: waiter.name, waitMs: now - waiter.askedAt, runMs: null, overran: false })
    waiter.grant(noRelease)
  }
  w.waiters = []
  const fmt = (r: TurnRow) => `${r.name} wait=${Math.round(r.waitMs)}ms run=${r.runMs === null ? '?' : `${Math.round(r.runMs)}ms`}${r.overran ? ' (over the cap)' : ''}`
  log.web.info('after a wake: background jobs took their turns', {
    wokeAt: new Date(w.wokeAt).toISOString(),
    openedAfterMs: Math.round(w.openedAt - w.wokeAt),
    closedAfterMs: Math.round(now - w.wokeAt),
    closedBy: why === 'turns' ? 'every held job had its turn' : 'the window cap',
    turns: w.rows.map(fmt),
  })
}

/** Grant the next turn when the window allows it, or arm a timer for when it will. */
function pump(): void {
  const w = win
  if (!w || w.active || w.pump) return
  const now = sleepLedgerNow()
  if (w.waiters.length === 0) {
    if (now >= w.wokeAt + timing.quietMs) closeWindow('turns')
    return
  }
  let at = Math.max(w.wokeAt + timing.quietMs, w.lastEndAt + timing.gapMs)
  if (now >= at) {
    w.appWaitFrom ??= now
    const appQuietAt = lastAppRequestAt + timing.appIdleMs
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
  const row: TurnRow = { name: waiter.name, waitMs: now - waiter.askedAt, runMs: null, overran: false }
  w.rows.push(row)
  const end = (): void => {
    if (w.active?.row !== row) return
    clearTimeout(w.active.capTimer)
    w.active = null
    w.lastEndAt = sleepLedgerNow()
    pump()
  }
  const capTimer = unref(setTimeout(() => { row.overran = true; end() }, timing.capMs))
  w.active = { row, grantedAt: now, capTimer }
  let released = false
  waiter.grant(() => {
    if (released) return
    released = true
    row.runMs = sleepLedgerNow() - now
    end()
  })
}

/**
 * Ask for a background job's turn. Outside a wake window: a release, synchronously (no delay).
 * In one: a promise of the release, granted by the rules above. Call the release when the job's
 * run ends (a second call does nothing).
 */
export function backgroundTurn(name: string): ReleaseTurn | Promise<ReleaseTurn> {
  if (!enabled) return noRelease
  const now = sleepLedgerNow()
  if (win && now - win.wokeAt >= timing.windowMaxMs) closeWindow('cap')
  const woke = lastWokeAt()
  if (woke !== undefined && woke > handledWake) {
    handledWake = woke
    if (now - woke < timing.windowMaxMs) openWindow(woke, now)
  }
  const w = win
  if (!w) return noRelease
  return new Promise<ReleaseTurn>((grant) => {
    w.waiters.push({ name, rank: rankOf(name), seq: ++seq, askedAt: now, grant })
    pump()
  })
}

/** Run `fn` in a background turn (at once outside a wake window: `fn` starts synchronously). */
export async function withBackgroundTurn<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const turn = backgroundTurn(name)
  const release = typeof turn === 'function' ? turn : await turn
  try {
    return await fn()
  } finally {
    release()
  }
}

/** A request from the app started (request-logger.ts): inside a wake window the next grant waits for the app to go quiet. */
export function noteAppRequest(): void {
  lastAppRequestAt = sleepLedgerNow()
}

/** True while a wake window holds background jobs. */
export function wakeWindowOpen(): boolean {
  return win !== null
}

/** Tests: forget every window and wake (a wake before now opens none) and the app's last request; `on` turns windows on. */
export function __resetBackgroundTurnsForTest(on = false): void {
  if (win) {
    clearTimeout(win.closeTimer)
    if (win.pump) clearTimeout(win.pump)
    if (win.active) clearTimeout(win.active.capTimer)
  }
  win = null
  handledWake = sleepLedgerNow()
  lastAppRequestAt = -Infinity
  seq = 0
  enabled = on
  enabledAt = on ? handledWake : Infinity
  timing = { ...DEFAULT_TIMING }
}

/** Tests that measure real loop time: the same rules on a shorter clock (reset by __resetBackgroundTurnsForTest). */
export function __setWakeTimingForTest(t: Partial<typeof DEFAULT_TIMING>): void {
  timing = { ...timing, ...t }
}
