import { randomUUID } from 'node:crypto'
import { keepStoreWork } from '../../lib/kept-work.js'
import { clause } from '../../utils/format.js'
import type { SessionRecord } from '../types.js'
import { describeStopRefusal, STOP_NOT_SENT_NO_OWNERSHIP_CHECK, stopProvenance } from './stop-provenance.js'
import { STOP_REFUSED_LEAVES, stopRefusalOf } from './stop-refusals.js'
import { HOST_LOST_STOP_MAX_MS, hostLostFenceText, hostLostStopError, isHostLostStopError, type HostReach } from './host-lost.js'
import { leaveParked } from '../queue-held-spans.js'
import { cliHostOf, thisHostKey } from './session-row-owner.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { isSwitchStop, overOf } from './switch-stop.js'
import { endCauseOf, endStamp, isPersonsEnd, outranks, type EndCause } from './end-cause.js'
import { pressIsAbout, startOf, type Moment } from './stop-press.js'
import type { AwayWork } from './away-work.js'
import { acpWorkerReplyAlive, statusReplyAlive } from '../../providers/daemon-status-reply.js'

type StopRequest = NonNullable<SessionRecord['stopRequest']>

/** What a settled request keeps of the one that was asked. */
const asked = (request: StopRequest): Pick<StopRequest, 'id' | 'requestedAt' | 'by' | 'why' | 'over'> => ({
  id: request.id, requestedAt: request.requestedAt, ...(request.by ? { by: request.by, why: request.why } : {}),
  ...(request.over !== undefined ? { over: request.over } : {}),
})

/** It reads as stopped here while its host is lost. */
const stoppedAsLost = (record: SessionRecord | null): boolean => !!record?.hostLost && !record.hostLost.endedAt

/** `waiting`, asked for once more by `cause` at `at`: a person's word stays the last one's over Walnut's. */
function askedAgain(waiting: StopRequest, cause: EndCause | undefined, at: string): StopRequest {
  const before = waiting.again
  const kept = before && (!cause || (before.by && outranks({ by: before.by, why: before.why ?? 'unknown' }, cause)))
  return { ...waiting, again: { at, ...(kept ? { by: before.by, why: before.why } : cause ? { by: cause.by, why: cause.why } : {}) } }
}

export class SessionStopSupersededError extends Error {
  readonly code = 'SESSION_STOP_SUPERSEDED'
  readonly status = 409
}

export function isSessionStopSuperseded(error: unknown): error is SessionStopSupersededError {
  return error instanceof Error && 'code' in error && error.code === 'SESSION_STOP_SUPERSEDED'
}

export interface SessionStopConnection {
  connected: boolean
  send(command: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  /** Daemon capabilities from hello; decides the stop's ownership fields (stop-provenance.ts). */
  hasCapability?(cap: string): boolean
}

/**
 * The process that works now, started after the stop its host answers for was carried out there. `ended`: it has
 * ended since, by itself, so the session stopped and that older stop is not how.
 */
export interface WorksSince { pid?: number; ended?: true }

export interface SessionStopDeps {
  get(sid: string): Promise<SessionRecord | null>
  save(sid: string, updates: Partial<SessionRecord>): Promise<SessionRecord>
  /** `since`: the stop is done and the session works again, so the record keeps saying that it runs. */
  confirm(sid: string, request: StopRequest, since?: WorksSince): Promise<SessionRecord | null>
  pending(host: string): Promise<SessionRecord[]>
  /** Every pending stop, on any host (startup arms their deadlines). */
  pendingAll?(): Promise<SessionRecord[]>
  /** Sets the waiting rows aside; the ids of those that were in line (not on their way, not held for the turn's end). */
  park(sid: string): Promise<void | string[]>
  /**
   * Put back what a stop's park set aside. Withdrawn: every row parked under the stop's reason since
   * `since`. Refused (`rows`): only `rows.ids`, and send them; `rows.from` is the fence before the stop,
   * whose other waiting rows follow to `fence`.
   */
  unpark?(sid: string, since: string, fence: string, rows?: { ids: readonly string[]; from: string | null }): Promise<void>
  /** The stop that put the mark `hold` on the session (personStop) did not happen: that mark goes, and no other. */
  unhold?(sid: string, hold: string, why: string): Promise<void>
  /** What a mark kept goes out, if none stands now. `rows`: as in unpark, for the fence only. */
  sendHeld?(sid: string, why: string, fence: string, rows?: { from: string | null }): Promise<void>
  /** The link a stop of `sid` on `host` goes over (null: none up). */
  connection(host: string, sid?: string): Promise<SessionStopConnection | null>
  /** Whether what was done while this server was away is known here (away-work.ts), asked before a stop is sent late. Absent: it is. */
  awayWork?(host: string, connection?: SessionStopConnection): Promise<AwayWork>
  /** Whether this server was never away from `host` since `since`, so there is nothing to read. */
  neverAway?(host: string, since: number): Promise<boolean>
  /** Whether a record of the time away that may be of `taskId` still waits unread. */
  awayWorkLeft?(host: string, taskId: string): Promise<boolean>
  /**
   * Whether a host with no live connection answers a fresh connect (host-lost.ts). Absent:
   * no probe, the stop waits for the host as before.
   */
  probe?(host: string): Promise<HostReach>
  /** Its host could not be reached: the session is stopped here, its stop kept pending for the host. */
  lost?(sid: string, request: StopRequest, hostLost: NonNullable<SessionRecord['hostLost']>, extra?: Partial<SessionRecord>): Promise<SessionRecord | null>
  /**
   * The session is stopped, its CLI ended or given up on: what only that process held is kept. Runs
   * before the asker lets go of the session, on every way a stop settles (a retry, a reconnect).
   */
  ended?(sid: string): Promise<void>
  changed(record: SessionRecord): void
  /** The session works again on its host behind a stop that is done: look at it and attach, as a reconnect does. */
  worksOn?(record: SessionRecord): void
  /** Run `fn` after `ms` (tests drive their own clock); returns a cancel. */
  schedule?(fn: () => void, ms: number): () => void
}

/**
 * A stop the host did not confirm is sent again on these delays while it stays
 * pending, then only when the host reconnects (flush). 2026-11-03: a stop whose
 * CLI exited while a child of it still held the process group was answered
 * "process identity changed", and with the Mac's own host never reconnecting,
 * nothing asked again: every send and restart of that session was refused with
 * "awaiting host confirmation" for good, though one more stop confirmed it.
 */
export const STOP_RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 300_000]

