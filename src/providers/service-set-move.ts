/**
 * The move of this Walnut's sessions on a host from another Walnut's shared daemon to its own
 * service set there (service-set.ts; the experiment host_service_sets). One code path for SSH and
 * host-network links. One move at a time per host; its state is kept on this machine's disk next to
 * the host's other daemon facts, so a leader restart resumes it or cleanly gives it up.
 *
 *   pairing   host network only: the set's own walnut-net is paired over the link as it is
 *             (service-set-net-pair.ts). Not paired: give up before anything is touched.
 *   waiting   wait, at most waitMs (30 min), for a moment when nothing of this Walnut works there:
 *             no session in a turn or with work that outlives its turn (judged from a fresh read
 *             of the host, service-set-move-checks.ts), no host_exec run of its tasks, no command
 *             under way. Then hold this Walnut's work for the host (service-set-hold.ts), wait for
 *             what passed just before the hold, stop its follower there (it could start work by
 *             itself), and look again. A running turn is never stopped. At the bound, or on an
 *             ACP session (its stop cannot be proven): give up, keep everything as it is, report.
 *   holding   this Walnut's triggers and plugin jobs there are emptied first (so no fire there
 *             resumes a session about to stop: review round 2, M-L1) and its bridge there is turned
 *             off (it would dial the companion beside the set's: daemon-leave.ts), each trigger's memory is
 *             taken (its seen items and cursor); each session is judged again and stopped the
 *             normal way, and its CLI proven gone (the daemon's cli.holder: pid and start time);
 *             then this Walnut's offline journal there is drained to empty (M3). Sessions this
 *             leader does not know as its own are never touched. Anything not proven: the shared
 *             daemon gets back what was taken (the link dials it again), the hold is released,
 *             and the try gives up.
 *   flipped   the link is pointed at the set's service (SSH: its runtime dir; net: the set's own
 *             walnut-net endpoint), and the link is dialled again: its hello must name the set.
 *             Then the move is kept as done, the triggers' memory is handed to the set's daemon
 *             before their push (it waits for the release), the held work is released there right
 *             away, and only then the follow-ups run (net: this leader leaves the shared
 *             walnut-net's list; review round 2, X1: run before the release, its own command
 *             waited for the release that waited for it). The stopped sessions resume there on
 *             their next message (--resume, as after any stop).
 *   done      the leader no longer speaks for its home on the shared daemon; that daemon, its
 *             launcher and its boot item are left exactly as they are (the other Walnut's).
 *   reverted  the set's service did not answer in time: the link is pointed back, dialled again,
 *             the held work released there, reported, and the move tried again later.
 *   gave_up   the wait ran out, or something was not proven: nothing flipped, reported, tried later.
 *
 * Failures in a row back off (the retry wait doubles, up to a day) and end after MOVE_MAX_TRIES with
 * a notice that says so; an update that names the set again tries anew.
 *
 * A record found at start: 'waiting' or 'holding' (the hold lived in the old process only) waits
 * again from the same start; 'flipped' while the link reaches the shared daemon is pointed back
 * first (the flip did not hold) and starts over; 'flipped' while it reaches the set is settled as
 * done (settleMove). Pure: every effect is a dependency (service-set-move-link.ts builds them).
 *
 * The triggers' memory survives a leader restart (a deploy restarts the leader, and a move waits
 * for a turn to end): it is kept in the move's record from the drop on (`memory`, `owed`: written
 * in the write that says the drop happened), until the set's daemon has it or the shared daemon
 * got the triggers back (a give-up or a put-back). A move that runs again after a restart drops and
 * takes the memory again (the reconnect gave the shared daemon the triggers back, with the state
 * it keeps), and the kept copy fills every trigger that take found none for; a link that reaches
 * the set with memory still owed seeds it before the first trigger push there
 * (ServiceSetLink.beforeTriggerPush). A kept copy that cannot be read is never taken as no memory:
 * the move takes it again on the shared daemon (a take that fails gives up, and the triggers stay
 * there), and a link that already reaches the set pushes no trigger there and is pointed back.
 * Memory is owed until the set's daemon took it or refused it for good (seedTriggerMemory): a seed
 * that a link cut, a timeout or a failed write ended keeps what it did not hand over, and the
 * triggers wait for the next seed there. Only triggers that still exist are seeded.
 *
 * The memory (up to 2000 seen ids per trigger) is kept in its own file beside the move's record,
 * written once per take (service-set-move-store.ts): the record, rewritten at every stopped session, stays small.
 * Both are written through writeOrThrow, so nothing is stopped before its record is on disk.
 */
