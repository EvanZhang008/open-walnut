/**
 * Browser console log persistence — backend handler.
 *
 * Receives browser console entries via:
 *   1. WebSocket RPC 'browser:logs' (primary, batched)
 *   2. POST /api/browser-logs (sendBeacon fallback on page unload)
 *
 * Writes each entry to the shared log file via writeLogEntry()
 * with subsystem='browser'. View with: `open-walnut logs -s browser`
 * A body may also carry `budgets`, the page's speed budgets window (writeBudgets).
 *
 * Rate limiting: 500 entries per 10s window per WS client (silent drop).
 */

import { Router } from 'express'
import type { WebSocket } from '#ws'
import { registerMethod } from '../ws/handler.js'
import { log } from '../../logging/index.js'
import { writeLogEntry } from '../../logging/logger.js'
import type { LogLevel } from '../../logging/levels.js'
import { recordPageLine } from '../../core/usage-watch/page-record.js'
import { budgetLogFields, partLogFields, readBudgetReport, scrollLogFields } from '../../core/usage-watch/client-budgets.js'
import { recordClientBudgets } from '../../core/usage-watch/record.js'

// ── Types ──

// Keep in sync with web/src/utils/browser-logger.ts:BrowserLogEntry
interface BrowserLogEntry {
  time: string
  level: 'log' | 'info' | 'warn' | 'error'
  message: string
  args?: string
  url?: string
  count?: number
  /** Who is speaking. Default (and anything unknown) is the browser. */
  subsystem?: string
  /** Which Mac app draws the page (SHELLS); absent in a browser. */
  shell?: string
  /** 'mac-app' when the page runs inside the desktop shell. */
  client?: string
  /** The tab's own id (web/src/utils/browser-logger.ts), kept across its reloads. */
  tab?: string
}

/**
 * The Mac app shell (desktop/WebContentWatchdog.swift) posts its page-process
 * footprint samples and recycle events through the REST path below, tagged
 * `desktop` so `walnut-logs.sh desktop` can pull the curve out of the shared
 * log. An allowlist, not free text: the subsystem is a filter key, and a typo
 * here would hide entries from everyone.
 */
const ENTRY_SUBSYSTEMS = new Set(['browser', 'desktop'])

function entrySubsystem(entry: BrowserLogEntry): string {
  return entry.subsystem && ENTRY_SUBSYSTEMS.has(entry.subsystem) ? entry.subsystem : 'browser'
}

// ── Rate limiting ──

const RATE_WINDOW_MS = 10_000
const RATE_LIMIT = 500

const clientRates = new WeakMap<WebSocket, { count: number; windowStart: number }>()

function checkRate(client: WebSocket, entryCount: number): boolean {
  const now = Date.now()
  let state = clientRates.get(client)
  if (!state || now - state.windowStart > RATE_WINDOW_MS) {
    state = { count: 0, windowStart: now }
    clientRates.set(client, state)
  }
  if (state.count + entryCount > RATE_LIMIT) {
    return false // over limit
  }
  state.count += entryCount
  return true
}

// ── Validation & writing ──

/** Map browser log levels to server LogLevel */
function mapLevel(level: string): LogLevel {
  switch (level) {
    case 'error': return 'error'
    case 'warn': return 'warn'
    case 'info': return 'info'
    case 'log':
    default: return 'info'
  }
}

function isValidEntry(e: unknown): e is BrowserLogEntry {
  if (!e || typeof e !== 'object') return false
  const obj = e as Record<string, unknown>
  return typeof obj.time === 'string' && typeof obj.level === 'string' && typeof obj.message === 'string'
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max)
}

function writeEntries(entries: BrowserLogEntry[]): void {
  for (const entry of entries) {
    if (!isValidEntry(entry)) continue

    const meta: Record<string, unknown> = {}
    if (entry.args) meta.args = truncate(entry.args, 1000)
    if (entry.url) meta.url = entry.url
    if (entry.count && entry.count > 1) meta.count = entry.count
    if (entry.client === 'mac-app') meta.client = entry.client
    if (isShell(entry.shell)) meta.shell = entry.shell
    if (typeof entry.tab === 'string' && /^[a-z0-9]{1,16}$/.test(entry.tab)) meta.tab = entry.tab

    writeLogEntry({
      time: entry.time,
      level: mapLevel(entry.level),
      subsystem: entrySubsystem(entry),
      message: truncate(entry.message, 2000),
      browserLevel: entry.level, // preserve original level (e.g. 'log' vs 'info')
      ...meta,
    })
    // Real use (core/usage-watch): a page's failed request or uncaught error, as its kind only.
    if (entry.level === 'error' && entrySubsystem(entry) === 'browser') recordPageLine(entry.message, entry.args, entry.count, entry.url)
  }
}

