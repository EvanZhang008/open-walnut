/**
 * Auto-continue: recover a session turn that died to upstream retry exhaustion.
 *
 * Context (b12 retry hardening): during a region-wide Bedrock degradation window
 * the Claude Code CLI can exhaust its finite API retries and end a turn with
 * `is_error:true` + a "Request timed out" result. The session is otherwise
 * healthy and fully resumable — the turn just never finished. Unattended runs
 * (cron, background tasks, overnight work) then sit dead until a human notices.
 *
 * This module watches turn results and, when a turn ends with the retry-exhaustion
 * signature, schedules ONE automatic `continue` nudge after a short delay (default
 * 3 min — long enough for the degradation window to clear, since Component 2's
 * proxy failover + the CLI's own backoff have usually recovered by then).
 *
 * Guards (all mandatory — this must be a strict no-op in the normal case):
 *   - only fires on `is_error` + a retry-exhaustion signature, never a clean turn;
 *   - a user (or any non-auto) send to the session cancels the pending nudge — the
 *     human took over, don't inject behind them;
 *   - at most ONE nudge pending per session (a repeat error doesn't stack);
 *   - capped at `maxPerHour` fired nudges per session in a rolling window, so a
 *     genuinely wedged session can't loop forever;
 *   - skipped if the session record is gone or archived by fire time.
 *
 * The nudge rides the NORMAL enqueue path (sendMessageToSession) so it resumes the
 * session exactly like a user "continue", is chat-visible, and cannot bypass any
 * delivery/queue invariant. A system note + structured log make every fire greppable.
 *
 * Server-side only; wired in web/server.ts under `!CLOUD_MODE` (the primary box owns
 * session lifecycle — the cloud replica proxies and must not double-fire).
 */

import { judgedHereOnly } from './sessions/judge-of.js'
import { bus, EventNames } from './event-bus.js'
import type { BusEvent } from './event-bus.js'
import type { SessionRecord } from './types.js'
import { log } from '../logging/index.js'

// ── Retry-exhaustion signature ──
// ONE signature list for "transient upstream turn death", shared with the
// daemon's turn-retry layer (classifyTurnError in providers/daemon-core.ts —
// allowlist audited from real log corpora, terminal-wins semantics so refusals /
// auth failures / context overflow NEVER trigger a retry loop). This module used
// to keep its own 3-pattern list, which is exactly how "API Error: Server error
// mid-response." slipped through on 2026-08-13: the daemon's list had it, this
// one didn't. Never maintain two lists again.
import { classifyTurnError } from '../providers/daemon-core.js'

import { endpointWaitEnabled, matchesEndpointUnreachable, matchesEndpointDropped } from './sessions/endpoint-unreachable.js'
import { endpointWaitCause, endpointWaitTakes, isEndpointUnreachableError, type EndpointResultFacts } from './sessions/endpoint-wait-takes.js'
import { noteTurnAttempt, type TurnRetrier } from './sessions/turn-run.js'
import { isQuietTurn } from './sessions/quiet-turn.js'
import { heldByPersonStop } from './sessions/person-stop.js'

export function matchesRetryExhaustion(text: string | null | undefined): boolean {
  if (!text) return false
  // A connection the endpoint never answered is the endpoint wait's (sessions/endpoint-wait.ts):
  // it continues once a probe says the endpoint answers, not on this blind 3-minute timer.
  // So is one that dropped mid-request: it is tried again on a widening clock, not twice an hour.
  if (endpointWaitEnabled() && (matchesEndpointUnreachable(text) || matchesEndpointDropped(text))) return false
  return classifyTurnError(text) === 'retryable'
}

// ── Config ──

export interface AutoContinueConfig {
  enabled: boolean
  /** Delay before firing the nudge (default 3 min). */
  delayMs: number
  /** Max fired nudges per session inside `windowMs` (default 2). */
  maxPerHour: number
  /** Rolling window for the cap (default 1 h). */
  windowMs: number
}

