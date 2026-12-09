/**
 * The old leader's server during a switch (docs/reference/leader-switch.md, "The switch stop"):
 * between its handover and its exit. Loaded only once a switch's handover asks for it.
 *
 * After the handover the server waits for its switch stop. None within `stop_wait_s` (120 s): it
 * cancels its own handover and leads again (the source job died, or never asked). The switch stop is
 * an API call (`POST /api/leader/switch/final-stop`), not a signal:
 *
 *   1. the server stops as on any planned stop: doors closed at once, every store and job closed,
 *      the HTTP server closed. No release record: the handover stands already. Its own background
 *      writers of the home are stopped and waited for (server.ts, switch-stop-writers.ts): git starts no
 *      more and the ones running end, the standby's own batches stop
 *   2. the final batch, as the LAST step of stopServer, over its copy link (peer.ts): batches until one
 *      finds nothing changed (a writer that lands after one is in the next), bounded by the commit window
 *   3. first the same for the engine records of the sessions in the data home (session-carry.ts, into the carry
 *      beside the copy: those sessions were stopped at the start, so their records stand still), then the home's batches
 *      and a verify pass, then at once the final mark naming both batches, its last write to the other machine
 *   4. its result in its home's local/leader-switch/final-stop.json (never in a batch), then every
 *      host link closes and the process exits
 * A signal during it (a launcher's SIGTERM) ends the batch without a mark and the process within
 * 30 s (commands/web.ts): the new leader never promotes, the switch rolls back. A kill does the same.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { SwitchPeer } from './peer.js'
import type { CarrySource } from '../../standby/scan.js'
import { finalMarkName, type FinalMark } from './ticket.js'
import { finalStopResultFile, readFinalStopResult, writeDurableJson, type FinalStopResult } from './records.js'
import { machineById, type LeaderSwitchSettings } from './settings.js'
import { killPoint, type StartedBy } from './flow.js'
import { hostLeadRefusal, type HostServiceFacts } from './service-role.js'
import { PROMOTE_TRIAL_MS, standbyBusy } from './catch-up.js'

export interface HandedOverSwitch {
  switchId: string
  to: string
  peer: SwitchPeer
  /** Wall-clock ms: the new leader starts no commit after it. */
  commitDeadline: number
  /** waiting: for its switch stop; stopping: in it; cancelling: taking the handover back (its stop wait, or a cancel). */
  phase: 'waiting' | 'stopping' | 'cancelling'
}

type Held = HandedOverSwitch & { timer: ReturnType<typeof setTimeout> | null; stopWaitMs: number; onStopWaitOver: (sw: HandedOverSwitch) => void; waitOver: boolean }
let current: Held | null = null
/** The switch whose handover this server took back last (a stop asked after it is told so). */
let cancelledId: string | null = null

/** The switch this server handed over and has not stopped for yet, or null. */
export function handedOverSwitch(): HandedOverSwitch | null { return current }

function armStopWait(sw: Held, ms: number): void {
  if (sw.timer) clearTimeout(sw.timer)
  sw.timer = setTimeout(() => {
    sw.timer = null
    if (current !== sw || sw.phase !== 'waiting') return
    sw.waitOver = true
    // Synchronous with beginSwitchStop: a stop that comes now is refused, never run beside the take-back.
    sw.phase = 'cancelling'
    sw.onStopWaitOver(sw)
  }, ms)
  sw.timer.unref?.()
}

/**
 * The handover of `switchId` stood: wait `stopWaitMs` for its switch stop, else `onStopWaitOver`
 * (the server takes the handover back itself and leads again; it reports with endTakeBack). A second
 * call for the same switch (a resumed source job asking again) keeps the first deadline.
 */
export function noteHandedOver(o: Omit<HandedOverSwitch, 'phase'> & { stopWaitMs: number; onStopWaitOver: (sw: HandedOverSwitch) => void }): HandedOverSwitch {
  if (current && current.switchId === o.switchId) return current
  if (current?.timer) clearTimeout(current.timer)
  const sw: Held = { switchId: o.switchId, to: o.to, peer: o.peer, commitDeadline: o.commitDeadline, phase: 'waiting', timer: null, stopWaitMs: o.stopWaitMs, onStopWaitOver: o.onStopWaitOver, waitOver: false }
  current = sw
  cancelledId = null
  armStopWait(sw, o.stopWaitMs)
  return sw
}

/**
 * A take-back of the handover begins (a cancel by hand, or the stop wait): refused while the switch
 * stop runs or another take-back does. Synchronous, so a stop and a take-back never both start.
 */