/**
 * Every stop ends with a result (listed in tests/core/sessions/lifecycle-waits-ratchet.test.ts).
 * A host that refuses it (stop-refusals.ts) fails it at that answer: it is never asked again.
 * A host that answered every try without confirming fails it once the tries are used up:
 * `state: 'failed'` with the reason, and the session takes messages again (a stop the host
 * refused would otherwise block it for good). A host that was offline keeps it pending,
 * sent again when the host comes back (flush), for at most STOP_OFFLINE_MAX_MS from the ask;
 * then it fails the same way.
 */
export const STOP_OFFLINE_MAX_MS = 24 * 60 * 60_000
export const STOP_HOST_UNAVAILABLE = 'Host unavailable; waiting for stop confirmation'

/**
 * A stop that is over, or may be, is not sent, but its host did not say whether the session runs, so the
 * record cannot say it either: the host is asked again, after 5 s, then twice as long each time up to 5
 * minutes. It ends with an answer, with a press of Stop (sent at once), or after STOP_LOOKS_MAX asks (about
 * an hour and a half) as failed with that reason. A link that goes takes the count along: the host's next connect starts it anew.
 */
export const STOP_HOST_SILENT = 'The host did not say whether the session still runs'
export const STOP_LOOKS_MAX = 20
let firstLookMs = 5_000
const LOOK_MAX_MS = 300_000
/** Tests only: a shorter first wait (null: the real one). */
export function _setFirstStopLookForTesting(ms: number | null): void { firstLookMs = ms ?? 5_000 }

/** Nothing was stopped: what the press was about goes on with newer work, or it cannot be told whether it does. */
export const STOP_OVERTAKEN = 'Not stopped: the session was given new work after this stop was asked, so it works on. Stop it again to end that work.'
export const STOP_UNCLEAR = 'Not stopped: the session was given new work at about the time this stop was asked, and which came first cannot be told. Stop it again if it should end.'

export function stopFailedText(lastError: string | undefined, tries: number): string {
  return `The host did not confirm the stop after ${tries} ${tries === 1 ? 'try' : 'tries'}`
    + `${lastError ? ` (last answer: ${lastError})` : ''}. The session takes messages again; stop it again if it is still running.`
}

/** A stop that is only a switch's (switch-stop.ts): one a person asked for too, before the switch or after, is never the switch's to withdraw. */
export const onlySwitchStop = (stop: StopRequest): boolean => isSwitchStop(stop) && !isPersonsEnd(endCauseOf(stop))

export class SessionStopCoordinator {
  private readonly pending = new Map<string, Promise<unknown>>()
  /**
   * What each pending stop set aside, by its id: the rows that were in line and the fence they had, so
   * a refusal puts back exactly those. In memory: after a restart they stay aside for the person.
   */
  private readonly asides = new Map<string, { from: string | null; ids: string[] }>()
  /** Pending stops waiting for their next try: the try it is, and its cancel. */
  private readonly retries = new Map<string, { attempt: number; armed: boolean; cancel: () => void }>()

  constructor(private readonly deps: SessionStopDeps) {}

  private async serial<T>(sid: string, work: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(sid) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(work)
    this.pending.set(sid, next)
    try { return await next }
    finally { if (this.pending.get(sid) === next) this.pending.delete(sid) }
  }

  /**
   * Resolves once the stop work of `sid` on its way now (a try and its confirm) is done; never
   * rejects. A process exit that comes while a stop is pending is judged after it, since that try's
   * confirm may write the person's end (claude-code-session.ts sayExitTurnEnd).
   */
  async settled(sid: string): Promise<void> {
    await this.pending.get(sid)?.catch(() => {})
  }

  async fence(sid: string): Promise<string | null> {
    const record = await this.deps.get(sid)
    if (record?.stopRequest?.state === 'pending') {
      throw new SessionStopSupersededError(record.hostLost && !record.hostLost.endedAt ? hostLostFenceText(record) : 'Session stop is awaiting host confirmation')
    }
    return record?.stopRequest?.id ?? null
  }

  /** The newest stop, one still waiting for its host included. Its id fences a row that no send of this session waits on: one that stop sets aside, or one that goes on with the task (switch-stop.ts). */
  async lastStop(sid: string): Promise<StopRequest | null> {
    return (await this.deps.get(sid))?.stopRequest ?? null
  }

  async dispatch<T>(sid: string, fence: string | null, send: () => Promise<T>): Promise<T> {
    return this.serial(sid, async () => {
      if (await this.fence(sid) !== fence) throw new SessionStopSupersededError('Session delivery was superseded by a stop request')
      return send()
    })
  }

  /**
   * `cause`: who asks and why, kept on the request, so a try made later still writes the end as theirs. `mark`: puts
   * the session on hold for the person's word, or finds it there, and answers the id of what this press put there.
   * `pressId`: the id a new request takes (a UUID); one that still waits keeps its own.
   */
  async request(sid: string, cause: EndCause, mark?: () => Promise<string | undefined>, pressId?: string): Promise<StopRequest> {
    const at = new Date().toISOString()
    return this.serial(sid, async () => {
      // In its turn: the stop before this one may have failed meanwhile, and taken the mark both relied on.
      const hold = await mark?.()
      const current = await this.deps.get(sid)
      if (!current) throw new Error('Session not found')
      const waiting = current.stopRequest?.state === 'pending' ? current.stopRequest : undefined
      // A person who presses Stop while another's stop still waits for its host makes that stop theirs, as a
      // task's stop does over one of Walnut's own.
      const held = waiting && endCauseOf(waiting)
      const theirs = !!held && !!cause && outranks(cause, held)
      // A switch's stop names those before it (switch-stop.ts): one still waiting is the switch's from here
      // on. A person's Stop over a switch's is a Stop again.
      const over = cause?.why !== 'session_replaced' ? undefined : waiting?.over ?? overOf(current.stopRequest)
      const stopRequest: StopRequest = waiting
        ? { ...askedAgain(waiting, cause, at), ...(theirs ? { by: cause.by, why: cause.why, over: undefined } : {}), ...(over !== undefined ? { over } : {}), ...(hold ? { hold } : {}) }
        : { ...(over !== undefined ? { over } : {}), ...(hold ? { hold } : {}), id: pressId ?? randomUUID(), requestedAt: at, state: 'pending', ...(cause ? { by: cause.by, why: cause.why } : {}) }
      if (current.stopRequest?.id !== stopRequest.id) this.asides.set(stopRequest.id, { from: current.stopRequest?.id ?? null, ids: [] })
      const record = await this.deps.save(sid, { stopRequest })
      this.deps.changed(record)
      return this.settle(sid, await this.deliver(record, undefined, 'now'))
    })
  }