function clampInt(raw: string | undefined, def: number, min: number, max: number): number {
  const n = raw != null && raw !== '' ? Number(raw) : def
  if (!Number.isFinite(n)) return def
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

export function resolveAutoContinueConfig(): AutoContinueConfig {
  return {
    enabled: process.env.WALNUT_AUTO_CONTINUE_ENABLED !== '0',
    delayMs: clampInt(process.env.WALNUT_AUTO_CONTINUE_DELAY_MS, 180_000, 0, 3_600_000),
    // One retry, then the node above the task retries it (user-status.ts failureOf).
    maxPerHour: clampInt(process.env.WALNUT_AUTO_CONTINUE_MAX_PER_HOUR, 1, 0, 100),
    windowMs: clampInt(process.env.WALNUT_AUTO_CONTINUE_WINDOW_MS, 3_600_000, 60_000, 86_400_000),
  }
}

// ── Injectable deps (real by default; overridden in unit tests) ──

export interface AutoContinueDeps {
  now: () => number
  /** Set a timer; returns an opaque handle. */
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer: (handle: ReturnType<typeof setTimeout>) => void
  /** Send `continue` through the normal enqueue path. */
  send: (sessionId: string, message: string, opts: { source: string; taskId?: string }) => Promise<unknown>
  /** Look up the session record (archived / gone check). */
  getSession: (sessionId: string) => Promise<SessionRecord | null>
  /** Emit a chat-visible system note. */
  emitNote: (sessionId: string, taskId: string | undefined, message: string) => void
}

function defaultDeps(): AutoContinueDeps {
  return {
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle),
    send: async (sessionId, message, opts) => {
      await noteTurnAttempt(sessionId, 'auto_continue')
      const { sendMessageToSession } = await import('./session-message-queue.js')
      return sendMessageToSession(sessionId, message, opts)
    },
    getSession: async (sessionId) => {
      const { getSessionByClaudeId } = await import('./session-tracker.js')
      return getSessionByClaudeId(sessionId)
    },
    emitNote: (sessionId, taskId, message) => {
      bus.emit(EventNames.SESSION_SYSTEM_EVENT, {
        sessionId, taskId, variant: 'info' as const, message,
      }, ['main-ai'], { source: AUTO_CONTINUE_SOURCE, urgency: 'urgent' })
    },
  }
}

/** Message source tag on the nudge — also used to ignore our own sends when
 *  deciding whether a user superseded a pending nudge. */
export const AUTO_CONTINUE_SOURCE = 'auto-continue'
const NUDGE_MESSAGE = 'continue'

// ── Scheduler ──

export class SessionAutoContinue {
  private readonly cfg: AutoContinueConfig
  private readonly deps: AutoContinueDeps
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>()
  /** sessionId → when its pending nudge fires (ms): the task waits on Walnut's retry until then. */
  private readonly pendingAt = new Map<string, number>()
  /** sessionId → what a reader held back while the retry was pending (builtins.ts turn-end notices):
   *  run if the retry never starts its turn, dropped once it does or a send takes over. */
  private readonly heldBack = new Map<string, Array<() => void>>()
  /** sessionId → fired-nudge timestamps (ms), pruned to the rolling window. */
  private readonly fires = new Map<string, number[]>()
  /** sessionId → supersession epoch. Bumped on every non-auto send (and delete);
   *  fire() captures the epoch at schedule time and re-checks it after every
   *  await so a user message landing mid-fire aborts the nudge (TOCTOU guard —
   *  clearing the timer handle alone can't stop an already-running callback). */
  private readonly epochs = new Map<string, number>()

  constructor(cfg: AutoContinueConfig, deps: Partial<AutoContinueDeps> = {}) {
    this.cfg = cfg
    this.deps = { ...defaultDeps(), ...deps }
  }