export function beginTakeBack(): { ok: true; sw: HandedOverSwitch | null } | { ok: false; why: string } {
  const sw = current
  if (!sw) return { ok: true, sw: null }
  if (sw.phase === 'stopping') return { ok: false, why: 'this server is in its switch stop: its final batch decides' }
  if (sw.phase === 'cancelling') return { ok: false, why: 'this server is taking its handover back already' }
  if (sw.timer) { clearTimeout(sw.timer); sw.timer = null }
  sw.phase = 'cancelling'
  return { ok: true, sw }
}

/**
 * How a take-back ended. Taken back: nothing waits for a stop any more. Not (no witness majority
 * this moment): the switch waits for its stop again, and the take-back is tried again `retryMs` later
 * (whoever began it: a handed-over server is never left with nothing that ends its wait).
 */
export function endTakeBack(sw: HandedOverSwitch | null, ok: boolean, retryMs = 5_000): void {
  if (!sw || current !== sw) return
  if (ok) { if (current.timer) clearTimeout(current.timer); cancelledId = sw.switchId; current = null; sw.peer.close(); return }
  current.phase = 'waiting'
  armStopWait(current, retryMs)
}

/** This server took the handover of `switchId` back: a handover again under that id is refused (a new switch begins anew). */
export function wasTakenBack(switchId: string): boolean { return cancelledId === switchId }

/**
 * This server is in the switch stop of `switchId`: what a resumed source job is told before anything else (its
 * permission is gone by then: the stop closed its permit, so that check would answer "does not hold" and the job
 * would take a running stop for a refused one).
 */
export function inSwitchStop(switchId: string): boolean { return current?.switchId === switchId && current.phase === 'stopping' }

/**
 * The switch stop begins: the stop wait ends here, and a take-back can no longer start. Synchronous, so the two never
 * both run. `home`: the stop an earlier ask of this switch gave up is no longer the answer (abandonSwitchStop).
 */
export function beginSwitchStop(switchId: string, home?: string): { ok: true; sw: HandedOverSwitch } | { ok: false; why: string } {
  const sw = current
  if (!sw || sw.switchId !== switchId) return { ok: false, why: cancelledId === switchId ? 'this server took that handover back (no switch stop came in time, or a cancel)' : `this server handed over no switch ${switchId}` }
  if (sw.phase === 'cancelling') return { ok: false, why: 'this server is taking that handover back' }
  if (sw.phase === 'stopping') return { ok: false, why: 'this server is in its switch stop already' }
  sw.phase = 'stopping'
  if (current?.timer) { clearTimeout(current.timer); current.timer = null }
  if (home && readFinalStopResult(home, switchId)?.abandoned) { try { fs.unlinkSync(finalStopResultFile(home)) } catch { /* gone */ } }
  return { ok: true, sw }
}

/**
 * The stop was taken but the process could not stop for it: the switch waits for its stop again (and its stop wait
 * runs again). Its reason goes into the home's stop result as given up (records.ts FinalStopResult `abandoned`): the
 * source job waiting for this process to end reads it at once and rolls back with it. Without it the job waited out
 * the commit window for a server that leads on, and said only that it "did not end its switch stop" (2026-11-30: a
 * data-home session its daemon would not stop, 361 s, the reason only in this server's log).
 */
export function abandonSwitchStop(sw: HandedOverSwitch, o: { home: string; why: string }): void {
  if (current !== sw || sw.phase !== 'stopping') return
  current.phase = 'waiting'
  armStopWait(current, current.waitOver ? 5_000 : current.stopWaitMs)
  try { writeDurableJson(finalStopResultFile(o.home), { switchId: sw.switchId, ok: false, abandoned: true, why: o.why, at: new Date().toISOString() }) } catch { /* the job then ends at the commit window, as before */ }
}

/** A take-back that will never stand (the new leader committed, or this process no longer holds a handover): nothing waits any more. */
export function dropHandedOver(sw: HandedOverSwitch | null): void {
  if (!sw || current !== sw) return
  if (current.timer) clearTimeout(current.timer)
  current = null
  sw.peer.close()
}

/** An ordinary stop of the server (server.ts onPlainStop), and tests: nothing waits for a switch stop any more. */
export function forgetHandedOver(): void {
  if (current?.timer) clearTimeout(current.timer)
  current = null
  cancelledId = null
}

export interface FinalBatchTest {
  /** 'server-during-final-batch': the server dies (SIGKILL) after its first final batch. */
  killAt?: string
  /** A pause after the first final batch (a writer's moment, a launcher's signal). */
  pauseAfterFirstBatchMs?: number
}

export type FinalBatchOutcome = { ok: true; batch: number; batches: number } | { ok: false; why: string; batches: number }