/**
 * A page's speed budgets window (web/src/utils/client-budgets.ts, at most one a minute and one at
 * pagehide): one `client budgets` line, and the real-use hours (kind `budget`).
 */
/** A page sends one window a minute and one at pagehide: a few per 10 s from one caller is plenty. */
const BUDGET_RATE_LIMIT = 5
/** Every REST caller shares one limit (a beacon carries no identity to tell pages apart). */
const REST_BUDGETS = {}
const REST_BUDGET_RATE_LIMIT = 20
const budgetRates = new WeakMap<object, { count: number; windowStart: number }>()

function checkBudgetRate(caller: object, limit: number): boolean {
  const now = Date.now()
  let state = budgetRates.get(caller)
  if (!state || now - state.windowStart > RATE_WINDOW_MS) { state = { count: 0, windowStart: now }; budgetRates.set(caller, state) }
  if (state.count >= limit) return false
  state.count++
  return true
}

/** The Mac apps a page may name (macShell in web/src/utils/mac-app.ts); anything else is left out. */
const SHELLS: ReadonlySet<string> = new Set(['swift', 'electron-preview', 'electron'])
const isShell = (v: unknown): v is string => typeof v === 'string' && SHELLS.has(v)

/** The engines a page may name on its budgets line; anything else is left out. */
const ENGINES: ReadonlySet<string> = new Set(['webkit', 'blink', 'gecko'])

function writeBudgets(raw: unknown, caller: object, limit: number): void {
  if (!checkBudgetRate(caller, limit)) return
  const report = readBudgetReport(raw)
  if (!report) return
  const who = raw as Record<string, unknown>
  const clickParts = partLogFields(report)
  const scrollBoxes = scrollLogFields(report)
  log.browser.info('client budgets', {
    ...(who.client === 'mac-app' ? { client: 'mac-app' } : { client: 'browser' }),
    ...(isShell(who.shell) ? { shell: who.shell } : {}),
    // What draws the page (web/src/utils/webkit-engine.ts): the Mac app and Safari are WebKit, Chrome is Blink.
    ...(typeof who.engine === 'string' && ENGINES.has(who.engine) ? { engine: who.engine } : {}),
    ...(typeof who.tab === 'string' && /^[a-z0-9]{1,16}$/.test(who.tab) ? { tab: who.tab } : {}),
    windowSec: Math.round(report.windowMs / 1000),
    ...budgetLogFields(report),
    // Where the clicks' time went (CLICK_PARTS): numbers only.
    ...(clickParts ? { clickParts } : {}),
    // Which boxes were scrolled, and how many of their frames were long (SCROLL_BOXES): fixed names and numbers only.
    ...(scrollBoxes ? { scrollBoxes } : {}),
  })
  recordClientBudgets(report)
}

// ── WebSocket RPC handler ──

export function registerBrowserLogsRpc(): void {
  registerMethod('browser:logs', async (payload: unknown, client: WebSocket) => {
    const data = payload as Record<string, unknown>
    if (!Array.isArray(data?.entries)) {
      throw new Error('browser:logs requires entries (array)')
    }

    const entries = data.entries as BrowserLogEntry[]
    if (data.budgets !== undefined) writeBudgets(data.budgets, client, BUDGET_RATE_LIMIT)
    if (entries.length === 0) return

    // Rate limit per client
    if (!checkRate(client, entries.length)) {
      log.browser.warn('browser log rate limit exceeded, dropping batch', { count: entries.length })
      return // silent drop
    }

    writeEntries(entries)
    // Fire-and-forget — no meaningful return value
  })
}

// ── REST endpoint (sendBeacon fallback) ──

/** Max entries per single REST request (sendBeacon is for page unload — small batches) */
const REST_MAX_ENTRIES = 100

export const browserLogsRouter = Router()

browserLogsRouter.post('/', (req, res) => {
  try {
    const { entries, budgets } = req.body ?? {}
    if (!Array.isArray(entries)) {
      res.status(400).json({ error: 'entries must be an array' })
      return
    }
    if (budgets !== undefined) writeBudgets(budgets, REST_BUDGETS, REST_BUDGET_RATE_LIMIT)

    // Limit entries per request to prevent abuse
    const capped = entries.length > REST_MAX_ENTRIES ? entries.slice(0, REST_MAX_ENTRIES) : entries
    writeEntries(capped)
    res.status(204).end()
  } catch (err) {
    log.browser.error('browser-logs REST error', { error: String(err) })
    res.status(500).end()
  }
})
