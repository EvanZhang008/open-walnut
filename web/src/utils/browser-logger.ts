/**
 * Browser console log persistence — intercepts console.log/info/warn/error,
 * buffers entries in a ring buffer, and sends them to the backend via WebSocket RPC
 * (with sendBeacon fallback on page unload).
 *
 * Logs are persisted to /tmp/open-walnut/open-walnut-YYYY-MM-DD.log with subsystem='browser'.
 * View them with: `open-walnut logs -s browser`
 *
 * Architecture:
 *   console.log() → monkey-patch (preserves DevTools behavior)
 *     → Ring buffer (max 200 entries, dedup consecutive identical messages)
 *     → Flush every 2s or when 50 entries buffered
 *     → WebSocket RPC 'browser:logs' { entries[] }
 *     → On page unload: sendBeacon POST /api/browser-logs (fallback)
 *
 * Safety:
 *   - Does NOT intercept console.debug (invisible to Chrome defaults and this forwarder by design)
 *   - Internal logging uses saved originals, never triggers interception
 *   - All serialization wrapped in try-catch — failures silently skipped
 *   - Ring buffer capped at 200 entries — no unbounded memory growth
 */

import { runBeforeLogBeacon } from './log-beacon-hooks'
import { wsClient } from '../api/ws'
import { getDeviceToken } from '../api/device-token'
import { detectInputClient } from './input-latency-monitor'
import { macShell, type MacShell } from './mac-app'
import { renderingEngine, type RenderingEngine } from './webkit-engine'
import { afterNextFrame, installResizeLoopWitness, resizeLoopWitness } from './resize-loop-witness'

// ── Types ──

interface BrowserLogEntry {
  time: string
  level: 'log' | 'info' | 'warn' | 'error'
  message: string
  args?: string   // remaining args JSON, max 1000 chars
  url?: string    // location.pathname
  count?: number  // dedup count (only present when > 1)
  client?: string // 'mac-app' when the page runs inside the desktop shell (absent in a browser)
  shell?: MacShell // which Mac app draws the page (mac-app.ts); absent in a browser
  tab?: string    // this tab's id, kept across its reloads: tells two windows' lines apart
}

// Decided once: the Mac app's bridges exist from the first script, a browser
// never grows them. Lets `[perf]` lines be split by client in the server log.
const CLIENT_TAG: string | undefined = (() => {
  try { return detectInputClient() === 'mac-app' ? 'mac-app' : undefined } catch { return undefined }
})()

/** Which Mac app, decided once: every line and the budgets name it, so their speeds can be compared. */
const SHELL_TAG: MacShell | undefined = (() => {
  try { return macShell() } catch { return undefined }
})()

/** WebKit, Blink or Gecko, decided once (webkit-engine.ts). */
const ENGINE: RenderingEngine | undefined = (() => {
  try { return renderingEngine() } catch { return undefined }
})()

/** A short id per tab, in sessionStorage so a reload keeps it. Two windows (or
 *  two parallel browser tests) write into one server log; this tells their
 *  lines apart. */
export const LOG_TAB_KEY = 'walnut-log-tab'
const TAB_ID: string | undefined = (() => {
  try {
    let id = sessionStorage.getItem(LOG_TAB_KEY)
    if (!id || !/^[a-z0-9]{1,16}$/.test(id)) {
      id = Math.random().toString(36).slice(2, 10) || 'tab'
      sessionStorage.setItem(LOG_TAB_KEY, id)
    }
    return id
  } catch { return undefined }
})()

// ── Config ──

const MAX_BUFFER = 200
const FLUSH_INTERVAL_MS = 2000
const FLUSH_THRESHOLD = 50
const MAX_MESSAGE_LEN = 2000
/** An entry's data is cut at this many characters (line-fit.ts keeps the budget lines within it). */
export const MAX_ARGS_LEN = 1000
/** log.ts's tag of the budget lines (client-budgets.ts, click-latency.ts): never folded into a count. */
const BUDGET_TAG = '[budget] '

// ── State ──

const buffer: BrowserLogEntry[] = []
// Retained history ring for crash/bug reports. The buffer above is a FLUSH
// queue (drained every 2s) — at crash time it holds ≤2s of logs. This ring
// keeps the last MAX_HISTORY entries regardless of flushes. Entries are the
// SAME objects pushed to the buffer, so dedup count mutations stay visible.
const MAX_HISTORY = 300
const history: BrowserLogEntry[] = []
let flushTimer: ReturnType<typeof setInterval> | null = null
let initialized = false

// Save originals before patching — used internally to avoid recursion
const originals = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
}

// ── Serialization ──

