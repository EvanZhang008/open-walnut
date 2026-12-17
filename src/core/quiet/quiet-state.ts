/**
 * Quiet mode: Walnut-level do not disturb.
 *
 * A focus timer (a plugin), the human's own toggle, or anything else can HOLD
 * quiet. Several holds may coexist, keyed by `source` (`user`, `plugin:<id>`), and
 * Walnut is quiet while any of them is live. The web stops toasting, chiming and
 * raising browser notifications, and push stops, but the feed keeps collecting
 * and the badge keeps counting. Quiet silences interruptions; it never loses them.
 *
 * `allowPermissions` defaults to TRUE on every hold, and the computed flag is the
 * AND of the live holds. A permission prompt is not an interruption like the
 * others: an agent is BLOCKED on it, so silencing it stalls work for the length
 * of the focus block without anyone noticing. A hold that really means "nothing
 * at all" says so explicitly.
 *
 * Expiry is lazy on every read plus ONE timer armed for the earliest `until`, so
 * `quiet:changed` fires at the moment a hold ends without anything polling. The
 * state persists to <WALNUT_HOME>/quiet.json so a restart in the middle of a focus
 * block stays quiet until its `until`. The file is machine-local (git-sync ignores
 * it): an echo of another box's older holds would re-arm quiet here.
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { bus, EventNames } from '../event-bus.js'
import { log } from '../../logging/index.js'
import type { QuietHold, QuietState } from '../event-types.js'
import { holdLetsTaskThrough, normalizeScope, scopeIsEmpty, type FocusScope, type ScopeTaskLookup } from '../focus-spaces/scope.js'

export type { QuietHold, QuietState }

export interface SetQuietInput {
  source: string
  /** Epoch ms. Absent = until cleared. A time already past clears the hold. */
  until?: number
  reason?: string
  /** When the outside state this hold follows began (QuietHold.outsideSince). */
  outsideSince?: number
  /** Default true (see the module comment for why). */
  allowPermissions?: boolean
  /**
   * Tasks this hold lets through (see QuietHold.scope). Absent or empty: it silences every
   * task, as before.
   */
  scope?: FocusScope
  /**
   * Which generation of the source set this hold (a plugin's api instance). Only
   * gates `clearQuiet(source, { owner })`: a replaced plugin generation disposing
   * late must not clear the hold its successor just set. Never persisted.
   */
  owner?: string
}

interface StoredHold extends Omit<QuietHold, 'allowPermissions' | 'scope'> {
  allowPermissions: boolean
  scope?: FocusScope
  owner?: string
}

function scopeOf(raw: unknown): FocusScope | undefined {
  const scope = normalizeScope(raw)
  return scopeIsEmpty(scope) ? undefined : scope
}

const MAX_SOURCE_CHARS = 128
const MAX_REASON_CHARS = 200
/** Below this an `until` is seconds, not milliseconds: refuse instead of expiring it at once. */
const MIN_EPOCH_MS = 1e11
/** setTimeout overflows past 2^31-1 ms; a longer hold re-arms at most daily. */
const MAX_TIMER_MS = 24 * 60 * 60 * 1000

const INACTIVE: QuietState = { active: false, allowPermissions: true, holds: [] }

const holds = new Map<string, StoredHold>()
let loadPromise: Promise<void> | null = null
let expiryTimer: ReturnType<typeof setTimeout> | null = null
let lastPublishedKey = JSON.stringify(INACTIVE)
let writeChain: Promise<void> = Promise.resolve()

function quietFile(): string {
  return path.join(WALNUT_HOME, 'quiet.json')
}

