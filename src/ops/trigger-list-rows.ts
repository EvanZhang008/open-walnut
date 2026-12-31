/**
 * trigger_list's rows, filters and limit (src/ops/triggers.ts).
 *
 * 2026-11-06, Main's daily reflection: an unfiltered trigger_list answered about
 * 268,000 characters (every trigger's script, its last check object and six
 * recent checks), more than a tool answer can be read in, so an agent could not
 * tell whether one VP's reflection trigger had fired. The default row is now one
 * compact line of facts per trigger, with the last check and the last fire as one
 * line each; `full` is that same row with the script, the prompt and the recent
 * checks and fires added, so it never says less than the short one.
 */

import { triggerRunState, type TriggerRunState } from '../core/cron/trigger-run-state.js'
import {
  checkErrorText, isTimeLimitError, limitUse, limitUseLine, limitWarning, runLimitSeconds, timeLimitSeconds,
} from '../core/cron/trigger-time-limit.js'
import { ACK_STREAK_LINE, ackStreak } from '../core/routines/trigger-ack-streak.js'
import { aheadOfNow } from '../core/cron/future-marks.js'

export const DEFAULT_LIMIT = 25
/** A full row is about 100 times a compact one, so its page is shorter. */
export const DEFAULT_FULL_LIMIT = 5
export const MAX_LIMIT = 500
const DESCRIPTION_MAX = 160
const ERROR_MAX = 160
/** How many of its newest checks, and of its newest fires, a whole row lists. */
const RECENT_CHECKS = 6
const RECENT_FIRES = 5

/** What a short row reads of a fire's delivery: every field here is one leanEntry keeps (its type says so). */
type Delivery = { status?: string; sessionId?: string; heldMessageId?: string }

type AuditEntry = Record<string, unknown> & {
  atMs?: number; outcome?: string; reason?: string; items?: number; error?: string
  retryPending?: boolean; coalesced?: number; delivery?: Delivery; durationMs?: number; killedAtLimit?: boolean
  limitSeconds?: number; answer?: string; fault?: string; unreadable?: true; reportedLate?: true
}

export type ListedJob = {
  id?: string; updatedAtMs?: number; name?: string; description?: string; enabled?: boolean; ownWork?: boolean
  schedule?: { everyMs?: number; kind?: string; expr?: string; tz?: string }
  check?: { run?: string; host?: string; cwd?: string; timeoutSeconds?: number }
  executor?: { type?: string; config?: { target?: unknown; prompt?: unknown } }
  /** Nobody hears from its host now (core/routines/host-away.ts withHostAway). */
  away?: { sinceMs?: number; asleep?: boolean }
  state?: {
    lastCheck?: AuditEntry; nextRunAtMs?: number; lastRunAtMs?: number; fireCount?: number; pausedAtMs?: number
    consecutiveErrors?: number; checkLog?: AuditEntry[]; fireLog?: AuditEntry[]
  }
}

export type ListFilter = { name?: string; state?: TriggerRunState }