/** Safely convert a single argument to string, handling circular refs, DOM nodes, etc. */
function safeStringify(val: unknown): string {
  if (val === undefined) return 'undefined'
  if (val === null) return 'null'
  if (typeof val === 'string') return val
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  if (typeof val === 'function') return `[Function: ${val.name || 'anonymous'}]`
  if (val instanceof Error) {
    const stack = val.stack?.slice(0, 500) ?? ''
    return stack || `${val.name}: ${val.message}`
  }

  // DOM nodes
  if (typeof Node !== 'undefined' && val instanceof Node) {
    return (val as Element).outerHTML?.slice(0, 200) ?? val.nodeName
  }

  try {
    const seen = new WeakSet()
    return JSON.stringify(val, (_key, v) => {
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[Circular]'
        seen.add(v)
      }
      if (typeof v === 'function') return `[Function: ${v.name || 'anonymous'}]`
      if (typeof v === 'bigint') return `${v}n`
      return v
    })
  } catch {
    return String(val)
  }
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 3) + '...'
}

// ── Buffer management ──

function addEntry(level: BrowserLogEntry['level'], args: unknown[]): void {
  if (args.length === 0) return

  try {
    const message = truncate(safeStringify(args[0]), MAX_MESSAGE_LEN)
    const extraArgs = args.length > 1
      ? truncate(args.slice(1).map(safeStringify).join(', '), MAX_ARGS_LEN)
      : undefined

    // Dedup: if last entry has same level + message, increment count. Never a budget line: each
    // over-budget key or click carries its own causes, and a run of slow keys kept only the first
    // one's (2026-12-22: 225 `key over budget` lines for 655 keys over the budget in a day).
    const last = buffer[buffer.length - 1]
    if (last && last.level === level && last.message === message && !message.startsWith(BUDGET_TAG)) {
      last.count = (last.count ?? 1) + 1
      return
    }

    const entry: BrowserLogEntry = {
      time: new Date().toISOString(),
      level,
      message,
    }
    if (extraArgs) entry.args = extraArgs
    if (CLIENT_TAG) entry.client = CLIENT_TAG
    if (SHELL_TAG) entry.shell = SHELL_TAG
    if (TAB_ID) entry.tab = TAB_ID
    try { entry.url = location.pathname } catch { /* SSR safety */ }

    // Ring buffer: drop oldest when full
    if (buffer.length >= MAX_BUFFER) {
      buffer.shift()
    }
    buffer.push(entry)
    // Same object into the retained history ring (see MAX_HISTORY comment).
    if (history.length >= MAX_HISTORY) history.shift()
    history.push(entry)

    // Auto-flush when threshold reached
    if (buffer.length >= FLUSH_THRESHOLD) {
      flush()
    }
  } catch {
    // Never throw from the logger interceptor
  }
}

// Throttle the REST fallback so a WS-down window doesn't spam the endpoint.
let lastRestFlush = 0
const REST_FLUSH_MIN_INTERVAL_MS = 5000

/** What the page posts to the server's log: console entries, and the speed budgets' window (client-budgets.ts). */
export interface BrowserReport { entries: BrowserLogEntry[]; budgets?: unknown }

/**
 * One report to the server. `live`: over the socket when it is up, else one keepalive POST (with
 * the device token cloud mode needs). `beacon`: the page is going away (pagehide, a deliberate
 * reload), so sendBeacon, which outlives it.
 */