/**
 * What the switch stop's settle of this server's own writers found (server.ts settleWritersForFinalBatch): the ones
 * still at it past their budget. A home that keeps changing is then named by who: this server's own, or another.
 */
export interface WritersSettled { late: string[]; ms: number }

/**
 * Between two tries after a void batch: 250 ms after the first, twice that after each void one in a row up to 2 s (every
 * try walks the whole home: a home that stays void for a while is not walked four times a second on a starved machine).
 * The target busy with an apply (this server's last periodic batch) is waited out each second.
 */
const VOID_RETRY_MS = 250
const VOID_RETRY_MAX_MS = 2_000
const BUSY_RETRY_MS = 1_000

/**
 * Batches of `home` into the peer until one finds nothing changed, then a verify pass. A void batch that can heal (a
 * write at the wrong instant, the target busy) is tried again after a pause, until the deadline. One the copy link can
 * never carry again in this stop (peer.lost(): its held link dropped, and a stopping server dials nothing) ends it at
 * once with that reason: 2026-12-02 (load 120 to 195 on 48 cores) the held link dropped and the loop then ran 766 to
 * 916 batches, each failing at once, until the commit window ended. Ends with a refusal when `signal` aborts too.
 */
export async function runFinalBatch(o: { home: string; peer: SwitchPeer; deadlineAt: number; signal: AbortSignal; test?: FinalBatchTest; now?: () => number; writers?: WritersSettled; carry?: CarrySource }): Promise<FinalBatchOutcome> {
  const now = o.now ?? Date.now
  // The home's batches, or (`carry`) those of the sessions' engine records into the carry beside the copy.
  const carry = o.carry
  const send = carry
    ? { batch: () => o.peer.carryBatch(carry), verify: () => o.peer.carryVerify() }
    : { batch: () => o.peer.batch(o.home), verify: () => o.peer.verify() }
  let batches = 0
  let last = ''
  /** Batches that stood, and those after the first that still found the home changed (a writer at it since the stop). */
  let stood = 0
  let laterChanges = 0
  /** Void batches in a row (the pause after one grows with them). */
  let voids = 0
  const stopped = () => ({ ok: false as const, why: `the final batch was stopped (${String(o.signal.reason ?? 'a signal')}): no final mark`, batches })
  const gaveUp = (lost: string, reason?: string) => ({ ok: false as const, why: `the copy link to ${o.peer.machine.id} can carry nothing more in this stop: ${lost} (${batches} batch(es)${!reason || reason.includes(lost) ? '' : `; the last one void: ${reason}`})`, batches })
  for (;;) {
    if (o.signal.aborted) return stopped()
    if (now() > o.deadlineAt) return { ok: false, why: lateWhy({ writer: laterChanges > 0, last, batches, writers: o.writers }), batches }
    // Lost during the pause after a void batch: no batch more.
    const lostNow = o.peer.lost()
    if (lostNow) return gaveUp(lostNow)
    const r = await send.batch().catch((err: unknown) => ({ ok: false as const, reason: err instanceof Error ? err.message : String(err) }))
    batches++
    if (o.signal.aborted) return stopped()
    if (batches === 1) killPoint(o.test?.killAt, 'server-during-final-batch')
    if (batches === 1 && o.test?.pauseAfterFirstBatchMs) await pause(o.test.pauseAfterFirstBatchMs, o.signal)
    if (!r.ok) {
      last = `void: ${r.reason}`
      const lost = o.peer.lost()
      if (lost) return gaveUp(lost, r.reason)
      // The target busy is waited out each second and counts no void in a row (a real void after it pauses 250 ms).
      if (standbyBusy(r.reason)) { await pause(BUSY_RETRY_MS, o.signal); continue }
      voids++
      await pause(Math.min(VOID_RETRY_MAX_MS, VOID_RETRY_MS * 2 ** (voids - 1)), o.signal)
      continue
    }
    voids = 0
    stood++
    // The first carries what changed since the last periodic batch; a later one that finds changes found a writer.
    if (!r.commit.unchanged) { last = `${r.commit.written} written, ${r.commit.deleted} deleted`; if (stood > 1) laterChanges++; continue }
    try {
      await send.verify()
    } catch (err) {
      return { ok: false, why: `the verify pass after batch ${r.commit.batch} failed: ${err instanceof Error ? err.message : String(err)}`, batches }
    }
    return { ok: true, batch: r.commit.batch, batches }
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return }
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
}

/**
 * Why the final batch ran out of the commit window. A batch that found the home changed names the writer: this
 * server's own background work that did not stop in time (WritersSettled), else one the stop did not end.
 */