  /**
   * The host carried `done` out before, and it was asked for again since for what works there now: that is a stop
   * of its own, under a new id, in the place of the one that is done. Written before it is sent, so a restart keeps it.
   */
  private async stopWhatRunsNow(sid: string, done: StopRequest, connection?: SessionStopConnection): Promise<StopRequest> {
    const { again } = done
    const next: StopRequest = { ...asked(done), id: randomUUID(), requestedAt: again?.at ?? new Date().toISOString(), state: 'pending', ...(done.hold ? { hold: done.hold } : {}), ...(again?.by ? { by: again.by, why: again.why } : {}) }
    this.asides.delete(done.id)
    this.asides.set(next.id, { from: done.id, ids: [] })
    this.retries.get(sid)?.cancel()
    this.retries.delete(sid)
    const record = await this.deps.save(sid, { stopRequest: next })
    this.deps.changed(record)
    return this.deliver(record, connection)
  }

  /**
   * A stop sent later than it was asked (a retry, a host that came back): by what it is about (stop-press.ts). One
   * that is over is not sent: a host that never got it, or one of an older build, would end what was given since.
   * `looked`: the caller has the session looked at itself.
   */
  private async deliverLate(record: SessionRecord, connection?: SessionStopConnection, opts: { noLink?: boolean; looked?: () => void } = {}): Promise<StopRequest> {
    const about = pressIsAbout(record.stopRequest!)
    const says: { since?: WorksSince } = {}
    const conn = opts.noLink ? null : connection ?? (about === 'sent' ? undefined : await this.deps.connection(cliHostOf(record), record.claudeSessionId))
    const request = about === 'sent' || !conn?.connected
      ? await this.deliver(record, conn, 'late', says)
      : await this.leave(record, about, await worksThere(conn, record), says)
    if (says.since) opts.looked ? opts.looked() : this.deps.worksOn?.(record)
    return request
  }

  /** `record`'s stop is not sent, and ends with what is true of the session. `says.since`: it works on. */
  private async leave(record: SessionRecord, about: 'over' | 'unclear', now: { alive: boolean | null; pid?: number }, says: { since?: WorksSince }): Promise<StopRequest> {
    const sid = record.claudeSessionId
    const request = record.stopRequest!
    if (now.alive === null) return this.stillPending(sid, request, STOP_HOST_SILENT)
    const since: WorksSince | undefined = now.alive ? { ...(now.pid !== undefined ? { pid: now.pid } : {}) }
      // Carried out there, then given work that is over too.
      : about === 'over' && request.doneAt ? { ended: true } : undefined
    const { log } = await import('../../logging/index.js')
    log.session.info('session stop: not sent, the session was given new work since it was asked', { sessionId: sid, stopRequestId: request.id, about, carriedOut: request.doneAt, works: now.alive })
    // Over on its host, or nothing runs any more: done, and what waited here from before it stays aside.
    if (!since || (request.doneAt && about === 'over')) {
      await this.deps.park(sid)
      const updated = await this.confirmed(sid, request, since)
      if (updated) says.since = since
      return updated?.stopRequest ?? (await this.deps.get(sid))?.stopRequest ?? request
    }
    return this.notStopped(sid, request, about, since, says)
  }

  /**
   * `request` did not happen, so nobody's messages wait for a word on account of it. Before the record says so:
   * a server that ends in between tries the stop again, and never keeps a hold with no stop behind it.
   */
  private async unhold(sid: string, request: StopRequest, why: string): Promise<void> {
    if (request.hold) await this.deps.unhold?.(sid, request.hold, why)
  }

  /** The press ended nothing and the session works on: failed with why, so it takes messages again, and never said to be lost or stopped. */
  private async notStopped(sid: string, request: StopRequest, about: 'over' | 'unclear', since: WorksSince, says: { since?: WorksSince }): Promise<StopRequest> {
    const failed: StopRequest = { ...asked(request), state: 'failed', failedAt: new Date().toISOString(), error: about === 'over' ? STOP_OVERTAKEN : STOP_UNCLEAR }
    await this.unhold(sid, request, 'the stop ended nothing: the session works on')
    let updated = await this.deps.confirm(sid, failed, since)
    if (updated?.hostLost && !updated.hostLost.endedAt) updated = await this.deps.save(sid, { hostLost: undefined }).catch(() => updated)
    if (updated) { says.since = since; this.deps.changed(updated); await this.deps.sendHeld?.(sid, 'the stop ended nothing', request.id, this.asides.get(request.id)) }
    return updated?.stopRequest ?? (await this.deps.get(sid))?.stopRequest ?? failed
  }

  /**
   * The session was given work at `at` without this server, as a journal of the time away says (a start its host
   * made, a person's message): a stop that waits is judged against it. `slackMs`: how far off the time may be.
   */
  async noteWork(sid: string, atMs: number, slackMs: number | undefined): Promise<void> {
    if (!Number.isFinite(atMs) || (await this.deps.get(sid))?.stopRequest?.state !== 'pending') return
    await this.serial(sid, async () => {
      const request = (await this.deps.get(sid))?.stopRequest
      const known = Date.parse(request?.work?.at ?? '')
      // The same message told twice: by the way that knows how far the two clocks are apart.
      if (request?.state !== 'pending' || known > atMs || (known === atMs && (request.work!.slackMs !== undefined || slackMs === undefined))) return
      await this.deps.save(sid, { stopRequest: { ...request, work: { at: new Date(atMs).toISOString(), ...(slackMs !== undefined ? { slackMs } : {}) } } })
    })
  }

  /**
   * The stop `id` was in the journal of its host, which carried it out while this server was away, and that
   * journal is read: it ends now, by what the same journal says came after it. `looked`: the session works on.
   * `from`: the stop it took the place of, which the rows in line are fenced by.
   */
  settleDrained(sid: string, id: string, looked: () => void, from: string | null = null): Promise<void> {
    return this.serial(sid, async () => {
      const current = await this.deps.get(sid)
      if (current?.stopRequest?.state !== 'pending' || current.stopRequest.id !== id) return
      // A host that refuses it after all gives back what waited here, and what the stop before it had set aside.
      if (!this.asides.has(id)) {
        const before = from ? this.asides.get(from) : undefined
        if (from) this.asides.delete(from)
        this.asides.set(id, before ?? { from, ids: [] })
      }
      this.settle(sid, await this.deliverLate(current, undefined, { looked }))
    })
  }