  /** Bus event handler — route result/send/lifecycle events. */
  handleEvent = (event: BusEvent): void => {
    if (!this.cfg.enabled) return
    switch (event.name) {
      case EventNames.SESSION_RESULT: {
        const d = event.data as EndpointResultFacts & { sessionId?: string; taskId?: string; result?: string; retryExhausted?: boolean }
        if (!d.sessionId || !d.isError) return
        // A failed idle compaction (a quiet turn) is not resumed with a "continue".
        if (isQuietTurn(d.sessionId, (d as { turnGen?: number }).turnGen)) return
        // Intermediate results (team / background still running) are not turn-over.
        if (d.teamActive || d.backgroundActive) return
        // The endpoint wait owns a connection the endpoint never answered at a real turn end,
        // whatever the flag says; one it does not take (a wakeup or detached work carries the
        // session on) is retried here as before.
        if (endpointWaitTakes(d)) return
        // Prefer the emitter's structured signal (covers the CLI api_timeout debug
        // marker even when the result text is generic); fall back to text matching
        // for emitters that don't stamp it.
        if (!d.retryExhausted && !matchesRetryExhaustion(d.result) && !isEndpointUnreachableError(d.result)) return
        // Refused as too old for its model: only an update changes that answer, never a retry.
        if (endpointWaitCause(d.result) === 'outdated') return
        this.schedule(d.sessionId, d.taskId)
        break
      }
      case EventNames.SESSION_SEND:
      case EventNames.SESSION_MESSAGE_QUEUED: {
        // Any send that isn't our own nudge means someone (a user, a phase hook)
        // is now driving this session — cancel a pending auto-continue.
        if (event.source === AUTO_CONTINUE_SOURCE) return
        const d = event.data as { sessionId?: string }
        if (d.sessionId) this.cancel(d.sessionId, 'superseded-by-send')
        break
      }
      case EventNames.SESSION_DELETED: {
        // ONLY a real user deletion cancels a pending nudge. We deliberately do
        // NOT listen for SESSION_ENDED: that fires as part of the normal turn-end
        // flow (server.ts emits it with source 'session-result'/'session-error'
        // right after every result, including the retry-exhaustion error result
        // that just scheduled this nudge). Cancelling on SESSION_ENDED would undo
        // the nudge the instant it was scheduled, so auto-continue could never
        // fire. A session that is genuinely gone/archived by fire time is still
        // caught by the getSession null/archived guard in fire().
        const d = event.data as { sessionId?: string; sessionIds?: string[] }
        const ids = d.sessionIds ?? (d.sessionId ? [d.sessionId] : [])
        for (const id of ids) {
          this.cancel(id, 'session-deleted')
          // Full state cleanup — deleting the epoch entry makes any in-flight
          // fire() see a mismatched epoch (0 ≠ captured) and abort, and keeps
          // the maps from accumulating one entry per session ever seen.
          this.epochs.delete(id)
          this.fires.delete(id)
        }
        break
      }
      default:
        break
    }
  }

  /**
   * Whether this error result is one the scheduler resumes on its own: the
   * retry-exhaustion shape, with nudges left in the hourly window (or one
   * already pending). The result handler asks before raising the session's
   * error card: a turn Walnut is about to continue is not a condition the
   * human can act on, and the card sat red for the whole continued turn
   * (2026-10-05, an hour-long agent turn). A result the cap or the shape
   * excludes still gets its card.
   */
  willResume(sessionId: string, result: string | null | undefined, retryExhausted?: boolean, facts?: EndpointResultFacts): boolean {
    if (!this.cfg.enabled || this.cfg.maxPerHour <= 0) return false
    // A turn the endpoint wait takes is the wait's; without the result's facts, any unreachable text is.
    if (endpointWaitCause(result) === 'outdated') return false
    const unreachable = isEndpointUnreachableError(result)
    if (unreachable && (facts ? endpointWaitTakes({ ...facts, isError: true, result }) : endpointWaitEnabled())) return false
    if (!retryExhausted && !matchesRetryExhaustion(result) && !unreachable) return false
    return this.pending.has(sessionId) || this.firesInWindow(sessionId) < this.cfg.maxPerHour
  }

  /** A turn that ended so while its host was out of contact: no event said it (sessions/unheard-failed-turn.ts).
   *  `text` null: its words could not be read, and it is tried once like the others. */
  takeUnheard(sessionId: string, taskId: string | undefined, text: string | null): void {
    if (this.cfg.enabled && (text === null || matchesRetryExhaustion(text))) this.schedule(sessionId, taskId)
  }

  private firesInWindow(sessionId: string): number {
    const arr = this.fires.get(sessionId)
    if (!arr) return 0
    const cutoff = this.deps.now() - this.cfg.windowMs
    const live = arr.filter((t) => t >= cutoff)
    if (live.length !== arr.length) this.fires.set(sessionId, live)
    return live.length
  }