function normalizeHold(raw: unknown): StoredHold | null {
  if (!raw || typeof raw !== 'object') return null
  const h = raw as Record<string, unknown>
  if (typeof h.source !== 'string' || !h.source) return null
  if (typeof h.since !== 'number' || !Number.isFinite(h.since)) return null
  const until = typeof h.until === 'number' && Number.isFinite(h.until) ? h.until : undefined
  const reason = typeof h.reason === 'string' && h.reason ? h.reason.slice(0, MAX_REASON_CHARS) : undefined
  const outsideSince = typeof h.outsideSince === 'number' && Number.isFinite(h.outsideSince) ? h.outsideSince : undefined
  return {
    source: h.source.slice(0, MAX_SOURCE_CHARS),
    since: h.since,
    allowPermissions: h.allowPermissions !== false,
    ...(until !== undefined ? { until } : {}),
    ...(outsideSince !== undefined ? { outsideSince } : {}),
    ...(reason ? { reason } : {}),
    ...(scopeOf(h.scope) ? { scope: scopeOf(h.scope) } : {}),
  }
}

function isLive(h: StoredHold, now: number): boolean {
  return h.until === undefined || h.until > now
}

function snapshot(now = Date.now(), from: Iterable<StoredHold> = holds.values()): QuietState {
  const live = [...from].filter(h => isLive(h, now)).sort((a, b) => a.since - b.since)
  if (live.length === 0) return { ...INACTIVE, holds: [] }
  return {
    active: true,
    allowPermissions: live.every(h => h.allowPermissions),
    holds: live.map(h => ({
      source: h.source,
      since: h.since,
      ...(h.until !== undefined ? { until: h.until } : {}),
      ...(h.outsideSince !== undefined ? { outsideSince: h.outsideSince } : {}),
      ...(h.reason ? { reason: h.reason } : {}),
      ...(h.allowPermissions ? {} : { allowPermissions: false }),
      ...(h.scope ? { scope: { ...(h.scope.projects ? { projects: [...h.scope.projects] } : {}), ...(h.scope.tasks ? { tasks: [...h.scope.tasks] } : {}) } } : {}),
    })),
  }
}

/**
 * The state another box's holds make here at `now` (the cloud companion's copy of the Mac's,
 * replication/kinds/push-targets.ts macQuietHere): each read as this file reads its own, an `until`
 * on this box's clock. Nothing is stored or published.
 */
export function quietStateOf(raw: readonly unknown[], now = Date.now()): QuietState {
  return snapshot(now, raw.map(normalizeHold).filter((h): h is StoredHold => h !== null))
}

/** Drop holds whose `until` passed. True when anything was removed. */
function pruneExpired(now: number): boolean {
  let removed = false
  for (const [source, h] of holds) {
    if (!isLive(h, now)) { holds.delete(source); removed = true }
  }
  return removed
}

function persist(): Promise<void> {
  const body = {
    version: 1,
    // `owner` is a process-lifetime token, meaningless after a restart.
    holds: [...holds.values()].map(({ owner: _owner, ...rest }) => rest),
  }
  writeChain = writeChain
    .then(() => writeJsonFile(quietFile(), body))
    .catch((err) => {
      log.notif.warn('quiet: failed to persist state', { error: err instanceof Error ? err.message : String(err) })
    })
  return writeChain
}

function publishIfChanged(): void {
  const state = snapshot()
  const key = JSON.stringify(state)
  if (key === lastPublishedKey) return
  lastPublishedKey = key
  bus.emit(EventNames.QUIET_CHANGED, state, ['web-ui'], { source: 'quiet' })
}

function armTimer(): void {
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null }
  let next = Infinity
  for (const h of holds.values()) if (h.until !== undefined && h.until < next) next = h.until
  if (next === Infinity) return
  const delay = Math.min(Math.max(0, next - Date.now()) + 25, MAX_TIMER_MS)
  expiryTimer = setTimeout(() => {
    expiryTimer = null
    if (pruneExpired(Date.now())) void persist()
    publishIfChanged()
    armTimer()
  }, delay)
  expiryTimer.unref?.()
}