import { KeyedUpdateStore } from './daemon-update-store.js'
import type { TriggerMemory } from './service-set-move-checks.js'
import { isServiceSetId } from './service-set.js'

export type MovePhase = 'waiting' | 'holding' | 'flipped' | 'done' | 'gave_up' | 'reverted'

export interface MoveRecord {
  v: 1
  /** Last write (the store's age). */
  at: number
  set: string
  link: 'ssh' | 'net'
  phase: MovePhase
  /** When this try's wait began: the wait bound counts from here, across a leader restart. */
  startedAt: number
  /** Sessions this try stopped on the shared daemon (they resume on their next message). */
  stopped: string[]
  why?: string
  /** After a give-up or a revert: no new try before this, unless asked (an update named the set again). */
  nextTryAt?: number
  /** Tries in a row that gave up or were put back: the wait before the next one doubles, and it ends (MOVE_MAX_TRIES). */
  failures?: number
  /** The triggers were dropped on the shared daemon and the set's daemon does not have their memory yet. */
  owed?: true
  /** Since when it is owed (the first drop that took it): past SEED_OWED_MAX_MS it is given up (seedOwed). */
  owedSince?: number
  /** That memory (each trigger's exact state, as triggers.state.snapshot gave it); read with keptMemory. Kept in its own file (moveStoreFor). */
  memory?: TriggerMemory[]
}

export const validMemory = (m: unknown): m is TriggerMemory[] => Array.isArray(m) && m.every((e) => {
  const x = e as TriggerMemory
  return !!x && typeof x === 'object' && typeof x.triggerId === 'string' && !!x.state && typeof x.state === 'object'
    && !Array.isArray(x.state) && typeof x.digest === 'string'
})

/**
 * The triggers' memory a record still owes the set's daemon: [] when it owes none, null when it
 * owes some and its copy cannot be read (never taken as "no memory").
 */
export function keptMemory(r: Pick<MoveRecord, 'owed' | 'memory'> | null | undefined): TriggerMemory[] | null {
  if (!r?.owed) return []
  return validMemory(r.memory) ? r.memory : null
}

/**
 * A fresh take, with what a kept copy has for the triggers that take found nothing for; of those,
 * only triggers that still exist (`live`; null when not known: all of them).
 */
function withKept(fresh: readonly TriggerMemory[], kept: readonly TriggerMemory[], live: readonly string[] | null): TriggerMemory[] {
  const have = new Set(fresh.map((m) => m.triggerId))
  const exists = live ? new Set(live) : null
  return [...fresh, ...kept.filter((m) => !have.has(m.triggerId) && (!exists || exists.has(m.triggerId)))]
}

/** The links a record may name (a value check, not a branch on the kind). */
const LINKS = new Set<unknown>(['ssh', 'net'])
const PHASES = new Set<MovePhase>(['waiting', 'holding', 'flipped', 'done', 'gave_up', 'reverted'])

const validMove = (e: unknown): e is MoveRecord => {
  const r = e as MoveRecord
  return !!r && typeof r === 'object' && r.v === 1 && Number.isFinite(r.at) && isServiceSetId(r.set)
    && LINKS.has(r.link) && PHASES.has(r.phase) && Number.isFinite(r.startedAt)
    && Array.isArray(r.stopped) && r.stopped.every((s) => typeof s === 'string')
}

