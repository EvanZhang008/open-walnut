/**
 * A turn that ended because its machine could not reach the model endpoint waits for that endpoint
 * and continues by itself once it answers. An endpoint such as a local model proxy can stop for a
 * while, which ends every session on that machine with "Connection refused"; without this wait each
 * task would read Needs you until someone pressed Retry. Which errors count:
 * sessions/endpoint-unreachable.ts.
 *
 *   turn ends unreachable ──► record.endpointWait {waiting}       the task reads Waiting on its machine
 *        │                      │                                  (user-status.ts), no error card, its
 *        │                      ▼                                  lead is not told it failed
 *        │                  probe the host's daemon ('model-endpoint-v1', host.endpoint)
 *        │                  every 30 s for 10 minutes, then every 2 minutes
 *        │                      │ reached
 *        │                      ▼
 *        │                  one "continue" (state resumed) ──► a clean turn clears the wait
 *        │                                                   └► unreachable again: waiting, resumes+1
 *        └► 6 hours without an answer, or 3 continues that ended unreachable again:
 *           gave_up: Needs you, naming the machine and the endpoint (the session's error card too)
 *
 * A refused connection never reached the model, so nothing here spends tokens while the endpoint is
 * down, and no failed "continue" piles up in the chat. A daemon without 'model-endpoint-v1' gets a
 * continue on a timer instead (3, 15, 60 and 180 minutes after the first failure). Anyone else's
 * message to the session ends the wait: whoever sent it drives the session now, and a turn it starts
 * that fails the same way opens a new one.
 *
 * A third cause, OUTDATED (2026-12-22: the Mac's settings moved to a newer model, its Claude Code stayed
 * behind, and 30 sessions answered every message for nine hours with "Claude Code 2.1.322 does not
 * support this model; version 2.1.323 or newer is required"). The probe asks the host which claude is
 * installed. Once it is new enough, the session's process, which still runs the old one, is respawned
 * (never while its work runs on, claude-code-session.ts respawnOnNewCli) and the turn continues. No
 * time cap: only an update ends it, whenever it comes; one look serves every waiting session of a host.
 *
 * The wait lives on the session record (`endpointWait`, a field no status write touches), so a
 * server restart (the reboot that usually brings the endpoint back) picks it up again. Primary only.
 */
import { judgedHereOnly, judgedHereRecords } from './judge-of.js'
import { isAcpEngine } from '../agents/engine-registry.js'
import { hostWords, isOwnMachineHost } from '../own-machine.js'
import { bus, EventNames } from '../event-bus.js'
import type { BusEvent } from '../event-bus.js'
import type { SessionRecord, SessionEndpointWait } from '../types.js'
import { log } from '../../logging/index.js'
import { clearCliVersionRefusal, noteCliVersionRefusal, readCliVersionRefusal } from '../hosts/claude-cli-outdated.js'
import { claudeVersionAtLeast } from '../hosts/claude-version-floor.js'
import { isEndpointUnreachableError, endpointWaitTakes, endpointWaitCause, type EndpointResultFacts } from './endpoint-wait-takes.js'
import { endpointWaitEnabled, endpointGaveUpWords } from './endpoint-unreachable.js'

export { endpointWaitEnabled, endpointGaveUpWords }
import { AUTO_CONTINUE_SOURCE } from '../session-auto-continue.js'
import { heldByPersonStop } from './person-stop.js'
import { endReadsAsPersons } from './end-cause.js'
import { isQuietTurn } from './quiet-turn.js'
import { noteTurnAttempt, turnRetryEnded, type TurnRetrier } from './turn-run.js'
import { eventRowId, wakeKey, wakeRowId } from './event-rows.js'

export type { SessionEndpointWait }

/** How long a session waits for its endpoint before the user is asked. */
export const ENDPOINT_WAIT_MAX_MS = 6 * 60 * 60_000
/** First look after the failed turn: the CLI may still be settling its own retries. */
export const ENDPOINT_FIRST_PROBE_MS = 15_000
/** Continues that ended unreachable again before the wait gives up (the probe and the CLI disagree). */
export const ENDPOINT_WAIT_MAX_RESUMES = 3
/** Probe cadence: often while a blip is likely, then calmly. */
export const ENDPOINT_PROBE_FAST_MS = 30_000
export const ENDPOINT_PROBE_FAST_FOR_MS = 10 * 60_000
export const ENDPOINT_PROBE_SLOW_MS = 2 * 60_000
/** A daemon that cannot probe: continue at these offsets from the first failure. */
export const ENDPOINT_BLIND_TRIES_MS: readonly number[] = [3, 15, 60, 180].map((m) => m * 60_000)
/** A continue that started no turn by then (it was parked, the session would not start) goes back to waiting. */
export const ENDPOINT_RESUME_CHECK_MS = 5 * 60_000


