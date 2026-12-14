/**
 * Why a session past its idle exit is kept (session-health-monitor.ts checkIdleTimeout): one info row
 * per quiet episode, written again only when the reason changes or a new episode starts.
 *
 * 2026-12-13: a local session whose turn ended at 05:01Z stayed 85 awake minutes past its 15-minute
 * exit with no warning and no row saying why: every rule that keeps a session was logged at debug
 * or not at all, and the server's restart at 06:27Z took the in-memory state that kept it.
 * Guard: tests/core/sessions/idle-exit-held-ratchet.test.ts (every keep in that loop comes here).
 */
import { log } from '../../logging/index.js'

/** A short, stable code for the rule that kept the session. */
export type IdleHeldReason =
  // Rules that give it a longer timeout than its exit:
  | 'cron' | 'outliving-work' | 'org-node' | 'user-here' | 'turn-running'
  // Its cron state is not known yet: attached, the daemon's first snapshot not applied (bounded).
  | 'cron-unknown'
  // Checks that keep it this tick whatever its timeout:
  | 'team-active' | 'permission' | 'no-quiet-clock' | 'background-active' | 'probe-unknown'
  | 'recent-turn-start' | 'stop-declined' | 'host-busy'

export interface IdleHeldWhy {
  reason: IdleHeldReason
  /** outliving-work: what outlives the turn (outlivingSourcesOf), read only when its row is written. */
  sources?: readonly string[] | (() => Promise<readonly string[]>)
  /** user-here: what makes him here ('typed', 'heartbeat', 'streaming', 'unknown'). */
  here?: readonly string[]
}

export interface IdleHeldNote {
  /** The rule that kept it now; null: only `raised` can explain it. */
  why: IdleHeldWhy | null
  /** The rule that gave it a timeout above its exit this tick, if any. */
  raised: IdleHeldWhy | null
  /** Its awake quiet; null when unknown (no row). */
  quietMs: number | null
  /** When this quiet began: a later one is a new episode. */
  episodeBaseMs: number
  /** The exit it would get if no rule kept it (the short idle exit, else its plain timeout). */
  dueMs: number
  /** The timeout that applies to it now. */
  timeoutMs: number
}

/** Rows kept per session past this many sessions are pruned to the live ones. */
const PRUNE_ABOVE = 200

/**
 * One key per reason: what makes the user here, or which work outlives the turn, may change from
 * tick to tick and is no new reason. A background probe that answered "busy" and one that could not
 * answer are one reason too: a slow host flips between them every tick.
 */
const keyOf = (w: IdleHeldWhy): string => (w.reason === 'probe-unknown' ? 'background-active' : w.reason)

export class IdleExitHeldLog {
  /** Per session: the episode's base and the reasons already written in it (at most one per reason). */
  private seen = new Map<string, { base: number; keys: Set<string> }>()

  /**
   * Record that `session` was kept this tick. Writes a row when its quiet reached `dueMs` and this
   * reason was not written yet in this episode. A raised timeout not reached yet is what keeps it,
   * whichever check it met after. True when a row was written.
   */
  async note(session: { claudeSessionId: string; taskId?: string; host?: string }, n: IdleHeldNote): Promise<boolean> {
    if (n.quietMs == null || !Number.isFinite(n.quietMs) || !Number.isFinite(n.dueMs) || n.quietMs < n.dueMs) return false
    const why = n.raised && n.quietMs < n.timeoutMs ? n.raised : n.why
    if (!why) return false
    const sid = session.claudeSessionId
    let ep = this.seen.get(sid)
    // `>=`, as the will-reap warning: only a base that moved forward is a new episode.
    if (!ep || n.episodeBaseMs > ep.base) {
      ep = { base: n.episodeBaseMs, keys: new Set() }
      this.seen.set(sid, ep)
    }
    const key = keyOf(why)
    if (ep.keys.has(key)) return false
    ep.keys.add(key)
    const sources = typeof why.sources === 'function' ? await why.sources().catch(() => ['unknown']) : why.sources
    log.session.info('health monitor: idle exit held', {
      sessionId: sid,
      taskId: session.taskId,
      ...(session.host ? { host: session.host } : {}),
      reason: why.reason,
      ...(sources ? { sources: [...sources] } : {}),
      ...(why.here ? { here: [...why.here] } : {}),
      idleMinutes: Math.round(n.quietMs / 60_000),
      thresholdMinutes: Math.round(n.dueMs / 60_000),
      timeoutMinutes: Math.round(n.timeoutMs / 60_000),
    })
    return true
  }

  /** It was stopped: its next life starts a new episode. */
  forget(sid: string): void {
    this.seen.delete(sid)
  }

  /** Bounded: past PRUNE_ABOVE sessions, drop those that left the scan set. */
  prune(liveIds: ReadonlySet<string>): void {
    if (this.seen.size <= PRUNE_ABOVE) return
    for (const sid of this.seen.keys()) if (!liveIds.has(sid)) this.seen.delete(sid)
  }

  get size(): number { return this.seen.size }
}

/**
 * What outlives the session's turn, for an 'outliving-work' row: the runner's own sources
 * (outlivingWorkOf), 'reconcile-in-flight' when this tick's background-task reconcile still runs past
 * its ceiling, and 'light-subagents' when Walnut subagents of it still answer and the runner did not
 * say so already (its outlivingWorkOf reports them as 'background'). In memory only: no round trip.
 */
export async function outlivingSourcesOf(
  sid: string, runner: { outlivingWorkOf?(id: string): readonly string[] } | undefined, reconcileInFlight: boolean,
): Promise<string[]> {
  const out = new Set<string>()
  try { for (const s of runner?.outlivingWorkOf?.(sid) ?? []) out.add(s) } catch { /* unknown, said below */ }
  if (reconcileInFlight) out.add('reconcile-in-flight')
  if (!out.has('background')) {
    try {
      const { hasRunningLightSubagents } = await import('../subagents/registry.js')
      if (hasRunningLightSubagents(sid)) out.add('light-subagents')
    } catch { /* registry not loadable here */ }
  }
  if (out.size === 0) out.add('unknown')
  return [...out]
}