/** Per place (`ssh:<host>`, `net:<host>`); a record a month old is no move any more (a done move lives on the host's set record). */
export const serviceSetMoves = new KeyedUpdateStore<MoveRecord>('daemon-service-set-move.json', 'WALNUT_SERVICE_SET_MOVE_FILE', 30 * 24 * 3600_000, validMove)

const envMs = (name: string, fallback: number): number => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}

/** The bound on the wait for a moment with no turn (decided: 30 min); WALNUT_SERVICE_SET_MOVE_WAIT_MS for tests. */
export const moveWaitMs = (): number => envMs('WALNUT_SERVICE_SET_MOVE_WAIT_MS', 30 * 60_000)
/** How long the set's service has to answer after the flip. */
export const moveReconnectMs = (): number => envMs('WALNUT_SERVICE_SET_MOVE_RECONNECT_MS', 120_000)
/** The slow retry after a give-up or a revert: the first wait; each failure in a row doubles it (up to a day). */
export const moveRetryMs = (): number => envMs('WALNUT_SERVICE_SET_MOVE_RETRY_MS', 2 * 3600_000)
/** After this many tries in a row that failed, Walnut stops trying by itself and says so (review round 1, should-fix 10). */
export const MOVE_MAX_TRIES = 4
const RETRY_CAP_MS = 24 * 3600_000
const POLL_MS = 15_000
/**
 * Owed memory that no seed could hand over for this long is given up: the triggers start afresh on
 * the set (Walnut Health says so), so one trigger the set's daemon never takes does not keep every
 * trigger there from starting for good. WALNUT_SERVICE_SET_SEED_OWED_MAX_MS for tests.
 */
export const seedOwedMaxMs = (): number => envMs('WALNUT_SERVICE_SET_SEED_OWED_MAX_MS', 2 * 3600_000)
/** How long the hold waits for the starts and sends that passed just before it. */
const DRAIN_MS = 30_000

export interface MoveSession {
  id: string
  /** Why it must not be stopped now: a turn, work that outlives its turn, a daemon that cannot say. Absent: quiet. */
  busy?: string
  /** Why the move cannot take it at all (an ACP session, a CLI outside the shared daemon): the move gives up. */
  blocks?: string
}

/** A stop proven (its CLI gone), or why not; `busy`: it became busy right before its stop. */
export type StopResult = { ok: true } | { ok: false; why: string; busy?: boolean }

export type MoveOutcome =
  | { result: 'moved'; stopped: string[] }
  | { result: 'gave_up'; why: string; stopped: string[]; failures?: number; final?: boolean; nextTryAt?: number }
  | { result: 'reverted'; why: string; stopped: string[]; failures?: number; final?: boolean; nextTryAt?: number }
  /** `nextTryAt`: when the try that is not due yet is (none after the last try). */
  | { result: 'not_due'; why: string; nextTryAt?: number }