/** Human interval out of a stored `every` schedule. */
export function everyLabel(everyMs: unknown): string {
  const ms = typeof everyMs === 'number' && Number.isFinite(everyMs) ? everyMs : 0
  if (ms <= 0) return 'unknown'
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`
  if (ms % 60_000 === 0) return `${ms / 60_000}m`
  return `${Math.round(ms / 1000)}s`
}

function iso(ms: unknown): string | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function itemsWord(n: unknown): string {
  return typeof n === 'number' ? `${n} item${n === 1 ? '' : 's'}` : ''
}

/**
 * The time limit beside the last check's run time: `lastRun` "ran 34 s of its 120 s limit" (or
 * "was killed at its 120 s limit"), and `limitWarning` when it ran over half of it. A check that was
 * killed before this was recorded reads from its error's words (trigger-time-limit.ts).
 */
function timeFields(job: ListedJob): Record<string, unknown> {
  if (!job.check) return {}
  const limitS = timeLimitSeconds(job.check)
  const last = job.state?.lastCheck
  const killed = last?.outcome === 'error' && (last.killedAtLimit === true || isTimeLimitError(last.error))
  // The last run against the limit it ran under, which may not be today's.
  const use = last ? limitUse(last.durationMs, runLimitSeconds(last, job.check), killed) : null
  const warning = limitWarning(use, 'The last check')
  return {
    timeLimit: `${limitS}s`,
    ...(use ? { lastRun: limitUseLine(use) } : {}),
    ...(warning ? { limitWarning: warning } : {}),
  }
}

/** The last check as one line: "fired 2 items at <iso>", "quiet (all-seen) at <iso>", "error at <iso>: <text>". */
export function checkLine(check: AuditEntry | undefined, limitS?: number): string | undefined {
  if (!check || typeof check.outcome !== 'string') return undefined
  const at = iso(check.atMs)
  const when = at ? ` at ${at}` : ''
  if (check.outcome === 'fired') {
    const items = itemsWord(check.items)
    return `fired${items ? ` ${items}` : ''}${when}${check.retryPending ? ', delivery retrying' : ''}`
  }
  if (check.outcome === 'error') {
    const error = typeof check.error === 'string' && limitS ? checkErrorText(check.error, limitS) : check.error
    // An error that is no strike says why, or a run of them beside a trigger that never stops reads as a broken count.
    const why = check.fault ?? (check.reportedLate ? 'it ran while Walnut was away' : check.unreadable ? 'could not read' : '')
    return `error${why ? ` (not counted: ${why})` : ''}${when}${error ? `: ${clip(String(error), ERROR_MAX)}` : ''}`
  }
  return `${check.outcome}${check.reason ? ` (${check.reason})` : ''}${when}`
}

function atOf(entry: AuditEntry | undefined): number {
  return typeof entry?.atMs === 'number' && Number.isFinite(entry.atMs) ? entry.atMs : -Infinity
}

/**
 * Its fires, newest first by their own time. The fire log is in arrival order, and a late
 * fire (a backlog, a retry after a reconnect) is recorded at its head with an
 * older time (trigger-apply.ts mergeFireAttempt), so its head is not the newest. The checks
 * list holds a fire only until quiet checks push it out, so it stands in for a job with no fire log.
 * A row a fast clock stamped later than now goes last: kept first, it would hide every fire until that time comes.
 */
function firesOf(job: ListedJob): AuditEntry[] {
  const st = job.state
  const rows = st?.fireLog?.length ? st.fireLog : (st?.checkLog ?? []).filter((e) => e.outcome === 'fired')
  const now = Date.now()
  const when = (e: AuditEntry) => (aheadOfNow(e.atMs, now) ? -Infinity : atOf(e))
  // Two of them compare equal (never NaN), so they keep the order they came in.
  return [...rows].sort((a, b) => (when(a) === when(b) ? 0 : when(b) - when(a)))
}

/** Where a fire went, in a few words: "delivery ok, session <id>". */
function deliveryWords(delivery: AuditEntry['delivery']): string[] {
  if (!delivery?.status) return []
  // Its message was held for its task's next session (a move, or a new start on the same host): the session on the record is the one being left.
  if (delivery.heldMessageId) return ["delivery held for its task's new session"]
  return [`delivery ${delivery.status}`, ...(delivery.sessionId ? [`session ${delivery.sessionId}`] : [])]
}

/** The newest fire as one line: "<iso>, 2 items, delivery ok, session <id>". */
export function fireLine(job: ListedJob): string | undefined {
  const fire = firesOf(job)[0]
  const at = iso(fire?.atMs)
  if (!fire || !at) return undefined
  // Only when every fire on record is one of those: that it fired is true, the time is not.
  const parts = [aheadOfNow(fire.atMs, Date.now()) ? 'time unknown (a clock ran ahead)' : at]
  const items = itemsWord(fire.items)
  if (items) parts.push(items)
  if (typeof fire.coalesced === 'number' && fire.coalesced > 1) parts.push(`${fire.coalesced} fires merged`)
  return [...parts, ...deliveryWords(fire.delivery)].join(', ')
}

export function targetOf(job: ListedJob): string | undefined {
  const t = job.executor?.type === 'session' ? job.executor.config?.target : undefined
  return typeof t === 'string' && t.trim() ? t.trim() : undefined
}

export function matchesFilter(job: ListedJob, filter: ListFilter): boolean {
  if (filter.state && triggerRunState(job) !== filter.state) return false
  const needle = filter.name?.trim().toLowerCase()
  if (needle) {
    const hay = [job.name, job.id, job.description].map((s) => (typeof s === 'string' ? s.toLowerCase() : ''))
    if (!hay.some((s) => s.includes(needle))) return false
  }
  return true
}

/**
 * When it last did anything: a trigger's newest check or fire, a plain timed
 * routine's last run (state.lastRunAtMs, the task view lists those too).
 */
function activityMs(job: ListedJob): number {
  const st = job.state
  return Math.max(
    atOf(st?.lastCheck), atOf(st?.checkLog?.[0]), atOf(firesOf(job)[0]),
    typeof st?.lastRunAtMs === 'number' && Number.isFinite(st.lastRunAtMs) ? st.lastRunAtMs : -Infinity,
  )
}

/** Newest activity first; a stable sort keeps the stored order among equals. */
export function byActivity(jobs: ListedJob[]): ListedJob[] {
  return [...jobs].sort((a, b) => activityMs(b) - activityMs(a))
}

/** The fields every row carries, compact or full. */
/** A scheduled routine that starts a session turn (no check script): trigger_list finds it by name, trigger_update changes its words. */
export function isSessionRoutine(job: ListedJob): boolean {
  return !job.check && job.executor?.type === 'session'
}

function headOf(job: ListedJob, extra: Record<string, unknown>, description: string | undefined) {
  const cron = job.schedule?.kind === 'cron' && job.schedule.expr
  return {
    id: job.id,
    name: job.name,
    ...(isSessionRoutine(job) && !('kind' in extra) ? { kind: 'routine' } : {}),
    ...extra,
    ...(description ? { description } : {}),
    ...(cron ? { at: `${job.schedule!.expr}${job.schedule!.tz ? ` (${job.schedule!.tz})` : ''}` } : { every: everyLabel(job.schedule?.everyMs) }),
    host: job.check?.host ?? '__local__',
    enabled: job.enabled === true,
    state: triggerRunState(job),
    // It watches the task's own work (watches:"own"): it never parks the task.
    ...(job.ownWork ? { watches: 'own' } : {}),
    ...(!job.enabled && typeof job.state?.pausedAtMs === 'number'
      ? { pausedAt: new Date(job.state.pausedAtMs).toISOString() } : {}),
  }
}

/**
 * `ackStreak`: how many of its newest fires since its check last changed each ended on the agent-ack
 * line alone with nothing changed (trigger-answers.ts), once it reaches the line its next fire would
 * say so at: a fact, like `fires`, that a lead reads a noisy trigger by.
 */
function ackFields(job: ListedJob): Record<string, unknown> {
  const n = ackStreak(job.state?.fireLog, job.updatedAtMs)
  return n >= ACK_STREAK_LINE ? { ackStreak: n } : {}
}

/**
 * A routine without the text no short row shows: its prompts, what each fire said, its run log.
 * `GET /routines?view=row` answers these: 368 routines were 4.0 MB whole and are about 1 MB so
 * (2026-12-30), read about 40 times an hour to show 25 short rows. A field compactRow comes to read
 * must stay in here: tests/unit/ops/trigger-list-view-row.test.ts compares the two rows.
 */
export function leanForRow<T extends object>(routine: T): T {
  const { payload: _payload, ...job } = routine as T & ListedJob & { payload?: unknown }
  const config = job.executor?.config
  const { dueFired: _due, runLog: _runs, ...state } = (job.state ?? {}) as NonNullable<ListedJob['state']> & { dueFired?: unknown; runLog?: unknown }
  return {
    ...job,
    ...(config ? { executor: { ...job.executor, config: { target: config.target } } } : {}),
    ...(job.state ? {
      state: {
        ...state,
        ...(Array.isArray(state.fireLog) ? { fireLog: leanRows(state.fireLog) } : {}),
        ...(Array.isArray(state.checkLog) ? { checkLog: leanRows(state.checkLog) } : {}),
      },
    } : {}),
  } as unknown as T
}

/** The same rows in the same order, each without its long text: a copy to show, never stored. */
const leanRows = (rows: readonly AuditEntry[]): AuditEntry[] => rows.map(leanEntry)

function leanEntry(entry: AuditEntry): AuditEntry {
  const { injected: _injected, delivery, ...rest } = entry
  if (!delivery) return rest
  const kept: { [K in keyof Required<Delivery>]: Delivery[K] } = {
    status: delivery.status, sessionId: delivery.sessionId, heldMessageId: delivery.heldMessageId,
  }
  return { ...rest, delivery: kept }
}

/** In place of a next check that will not come: its pod sleeps, or its host is out of reach. */
function notChecking(job: ListedJob): Record<string, unknown> | undefined {
  if (!job.away) return undefined
  const since = iso(job.away.sinceMs)
  const what = job.check ? 'check' : 'run'
  return { notChecking: job.away.asleep
    ? `its pod sleeps${since ? ` since ${since}` : ''}: no ${what} until a message to its task wakes it`
    : `its host is out of reach${since ? ` since ${since}` : ''}: no ${what} is reported until it is back` }
}

/** One short row: facts only, the last check and the last fire as one line each. */
export function compactRow(job: ListedJob, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const target = targetOf(job)
  const last = checkLine(job.state?.lastCheck, job.check ? runLimitSeconds(job.state?.lastCheck, job.check) : undefined)
  const lastFire = fireLine(job)
  const next = iso(job.state?.nextRunAtMs)
  return {
    ...headOf(job, extra, job.description ? clip(job.description, DESCRIPTION_MAX) : undefined),
    ...(target && !('target' in extra) ? { task: target } : {}),
    fires: job.state?.fireCount ?? 0,
    ...(last ? { last } : {}),
    ...(lastFire ? { lastFire } : {}),
    // A plain timed routine (the task view lists those too) has runs, not checks.
    ...(!job.check && iso(job.state?.lastRunAtMs) ? { lastRunAt: iso(job.state?.lastRunAtMs) } : {}),
    ...(notChecking(job) ?? (next ? { nextCheckAt: next } : {})),
    ...timeFields(job),
    ...ackFields(job),
  }
}

/**
 * An audit row for a tool answer: the verdict and where a fire went, without the injected-text
 * preview (that is for the UI: a caller that wants the message reads the session).
 */
function auditRow(entry: AuditEntry): Record<string, unknown> {
  const { injected: _injected, epoch: _epoch, atMs, ...rest } = entry
  const at = iso(atMs)
  return { ...rest, ...(at ? { at } : {}) }
}

/**
 * The whole row: the short row, then what it leaves out (the script, the prompt, the last check
 * object, the recent checks and fires). Built on the short row so the two cannot tell a trigger
 * differently: built apart, this one read fires only from the recent checks, where a few quiet
 * checks push them out, and said nothing of a fire the short row named.
 */
export function fullRow(job: ListedJob, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const fires = firesOf(job).slice(0, RECENT_FIRES)
  const checks = (job.state?.checkLog ?? []).slice(0, RECENT_CHECKS)
  return {
    ...compactRow(job, extra),
    ...(job.description ? { description: job.description } : {}),
    run: job.check?.run,
    ...(job.check?.cwd ? { cwd: job.check.cwd } : {}),
    // What the session is told when it runs: the words trigger_update's prompt changes.
    ...(typeof job.executor?.config?.prompt === 'string' ? { prompt: job.executor.config.prompt } : {}),
    ...(job.state?.lastCheck ? { lastCheck: job.state.lastCheck } : {}),
    ...(fires.length ? { recentFires: fires.map(auditRow) } : {}),
    ...(checks.length ? { recentChecks: checks.map(auditRow) } : {}),
  }
}

/** The page's limit: the caller's, else the default for its row kind, never past MAX_LIMIT. */
export function pageLimit(limit: unknown, full: boolean): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : 0
  if (n <= 0) return full ? DEFAULT_FULL_LIMIT : DEFAULT_LIMIT
  return Math.min(n, MAX_LIMIT)
}

/** The words of a filter, for a hint: name "x", state armed. */
export function filterWords(filter: ListFilter): string {
  return [
    filter.name?.trim() ? `name "${filter.name.trim()}"` : '',
    filter.state ? `state ${filter.state}` : '',
  ].filter(Boolean).join(', ')
}