export function sendBrowserReport(report: BrowserReport, how: 'live' | 'beacon'): void {
  try {
    if (how === 'live' && wsClient.state === 'connected') {
      // Fire-and-forget: a lost batch is acceptable for debug logs and one minute of budgets.
      wsClient.sendRpc('browser:logs', report).catch(() => {})
      return
    }
    if (how === 'beacon') {
      navigator.sendBeacon('/api/browser-logs', new Blob([JSON.stringify(report)], { type: 'application/json' }))
      return
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    // Cloud mode requires the device token; on a trusted LAN none is stored.
    const token = getDeviceToken()
    if (token) headers['Authorization'] = `Bearer ${token}`
    void fetch('/api/browser-logs', { method: 'POST', headers, body: JSON.stringify(report), keepalive: true })
      .catch(() => { /* server down: lost, nothing else to try */ })
  } catch { /* best effort: the page may be unloading */ }
}

/** This page's identity on its budgets line: the client (the Mac app or a browser), which Mac app, the engine that draws it, and the tab. */
export function browserLogIdentity(): { client?: string; shell?: MacShell; engine?: RenderingEngine; tab?: string } {
  const engine = ENGINE
  return { ...(CLIENT_TAG ? { client: CLIENT_TAG } : {}), ...(SHELL_TAG ? { shell: SHELL_TAG } : {}), ...(engine ? { engine } : {}), ...(TAB_ID ? { tab: TAB_ID } : {}) }
}

function flush(): void {
  if (buffer.length === 0) return

  // Check WS BEFORE draining — keep entries in buffer if not connected
  // so they survive until next flush when WS may be available.
  if (wsClient.state !== 'connected') {
    // WS never connects when React crashes before mount (the WS client is
    // started from a hook) — exactly when we most need the logs server-side.
    // Fall back to REST for buffers that contain an error, throttled.
    const hasError = buffer.some((e) => e.level === 'error')
    const now = Date.now()
    if (hasError && now - lastRestFlush >= REST_FLUSH_MIN_INTERVAL_MS) {
      lastRestFlush = now
      sendBrowserReport({ entries: buffer.splice(0, buffer.length) }, 'live')
    }
    return
  }

  sendBrowserReport({ entries: buffer.splice(0, buffer.length) }, 'live')
}

/**
 * sendBeacon fallback for page unload — best-effort, no response expected.
 * Also the right call immediately BEFORE a deliberate `location.reload()`: the
 * WS batch would never get its 2s tick, and WKWebView (the Mac app) does not
 * fire `beforeunload` at all — a self-inflicted reload left zero trace in the
 * log until the stale-build reload was found from the server side alone.
 */
export function beaconFlush(): void {
  // Lines that must be in this beacon (log-beacon-hooks.ts) are written first.
  runBeforeLogBeacon()
  if (buffer.length === 0) return
  sendBrowserReport({ entries: buffer.splice(0, buffer.length) }, 'beacon')
}

// ── Monkey-patching ──

function patchConsole(): void {
  const levels: BrowserLogEntry['level'][] = ['log', 'info', 'warn', 'error']

  for (const level of levels) {
    const original = originals[level]
    console[level] = (...args: unknown[]) => {
      // Always call the original so DevTools still works
      original.apply(console, args)
      // Buffer the entry for persistence
      addEntry(level, args)
    }
  }
}

// ── Public API ──

/**
 * Initialize browser console log persistence.
 * Call once before React mount (in main.tsx).
 * Safe to call multiple times — only runs once.
 */
export function initBrowserLogger(): void {
  if (initialized) return
  initialized = true

  patchConsole()

  // Uncaught exceptions + promise rejections. These NEVER go through console.*
  // (the browser prints them natively), so without these hooks a crash — e.g. a
  // throw inside a drag event handler or a render error that blanks the page —
  // leaves zero trace in the server log.
  installResizeLoopWitness()
  window.addEventListener('error', (e) => {
    // A ResizeObserver loop has no file or stack: its line names the observers of that frame, and
    // the boxes the next frame delivers (the ones left undelivered: what a callback resized).
    if (/^ResizeObserver loop/.test(e.message ?? '')) {
      const ran = resizeLoopWitness() || 'none noted'
      afterNextFrame((next) => addEntry('error', [`[uncaught] ${e.message}`, `observers: ${ran}; next frame: ${next || 'none noted'}`]))
      return
    }
    addEntry('error', [`[uncaught] ${e.message}`, `${e.filename ?? ''}:${e.lineno ?? 0}:${e.colno ?? 0}`, e.error instanceof Error ? e.error : undefined])
  })
  window.addEventListener('unhandledrejection', (e) => {
    addEntry('error', ['[unhandledrejection]', e.reason instanceof Error ? e.reason : safeStringify(e.reason)])
  })

  // Periodic flush
  flushTimer = setInterval(flush, FLUSH_INTERVAL_MS)

  // Flush on page unload via sendBeacon. Both events: WKWebView never fires
  // beforeunload, and pagehide is the one WebKit recommends anyway.
  window.addEventListener('beforeunload', beaconFlush)
  window.addEventListener('pagehide', beaconFlush)

  // Don't log from here — would trigger our own interceptor and buffer a meta-log.
  // DevTools will show the patched console is active via the normal log output.
}

/**
 * Recent console entries (retained across flushes) for crash/bug reports.
 * Returns shallow clones so consumers can't mutate the live ring.
 */
export function getRecentEntries(): BrowserLogEntry[] {
  return history.map((e) => ({ ...e }))
}

export type { BrowserLogEntry }
export { safeStringify }

/**
 * Tear down — restore original console methods (useful for tests).
 */
export function destroyBrowserLogger(): void {
  if (!initialized) return
  initialized = false

  console.log = originals.log
  console.info = originals.info
  console.warn = originals.warn
  console.error = originals.error

  if (flushTimer) {
    clearInterval(flushTimer)
    flushTimer = null
  }

  window.removeEventListener('beforeunload', beaconFlush)
  window.removeEventListener('pagehide', beaconFlush)
  buffer.length = 0
  history.length = 0
}