export interface MoveDeps {
  /** The set this Walnut's service is on there (16 hex). */
  set: string
  link: 'ssh' | 'net'
  now(): number
  sleep(ms: number): Promise<void>
  store: { read(): Promise<MoveRecord | null>; write(r: MoveRecord | null): Promise<void> }
  /** This Walnut's sessions on the host's shared daemon, judged from a fresh read (service-set-move-checks.ts). */
  sessions(): Promise<MoveSession[]>
  /** Other work of this Walnut still there (host_exec runs, commands under way), in words; null when none. */
  openWork(): Promise<string | null>
  /** Stop one the normal way and prove its CLI gone. */
  stop(id: string): Promise<StopResult>
  /** Hold this Walnut's work for the host (service-set-hold.ts). */
  hold(): void
  /** True once the work commands that passed just before the hold are answered (bounded). */
  drained(boundMs: number): Promise<boolean>
  /** Release it: it goes to whatever the link reaches now. */
  release(): void
  /** Why the move cannot be made on this daemon at all (it would touch another Walnut's): null when it can. Asked before anything is touched. */
  blocker?(): Promise<string | null>
  /** Stop this Walnut's follower on the shared daemon and see it off; throws when it may still run. */
  stopFollower(): Promise<void>
  /** Turn this Walnut's leaving duties off on the shared daemon (triggers, plugin jobs, bridge: daemon-leave.ts); throws when not done. */
  dropScope(): Promise<void>
  /** Right after the drop: each of those triggers' memory there; throws when one cannot be taken (the move gives up). */
  takeMemory?(): Promise<TriggerMemory[]>
  /** This Walnut's offline journal on the shared daemon drained to empty; throws when not. */
  drainJournal?(): Promise<void>
  /** After the set answered, before the release: the triggers' memory kept since the drop goes to the set's daemon; what it did not take for good stays owed. */
  carry?(memory: TriggerMemory[]): Promise<TriggerMemory[] | void>
  /** The triggers of this Walnut there now (the link's last push), null when not known: kept memory of any other is not carried. */
  liveTriggerIds?(): string[] | null
  /** A try that gave up after the follower stop: the shared daemon gets back this Walnut's follower, triggers and jobs (the link dials it again). */
  restore(): Promise<void>
  /** Host network: pair with the set's own walnut-net first; throws when not done (nothing touched yet). */
  pair?(): Promise<void>
  /** Point the link at the set's service; unflip points it back (idempotent); confirm keeps the flip (local only, no host command). */
  flip(): Promise<void>
  unflip(): Promise<void>
  confirm(): Promise<void>
  /** After the release: what the move leaves behind on the host (net: this leader off the shared walnut-net's list); tried again at the next look. */
  afterMove?(): Promise<void>
  /** Drop the link and dial again; the set the new hello names ('' the default), or null with no hello within `boundMs`. */
  reconnect(boundMs: number): Promise<string | null>
  report(outcome: MoveOutcome): void
  waitMs?: number
  pollMs?: number
  reconnectMs?: number
  retryMs?: number
  /** An update just named the set: a try before nextTryAt (or after the last try) is allowed. */
  force?: boolean
}

function errText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300)
}

/** The first reason the sessions and the open work give not to stop now; null: quiet. */
async function notQuiet(d: MoveDeps): Promise<{ sessions: MoveSession[]; busy: string | null; blocks: string | null }> {
  let sessions: MoveSession[]
  try { sessions = await d.sessions() } catch (e) { return { sessions: [], busy: errText(e), blocks: null } }
  const blocks = sessions.find((s) => s.blocks)?.blocks ?? null
  const busy = sessions.find((s) => s.busy)?.busy ?? (await d.openWork().catch((e) => errText(e)))
  return { sessions, busy, blocks }
}