function lateWhy(o: { writer: boolean; last: string; batches: number; writers?: WritersSettled }): string {
  if (!o.writer) return `the final batch did not finish within the commit window (${o.batches} batch(es); last: ${o.last || 'none finished'})`
  const who = o.writers?.late.length
    ? `this server's own ${o.writers.late.join(', ')} did not stop within its budget`
    : 'a writer the stop did not end is still at it (a write of this server already past its gate, or another process on this machine)'
  return `the home still changed when the commit window ended (${o.batches} batch(es); last: ${o.last}): ${who}`
}

/**
 * The whole switch stop's last step (stopServer runs it after every store closed): the final batch,
 * the mark, the result beside the home. Never throws: a failure is the result (no mark).
 */
export async function finishSwitchStop(o: {
  home: string; sw: HandedOverSwitch; stoppedAt: string; signal: AbortSignal; test?: FinalBatchTest; writers?: WritersSettled
  /**
   * The engine records of the sessions in the data home (session-carry.ts carrySource, with the selection the stop of
   * those sessions made): their final batch runs before the home's, and the mark names it. One that does not reach
   * an unchanged batch in time fails the stop (no mark). None: the mark names no records (the new leader refuses it).
   */
  carry?: { source: () => Promise<CarrySource>; homeFolder: string }
  log: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}): Promise<FinalStopResult> {
  const write = (r: FinalStopResult) => { try { writeDurableJson(finalStopResultFile(o.home), r) } catch (err) { o.log('warn', 'leader switch: the switch stop\'s result could not be written', { error: String(err) }) } return r }
  // The final batch ends in time for the new leader's promote, trial and commit before the commit deadline
  // (catch-up.ts timeline): a mark later than that only makes the target roll back at the deadline.
  const markBy = o.sw.commitDeadline - PROMOTE_TRIAL_MS
  try {
    // The sessions' records first, the home last: those sessions were stopped at the stop's start, so their records
    // stand still, while a write of this server's own that no stop reached (a timer an event armed) may still land in
    // the home. With the home's batch last, such a write is in a batch the mark names or it makes the next one; only
    // the mark's own write is after it. (Until 2026-12-06 the home went first and the records' batch, seconds long on
    // a real home, ran between the home's last look and the mark: a write in it reached no batch.)
    let carried: FinalMark['carry'] | undefined
    if (o.carry) {
      const t0 = Date.now()
      const c = await o.carry.source().then(
        (source) => runFinalBatch({ home: o.home, peer: o.sw.peer, deadlineAt: markBy, signal: o.signal, carry: source }),
        (err: unknown) => ({ ok: false as const, why: `the records could not be read: ${err instanceof Error ? err.message : String(err)}`, batches: 0 }),
      )
      if (!c.ok) {
        const why = `the final batch of the sessions' records (the conversations of the sessions in the data home) did not finish: ${c.why}`
        o.log('warn', 'leader switch: no final mark (the switch rolls back)', { switchId: o.sw.switchId, why, batches: c.batches })
        return write({ switchId: o.sw.switchId, ok: false, why, stoppedAt: o.stoppedAt, at: new Date().toISOString() })
      }
      carried = { batch: c.batch, homeFolder: o.carry.homeFolder }
      o.log('info', 'leader switch: the sessions\' records sent', { switchId: o.sw.switchId, batch: c.batch, batches: c.batches, ms: Date.now() - t0 })
    }
    const b = await runFinalBatch({ home: o.home, peer: o.sw.peer, deadlineAt: markBy, signal: o.signal, ...(o.test ? { test: o.test } : {}), ...(o.writers ? { writers: o.writers } : {}) })
    if (!b.ok) {
      o.log('warn', 'leader switch: no final mark (the switch rolls back)', { switchId: o.sw.switchId, why: b.why, batches: b.batches })
      return write({ switchId: o.sw.switchId, ok: false, why: b.why, stoppedAt: o.stoppedAt, at: new Date().toISOString() })
    }
    if (o.signal.aborted) return write({ switchId: o.sw.switchId, ok: false, why: 'the switch stop was stopped by a signal before its mark', stoppedAt: o.stoppedAt, at: new Date().toISOString() })
    // The new leader could not promote, try and commit before the deadline: a mark now would only say so later.
    if (Date.now() > markBy) return write({ switchId: o.sw.switchId, ok: false, why: `the final batch ended later than ${PROMOTE_TRIAL_MS / 1000} s before the commit deadline (the new leader's promote, trial and commit): no final mark`, stoppedAt: o.stoppedAt, at: new Date().toISOString() })
    const mark: FinalMark = { v: 1, switchId: o.sw.switchId, batch: b.batch, unchanged: true, released: true, stoppedAt: o.stoppedAt, at: new Date().toISOString(), ...(carried ? { carry: carried } : {}) }
    await o.sw.peer.writeFile(finalMarkName(o.sw.switchId), mark)
    o.log('info', 'leader switch: final batch sent and marked; this server exits', { switchId: o.sw.switchId, batch: b.batch, batches: b.batches })
    return write({ switchId: o.sw.switchId, ok: true, batch: b.batch, stoppedAt: o.stoppedAt, at: mark.at })
  } catch (err) {
    return write({ switchId: o.sw.switchId, ok: false, why: `the final mark could not be written: ${err instanceof Error ? err.message : String(err)}`, stoppedAt: o.stoppedAt, at: new Date().toISOString() })
  } finally {
    o.sw.peer.close()
  }
}