export { isEndpointUnreachableError, endpointWaitTakes, endpointWaitCause, type EndpointResultFacts } from './endpoint-wait-takes.js'

/** Before the waiter writes its wait, an unreachable error is taken for one only this long. */
export const ENDPOINT_WAIT_OPENING_MS = 60_000

/**
 * A record whose last turn the wait holds: its wait is waiting, or its turn just failed unreachable
 * (a continue of the wait's included) and a waiter runs here to take it. A continue whose turn ended
 * cleanly is no longer held, even before the waiter closes the wait (its notices are due), and an
 * unreachable error the waiter never took (it is off on this server, or it could not write) is not
 * held past ENDPOINT_WAIT_OPENING_MS, so nothing reads Waiting with no clock behind it.
 */
export function recordInEndpointWait(
  rec: Pick<SessionRecord, 'process_status' | 'errorMessage' | 'endpointWait' | 'statusUpdatedAt' | 'last_status_change'> | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!rec || !endpointWaitEnabled()) return false
  const w = rec.endpointWait
  if (w?.state === 'gave_up') return false
  if (w?.state === 'waiting') return true
  if (rec.process_status !== 'error' || !isEndpointUnreachableError(rec.errorMessage)) return false
  if (w) return true // resumed, and that continue failed the same way: the waiter reopens it
  if (!instance) return false
  const at = Date.parse(rec.statusUpdatedAt || rec.last_status_change || '')
  return Number.isFinite(at) && now - at < ENDPOINT_WAIT_OPENING_MS
}

/** The endpoint wait's row of the session's turn (sessions/turn-run.ts). */
export const turnRetrier: TurnRetrier<'endpoint_wait'> = {
  reason: 'endpoint_wait',
  sources: [AUTO_CONTINUE_SOURCE],
  // The waiter takes the same turns (handleEvent): an interrupted one was stopped by someone.
  takes: (end) => end.event === 'result' && !end.interrupted && endpointWaitTakes(end),
  wait: (rec) => {
    if (!recordInEndpointWait(rec)) return null
    // Before the waiter has written it, the error text opens it (the result and a reader race at a turn end).
    return { reason: 'endpoint_wait', endpointWait: rec.endpointWait ?? {
      state: 'waiting', host: rec.host ?? '__local__', where: hostWords(rec.host), since: rec.statusUpdatedAt || rec.last_status_change || new Date().toISOString(), resumes: 0,
      ...causeFacts(rec.errorMessage),
    } }
  },
  stop: (rec) => endpointWaitEnabled() && rec.endpointWait?.state === 'gave_up' ? { reason: 'endpoint_wait', endpointWait: rec.endpointWait } : null,
}

/** What the error text says of the wait's cause, as its record keeps it. */
function causeFacts(text: string | null | undefined): Pick<SessionEndpointWait, 'cause' | 'needs' | 'ran'> {
  const cause = endpointWaitCause(text)
  if (cause === 'dropped') return { cause }
  const refusal = cause === 'outdated' ? readCliVersionRefusal(text ?? '') : null
  return refusal ? { cause: 'outdated', needs: refusal.need, ...(refusal.have ? { ran: refusal.have } : {}) } : {}
}

export type EndpointProbeAnswer =
  | { kind: 'probed'; url: string; probed: string; reachable: boolean; error?: string }
  | { kind: 'unsupported' }
  | { kind: 'offline' }

export interface EndpointWaitDeps {
  now: () => number
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer: (h: ReturnType<typeof setTimeout>) => void
  getSession: (sid: string) => Promise<SessionRecord | null>
  listSessions: () => Promise<SessionRecord[]>
  /** Write the record's wait (null removes it); returns the record after. */
  patchWait: (sid: string, fn: (cur: SessionEndpointWait | undefined) => SessionEndpointWait | null) => Promise<void>
  probe: (host: string, cwd: string | undefined) => Promise<EndpointProbeAnswer>
  /** The Claude Code version a session on `host` would start now; undefined when it cannot be read. */
  cliVersion?: (host: string) => Promise<{ kind: 'read'; version?: string } | { kind: 'offline' }>
  /** Move the session onto the installed Claude Code with no turn; false while its process must not be stopped. */
  respawn?: (sid: string) => Promise<boolean>
  /** This server's machine was refused as too old (`refusal`), or its Claude Code is new enough again (null): Settings reads it. */
  cliRefused?: (rec: SessionRecord, refusal: { need: string; have?: string } | null) => void
  send: (sid: string, text: string, opts: { source: string; taskId?: string; messageId?: string }) => Promise<unknown>
  /** The row id a continue of `key` goes out under (event-rows.ts wakeRowId: the one still queued, else a new one). */
  wakeRowId?: (sid: string, key: string) => Promise<string>
  note: (sid: string, taskId: string | undefined, text: string) => void
  /** The wait gave up: the session's failure is the user's now (phase, error card). */
  gaveUp: (rec: SessionRecord, wait: SessionEndpointWait, words: string) => Promise<void>
  /** Why this session must not be continued now (a person stopped it, its task closed, its team was
   *  stopped), or null. */
  holdsOff: (rec: SessionRecord) => Promise<string | null>
}