/** Run (or resume) the move. Called while the link reaches another daemon than the set's. */
export async function runMove(d: MoveDeps): Promise<MoveOutcome> {
  const waitMs = d.waitMs ?? moveWaitMs()
  const reconnectMs = d.reconnectMs ?? moveReconnectMs()
  const retryMs = d.retryMs ?? moveRetryMs()
  let r = await d.store.read().catch(() => null)
  if (r && (r.set !== d.set || r.link !== d.link)) r = null
  const failed = r && (r.phase === 'gave_up' || r.phase === 'reverted')
  // Not due is reported too: a reconnect's look replaced the timer of the next try, which is set again (review round 2, M4).
  const notDue = (o: MoveOutcome): MoveOutcome => { d.report(o); return o }
  if (failed && !d.force && (r!.failures ?? 1) >= MOVE_MAX_TRIES) {
    return notDue({ result: 'not_due', why: `the move failed ${r!.failures} times in a row (last: ${r!.why ?? ''}); Walnut tries again when an update names the set` })
  }
  if (failed && !d.force && (r!.nextTryAt ?? 0) > d.now()) {
    return notDue({ result: 'not_due', why: `the last try ${r!.phase === 'gave_up' ? 'gave up' : 'was put back'} (${r!.why ?? ''}); tried again later`, nextTryAt: r!.nextTryAt })
  }
  // A flip a restart left while the link reaches the shared daemon did not hold: point it back first.
  if (r?.phase === 'flipped') await d.unflip().catch(() => {})
  const resume = r && (r.phase === 'waiting' || r.phase === 'holding')
  const failures = failed ? r!.failures ?? 1 : resume ? r!.failures ?? 0 : 0
  // Memory a try before a restart took stays owed in any new try (a flip pointed back, a done move
  // that never reached the set): the shared daemon may no longer give all of it.
  const owed = r?.owed ? { owed: true as const, owedSince: r.owedSince ?? r.startedAt, ...(r.memory !== undefined ? { memory: r.memory } : {}) } : {}
  let rec: MoveRecord = resume
    ? { ...r!, phase: 'waiting', at: d.now() }
    : { v: 1, at: d.now(), set: d.set, link: d.link, phase: 'waiting', startedAt: d.now(), stopped: [], ...(failures ? { failures } : {}), ...owed }
  const save = async (patch: Partial<MoveRecord>): Promise<void> => {
    rec = { ...rec, ...patch, at: d.now() }
    await d.store.write(rec)
  }
  const end = async (outcome: { result: 'gave_up' | 'reverted'; why: string; stopped: string[] }): Promise<MoveOutcome> => {
    // Each failure in a row doubles the wait before the next try; after MOVE_MAX_TRIES Walnut stops by itself.
    const n = failures + 1
    const final = n >= MOVE_MAX_TRIES
    const nextTryAt = final ? undefined : d.now() + Math.min(retryMs * 2 ** (n - 1), RETRY_CAP_MS)
    // The shared daemon gets the triggers back (restore, the put-back's redial): it keeps their memory itself.
    await save({ phase: outcome.result, why: outcome.why, failures: n, nextTryAt, owed: undefined, owedSince: undefined, memory: undefined }).catch(() => {})
    const out = { ...outcome, failures: n, ...(final ? { final: true } : { nextTryAt }) }
    d.report(out)
    return out
  }
  await save({})
  const blocked = await (d.blocker?.() ?? Promise.resolve(null)).catch((e) => errText(e))
  if (blocked) return end({ result: 'gave_up', why: `${blocked}; nothing was stopped`, stopped: rec.stopped })
  if (d.pair) {
    try {
      await d.pair()
    } catch (e) {
      return end({ result: 'gave_up', why: `this Walnut's own walnut-net there is not paired (${errText(e)}); nothing was stopped`, stopped: rec.stopped })
    }
  }

  // waiting: a moment with nothing of this Walnut at work there, then the hold, the drain of what passed
  // just before it, the follower's stop (it could start work there by itself), and the same look again.
  let quiet: MoveSession[] | null = null
  let lastBusy = ''
  for (;;) {
    const before = await notQuiet(d)
    if (before.blocks) return end({ result: 'gave_up', why: `${before.blocks}; nothing was stopped`, stopped: rec.stopped })
    if (!before.busy) {
      d.hold()
      if (!(await d.drained(DRAIN_MS))) {
        d.release()
        lastBusy = 'a start or send that went just before the hold was still under way'
      } else {
        try {
          await d.stopFollower()
        } catch (e) {
          d.release()
          return end({ result: 'gave_up', why: `this Walnut's follower on the shared Walnut server did not stop (${errText(e)})`, stopped: rec.stopped })
        }
        const after = await notQuiet(d)
        if (!after.busy && !after.blocks) { quiet = after.sessions; break }
        await d.restore().catch(() => {})
        d.release()
        if (after.blocks) return end({ result: 'gave_up', why: `${after.blocks}; nothing was stopped`, stopped: rec.stopped })
        lastBusy = after.busy!
      }
    } else lastBusy = before.busy
    if (d.now() - rec.startedAt >= waitMs) {
      return end({ result: 'gave_up', why: `this Walnut's work there went on for the whole wait (${Math.round(waitMs / 60_000)} min; last: ${lastBusy}); nothing was stopped`, stopped: rec.stopped })
    }
    await d.sleep(d.pollMs ?? POLL_MS)
  }

  // holding: the work waits. This Walnut's triggers, plugin jobs and bridge there are turned off first (no fire
  // there resumes a session about to stop), then each session stops the normal way and its CLI is
  // proven gone, judged again right before its stop, then its offline journal there is drained.
  const giveUp = async (why: string): Promise<MoveOutcome> => {
    await d.restore().catch(() => {})
    d.release()
    return end({ result: 'gave_up', why, stopped: rec.stopped })
  }
  let flipping = false
  let done = false
  try {
    await save({ phase: 'holding' })
    try {
      await d.dropScope()
    } catch (e) {
      return await giveUp(`this Walnut's triggers, plugin jobs and bridge on the shared Walnut server were not all turned off (${errText(e)}); nothing was stopped`)
    }
    let taken: TriggerMemory[]
    try {
      taken = await (d.takeMemory?.() ?? Promise.resolve([]))
    } catch (e) {
      return await giveUp(`${errText(e)}; nothing was stopped`)
    }
    // On disk before anything stops, so a restart from here on still has it (the copy a try before
    // a restart kept fills what this take found none for; one that cannot be read fills nothing).
    await save({ owed: true, owedSince: rec.owedSince ?? d.now(), memory: withKept(taken, keptMemory(rec) ?? [], d.liveTriggerIds?.() ?? null) })
    for (const s of quiet) {
      const res = await d.stop(s.id).catch((e): StopResult => ({ ok: false, why: `session ${s.id}: ${errText(e)}` }))
      if (!res.ok) {
        return await giveUp(`${res.why}${res.busy ? ' right before its stop' : ''}; the sessions stopped so far resume on the shared Walnut server`)
      }
      await save({ stopped: [...new Set([...rec.stopped, s.id])] })
    }
    try {
      await d.drainJournal?.()
    } catch (e) {
      return await giveUp(`this Walnut's offline journal on the shared Walnut server is not drained (${errText(e)}); the sessions stopped so far resume on the shared Walnut server`)
    }

    // flipped: on disk before the flip, so a restart in between points it back.
    await save({ phase: 'flipped' })
    flipping = true
    let flipError: string | null = null
    try { await d.flip() } catch (e) { flipError = errText(e) }
    const got = flipError === null ? await d.reconnect(reconnectMs).catch(() => null) : null
    if (got === d.set) {
      await save({ phase: 'done', why: undefined, nextTryAt: undefined, failures: undefined })
      done = true
      await d.confirm().catch(() => {})
      const carried = keptMemory(rec) ?? []
      const left = (await (d.carry?.(carried) ?? Promise.resolve()).catch(() => carried)) ?? []
      // The set's daemon has it now (or refused it for good): the record owes it no more. What a
      // cut or a failed write left stays owed, seeded before the next trigger push there.
      await save(left.length ? { memory: left } : { owed: undefined, owedSince: undefined, memory: undefined }).catch(() => {})
      // Released right after the done record (X1): nothing after this waits for the hold.
      d.release()
      await d.afterMove?.().catch(() => { /* tried again at the next look */ })
      const outcome: MoveOutcome = { result: 'moved', stopped: rec.stopped }
      d.report(outcome)
      return outcome
    }
    return await putBack(d, reconnectMs, flipError, got, (why) => end({ result: 'reverted', why, stopped: rec.stopped }))
  } catch (e) {
    // A store that would not write (or any other throw) after the follower stopped: the shared daemon
    // gets back what was taken, or the flip is pointed back, and the hold is released (review round 2, M-L3).
    if (done) { /* the move holds; nothing to give back */ } else if (flipping) { await d.unflip().catch(() => {}); await d.reconnect(reconnectMs).catch(() => null) } else await d.restore().catch(() => {})
    d.release()
    throw e
  }
}

