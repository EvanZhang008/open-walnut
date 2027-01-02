/**
 * A stop or an interrupt of a session here that no primary sends: the cloud companion's while it leads
 * (`leader.control`), and this host's own Walnut server's while the primary is away, whoever leads
 * (`follower.control`, 'follower-control-v1'; replica/away-stops.ts). One way for both:
 *
 *   stop {stopRequestId, requestedAt, by?, force?}   the stop the primary's terminate sends, journaled first
 *                                                    under its own id: the primary records that same stop, as
 *                                                    `by`'s, when it takes the journal. Asked again under the
 *                                                    same id it is the same stop, and noted once
 *   interrupt {actId, requestedAt, person?}          ends the running turn, the process stays
 *                                                    (session-act-core.ts), once by its id
 *
 * Who may ask it is the asker's to check (the companion's route, the host's own route): this holds only
 * that the session is that Walnut's, here, and that the asker may still write when it acts.
 */
import type { FollowerAnswer } from './follower-entry-core.js'
import type { SessionActAnswer } from './session-act-core.js'

const STOP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Cmd = Record<string, unknown>
type Lost = { errorKind: string; error: string } | null
/** A session of another engine (engine-direct.ts): its worker is ended, no process of the session registry. */
interface EngineSession { sid: string; home: string; runtimeId: string }

export interface SessionControlDeps<E extends EngineSession> {
  engineOf(sid: string): E | null | undefined
  stopEngine(row: E, stopRequestId: string): Promise<{ ok: true; fields: Record<string, unknown> } | { ok: false; error: string; errorKind?: string }>
  holdsLiveProcess(id: string): boolean
  /** It keeps scheduled jobs: it stops only when the asker confirms. */
  cronActive(sid: string): boolean
  /** Who spawned it says another Walnut may not stop it (daemon-session-stop.ts stopOwnerRefusal). */
  ownerRefusal(sid: string, stop: Cmd): { reason: string; detail?: string } | null
  /** The last stop of it the primary has not taken (offline-host-core.ts). */
  pendingStopOf(home: string, sid: string): string | undefined
  noteStop(home: string, sid: string, stop: { id: string; requestedAt: string; by: string | undefined; idle: boolean }): void
  /** The process manager's own `stop` command (daemon-session-stop.ts askStop). */
  stop(cmd: Cmd): Promise<FollowerAnswer>
  interrupt(home: string, sid: string, cmd: Cmd, lost?: () => Lost): Promise<SessionActAnswer>
  /** A person's words went in after their interrupt (session-act-core.ts): the session no longer waits for them. */
  spoke(home: string, sid: string): void
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

const ok = (result: Record<string, unknown>): FollowerAnswer => ({ ok: true, result })
const no = (error: string, errorKind?: string): FollowerAnswer => ({ ok: false, error, ...(errorKind ? { extra: { errorKind } } : {}) })

export function createSessionControl<E extends EngineSession>(deps: SessionControlDeps<E>) {
  /** `via`: the command it came by, for its words and the log. */
  async function stop(home: string, sid: string, cmd: Cmd, via: string): Promise<FollowerAnswer> {
    const id = typeof cmd.stopRequestId === 'string' && STOP_ID.test(cmd.stopRequestId) ? cmd.stopRequestId : ''
    const requestedAt = typeof cmd.requestedAt === 'string' && cmd.requestedAt.length <= 40 && Number.isFinite(Date.parse(cmd.requestedAt)) ? cmd.requestedAt : ''
    // Who asked, as the asker says it; an older companion says nothing, and the server records that it is not known.
    const by = typeof cmd.by === 'string' && cmd.by.length <= 300 ? cmd.by : undefined
    if (!id || !requestedAt) return no(`${via}: a stop needs stopRequestId and requestedAt`, 'bad_request')
    const note = (processId: string) => {
      if (deps.pendingStopOf(home, sid) !== id) deps.noteStop(home, sid, { id, requestedAt, by, idle: !deps.holdsLiveProcess(processId) })
      deps.log('info', `${via}: stopping a session`, { sid, epoch: cmd.epoch, stopRequestId: id, by })
    }
    const engine = deps.engineOf(sid)
    if (engine) {
      note(engine.runtimeId)
      const r = await deps.stopEngine(engine, id)
      return r.ok ? ok(r.fields) : no(r.error, r.errorKind)
    }
    // As the Mac's terminate: a session that keeps scheduled jobs stops only when the user confirms.
    if (cmd.force !== true && deps.cronActive(sid)) return no(`${via}: this session owns scheduled jobs; confirm the stop`, 'cron_owner')
    // Asked for, by whoever `by` names, and not a reaper's (stop-provenance.ts: what 'human' says here, as the
    // Mac's own stops do); the session is this Walnut's (its caller looked at ownerOf).
    const ask = { sid, reason: 'user', home, initiator: 'human', stopRequestId: id }
    const refusal = deps.ownerRefusal(sid, ask)
    if (refusal) return ok({ stopped: false, ...refusal })
    note(sid)
    return deps.stop(ask)
  }

  /** `lost`: what the asker lost since (the lead, the primary being away), read where the interrupt acts. */
  async function interrupt(home: string, sid: string, cmd: Cmd, via: string, lost?: () => Lost): Promise<FollowerAnswer> {
    const r = await deps.interrupt(home, sid, cmd, lost)
    return r.ok ? ok(r.fields) : no(`${via}: ${r.error}`, r.errorKind)
  }

  return { stop, interrupt, spoke: deps.spoke }
}

export type SessionControl = ReturnType<typeof createSessionControl>