  private schedule(sessionId: string, taskId: string | undefined): void {
    if (this.pending.has(sessionId)) return // at most one pending nudge per session
    if (this.cfg.maxPerHour <= 0) return
    if (this.firesInWindow(sessionId) >= this.cfg.maxPerHour) {
      log.session.info('auto-continue skipped — hourly cap reached', {
        sessionId, taskId, maxPerHour: this.cfg.maxPerHour, windowMs: this.cfg.windowMs,
      })
      return
    }
    // Backoff: each retry inside the window waits twice as long as the one before it.
    const delayMs = Math.min(this.cfg.delayMs * 2 ** this.firesInWindow(sessionId), 3_600_000)
    log.session.info('auto-continue scheduled after retry-exhaustion result', {
      sessionId, taskId, delayMs,
    })
    const epoch = this.epochs.get(sessionId) ?? 0
    const handle = this.deps.setTimer(() => {
      this.pending.delete(sessionId)
      this.pendingAt.delete(sessionId)
      notifyRetryChange(sessionId)
      void this.fire(sessionId, taskId, epoch)
    }, delayMs)
    this.pending.set(sessionId, handle)
    this.pendingAt.set(sessionId, this.deps.now() + delayMs)
    notifyRetryChange(sessionId)
  }

  /**
   * Keep `replay` until the pending retry is settled: it runs if the retry never starts a turn (its
   * send failed, the cap was reached at fire time), and is dropped when the retry's turn starts or
   * another send takes the session over (that turn's own end speaks). False when nothing is pending.
   */
  holdUntilRetried(sessionId: string, replay: () => void): boolean {
    if (!this.pending.has(sessionId)) return false
    const list = this.heldBack.get(sessionId) ?? []
    if (list.length < 8) list.push(replay)
    this.heldBack.set(sessionId, list)
    return true
  }