const CONTINUE_TEXT = 'continue'
/** probeError of a wait whose host was not connected at its last look. */
export const HOST_OFFLINE = 'host offline'

/** The clock the waiter runs on (a test shortens it). */
export interface EndpointWaitTiming {
  maxWaitMs: number; firstMs: number; fastMs: number; fastForMs: number; slowMs: number; blindTriesMs: readonly number[]; resumeCheckMs: number
}
const DEFAULT_TIMING: EndpointWaitTiming = {
  maxWaitMs: ENDPOINT_WAIT_MAX_MS, firstMs: ENDPOINT_FIRST_PROBE_MS, fastMs: ENDPOINT_PROBE_FAST_MS,
  fastForMs: ENDPOINT_PROBE_FAST_FOR_MS, slowMs: ENDPOINT_PROBE_SLOW_MS, blindTriesMs: ENDPOINT_BLIND_TRIES_MS,
  resumeCheckMs: ENDPOINT_RESUME_CHECK_MS,
}

export class EndpointWaiter {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Sessions with a continue of ours on its way: its own send events are not someone else's. */
  private readonly sending = new Set<string>()

  /** Respawns onto an updated Claude Code go one at a time: one update frees every session of the machine at once. */
  private respawns: Promise<unknown> = Promise.resolve()

  private readonly t: EndpointWaitTiming

  constructor(private readonly deps: EndpointWaitDeps, timing: Partial<EndpointWaitTiming> = {}) {
    this.t = { ...DEFAULT_TIMING, ...timing }
  }

  handleEvent = (event: BusEvent): void => {
    switch (event.name) {
      case EventNames.SESSION_RESULT: {
        const d = event.data as EndpointResultFacts & { sessionId?: string; taskId?: string; interrupted?: boolean }
        if (!d.sessionId) return
        // A quiet turn (the idle compaction) that failed is not continued: the next real turn decides.
        if (isQuietTurn(d.sessionId, (d as { turnGen?: number }).turnGen)) return
        if (!d.interrupted && endpointWaitTakes(d)) { void this.onUnreachable(d.sessionId, d.result ?? ''); return }
        // Any other turn end closes the wait: a clean one reached the model (with or without work
        // running on), an interrupted one was stopped by someone, another error is not this wait's.
        void this.end(d.sessionId, d.interrupted ? 'interrupted' : d.isError ? 'other-error' : 'turn-ran')
        return
      }
      case EventNames.SESSION_SEND:
      case EventNames.SESSION_MESSAGE_QUEUED: {
        const sid = (event.data as { sessionId?: string }).sessionId
        if (!sid || event.source === AUTO_CONTINUE_SOURCE || this.sending.has(sid)) return
        void this.end(sid, 'someone-else-sent')
        return
      }
      case EventNames.SESSION_DELETED: {
        const d = event.data as { sessionId?: string; sessionIds?: string[] }
        for (const sid of d.sessionIds ?? (d.sessionId ? [d.sessionId] : [])) this.stopTimer(sid)
        return
      }
      default:
        return
    }
  }

  /** After boot: pick up every wait a previous run left open. */
  async resumeOpen(): Promise<number> {
    let n = 0
    for (const rec of await this.deps.listSessions()) {
      const w = rec.endpointWait
      if (!w || w.state === 'gave_up' || rec.archived) continue
      this.schedule(rec.claudeSessionId, Math.min(5_000, this.t.firstMs))
      n++
    }
    if (n) log.session.info('endpoint wait: picked up open waits after boot', { count: n })
    return n
  }

  stop(): void {
    for (const h of this.timers.values()) this.deps.clearTimer(h)
    this.timers.clear()
  }

  private stopTimer(sid: string): void {
    const h = this.timers.get(sid)
    if (h) this.deps.clearTimer(h)
    this.timers.delete(sid)
  }

  private schedule(sid: string, ms: number): void {
    this.stopTimer(sid)
    this.timers.set(sid, this.deps.setTimer(() => { this.timers.delete(sid); void this.tick(sid) }, ms))
  }

  /** A turn that ended while its host was out of contact, which no event said (unheard-failed-turn.ts): is it this wait's? */
  async takeUnheard(sid: string, end: EndpointResultFacts): Promise<boolean> {
    if (!endpointWaitTakes(end)) return false
    await this.onUnreachable(sid, end.result ?? '')
    return true
  }