function ensureLoaded(): Promise<void> {
  loadPromise ??= (async () => {
    try {
      const raw = await readJsonFile<{ holds?: unknown } | null>(quietFile(), null)
      for (const one of Array.isArray(raw?.holds) ? raw.holds : []) {
        const h = normalizeHold(one)
        if (h && !holds.has(h.source)) holds.set(h.source, h)
      }
    } catch (err) {
      log.notif.warn('quiet: unreadable state file, starting loud', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
    if (pruneExpired(Date.now())) void persist()
    armTimer()
    publishIfChanged()
  })()
  return loadPromise
}

/** Load the persisted state and arm the expiry timer. Idempotent (server boot). */
export async function initQuiet(): Promise<void> {
  await ensureLoaded()
}

/** The current quiet state, expired holds dropped. */
export async function getQuiet(): Promise<QuietState> {
  await ensureLoaded()
  if (pruneExpired(Date.now())) {
    void persist()
    publishIfChanged()
    armTimer()
  }
  return snapshot()
}

/**
 * Synchronous read for hot paths. Correct once loaded (server boot loads it);
 * before that it answers "not quiet" and starts the load.
 */
export function peekQuiet(): QuietState {
  if (!loadPromise) void ensureLoaded()
  return snapshot()
}

/** Set (or replace) `source`'s hold. Returns the resulting state. */
export async function setQuiet(input: SetQuietInput): Promise<QuietState> {
  const source = typeof input.source === 'string' ? input.source.trim() : ''
  if (!source || source.length > MAX_SOURCE_CHARS) {
    throw new Error(`quiet source must be 1-${MAX_SOURCE_CHARS} characters`)
  }
  if (input.until !== undefined && (!Number.isFinite(input.until) || input.until < MIN_EPOCH_MS)) {
    throw new Error('quiet `until` must be an epoch time in milliseconds')
  }
  await ensureLoaded()
  const now = Date.now()
  if (input.until !== undefined && input.until <= now) return clearQuiet(source)
  const existing = holds.get(source)
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, MAX_REASON_CHARS) : ''
  const scope = scopeOf(input.scope)
  holds.set(source, {
    source,
    // Replacing a live hold keeps when quiet began; a lapsed one starts over.
    since: existing && isLive(existing, now) ? existing.since : now,
    allowPermissions: input.allowPermissions !== false,
    ...(input.until !== undefined ? { until: input.until } : {}),
    ...(typeof input.outsideSince === 'number' && Number.isFinite(input.outsideSince) ? { outsideSince: input.outsideSince } : {}),
    ...(reason ? { reason } : {}),
    ...(scope ? { scope } : {}),
    ...(input.owner ? { owner: input.owner } : {}),
  })
  await persist()
  armTimer()
  publishIfChanged()
  return snapshot()
}

/** A hold as a test run keeps it in its own copy (routes/quiet.ts): never stored or published. */
export interface PreviewHold { since: number; until?: number; allowPermissions: boolean }

/**
 * The state as it reads with `source`'s hold replaced by `hold` (null: without it), changing
 * nothing: what a test run reads after its own toggle, laid over the user's live holds.
 */
export async function previewQuiet(source: string, hold: PreviewHold | null): Promise<QuietState> {
  await ensureLoaded()
  const others = [...holds.values()].filter(h => h.source !== source)
  return snapshot(Date.now(), hold ? [...others, { source, ...hold }] : others)
}

let stopping = false
/**
 * The server is stopping (a deploy, an update): a plugin's hold outlives it, so the next
 * server starts quiet and a focus block stays quiet through the restart. Without this the
 * plugin's disposal cleared the hold on the way down, and the new server was loud for the
 * seconds until the plugin set it again (2026-11-17: a host toast reached the user right after
 * a deploy, in the middle of a focus block). The plugin reads its kept hold when it starts and
 * keeps or clears it itself; a hold whose plugin did not load lets go
 * (`releaseUnclaimedPluginHolds`).
 */
export function keepQuietThroughShutdown(): void {
  stopping = true
}

/**
 * After the plugins loaded (or did not): drop each plugin hold kept from before the restart
 * whose plugin is not among `loadedPluginIds` (removed, turned off, or failed to load), so
 * nothing keeps Walnut quiet for good. A loaded plugin owns its hold: it reads it on start and
 * keeps or clears it.
 */
export async function releaseUnclaimedPluginHolds(loadedPluginIds: readonly string[]): Promise<string[]> {
  await ensureLoaded()
  const loadedSources = new Set(loadedPluginIds.map((id) => `plugin:${id}`))
  const dropped: string[] = []
  for (const source of [...holds.keys()]) {
    if (source.startsWith('plugin:') && !loadedSources.has(source)) { holds.delete(source); dropped.push(source) }
  }
  if (dropped.length) {
    log.notif.info('quiet: released holds of plugins that did not load after the restart', { sources: dropped })
    await persist()
    armTimer()
    publishIfChanged()
  }
  return dropped
}

/**
 * Remove `source`'s hold. With `owner`, only a hold that generation set (or one
 * loaded from disk, which no live generation owns) is removed.
 */
export async function clearQuiet(source: string, opts: { owner?: string } = {}): Promise<QuietState> {
  await ensureLoaded()
  const existing = holds.get(source)
  if (!existing) return snapshot()
  if (opts.owner && existing.owner && existing.owner !== opts.owner) return snapshot()
  // A generation's disposal while the server stops: the hold stays (above).
  if (opts.owner && stopping) return snapshot()
  holds.delete(source)
  await persist()
  armTimer()
  publishIfChanged()
  return snapshot()
}

/**
 * Every hold lets nothing through again (focus spaces turned off, focus-spaces/lifecycle.ts): a
 * scope a plugin's hold carried goes, the hold itself stays.
 */
export async function dropQuietScopes(): Promise<void> {
  await ensureLoaded()
  let changed = false
  for (const [source, hold] of holds) {
    if (!hold.scope) continue
    const { scope: _scope, ...rest } = hold
    holds.set(source, rest)
    changed = true
  }
  if (!changed) return
  await persist()
  publishIfChanged()
}

export interface QuietSuppressOptions {
  permission?: boolean
  /** The task the interruption is about: a hold whose scope holds it lets it through. */
  taskId?: string | null
  /** How to read a task's project and parent (needed for a scope's subtasks and projects). */
  lookup?: ScopeTaskLookup
}

/**
 * Would quiet silence this interruption? Every live hold must let it through: a permission
 * ask passes a hold that allows permissions, and an interruption about a task passes a hold
 * whose scope holds that task.
 */
export function quietSuppresses(state: QuietState, opts: QuietSuppressOptions = {}): boolean {
  if (!state.active) return false
  if (state.holds.length === 0) return !(opts.permission && state.allowPermissions)
  return state.holds.some((h) => {
    if (opts.permission && h.allowPermissions !== false && state.allowPermissions) return false
    if (holdLetsTaskThrough(h, opts.taskId, opts.lookup)) return false
    return true
  })
}

/** Subscribe to state changes in-process. Returns an unsubscribe. */
export function onQuietChanged(name: string, handler: (state: QuietState) => void | Promise<void>): () => void {
  bus.subscribe(name, (event) => handler(event.data as QuietState), {
    global: true,
    interest: [EventNames.QUIET_CHANGED],
  })
  return () => bus.unsubscribe(name)
}

const skipLogged = new Set<string>()

/**
 * Log that `channel` skipped work because of quiet, ONCE per set of holds rather
 * than once per event: a focus block can swallow dozens of pushes, and the line
 * that matters is "push is off because of these holds".
 */
export function logQuietSkipOnce(channel: string, state: QuietState): void {
  const key = `${channel}|${state.holds.map(h => `${h.source}@${h.since}`).join(',')}`
  if (skipLogged.has(key)) return
  if (skipLogged.size > 200) skipLogged.clear()
  skipLogged.add(key)
  log.notif.info('quiet: suppressing', {
    channel,
    holds: state.holds.map(h => ({ source: h.source, until: h.until, reason: h.reason })),
    allowPermissions: state.allowPermissions,
  })
}

/** Server teardown + tests: forget the in-memory state and stop the timer. */
export function stopQuiet(): void {
  stopping = false
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null }
  holds.clear()
  loadPromise = null
  lastPublishedKey = JSON.stringify(INACTIVE)
  skipLogged.clear()
}