/** Never leave the host unreachable: back to the shared daemon (it gets this Walnut's follower, triggers and jobs again on that connect), the held work released there. */
async function putBack(d: MoveDeps, reconnectMs: number, flipError: string | null, got: string | null, end: (why: string) => Promise<MoveOutcome>): Promise<MoveOutcome> {
  await d.unflip().catch(() => {})
  await d.reconnect(reconnectMs).catch(() => null)
  d.release()
  return end(flipError
    ? `the flip to this Walnut's own service did not go through (${flipError})`
    : got === null
      ? `this Walnut's own service did not answer within ${Math.round(reconnectMs / 1000)} s`
      : `the link reached ${got ? `set ${got}` : 'the default Walnut server'}, not this Walnut's own service`)
}

/**
 * The link reaches the set's service: a move a restart left flipped is done (confirmed), and one in
 * any other phase is over too. Answers whether a record was settled.
 */
export async function settleMove(d: Pick<MoveDeps, 'set' | 'store' | 'confirm' | 'now'>): Promise<boolean> {
  const r = await d.store.read().catch(() => null)
  if (!r || r.set !== d.set || r.phase === 'done') return false
  if (r.phase === 'flipped') await d.confirm().catch(() => {})
  await d.store.write({ ...r, phase: 'done', at: d.now(), why: undefined, nextTryAt: undefined }).catch(() => {})
  return true
}