  private async onUnreachable(sid: string, text: string): Promise<void> {
    try {
      const rec = await this.deps.getSession(sid)
      if (!rec || rec.archived) return
      const nowIso = new Date(this.deps.now()).toISOString()
      const prior = rec.endpointWait
      const open = prior && prior.state !== 'gave_up' ? prior : undefined
      const next: SessionEndpointWait = {
        state: 'waiting',
        since: open?.since ?? nowIso,
        host: rec.host || '__local__',
        where: hostWords(rec.host),
        resumes: open?.resumes ?? 0,
        ...(open?.blindTries ? { blindTries: open.blindTries } : {}),
        ...(open?.url ? { url: open.url } : {}),
        error: text.slice(0, 200),
        // The latest turn's words decide: a drop after a refusal is a path that cuts requests now.
        ...causeFacts(text),
        // What its last look read: still refused on it, the give-up says so instead of asking for an update.
        ...(open?.installed && endpointWaitCause(text) === 'outdated' ? { installed: open.installed } : {}),
        ...(endpointWaitCause(text) === 'dropped' ? { droppedAt: nowIso, dropTries: open?.cause === 'dropped' ? open.dropTries ?? 0 : 0 } : {}),
      }
      // Another cause starts its own count of continues.
      if (open && open.cause !== next.cause && next.cause === 'outdated') next.resumes = 0
      if (next.cause === 'outdated') this.deps.cliRefused?.(rec, { need: next.needs!, ...(next.ran ? { have: next.ran } : {}) })
      // An ACP engine brings its own Claude Code: the one installed here says nothing of it.
      if (next.resumes >= ENDPOINT_WAIT_MAX_RESUMES || (next.cause === 'outdated' && isAcpEngine(rec.engine))) {
        await this.giveUp(rec, next, 'resumes')
        return
      }
      await this.deps.patchWait(sid, () => next)
      log.session.info('endpoint wait: turn ended unreachable, waiting for the endpoint', {
        sessionId: sid, taskId: rec.taskId, host: next.host, since: next.since, resumes: next.resumes,
      })
      this.schedule(sid, prior?.state === 'resumed' ? this.t.fastMs : this.t.firstMs)
    } catch (err) {
      log.session.warn('endpoint wait: could not open the wait', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    }
  }

  private async end(sid: string, why: string, attempt = 0): Promise<void> {
    this.stopTimer(sid)
    try {
      const rec = await this.deps.getSession(sid)
      if (!rec?.endpointWait) return
      // A gave-up wait stays until someone else's message (its words are the user's ask).
      if (rec.endpointWait.state === 'gave_up' && why === 'other-error') return
      await this.deps.patchWait(sid, () => null)
      // Its turn ran: the version refusal no longer holds for this model here.
      if (rec.endpointWait.cause === 'outdated' && why === 'turn-ran') this.deps.cliRefused?.(rec, null)
      log.session.info('endpoint wait: closed', { sessionId: sid, taskId: rec.taskId, why })
      // A hand-back the wait held goes ahead now, unless a new turn took the session over (turn-run.ts).
      turnRetryEnded(sid, 'endpoint_wait')
    } catch (err) {
      // The wait must not stay open with nothing behind it: try the close again (never a continue).
      log.session.warn('endpoint wait: close failed, trying again', { sessionId: sid, why, error: err instanceof Error ? err.message : String(err) })
      if (attempt < 5) this.timers.set(sid, this.deps.setTimer(() => { this.timers.delete(sid); void this.end(sid, why, attempt + 1) }, this.t.fastMs))
    }
  }

  private async tick(sid: string): Promise<void> {
    try {
      const rec = await this.deps.getSession(sid)
      let w = rec?.endpointWait
      if (!rec || rec.archived || !w || w.state === 'gave_up') return
      const off = await this.deps.holdsOff(rec)
      if (off) { await this.end(sid, off); return }
      if (w.state === 'resumed') {
        // The continued turn runs: its own end closes or reopens the wait; look again later.
        if (rec.process_status === 'running') { this.schedule(sid, this.t.resumeCheckMs); return }
        // The continue started no turn: wait and probe again, counts kept.
        if (this.deps.now() - Date.parse(w.resumedAt ?? w.since) < this.t.resumeCheckMs) { this.schedule(sid, this.t.resumeCheckMs); return }
        w = { ...w, state: 'waiting' }
        await this.deps.patchWait(sid, (cur) => cur && cur.state === 'resumed' ? { ...cur, state: 'waiting' } : cur ?? null)
      }
      // A turn runs: someone else resumed it, and its own end decides; look again in case it never ends one.
      if (rec.process_status === 'running') { this.schedule(sid, this.t.resumeCheckMs); return }
      if (w.cause === 'outdated') { await this.cliTick(rec, w); return }
      const now = this.deps.now()
      const elapsed = now - Date.parse(w.since)
      if (!(elapsed < this.t.maxWaitMs)) { await this.giveUp({ ...rec, endpointWait: w }, w, 'time'); return }

      const answer = await this.deps.probe(w.host, rec.cwd || undefined)
      const checkedAt = new Date(this.deps.now()).toISOString()
      if (answer.kind === 'probed') {
        if (answer.reachable) {
          // A dropped request: the probe going through says little (a small request passes a path
          // that cuts large ones), so each try also waits its turn on the widening clock.
          if (w.cause === 'dropped') { await this.dropClock(rec, { ...w, url: answer.url, checkedAt }); return }
          await this.resume(rec, { ...w, url: answer.url, checkedAt }, false)
          return
        }
        await this.deps.patchWait(sid, (cur) => cur && cur.state === 'waiting'
          ? { ...cur, url: answer.url, probed: answer.probed, checkedAt, ...(answer.error ? { probeError: answer.error } : {}) }
          : cur ?? null)
        this.schedule(sid, elapsed < this.t.fastForMs ? this.t.fastMs : this.t.slowMs)
        return
      }
      if (answer.kind === 'offline') {
        // Its host is away: that is a machine stop of its own; look again calmly.
        await this.deps.patchWait(sid, (cur) => cur && cur.state === 'waiting' ? { ...cur, checkedAt, probeError: HOST_OFFLINE } : cur ?? null)
        this.schedule(sid, this.t.slowMs)
        return
      }
      if (w.cause === 'dropped') { await this.dropClock(rec, { ...w, checkedAt }); return }
      // An older daemon cannot probe: continue on a timer.
      const tries = w.blindTries ?? 0
      const due = this.t.blindTriesMs[tries]
      if (due === undefined) { this.schedule(sid, Math.max(1_000, this.t.maxWaitMs - elapsed)); return }
      if (elapsed >= due) { await this.resume(rec, { ...w, blindTries: tries + 1, checkedAt }, true); return }
      this.schedule(sid, due - elapsed)
    } catch (err) {
      log.session.warn('endpoint wait: check failed, trying again', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
      this.schedule(sid, this.t.slowMs)
    }
  }

  /** An outdated wait's look: is the installed Claude Code new enough now? Then onto it, and continue. */
  private async cliTick(rec: SessionRecord, w: SessionEndpointWait): Promise<void> {
    const sid = rec.claudeSessionId
    const look = this.deps.cliVersion ? await this.deps.cliVersion(w.host) : { kind: 'read' as const }
    const checkedAt = new Date(this.deps.now()).toISOString()
    const { probeError: _was, updated: _up, ...rest } = w
    const seen: SessionEndpointWait = {
      ...rest, checkedAt,
      ...(look.kind === 'offline' ? { probeError: HOST_OFFLINE } : look.version ? { installed: look.version } : {}),
    }
    const again = this.deps.now() - Date.parse(w.since) < this.t.fastForMs ? this.t.fastMs : this.t.slowMs
    if (look.kind === 'offline' || claudeVersionAtLeast(look.version, w.needs) !== true) {
      await this.deps.patchWait(sid, (cur) => cur && cur.state === 'waiting' && cur.since === w.since ? seen : cur ?? null)
      this.schedule(sid, again)
      return
    }
    this.deps.cliRefused?.(rec, null)
    const turn = this.respawns.then(async () => {
      // Its place in the line may come much later: only while the wait this look read still stands.
      const now = await this.deps.getSession(sid)
      const cur = now?.endpointWait
      if (!now || !cur || cur.state !== 'waiting' || cur.since !== w.since) return 'gone' as const
      // Stopped by a person, or its task closed, while it stood in line: never started again over that.
      const off = await this.deps.holdsOff(now)
      if (off) { await this.end(sid, off); return 'gone' as const }
      try {
        return !this.deps.respawn || await this.deps.respawn(sid) ? 'on it' as const : 'busy' as const
      } catch (err) { return { failed: (err instanceof Error ? err.message : String(err)).slice(0, 200) } }
    })
    this.respawns = turn.catch(() => undefined)
    const went = await turn
    if (went === 'gone') return
    if (went === 'busy') {
      await this.deps.patchWait(sid, (cur) => cur && cur.state === 'waiting' && cur.since === w.since ? { ...seen, updated: true } : cur ?? null)
      this.schedule(sid, this.t.slowMs)
      return
    }
    const { respawnFails: fails = 0, respawnError: _last, ...clean } = seen
    if (went !== 'on it') {
      const failed: SessionEndpointWait = { ...clean, updated: true, respawnFails: fails + 1, respawnError: went.failed }
      log.session.warn('endpoint wait: respawn on the updated Claude Code failed', { sessionId: sid, taskId: rec.taskId, host: w.host, fails: fails + 1, error: went.failed })
      // A start that fails every time (its folder gone, its host removed) is the user's, never a loop.
      if (fails + 1 >= ENDPOINT_WAIT_MAX_RESUMES) { await this.giveUp({ ...rec, endpointWait: w }, failed, 'resumes'); return }
      await this.deps.patchWait(sid, (cur) => cur && cur.state === 'waiting' && cur.since === w.since ? failed : cur ?? null)
      this.schedule(sid, this.t.slowMs)
      return
    }
    await this.resume(rec, clean, false)
  }

  /**
   * A dropped wait's next try: due ENDPOINT_BLIND_TRIES_MS[tries] after the latest drop (never after
   * the wait began, which a long turn or an earlier refusal may have put far back), and counted as a
   * try whether or not the daemon could probe.
   */
  private async dropClock(rec: SessionRecord, w: SessionEndpointWait): Promise<void> {
    const tries = w.dropTries ?? 0
    const due = this.t.blindTriesMs[Math.min(tries, this.t.blindTriesMs.length - 1)]!
    const sinceDrop = this.deps.now() - Date.parse(w.droppedAt ?? w.since)
    if (sinceDrop < due) { this.schedule(rec.claudeSessionId, due - sinceDrop); return }
    await this.resume(rec, { ...w, dropTries: tries + 1 }, false)
  }

  private async resume(rec: SessionRecord, w: SessionEndpointWait, blind: boolean): Promise<void> {
    const sid = rec.claudeSessionId
    const next: SessionEndpointWait = {
      ...w, state: 'resumed', resumedAt: new Date(this.deps.now()).toISOString(),
      resumes: blind ? w.resumes : w.resumes + 1,
    }
    // Only over the wait this tick read: a message that came in during the probe closed it, and a
    // closed wait is never brought back with a continue behind that message.
    if (!(await this.swap(sid, w, next))) {
      log.session.info('endpoint wait: changed during the probe, no continue', { sessionId: sid, taskId: rec.taskId })
      return
    }
    // A person may have stopped it, or closed its task, while the probe ran.
    const off = await this.deps.holdsOff((await this.deps.getSession(sid)) ?? rec)
    if (off) { await this.end(sid, off); return }
    log.session.info('endpoint wait: endpoint answers, continuing the turn', {
      sessionId: sid, taskId: rec.taskId, host: w.host, url: w.url, blind, resumes: next.resumes,
    })
    this.deps.note(sid, rec.taskId, w.cause === 'outdated'
      ? `Claude Code on ${w.where} is ${w.installed} now, new enough for this session's model: Walnut restarted the session on it and continues the turn it refused.`
      : w.cause === 'dropped'
      ? `Trying the turn again on ${w.where}: its connection to the model endpoint dropped mid-request.`
      : blind
      ? `Trying the model endpoint again on ${w.where}: continuing the turn it cut off.`
      : `The model endpoint${w.url ? ` ${w.url}` : ''} on ${w.where} answers again: continuing the turn it cut off.`)
    // A continue that started no turn (the host asleep) is tried again on the next probe: it goes
    // onto the one still queued, never a copy beside it (2026-12-14, 6 copies of one wake on a
    // sleeping host). One that ran is gone from the queue, so the next continue is a new row.
    const messageId = await this.rowId(sid, endpointContinueKey(sid, w))
    this.sending.add(sid)
    try {
      await this.deps.send(sid, CONTINUE_TEXT, { source: AUTO_CONTINUE_SOURCE, ...(rec.taskId ? { taskId: rec.taskId } : {}), messageId })
    } finally {
      this.sending.delete(sid)
    }
    this.schedule(sid, this.t.resumeCheckMs)
  }

  /** The row id of a continue of `key`; deps with no queue behind them (tests) get a new one each time. */
  private rowId(sid: string, key: string): Promise<string> {
    return this.deps.wakeRowId ? this.deps.wakeRowId(sid, key) : Promise.resolve(eventRowId(key))
  }

  /** Write `next` only while the record still holds the wait `seen` (same state, same start). */
  private async swap(sid: string, seen: SessionEndpointWait | undefined, next: SessionEndpointWait): Promise<boolean> {
    let wrote = false
    await this.deps.patchWait(sid, (cur) => {
      const same = seen ? !!cur && cur.since === seen.since && cur.state === seen.state : !cur || cur.state === 'gave_up'
      if (!same) return cur ?? null
      wrote = true
      return next
    })
    return wrote
  }

  private async giveUp(rec: SessionRecord, w: SessionEndpointWait, why: 'time' | 'resumes'): Promise<void> {
    const sid = rec.claudeSessionId
    const gave: SessionEndpointWait = { ...w, state: 'gave_up', gaveUpAt: new Date(this.deps.now()).toISOString(), gaveUpWhy: why }
    // onUnreachable passes the wait it is about to write; tick passes the one it read.
    if (!(await this.swap(sid, rec.endpointWait && rec.endpointWait.state !== 'gave_up' ? rec.endpointWait : undefined, gave))) return
    const words = endpointGaveUpWords(gave)
    log.session.warn('endpoint wait: gave up', { sessionId: sid, taskId: rec.taskId, host: w.host, url: w.url, why })
    await this.deps.gaveUp(rec, gave, words).catch((err) => {
      log.session.warn('endpoint wait: give-up hand-back failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    })
  }
}

/** The key of a continue of one wait: the session and the wait's first failure (`since`). */
export function endpointContinueKey(sid: string, w: Pick<SessionEndpointWait, 'since'>): string {
  return wakeKey('endpoint', sid, w.since)
}

// ── Wiring ──

let instance: EndpointWaiter | null = null
let testProbe: EndpointWaitDeps['probe'] | null = null
let testCliVersion: EndpointWaitDeps['cliVersion'] | null = null
let testTiming: Partial<EndpointWaitTiming> | null = null

/** Test-only: answer probes and the installed version without a daemon, and run on a shorter clock (set before the server starts). */
export function __setEndpointWaitForTesting(opts: { probe?: EndpointWaitDeps['probe'] | null; cliVersion?: EndpointWaitDeps['cliVersion'] | null; timing?: Partial<EndpointWaitTiming> | null }): void {
  if ('probe' in opts) testProbe = opts.probe ?? null
  if ('cliVersion' in opts) testCliVersion = opts.cliVersion ?? null
  if ('timing' in opts) testTiming = opts.timing ?? null
}

export function getEndpointWaiter(): EndpointWaiter | null { return instance }

/** How long one look at a host's Claude Code serves every session that waits on it. */
const LOOK_SHARED_MS = 25_000

/** One look per host at a time, reused for LOOK_SHARED_MS (32 sessions wait on one update). A failed one is not kept. */
export function sharedLook<T>(look: (host: string) => Promise<T>, now: () => number = Date.now): (host: string) => Promise<T> {
  const kept = new Map<string, { at: number; answer: Promise<T> }>()
  return (host) => {
    const k = kept.get(host)
    if (k && now() - k.at < LOOK_SHARED_MS) return k.answer
    const answer = look(host)
    kept.set(host, { at: now(), answer })
    answer.catch(() => { if (kept.get(host)?.answer === answer) kept.delete(host) })
    return answer
  }
}

function defaultDeps(gaveUp: EndpointWaitDeps['gaveUp']): EndpointWaitDeps {
  return {
    now: () => Date.now(),
    setTimer: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h },
    clearTimer: (h) => clearTimeout(h),
    getSession: async (sid) => (await import('../session-tracker.js')).getSessionByClaudeId(sid),
    // resumeOpen reads only the rows with a wait: never a copy of every row.
    listSessions: async () => judgedHereRecords(await (await import('../session-tracker.js')).listSessionsWhere((s) => !!s.endpointWait)),
    patchWait: async (sid, fn) => {
      // A compare-and-set on the wait alone, as restartLoss is written (sessions/auto-recover-env.ts).
      const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js')
      for (let i = 0; i < 4; i++) {
        const cur = await getSessionByClaudeId(sid)
        if (!cur) return
        const seen = JSON.stringify(cur.endpointWait ?? null)
        const next = fn(cur.endpointWait) ?? undefined
        if (JSON.stringify(next ?? null) === seen) return
        const written = await updateSessionRecordConditionally(sid, { endpointWait: next } as Partial<SessionRecord>,
          (current) => JSON.stringify(current.endpointWait ?? null) === seen, { preserveLastActiveAt: true })
        if (written) return
      }
      throw new Error('endpointWait write kept racing')
    },
    probe: async (host, cwd) => {
      if (testProbe) return testProbe(host, cwd)
      const { probeModelEndpoint, TransferHostOfflineError, TransferServerStoppingError } = await import('../transfer/daemon-transfer-client.js')
      const { DaemonNeedsUpgradeError } = await import('../daemon-file-reader.js')
      try {
        // Its own deadline, inside a move's link wait too: an offline host answers at once.
        const { noLinkWait } = await import('../transfer/link-wait.js')
        const r = await noLinkWait(() => probeModelEndpoint(host, { cwd }))
        return { kind: 'probed', url: r.url, probed: r.probed, reachable: r.reachable, ...(r.error ? { error: r.error } : {}) }
      } catch (err) {
        if (err instanceof DaemonNeedsUpgradeError) return { kind: 'unsupported' }
        // This server is stopping, which says nothing of the host: the check fails as a check (no
        // probeError written, never "offline") and the next boot looks again.
        if (err instanceof TransferServerStoppingError) throw err
        if (err instanceof TransferHostOfflineError) return { kind: 'offline' }
        throw err
      }
    },
    send: async (sid, text, opts) => {
      await noteTurnAttempt(sid, 'endpoint_wait')
      return (await import('../session-message-queue.js')).sendMessageToSession(sid, text, opts)
    },
    cliVersion: testCliVersion ?? sharedLook(async (host) => {
      const { hostClaudeVersion, TransferHostOfflineError, TransferServerStoppingError } = await import('../transfer/daemon-transfer-client.js')
      const { DaemonNeedsUpgradeError } = await import('../daemon-file-reader.js')
      try {
        const { noLinkWait } = await import('../transfer/link-wait.js')
        const version = await noLinkWait(() => hostClaudeVersion(host))
        return { kind: 'read', ...(version ? { version } : {}) }
      } catch (err) {
        if (err instanceof TransferServerStoppingError) throw err
        if (err instanceof TransferHostOfflineError) return { kind: 'offline' }
        if (err instanceof DaemonNeedsUpgradeError) return { kind: 'read' }
        throw err
      }
    }),
    respawn: async (sid) => (await import('../../providers/claude-code-session.js')).sessionRunner.respawnOnNewCli(sid),
    // The learned floor is this machine's own (hosts/claude-cli-outdated.ts): another host's says nothing of it.
    cliRefused: (rec, refusal) => {
      if (!isOwnMachineHost(rec.host)) return
      const asked = `session:${rec.model ?? ''}`
      if (refusal) noteCliVersionRefusal(asked, refusal, { binary: 'session', ...(rec.model ? { ran: rec.model } : {}) })
      else clearCliVersionRefusal(asked)
    },
    wakeRowId,
    note: (sid, taskId, message) => {
      bus.emit(EventNames.SESSION_SYSTEM_EVENT, { sessionId: sid, taskId, variant: 'info' as const, message },
        ['main-ai'], { source: AUTO_CONTINUE_SOURCE, urgency: 'urgent' })
    },
    gaveUp,
    holdsOff: defaultHoldsOff,
  }
}

/** A person stopped the session, it was ended on purpose, its task is closed or gone, or its team was stopped (team_stop on it
 *  or any task above it, which also pauses this wake source: sessions/team-stop.ts). */
async function defaultHoldsOff(rec: SessionRecord): Promise<string | null> {
  const ended = endedOver(rec)
  if (ended) return ended
  if (!rec.taskId) return null
  const { taskStanding, teamStopAbove } = await import('./task-standing.js')
  const asker = { by: 'wait', sessionId: rec.claudeSessionId }
  const { standing, task } = await taskStanding(rec.taskId, asker)
  if (standing !== 'open') return standing === 'gone' ? 'task-gone' : 'task-complete'
  if (task) return await teamStopAbove(task) ? 'team-stopped' : null
  // Not in this host's copy: the leader says whether the team was stopped, which holds the wait and never ends it.
  if ((await taskStanding(rec.taskId, { ...asker, continues: true })).standing !== 'open') return 'team-stopped'
  // The leader took its time: a person's stop meanwhile counts.
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const now = await getSessionByClaudeId(rec.claudeSessionId).catch(() => null)
  return now ? endedOver(now) : null
}

/** Why no wait of Walnut's own continues `rec`: a person stopped it, or another task or Walnut ended it for good
 *  reason (end-cause.ts), which a continue would undo. A machine's end (an idle exit, a restart) is neither, and a
 *  completed task's holds only while the task is closed (asked below): reopened, its session goes on. */
function endedOver(rec: SessionRecord): 'person-stopped' | 'ended-on-purpose' | null {
  if (heldByPersonStop(rec) || endReadsAsPersons(rec)) return 'person-stopped'
  return rec.status_reason === 'expected_teardown' && rec.endCause && rec.endCause.why !== 'task_completed' ? 'ended-on-purpose' : null
}

/** The same check for every wait that continues a session by itself (sessions/usage-limit-wait.ts too). */
export const sessionWaitHoldsOff = defaultHoldsOff

/** Start the waiter (primary only). `gaveUp` raises the session's error card the server owns. */
export function startEndpointWait(opts: {
  gaveUp?: (rec: SessionRecord, words: string) => Promise<void>
  deps?: Partial<EndpointWaitDeps>
} = {}): { stop: () => void; instance: EndpointWaiter } {
  const gaveUp: EndpointWaitDeps['gaveUp'] = async (rec, _wait, words) => {
    if (rec.taskId) {
      const { applySessionPhase } = await import('../phase.js')
      await applySessionPhase(rec.taskId, 'session:error', 'endpoint-wait:gave-up', { sessionId: rec.claudeSessionId, retryOver: true })
    }
    await opts.gaveUp?.(rec, words)
  }
  const waiter = new EndpointWaiter({ ...defaultDeps(gaveUp), ...opts.deps }, testTiming ?? {})
  instance = waiter
  bus.subscribe('session-endpoint-wait', judgedHereOnly(waiter.handleEvent), {
    global: true,
    interest: ['session:result', 'session:send', 'session:message-queued', 'session:deleted'],
  })
  void waiter.resumeOpen().catch(() => 0)
  return {
    stop: () => {
      bus.unsubscribe('session-endpoint-wait')
      waiter.stop()
      if (instance === waiter) instance = null
    },
    instance: waiter,
  }
}