  /** The host carried `request` out: the record says so, and what only the ended process held is kept. */
  private async confirmed(sid: string, request: StopRequest, since?: WorksSince): Promise<SessionRecord | null> {
    const settled: StopRequest = { ...asked(request), state: 'confirmed' }
    let updated = await (since ? this.deps.confirm(sid, settled, since) : this.deps.confirm(sid, settled))
    // A lost session's host came back and ended it: the record says so.
    if (updated?.hostLost && !updated.hostLost.endedAt) {
      updated = await this.deps.save(sid, { hostLost: { ...updated.hostLost, endedAt: new Date().toISOString() } }).catch(() => updated)
      const { log } = await import('../../logging/index.js')
      log.session.info('host lost: its host came back and ended the session', { sessionId: sid, host: updated?.hostLost?.host })
    }
    if (updated) { await this.deps.ended?.(sid); this.deps.changed(updated) }
    return updated
  }

  /** After a try: a stop still pending is tried again later (STOP_RETRY_DELAYS_MS), one that settled is done. */
  private settle(sid: string, request: StopRequest): StopRequest {
    const held = this.retries.get(sid)
    if (request.state !== 'pending') {
      this.asides.delete(request.id)
      held?.cancel()
      this.retries.delete(sid)
      return request
    }
    // Its host could not be reached: nothing to try until it reconnects (flush), only the deadline.
    if (isHostLostStopError(request.error)) {
      // Stopped here: a refusal of the host that comes back sends nothing the person's Stop set aside.
      this.asides.delete(request.id)
      if (held?.armed && held.attempt >= STOP_RETRY_DELAYS_MS.length) return request
      held?.cancel()
      this.armOfflineDeadline(sid, request, STOP_RETRY_DELAYS_MS.length)
      return request
    }
    if (held?.armed) return request
    const attempt = held?.attempt ?? 0
    const silent = request.error === STOP_HOST_SILENT
    const schedule = this.deps.schedule ?? ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return () => clearTimeout(t)
    })
    if (attempt >= (silent ? STOP_LOOKS_MAX : STOP_RETRY_DELAYS_MS.length)) {
      // Tries used up on a host that answered: the stop fails now.
      if (request.error !== STOP_HOST_UNAVAILABLE) {
        this.retries.delete(sid)
        void this.fail(sid, request.id, attempt + 1)
        return request
      }
      // An offline host: its reconnect sends it again (flush, which starts the tries over),
      // and the deadline fails it if the host never came back.
      this.armOfflineDeadline(sid, request, attempt)
      return request
    }
    const entry = { attempt: attempt + 1, armed: true, cancel: () => {} }
    this.retries.set(sid, entry)
    entry.cancel = schedule(() => {
      if (this.retries.get(sid) !== entry) return
      if (homeWritesStopped()) return
      void this.again(sid, request.id, entry).catch(() => {})
    }, silent ? Math.min(firstLookMs * 2 ** attempt, LOOK_MAX_MS) : STOP_RETRY_DELAYS_MS[attempt]!)
    return request
  }

  /** The next try of `id`. What was done while this server was away is read first, and not in the session's line: a press meanwhile is sent at once. */
  private async again(sid: string, id: string, entry: { attempt: number; armed: boolean; cancel: () => void }): Promise<void> {
    const before = await this.deps.get(sid)
    const known = before ? await this.knownForRetry(before) : 'known'
    await this.serial(sid, async () => {
      if (this.retries.get(sid) !== entry) return
      const current = await this.deps.get(sid)
      if (current?.stopRequest?.state !== 'pending' || current.stopRequest.id !== id) { this.retries.delete(sid); return }
      // Sent by the look at its host that the reading asked for (away-work.ts); only the deadline runs here.
      if (known === 'unread') { this.armOfflineDeadline(sid, current.stopRequest, entry.attempt, Date.now()); return }
      entry.armed = false
      this.settle(sid, await this.deliverLate(current, undefined, { noLink: known === 'no_link' }))
    })
  }

  /** A try that failed on a link that stayed up is the common case: the next one waits for no journal. */
  private async knownForRetry(record: SessionRecord): Promise<AwayWork> {
    const host = cliHostOf(record)
    const request = record.stopRequest
    if (request && await this.deps.neverAway?.(host, Date.parse(request.again?.at ?? request.requestedAt))) return 'known'
    const read = await (this.deps.awayWork?.(host) ?? 'known')
    return read === 'known' && await this.workLeft(record) ? 'unread' : read
  }

  /** Whether a journal of the time away still keeps a record that may be of `record`'s task. */
  private async workLeft(record: SessionRecord): Promise<boolean> {
    return !!record.taskId && !!await this.deps.awayWorkLeft?.(cliHostOf(record), record.taskId)
  }

  private armOfflineDeadline(sid: string, request: StopRequest, attempt: number, asked = Date.parse(request.requestedAt)): void {
    const schedule = this.deps.schedule ?? ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return () => clearTimeout(t)
    })
    const max = isHostLostStopError(request.error) ? HOST_LOST_STOP_MAX_MS : STOP_OFFLINE_MAX_MS
    const left = Number.isFinite(asked) ? Math.max(0, asked + max - Date.now()) : 0
    const entry = { attempt, armed: true, cancel: () => {} }
    this.retries.set(sid, entry)
    entry.cancel = schedule(() => {
      if (this.retries.get(sid) !== entry) return
      if (homeWritesStopped()) return
      this.retries.delete(sid)
      void this.fail(sid, request.id, attempt + 1)
    }, left)
  }

  /**
   * At startup: every stop still pending gets its deadline back, counted from its ask (the
   * retries were in memory). A host that connects sends it again (flush) and starts the tries over.
   */
  async resumeDeadlines(): Promise<number> {
    const records = await this.deps.pendingAll?.() ?? []
    let n = 0
    for (const record of records) {
      const sid = record.claudeSessionId
      const request = record.stopRequest
      if (request?.state !== 'pending' || this.retries.has(sid)) continue
      this.armOfflineDeadline(sid, request, STOP_RETRY_DELAYS_MS.length)
      n++
    }
    return n
  }

  /** Every stop that waits for `host`, sent late: each once what was done while this server was away is known. */
  async flush(host: string, connection?: SessionStopConnection): Promise<void> {
    // Kept (src/lib/kept-work.ts): nobody awaits a host's connect; only the read, as each delivery waits on the host.
    let known: AwayWork | undefined
    for (const record of await keepStoreWork(this.deps.pending(host))) {
      known ??= await (this.deps.awayWork?.(host, connection) ?? 'known')
      if (known !== 'known') return
      const sid = record.claudeSessionId
      if (await this.workLeft(record)) continue
      await this.serial(sid, async () => {
        const current = await this.deps.get(sid)
        if (current?.stopRequest?.state !== 'pending') return
        // The host is back: its tries start over (an offline wait's deadline goes with them).
        const held = this.retries.get(sid)
        if (held && !held.armed) return
        held?.cancel()
        this.retries.delete(sid)
        this.settle(sid, await this.deliverLate(current, connection))
      })
    }
  }

  /**
   * The asker no longer wants this stop (a switch or move it was for was refused because the
   * CLI still runs: replaced-session.ts). Its tries end, its fence is lifted and the rows its
   * park set aside go back, so the session the task stays on works as before; a later stop
   * request starts afresh. `still`: whether it is the asker's yet; a person who pressed Stop while it
   * waited made it theirs under the same id (request), and it stands. Returns whether it withdrew that pending stop.
   */
  withdraw(sid: string, id: string, why: string, still?: (request: StopRequest) => boolean): Promise<boolean> {
    return this.serial(sid, async () => {
      const current = await this.deps.get(sid)
      const request = current?.stopRequest
      if (request?.state !== 'pending' || request.id !== id) return false
      if (still && !still(request)) {
        // Another's stop, which stands; only its asker's own ask on top of it goes.
        if (request.again && still({ ...request, by: request.again.by, why: request.again.why })) await this.deps.save(sid, { stopRequest: { ...request, again: undefined } })
        return false
      }
      // A lost host's stop is the only thing that ends its CLI when it returns: it stays.
      if (current?.hostLost && !current.hostLost.endedAt) return false
      this.retries.get(sid)?.cancel()
      this.retries.delete(sid)
      this.asides.delete(id)
      const withdrawn: StopRequest = { id, requestedAt: request.requestedAt, state: 'failed', error: `Withdrawn: ${why}`, ...(request.over !== undefined ? { over: request.over } : {}) }
      const updated = await this.deps.confirm(sid, withdrawn)
      if (!updated) return false
      await this.deps.unpark?.(sid, request.requestedAt, id)
      this.deps.changed(updated)
      const { log } = await import('../../logging/index.js')
      log.session.info('session stop: withdrawn by its asker; the session takes messages again', { sessionId: sid, stopRequestId: id, why })
      return true
    })
  }

  /**
   * The session's host refused a delivery fenced by `sent` because it holds a settled stop of its
   * own, `host` (its daemon's recorded stop id and when it was recorded, on this server's clock:
   * daemon-cron-runtime.ts settledStopOf, adoptFromRefusal). When this record's own stop was asked
   * for after the host's and never became the host's fence, the host's stop is the last one that
   * took effect: it becomes this record's confirmed stop, so the fence both sides read is one
   * again, and whatever was sent under ours was sent after it. Ours never became the host's fence
   * when it failed or was withdrawn, and also when the host confirmed it without recording it (a
   * stop answered as done because nothing ran for a session another server of this Walnut started:
   * daemon-session-stop.ts, noop): a stop the host did record is its fence, so it refuses nothing
   * fenced by it, and a later one it holds is newer than ours. Never with no stop of ours (the
   * host's could be a person's Stop this server never heard of, after rows it still holds), while
   * one is pending, when the host's stop is the newer, or when the fence moved since `sent`.
   * 2026-12-16: three completion stops were refused by the host, each left a failed
   * stop of a new id on the record, and every send after was refused for hours.
   */
  adoptHostFence(sid: string, sent: string | null, host: { id: string; atMs: number }): Promise<boolean> {
    return this.serial(sid, async () => {
      if (!host.id || !Number.isFinite(host.atMs)) return false
      const current = await this.deps.get(sid)
      const own = current?.stopRequest
      if (!current || !own || own.id !== sent || own.id === host.id || own.state === 'pending') return false
      if (!(Date.parse(own.requestedAt) > host.atMs)) return false
      // requestedAt stays ours: every reader orders stops by this server's own times
      // (cloud-stop-fence.ts newerStop), and the host's stop took effect before it. It ties with
      // the failed stop's: that stop's answer came back before this adoption could run.
      const adopted: StopRequest = { id: host.id, requestedAt: own.requestedAt, state: 'confirmed' }
      const updated = await this.deps.save(sid, { stopRequest: adopted })
      this.deps.changed(updated)
      // The rows sent under our failed stop follow the fence (nothing set them aside); the ones that
      // disagreement refused go back in line, and the queue's next drain sends them.
      const moved = await (await import('../session-queue-park.js')).refenceRows(sid, own.id, host.id).catch(() => null)
      const { log } = await import('../../logging/index.js')
      log.session.warn('session stop: the host holds an older settled stop than this record; adopted, the session takes messages again', {
        sessionId: sid, stopRequestId: host.id, replaced: own.id, replacedError: own.error, rowsRefenced: moved?.moved ?? 0, rowsRequeued: moved?.requeued ?? 0,
      })
      return true
    })
  }

  /**
   * A host's session_stopped answer to a delivery fenced by `sent`: adopts the settled stop it names
   * (adoptHostFence) and returns its id, so the caller sends once more under it; null when there is
   * nothing to adopt (an older daemon names none, or a stop of ours stands). Never throws.
   */
  async adoptFromRefusal(sid: string, sent: string | null | undefined, reply: Record<string, unknown>): Promise<string | null> {
    if (sent === undefined || typeof reply.stoppedAt !== 'string' || typeof reply.stoppedAtMs !== 'number' || typeof reply.hostNowMs !== 'number') return null
    // The host's time on this server's clock: the gap between the clocks, read now, is added (the
    // reply's trip only makes it later, so the rule only gets stricter).
    const host = { id: reply.stoppedAt, atMs: reply.stoppedAtMs + (Date.now() - reply.hostNowMs) }
    return (await this.adoptHostFence(sid, sent, host).catch(() => false)) ? host.id : null
  }

  /** The wait ran out: a stop still pending (the same one) fails with its reason. */
  private fail(sid: string, id: string, tries: number): Promise<void> {
    return this.serial(sid, async () => {
      const current = await this.deps.get(sid)
      const request = current?.stopRequest
      if (request?.state !== 'pending' || request.id !== id) return
      // A lost session the task moved away from: nobody needs its fence lifted, and its host's
      // reconnect must still end it, so its stop stays for that host (host-lost.ts).
      if (current?.archived && current.hostLost && !current.hostLost.endedAt) return
      const failed: StopRequest = { ...asked(request), state: 'failed', error: stopFailedText(request.error, tries) }
      const aside = this.asides.get(id)
      this.asides.delete(id)
      // Stopped here while its host is lost: that stands, and so does its wait for their word.
      const stands = stoppedAsLost(current)
      if (!stands) await this.unhold(sid, request, 'its host never confirmed the stop')
      const updated = await this.deps.confirm(sid, failed)
      if (updated) this.deps.changed(updated)
      if (updated && !stands) await this.deps.sendHeld?.(sid, 'its host never confirmed the stop', id, aside)
      const { log } = await import('../../logging/index.js')
      log.session.warn('session stop: the host never confirmed it; the session takes messages again', { sessionId: sid, stopRequestId: id, tries, lastError: request.error })
    }).catch(() => {})
  }

  /**
   * `when` 'now': the asker's own try, about what works at this moment. `says.since`: the host had carried
   * this stop out before, and what works now was started after it (daemon-session-stop.ts). `connection` null: none is up.
   */
  private async deliver(record: SessionRecord, connection?: SessionStopConnection | null, when: 'now' | 'late' = 'late', says: { since?: WorksSince } = {}): Promise<StopRequest> {
    const sid = record.claudeSessionId
    const request = record.stopRequest!
    const parked = await this.deps.park(sid)
    if (parked?.length) this.asides.get(request.id)?.ids.push(...parked)
    let error: string | undefined
    try {
      const host = cliHostOf(record)
      let conn = connection === undefined ? await this.deps.connection(host, sid) : connection
      if (!conn?.connected && !connection && this.deps.probe && this.deps.lost) {
        // No live link: a fresh connect decides. One that comes up takes the stop now; one
        // that does not makes the session lost here (host-lost.ts), the task free to go on.
        const reach = await this.deps.probe(host)
        // A late one is sent by the flush of that connect, once the host's journal is read.
        if (reach.reachable) conn = when === 'now' ? await this.deps.connection(host, sid) : null
        else return await this.markLost(record, request, host, reach.error)
      }
      // A person's stop names this Walnut, so a daemon that records the session
      // for another Walnut refuses it (owner-home-v1, stop-provenance.ts).
      const provenance = conn?.connected ? stopProvenance(conn, sid, 'human') : null
      if (!conn?.connected) error = STOP_HOST_UNAVAILABLE
      else if (!provenance) return await this.refuse(record, request, STOP_NOT_SENT_NO_OWNERSHIP_CHECK)
      else {
        const askedAt = Date.now()
        const reply = await conn.send('stop', { sid, reason: 'user', stopRequestId: request.id, ...provenance }, 10_000)
        if (reply.ok === true && reply.stopped === true) {
          const since = reply.noop === true && reply.running === true ? { ...(typeof reply.pid === 'number' ? { pid: reply.pid } : {}) } : undefined
          const latest = since ? (await this.deps.get(sid))?.stopRequest : undefined
          if (since && latest?.id === request.id && latest.state === 'pending') {
            const process: Moment | 'untold' = startOf(reply, askedAt) ?? 'untold'
            const about = when === 'now' ? 'sent' : pressIsAbout(latest, process)
            if (about === 'sent') return await this.stopWhatRunsNow(sid, latest, connection ?? undefined)
            if (about === 'unclear') return await this.notStopped(sid, latest, about, since, says)
          }
          const endedSince = when === 'late' && !request.again && reply.noop === true && reply.running === false && reply.ranSince === true
          const after: WorksSince | undefined = since ?? (endedSince ? { ended: true } : undefined)
          const updated = await this.confirmed(sid, request, after)
          if (updated) says.since = after
          return updated?.stopRequest ?? (await this.deps.get(sid))?.stopRequest ?? request
        }
        const refusal = stopRefusalOf(reply)
        if (refusal) return await this.refuse(record, request, refusal)
        error = describeStopRefusal(reply)
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    return this.stillPending(sid, request, error)
  }

  private async stillPending(sid: string, request: StopRequest, error: string | undefined): Promise<StopRequest> {
    const current = await this.deps.get(sid)
    if (current?.stopRequest?.id !== request.id) return current?.stopRequest ?? request
    const pending = { ...request, error }
    const updated = await this.deps.confirm(sid, pending)
    if (updated) this.deps.changed(updated)
    return updated?.stopRequest ?? (await this.deps.get(sid))?.stopRequest ?? request
  }

  /**
   * The host will not stop it: the stop fails with that reason now, so its fence is lifted and the
   * messages it took out of the line go back and are sent (the session runs on). What was held for
   * the turn's end stays aside for the person, as after any Stop.
   */
  private async refuse(record: SessionRecord, request: StopRequest, why: string): Promise<StopRequest> {
    const sid = record.claudeSessionId
    const failed: StopRequest = { ...asked(request), state: 'failed', refused: true, error: `${clause(why)}. ${STOP_REFUSED_LEAVES}` }
    const stands = stoppedAsLost(record)
    if (!stands) await this.unhold(sid, request, 'its host refused the stop')
    const updated = await this.deps.confirm(sid, failed)
    if (updated) {
      const aside = this.asides.get(request.id)
      if (aside) await this.deps.unpark?.(sid, request.requestedAt, request.id, aside)
      else if (!stands) await this.deps.sendHeld?.(sid, 'its host refused the stop', request.id)
      this.deps.changed(updated)
    }
    const { log } = await import('../../logging/index.js')
    log.session.warn('session stop: the host refused it; the session takes messages again', { sessionId: sid, stopRequestId: request.id, why })
    return updated?.stopRequest ?? (await this.deps.get(sid))?.stopRequest ?? failed
  }

  /**
   * The host answers but never confirmed this stop, and its asker waits no longer (a move whose new session's start
   * stayed in doubt: engine-switch-records.ts). The session is stopped here as a lost host's is: no message reaches it,
   * the task is free, and the stop stays owed to the host, sent first when it links. Archived, so a run of tries that
   * ends never opens it to messages again (fail). Returns whether the stop is owed now.
   */
  owe(sid: string, cause: EndCause, why: string): Promise<boolean> {
    const at = new Date().toISOString()
    return this.serial(sid, async () => {
      const current = await this.deps.get(sid)
      if (!current || !this.deps.lost) return false
      const waiting = current.stopRequest?.state === 'pending' ? askedAgain(current.stopRequest, cause, at) : undefined
      if (current.hostLost && !current.hostLost.endedAt) {
        if (waiting) await this.deps.save(sid, { stopRequest: waiting })
        return true
      }
      const stopRequest: StopRequest = waiting
        ?? { id: randomUUID(), requestedAt: at, state: 'pending', by: cause.by, why: cause.why }
      const record = await this.deps.save(sid, { stopRequest, archived: true, archive_reason: 'its start was never confirmed' })
      const request = await this.markLost(record, stopRequest, cliHostOf(record), why)
      this.settle(sid, request)
      return isHostLostStopError(request.error)
    })
  }

  private async markLost(record: SessionRecord, request: StopRequest, host: string, why: string): Promise<StopRequest> {
    const sid = record.claudeSessionId
    const by = request.by
    const pending: StopRequest = { ...request, error: hostLostStopError(host, why) }
    const hostLost = record.hostLost && !record.hostLost.endedAt
      ? record.hostLost
      : { at: new Date().toISOString(), host, why, ...(by ? { by } : {}) }
    // A resume restart recovery still had queued for it would undo the stop once the host is back.
    const loss = record.restartLoss
    const extra: Partial<SessionRecord> = loss && (loss.state === 'pending' || loss.state === 'queued')
      ? { restartLoss: { ...loss, state: 'skipped', reason: 'stopped while its host could not be reached' } } : {}
    const updated = await this.deps.lost!(sid, pending, hostLost, extra)
    if (updated) { await this.deps.ended?.(sid); this.deps.changed(updated) }
    const { log } = await import('../../logging/index.js')
    log.session.warn('host lost: the session is stopped here; its host ends it when it reconnects', { sessionId: sid, taskId: record.taskId, host, why, by })
    return updated?.stopRequest ?? (await this.deps.get(sid))?.stopRequest ?? pending
  }
}

/** Whether anything of the session runs on its host now, asked the way its engine is; null: the host did not say. */
async function worksThere(conn: SessionStopConnection, record: SessionRecord): Promise<{ alive: boolean | null; pid?: number }> {
  const { isAcpEngine } = await import('../agents/engine-registry.js')
  if (isAcpEngine(record.engine) && record.acpRuntimeId) return { alive: acpWorkerReplyAlive(await conn.send('acpState', { sid: record.acpRuntimeId }).catch(() => null)) }
  const reply = await conn.send('status', { sid: record.claudeSessionId }).catch(() => null)
  return { alive: statusReplyAlive(reply), ...(typeof reply?.pid === 'number' ? { pid: reply.pid } : {}) }
}

/**
 * The link a stop of `sid` on `host` goes over. A host's own session (it runs and judges it, the
 * row naming this host's key) is in no pool under that name: the stop goes where its CLI is
 * reached, the session's own link, else this host's follower link (replica/self-host.ts).
 *
 * On a host, its own sessions are stopped over its link to the runtime in this very process (cliHostOf:
 * '__local__'), which nothing opens after a restart until a session is used: it is opened here. Only looked
 * for, a stop asked in that time was told "Host unavailable" however often it was asked, a person's Stop and
 * an engine switch alike.
 */
export async function stopConnectionOf(host: string, sid?: string): Promise<SessionStopConnection | null> {
  const dc = await import('../../providers/daemon-connection.js')
  const { rowOwnedHere, thisHostKey } = await import('./session-row-owner.js')
  if (host === '__local__' && thisHostKey()) return dc.getConnectedDaemonConnection(host) ?? await openOwnLink()
  if (!sid || !host || host !== thisHostKey()) return dc.getConnectedDaemonConnection(host)
  // Only a row this host owns: a copied row naming this host is a session its leader runs here,
  // whose process this host never stops.
  const row = await (await import('../session-tracker.js')).getSessionByClaudeId(sid).catch(() => null)
  if (!rowOwnedHere(row, host)) return null
  const mgr = (await import('../../providers/session-manager.js')).getRegisteredSessionManager(sid) as { liveConnection?: SessionStopConnection | null } | undefined
  return mgr?.liveConnection ?? (await import('../../replica/self-host.js')).selfHostConnection(host) ?? dc.getConnectedDaemonConnection(host)
}

/** How long a stop waits for this host's own link to come up: the runtime is in this process, so it takes milliseconds. */
const OWN_LINK_MS = 3_000

export async function openOwnLink(): Promise<SessionStopConnection | null> {
  const [{ getLocalDaemonConnection }, { within }] = await Promise.all([import('../../providers/local-daemon-dial.js'), import('../session-channel/host-judged-lines.js')])
  return (await within(getLocalDaemonConnection(), OWN_LINK_MS)) ?? null
}

export const sessionStops = new SessionStopCoordinator({
  get: async (sid) => (await import('../session-tracker.js')).getSessionByClaudeId(sid),
  save: async (sid, updates) => (await import('../session-tracker.js')).updateSessionRecord(sid, updates),
  confirm: async (sid, request, since) => {
    const [{ updateSessionRecordConditionally }, { isSnapshotCovered }] = await Promise.all([import('../session-tracker.js'), import('../session-snapshot-gate.js')])
    // Its host's own record says how the session ended, or will: a write of the end over it is dropped whole
    // (session-tracker.ts applyUpdateToSession), with the stop in it, which then read as pending for good.
    const saidByHost = (row: SessionRecord): boolean => isSnapshotCovered(sid) || (row.status_changed_by === 'snapshot' && (row.process_status === 'stopped' || row.process_status === 'error'))
    // Before the record: the session's own object still names the process the stop ended, and writes it back.
    if (since?.pid !== undefined) (await import('../../providers/claude-code-session.js')).sessionRunner.findSessionByClaudeId(sid)?.runsAs(since.pid)
    return updateSessionRecordConditionally(sid, (row) => ({
      stopRequest: request,
      // The session went on after this stop: whoever made it away spoke to it since, or it was started again over it.
      ...(since && row.stopRequest?.doneAt && Date.parse(row.personStop?.at ?? '') <= Date.parse(request.requestedAt) ? { personStop: undefined } : {}),
      ...(since?.ended && saidByHost(row) ? {} : since?.ended ? {
        process_status: 'stopped' as const, pid: undefined, errorMessage: undefined, activity: undefined,
        status_reason: 'daemon_reported_exit' as const, status_changed_by: 'daemon' as const, endCause: undefined,
      } : since ? (since.pid !== undefined ? { pid: since.pid } : {}) : request.state === 'confirmed' ? {
        process_status: 'stopped' as const, pid: undefined,
        errorMessage: undefined, activity: undefined,
        ...endStamp(row, endCauseOf(request)),
      } : {}),
    }), (current) => current.stopRequest?.id === request.id && current.stopRequest.state === 'pending')
  },
  lost: async (sid, request, hostLost, extra) => {
    const { updateSessionRecordConditionally } = await import('../session-tracker.js')
    return updateSessionRecordConditionally(sid, (row) => ({
      ...(extra ?? {}), stopRequest: request, hostLost,
      process_status: 'stopped' as const, pid: undefined, errorMessage: undefined, activity: undefined,
      ...endStamp(row, endCauseOf(request)),
    }), (current) => current.stopRequest?.id === request.id && current.stopRequest.state === 'pending')
  },
  probe: async (host) => (await import('./host-lost.js')).probeHost(host),
  // A host that runs its own sessions carries out their stops itself (session-lifecycle.ts terminateSession).
  // The rows whose CLI `host`'s link reaches (session-row-owner.ts cliHostOf): on a host that runs its
  // sessions, its own rows name its key while its runtime's link is '__local__', so both are read.
  pending: async (host) => {
    const [{ judgedHereRecords }, { listPendingSessionStops }] = await Promise.all([import('./judge-of.js'), import('../session-tracker.js')])
    const own = thisHostKey()
    const rows = await listPendingSessionStops(host)
    if (host === '__local__' && own) rows.push(...await listPendingSessionStops(own))
    return judgedHereRecords(rows).filter((r) => cliHostOf(r) === host)
  },
  pendingAll: async () => (await import('./judge-of.js')).judgedHereRecords(await (await import('../session-tracker.js')).listPendingSessionStops()),
  park: async (sid) => {
    const { getQueue, parkMessages } = await import('../session-message-queue.js')
    const { STOP_PARKED_REASON } = await import('../relay-fates.js')
    const queue = (await getQueue(sid)).filter((message) => message.status !== 'parked')
    // Never one the CLI is being handed: it may have it, and putting it back would send it twice. It leaves
    // the queue when the CLI says it took it (removeTaken), or waits for the person's Retry.
    const ids = queue.filter((message) => message.status === 'pending').map((message) => message.id)
    if (queue.length) await parkMessages(queue, STOP_PARKED_REASON, true)
    // What a person lined up for the turn's end is set aside with the rest.
    await (await import('./queue-after-turn.js')).setAsideAfterTurnHolds(sid)
    return ids
  },
  unpark: async (sid, since, fence, rows) => {
    const { mutateStore } = await import('../session-queue-store.js')
    if (rows) await (await import('../session-queue-park.js')).refenceRows(sid, rows.from, fence)
    // The host refused it and the session runs on: what was held for a word goes too, unless another stop of a person stands.
    const freed = rows && !(await (await import('./person-stop.js')).personStopNow(sid)) ? (await (await import('./cold-hold.js')).releaseColdHolds(sid, 'its host refused the stop')).count : 0
    const only = rows ? new Set(rows.ids) : null
    let back = 0
    const { STOP_PARKED_REASON } = await import('../relay-fates.js')
    await mutateStore((s) => {
      for (const row of s.queues[sid] ?? []) {
        if (row.status !== 'parked' || row.parkedReason !== STOP_PARKED_REASON || (row.parkedAt ?? '') < since) continue
        if (only && !only.has(row.id)) continue
        back++
        row.status = 'pending'
        row.stopFence = fence
        leaveParked(row)
      }
    }, false, true)
    // A withdrawn stop (no `rows`) puts back as before and sends nothing itself: the switch it was for goes on.
    if (!rows || !(back + freed)) return
    // Nothing else starts a session that is between turns: its queue is drained now.
    const [{ bus, EventNames }, record] = await Promise.all([import('../event-bus.js'), import('../session-tracker.js').then((m) => m.getSessionByClaudeId(sid))])
    bus.emit(EventNames.SESSION_SEND, { sessionId: sid, message: '', ...(record?.taskId ? { taskId: record.taskId } : {}) }, ['session-runner'], { source: 'stop-refused' })
  },
  unhold: async (sid, hold, why) => { await (await import('./person-stop.js')).undoPersonStop(sid, why, hold) },
  sendHeld: async (sid, why, fence, rows) => {
    if (await (await import('./person-stop.js')).personStopNow(sid)) return
    // Under the session's fence now: behind the one before, they would read as messages this stop came ahead of.
    if (rows) await (await import('../session-queue-park.js')).refenceRows(sid, rows.from, fence)
    await (await import('./cold-hold.js')).releaseAndSend(sid, why)
  },
  connection: stopConnectionOf,
  awayWork: async (host, connection) => (await import('./away-work.js')).readAwayWork(host, connection),
  neverAway: async (host, since) => (await import('./away-work.js')).neverAwaySince(host, since),
  awayWorkLeft: async (host, taskId) => (await import('./away-work.js')).awayWorkLeft(host, taskId),
  // A first message its CLI never read is in no queue row for `park` to set aside.
  ended: async (sid) => {
    // Taken from the session here; its store is not waited for, so a disk that refuses holds no stop.
    const { sessionRunner } = await import('../../providers/claude-code-session.js')
    void sessionRunner.findSessionByClaudeId(sid)?.keepUnreadStartLine('stopped')
  },
  worksOn: (record) => {
    const host = cliHostOf(record)
    void import('../../providers/daemon-connection.js')
      .then((m) => m.getConnectedDaemonConnection(host)?.lookAgainAt([record.claudeSessionId]))
      // Not looked at: the record says what it said until the host's next snapshot or reconnect.
      .catch(() => {})
  },
  changed: (record) => {
    void import('../session-tracker.js').then(({ emitSessionStatusChanged }) => {
      emitSessionStatusChanged(record, {}, ['*'], { source: 'session-stop' })
    }).catch(() => {})
  },
})