/**
 * A link reaches the set `set` with no move under way: memory the record still owes the set's daemon
 * (a leader restart after the drop) is seeded before any trigger is pushed there, since the set's
 * daemon takes a seed only for a trigger it does not hold yet; then the record owes it no more.
 * `live`: the triggers about to be pushed; kept memory of any other (deleted meanwhile) is not seeded.
 * 'lost': it owes memory whose kept copy cannot be read, so no trigger may be pushed there (the shared
 * daemon still keeps it: the caller points the link back for the move to take it again).
 * 'retry': the seed handed over only part (a link cut, a timeout, a write the set's daemon failed):
 * the rest stays owed and no trigger may be pushed yet; the next seed hands it over. `seed` answers
 * what is still owed (a throw: all of it). 'given_up': owed past seedOwedMaxMs, and no longer.
 */
export async function seedOwed(d: Pick<MoveDeps, 'set' | 'store' | 'now'> & {
  seed(memory: TriggerMemory[]): Promise<TriggerMemory[]>
  live?: readonly string[] | null
}): Promise<'none' | 'seeded' | 'lost' | 'retry' | 'given_up'> {
  const r = await d.store.read().catch(() => null)
  if (!r?.owed || r.set !== d.set) return 'none'
  if (d.now() - (r.owedSince ?? r.startedAt) >= seedOwedMaxMs()) {
    await d.store.write({ ...r, owed: undefined, owedSince: undefined, memory: undefined, at: d.now() }).catch(() => {})
    return 'given_up'
  }
  const kept = keptMemory(r)
  if (kept === null) return 'lost'
  const exists = d.live ? new Set(d.live) : null
  const memory = exists ? kept.filter((m) => exists.has(m.triggerId)) : kept
  const left = await d.seed(memory).catch(() => memory)
  const now = await d.store.read().catch(() => null)
  if (!now?.owed || now.set !== d.set) return 'seeded'
  if (left.length) {
    await d.store.write({ ...now, memory: left, at: d.now() }).catch(() => {})
    return 'retry'
  }
  await d.store.write({ ...now, owed: undefined, owedSince: undefined, memory: undefined, at: d.now() }).catch(() => {})
  return 'seeded'
}

/** The phase kept for a place, for the SSH dir choice: the set's runtime dir once the move flipped. */
export async function movePhaseOf(place: string): Promise<MovePhase | null> {
  return (await serviceSetMoves.read(place).catch(() => null))?.phase ?? null
}

const running = new Map<string, Promise<MoveOutcome>>()

/** One move at a time per place: a second call while one runs shares it. */
export function moveOnce(place: string, run: () => Promise<MoveOutcome>): Promise<MoveOutcome> {
  const now = running.get(place)
  if (now) return now
  const p = run().finally(() => { if (running.get(place) === p) running.delete(place) })
  running.set(place, p)
  return p
}