  private releaseHeld(sessionId: string, run: boolean): void {
    const list = this.heldBack.get(sessionId)
    this.heldBack.delete(sessionId)
    if (!run || !list) return
    for (const fn of list) {
      try { fn() } catch (err) {
        log.session.warn('auto-continue: a held notice failed to replay', { sessionId, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  /** When Walnut's own retry of this session's failed turn fires (ms), or null when none is pending. */
  retryAt(sessionId: string): number | null {
    return this.pending.has(sessionId) ? this.pendingAt.get(sessionId) ?? null : null
  }

  private async fire(sessionId: string, taskId: string | undefined, epoch: number): Promise<void> {
    try {
      const superseded = () => (this.epochs.get(sessionId) ?? 0) !== epoch
      if (superseded()) {
        log.session.info('auto-continue aborted — superseded before fire', { sessionId, taskId })
        return
      }
      // Reserve the cap slot SYNCHRONOUSLY, before any await: check + record in one
      // step so two near-simultaneous fires can't both observe a free slot (the
      // check-then-push gap was the cap-overrun race). Released on abort below.
      if (this.firesInWindow(sessionId) >= this.cfg.maxPerHour) {
        log.session.info('auto-continue aborted at fire — hourly cap reached', { sessionId, taskId })
        this.releaseHeld(sessionId, true)
        return
      }
      const reservedAt = this.deps.now()
      const arr = this.fires.get(sessionId) ?? []
      arr.push(reservedAt)
      this.fires.set(sessionId, arr)
      const releaseSlot = () => {
        const cur = this.fires.get(sessionId)
        if (!cur) return
        const idx = cur.indexOf(reservedAt)
        if (idx >= 0) cur.splice(idx, 1)
      }

      // Skip if the session vanished or was archived while we waited.
      const rec = await this.deps.getSession(sessionId)
      if (superseded()) {
        // User (or any non-auto sender) took over during the async lookup —
        // do NOT inject behind them (TOCTOU guard).
        releaseSlot()
        log.session.info('auto-continue aborted — superseded during lookup', { sessionId, taskId })
        return
      }
      if (!rec) {
        this.releaseHeld(sessionId, false)
        releaseSlot()
        log.session.info('auto-continue aborted — session gone', { sessionId, taskId })
        return
      }
      if (rec.archived) {
        this.releaseHeld(sessionId, false)
        releaseSlot()
        log.session.info('auto-continue aborted — session archived', { sessionId, taskId })
        return
      }

      if (heldByPersonStop(rec)) {
        this.releaseHeld(sessionId, false)
        releaseSlot()
        log.session.info('auto-continue aborted: a person stopped the session', { sessionId, taskId })
        return
      }

      log.session.info('auto-continue firing — nudging session to resume after timeout', {
        sessionId, taskId: taskId ?? rec.taskId, firesInWindow: this.firesInWindow(sessionId),
      })
      this.deps.emitNote(sessionId, taskId ?? rec.taskId,
        'Auto-continuing after an upstream error: resuming the interrupted turn.')
      await this.deps.send(sessionId, NUDGE_MESSAGE, {
        source: AUTO_CONTINUE_SOURCE,
        taskId: taskId ?? rec.taskId,
      })
      // The retry's own turn speaks for it now.
      this.releaseHeld(sessionId, false)
    } catch (err) {
      log.session.warn('auto-continue fire failed', {
        sessionId, taskId, error: err instanceof Error ? err.message : String(err),
      })
      // The retry never started: the error it held back is heard after all.
      this.releaseHeld(sessionId, true)
    }
  }

  cancel(sessionId: string, reason: string): void {
    // Always bump the epoch: an in-flight fire() past its timer must also see
    // the supersession, not just a still-pending timer.
    this.epochs.set(sessionId, (this.epochs.get(sessionId) ?? 0) + 1)
    const handle = this.pending.get(sessionId)
    if (!handle) return
    this.deps.clearTimer(handle)
    this.pending.delete(sessionId)
    this.pendingAt.delete(sessionId)
    // Another send took the session over (its turn speaks), or it was deleted.
    this.releaseHeld(sessionId, false)
    notifyRetryChange(sessionId)
    log.session.info('auto-continue canceled', { sessionId, reason })
  }

  stop(): void {
    for (const handle of this.pending.values()) this.deps.clearTimer(handle)
    this.pending.clear()
    this.pendingAt.clear()
    this.heldBack.clear()
    this.fires.clear()
    this.epochs.clear()
  }

  // ── Test-only introspection ──
  hasPending(sessionId: string): boolean { return this.pending.has(sessionId) }
  firedCount(sessionId: string): number { return this.firesInWindow(sessionId) }
}

// ── Module wiring ──

const retryListeners = new Set<(sessionId: string) => void>()

/** Told whenever a session's pending retry is armed, fires or is cancelled (the status sync re-derives it). */
export function onAutoRetryChange(fn: (sessionId: string) => void): () => void {
  retryListeners.add(fn)
  return () => { retryListeners.delete(fn) }
}

function notifyRetryChange(sessionId: string): void {
  for (const fn of retryListeners) {
    try { fn(sessionId) } catch { /* a listener's failure is its own */ }
  }
}

let instance: SessionAutoContinue | null = null

/**
 * Start the auto-continue watcher. Subscribes globally (interest-scoped to
 * session events). Returns a stop handle for clean shutdown.
 */
export function startSessionAutoContinue(
  cfg: AutoContinueConfig = resolveAutoContinueConfig(),
  deps: Partial<AutoContinueDeps> = {},
): { stop: () => void; instance: SessionAutoContinue } {
  const sac = new SessionAutoContinue(cfg, deps)
  instance = sac
  bus.subscribe('session-auto-continue', judgedHereOnly(sac.handleEvent), {
    global: true,
    interest: [
      'session:result', 'session:send', 'session:message-queued',
      'session:deleted',
    ],
  })
  log.session.info('auto-continue watcher started', {
    enabled: cfg.enabled, delayMs: cfg.delayMs, maxPerHour: cfg.maxPerHour,
  })
  return {
    stop: () => {
      bus.unsubscribe('session-auto-continue')
      sac.stop()
      if (instance === sac) instance = null
    },
    instance: sac,
  }
}

/** Test/debug accessor for the live singleton. */
/** The auto-continue retry's row of the session's turn (sessions/turn-run.ts). In memory: a server
 *  restart drops a pending retry, and the task was already handed back (it keeps no phase). */
export const turnRetrier: TurnRetrier<'auto_continue'> = {
  reason: 'auto_continue',
  sources: [AUTO_CONTINUE_SOURCE],
  takes: (end) => end.event === 'result' && end.isError && !!instance?.willResume(end.sessionId, end.result ?? null, end.retryExhausted, end),
  wait: (rec) => {
    const at = instance?.retryAt(rec.claudeSessionId)
    return at ? { reason: 'auto_continue', retryAt: new Date(at).toISOString() } : null
  },
  keep: (sessionId, replay) => !!instance?.holdUntilRetried(sessionId, replay),
}

export function getSessionAutoContinue(): SessionAutoContinue | null {
  return instance
}