// ---- who may begin a switch ---------------------------------------------------------------

/**
 * The trust rule for a switch's begin (docs/reference/leader-switch.md, "Running the command on
 * either machine"): `to` is a machine of leader_switch.machines, and it holds this leader's standby
 * target (the copy goes there, so its own copy is what it would lead with). A begin forwarded from
 * another machine is taken only from `to` itself. Null: allowed.
 */
export function beginRefusal(o: { settings: LeaderSwitchSettings; me: string; to: string; standby: { dir?: string; host?: string }; hosts?: readonly string[]; forwardedBy?: string | null; forwardedHostKey?: string; hostService?: HostServiceFacts | null }): string | null {
  const target = machineById(o.settings, o.to)
  if (!target) return `machine ${o.to} is not in leader_switch.machines`
  if (target.id === o.me) return `${o.to} leads already`
  if (!o.standby.dir) return 'this leader keeps no standby copy (standby.dir): no machine holds one to lead with'
  if (o.standby.host) {
    // The copy is on a host: that host must be the machine `to` (by its id, or the name this leader gives it: host_key).
    if (o.standby.host !== o.to && o.standby.host !== target.hostKey) return `this leader's standby copy is on host ${o.standby.host}, not on ${o.to}`
    if (path.resolve(o.standby.dir) !== path.resolve(target.standbyDir)) return `this leader's standby copy goes to ${o.standby.host}:${o.standby.dir}, not to ${o.to}'s standby_dir ${target.standbyDir}`
    // The new leader sends its copy back here, as this machine's host: it must know this machine by name.
    const self = machineById(o.settings, o.me)
    if (!self?.hostKey) return `this machine (${o.me}) has no host_key in leader_switch.machines: the new leader on ${o.to} would have no way to send its standby copy back here`
    if (o.hosts && !o.hosts.includes(self.hostKey)) return `config.yaml's hosts has no ${self.hostKey} (this machine's host_key): the new leader on ${o.to} would not reach this machine's Walnut server`
    // Its service must be able to lead: both versions say so (hello serviceRoles, launcher goodRoles). Never guessed.
    const cannot = hostLeadRefusal(o.standby.host, o.hostService)
    if (cannot) return cannot
  } else if (safeReal(o.standby.dir) !== safeReal(target.standbyDir)) {
    return `this leader's standby copy goes to ${o.standby.dir}, not to ${o.to}'s standby_dir ${target.standbyDir}`
  }
  // The link it came over is `to`: by the machine id its daemon said in its hello, or by this leader's own name for
  // that host (its `hosts` key, which leader_switch.machines names as `to`'s host_key: the leader dialed it by it).
  if (o.forwardedBy !== undefined && o.forwardedBy !== o.to && !(target.hostKey && o.forwardedHostKey === target.hostKey)) {
    return `a switch begun from another machine is taken only from the machine it goes to (${o.to}), not from ${o.forwardedBy ?? 'an unknown machine'}${o.forwardedHostKey ? ` (host ${o.forwardedHostKey})` : ''}`
  }
  return null
}

function safeReal(p: string): string {
  try { return fs.realpathSync.native(p) } catch { return p }
}

/** The line the console and Walnut Health keep of who began a switch, on which machine. */
export function beganLine(o: { switchId: string; from: string; to: string; by: StartedBy }): { title: string; body: string } {
  const where = o.by.via === 'cli' ? `the switch command on ${o.by.machine}` : o.by.via === 'window' ? `the Settings window on ${o.by.machine}` : `${o.by.machine}, forwarded by its replica`
  return { title: `Leader switch ${o.switchId} begun: ${o.from} to ${o.to}`, body: `Started by ${where}. The leader stops once ${o.to} is ready; \`walnut leader switch --status\` on either machine shows where it stands.` }
}
