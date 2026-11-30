/**
 * The automatic takeover turned off on a home that ran with it (docs/reference/leader-switch.md, "Turning it off").
 * Turning the experiment off takes effect only once the witnesses recorded it, never through the standby: a standby
 * that reads no batch any more (the leader sends none with the experiment off, standby/runner.ts) still watches the
 * leader's record, and takes over once it ran out. So the leader stands down first:
 *
 *   - which home: one that ran with the takeover as this machine (its note TAKEOVER_RAN_REL, or its own stamp in
 *     cache/leader-progress.json: progress.ts), at a boot with the experiment off (boot.ts), or while its server runs
 *     and the experiment goes off (Settings: config:changed);
 *   - the record: from then on no record of this machine carries a progress stamp (runtime.ts standDown, client.ts
 *     stopStamping, for good), and the stand-down stood once a majority took one (a renew while it leads, a grant once
 *     its record ran out). A standby reads a record whose holder's own stamp is missing, after stamps of that holder,
 *     as a stand-down (takeover.ts judgeTakeover), and never takes over from it;
 *   - the doors: as the permit has them until then (open while it leads, closed while it cannot reach a majority, said
 *     in Walnut Health past STAND_DOWN_SAY_MS), then the permission goes back (the planned stop's release, with no
 *     stamp either) and the server runs with no permit, as with the experiment off. The note and the stamp file go, so
 *     the next boot with the experiment off asks the witnesses nothing. A config with no usable leader_switch section
 *     cannot reach the witnesses: the doors stay closed (cannotStandDown), never open on a guess;
 *   - another machine took the lead first: this server learns it from the witnesses as with the takeover on (boot.ts
 *     marks the home, the server runs as its standby).
 *
 * Here: whether a home ran with the takeover, the stand-down's last steps, and the watch for the experiment going off.
 */
import fs from 'node:fs'
import { gated } from '../../../utils/write-gate.js'
import { clause } from '../../../utils/format.js'
import { appendMayAct } from './records.js'
import { progressFile, readProgress, readTakeoverRan, takeoverRanFile } from './progress.js'
import { permitHolderId } from './machine-id.js'
import { readHomeSwitchConfig } from './settings.js'
import type { PermitRuntime } from './runtime.js'

export interface StandDownState {
  /**
   * standing-down: the witnesses have not taken it yet (the doors as the permit has them); stood-down: no permit from
   * then (or, `keptPermit`, the experiment came back on first); blocked: it cannot reach the witnesses at all.
   */
  state: 'standing-down' | 'stood-down' | 'blocked'
  since: string
  at?: string
  /** The record of this machine with no stamp that a majority took. */
  record?: number
  why?: string
  keptPermit?: true
}

/** How long a stand-down waits on the witnesses before Walnut Health says the doors stay closed, and why. */
export const STAND_DOWN_SAY_MS = 120_000
export const STAND_DOWN_HEALTH_KEY = 'leader-stand-down'

let state: StandDownState | null = null
const begun = new WeakSet<PermitRuntime>()

/** This server's stand-down, for `walnut leader status` (GET /api/leader/status); null when none began. */
export function standDownState(): StandDownState | null {
  return state
}

export function resetStandDownForTest(): void {
  state = null
}

/** Whether `home` ran with the automatic takeover as this machine: its note, or its own progress stamp, is in it. */
export function ranTakeoverHere(home: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const me = permitHolderId(env)
  return !!me && (readTakeoverRan(home) === me || readProgress(home)?.by === me)
}

type Log = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

const health = () => import('../../notifications/health-items.js')
/**
 * What Walnut Health says the stand-down waits on: the runtime's reason, and each witness that answers but refuses this
 * machine because the experiment is off on its machine and its record is another machine's (a split's leftover, or a
 * takeover the experiment came off under): it is not missing, so it is named with whom it answers.
 */
export function standDownDetail(runtime: Pick<PermitRuntime, 'status' | 'holderOnlyRefusals'>): string {
  const why = runtime.status().why ?? 'no majority of the witnesses took the stand-down yet'
  const refusing = runtime.holderOnlyRefusals?.() ?? []
  if (!refusing.length) return why
  const each = refusing.map((r) => `${r.witness} takes proposals only from ${r.onlyFor.join(' and ')}`).join('; ')
  return `${clause(why)}. ${refusing.length === 1 ? 'One witness answers' : `${refusing.length} witnesses answer`} but refuse${refusing.length === 1 ? 's' : ''} this machine (the experiment switchable_leader is off on ${refusing.length === 1 ? 'its machine' : 'their machines'} and ${refusing.length === 1 ? 'its record is' : 'their records are'} another machine's): ${each}. Turn the experiment on there, or let that machine lead and stand down.`
}

function sayClosed(why: string): void {
  void health().then((h) => h.raiseHealthItem({
    kind: 'operation-error', severity: 'warning', category: 'Leader switch',
    title: 'Outward doors stay closed until the leader stands down',
    body: 'The experiment switchable_leader is off on a home that ran with the automatic takeover. Before it acts with no '
      + 'write permission, it must record that at a majority of its witnesses (else its standby could take over beside it), '
      + 'and not enough of them take it: mail, routines and other outward work wait. Once they do it stands down by itself. '
      + 'A witness kept by a host service answers with the experiment off only while it holds a record of this Walnut, '
      + 'one on an older Walnut not at all, and one whose record is another machine\'s answers but refuses (named below): '
      + 'if those are the ones missing, turn the experiment on again, let Walnut lead, then turn it off in Settings while it runs.',
    detail: why, dedupKey: STAND_DOWN_HEALTH_KEY, recoveryKey: STAND_DOWN_HEALTH_KEY,
  }, 'leader-switch')).catch(() => {})
}
const sayOpen = () => { void health().then((h) => h.recoverHealthItems([STAND_DOWN_HEALTH_KEY], 'leader-switch')).catch(() => {}) }

/** Stand down through the witnesses, then run with no permit (once per runtime; resolves when it ended either way). */
export async function standDownHere(o: { runtime: PermitRuntime; home: string; me: string; log?: Log; sayAfterMs?: number }): Promise<void> {
  if (begun.has(o.runtime)) return
  begun.add(o.runtime)
  const log = o.log ?? (() => {})
  const since = new Date().toISOString()
  state = { state: 'standing-down', since }
  log('warn', 'leader switch: the experiment switchable_leader is off on a home that ran with the automatic takeover: this server stands down through the witnesses first, its doors as the permit has them until a majority took that')
  let said = false
  const slow = setTimeout(() => { said = true; sayClosed(standDownDetail(o.runtime)) }, o.sayAfterMs ?? STAND_DOWN_SAY_MS)
  slow.unref?.()
  const r = await o.runtime.standDown()
  clearTimeout(slow)
  if (said) sayOpen()
  if (!r.ok) {
    state = r.superseded ? null : { state: 'standing-down', since, why: r.why }
    return
  }
  // A server that began its own stop meanwhile keeps its doors closed: it ends.
  if (o.runtime.status().state === 'stopped') return
  // Back on before it stood: the permit stays (its records stay unstamped until the next start, still a stand-down),
  // and the next time it goes off the stand-down ends at once (it stood already).
  if (readHomeSwitchConfig(o.home).flag) {
    state = { state: 'stood-down', since, at: new Date().toISOString(), record: r.record, keptPermit: true, why: 'the experiment is on again: this server keeps the permit until its next start, or until the experiment goes off again' }
    log('info', 'leader switch: stood down, but the experiment is on again: this server keeps leading with the permit until its next start, or until the experiment goes off again', { record: r.record })
    const again = standDownWhenExperimentOff(o.home, () => { void endStandDown(o, since, r.record) })
    stopWithRuntime(o.runtime, again)
    return
  }
  await endStandDown(o, since, r.record)
}

/** A runtime's stop also ends a watch tied to it (the stand-down's own wrapper of stop). */
function stopWithRuntime(rt: PermitRuntime, w: { stop(): void }): void {
  const stop = rt.stop
  rt.stop = () => { w.stop(); return stop() }
}

/** How long the stand-down's last standby batch waits for the batches' runner (a boot starts it a moment after the permit). */
export const LAST_BATCH_RUNNER_WAIT_MS = 30_000

/**
 * The leader's last batch with the experiment off (standby/runner.ts lastBatch), once it stood down: its copy then says
 * the experiment is off (and holds the home as it runs from now on), so the standby's receiver removes its watch
 * pointer and its daemon ends the takeover watch. Best effort, after the doors opened: the stand-down stood at the
 * witnesses whatever this does, and a standby out of reach keeps its watch, which reads the stand-down and never takes
 * over, until a batch with the experiment off arrives.
 */
async function lastBatchAfterStandDown(log: Log): Promise<void> {
  const runner = await (await import('../../standby/runner.js')).whenStandbyRunner(LAST_BATCH_RUNNER_WAIT_MS)
  if (!runner) { log('info', 'leader switch: no standby runner in this server, so no last standby batch after the stand-down (a standby keeps its watch, which reads the stand-down)'); return }
  await runner.lastBatch()
}

/** The stand-down stood: the permission goes back, the doors open with no permit, the note and the stamp go, and a last standby batch. */
async function endStandDown(o: { runtime: PermitRuntime; home: string; me: string; log?: Log }, since: string, record: number): Promise<void> {
  const log = o.log ?? (() => {})
  // Stopping, or another machine leads (a switch, a takeover from before the stand-down): the doors stay as they are.
  const now = o.runtime.status().state
  if (now === 'stopped' || now === 'lost' || now === 'handing-over' || now === 'handed-over') return
  await o.runtime.stop()
  const doors = await import('./doors.js')
  doors.setOutwardDoorChecker(null)
  doors.notifyOutwardDoorsOpened()
  await (await import('./witness-transport.js')).closeWitnessLinks().catch(() => {})
  await gated(async () => { fs.rmSync(takeoverRanFile(o.home), { force: true }); fs.rmSync(progressFile(o.home), { force: true }) })
    .catch((err: unknown) => log('warn', 'leader switch: the note that this home ran the takeover could not be removed after the stand-down (the next boot with the experiment off stands down again)', { error: err instanceof Error ? err.message : String(err) }))
  appendMayAct(o.home, { machine: o.me, event: 'lost', mayAct: false, record, why: 'stood down (the experiment is off): this server runs with no permit from here' })
  state = { state: 'stood-down', since, at: new Date().toISOString(), record }
  log('info', 'leader switch: stood down; this server runs with no permit, as with the experiment off', { record })
  void lastBatchAfterStandDown(log).catch((err: unknown) => log('warn', 'leader switch: the last standby batch after the stand-down failed', { error: err instanceof Error ? err.message : String(err) }))
}

/**
 * A home that ran with the takeover whose config cannot reach the witnesses (no usable leader_switch section): it
 * cannot stand down, so the doors stay closed for this process, said in Walnut Health. Way out: the section back (a
 * restart then stands down), or a person who knows the standby will never take over removes the note and the stamp.
 */
export async function cannotStandDown(home: string, problem: string, log?: Log): Promise<void> {
  const why = `this home ran with the automatic takeover, but its config has no usable leader_switch section (${problem}): it cannot record its stand-down at the witnesses`
  state = { state: 'blocked', since: new Date().toISOString(), why }
  const doors = await import('./doors.js')
  doors.setOutwardDoorChecker((kind, opId) => {
    const err = new Error(`the outward doors stay closed until this home stands down (refused: ${kind} ${opId}): ${why}`)
    err.name = 'PermitNotHeld'
    throw err
  }, () => false)
  log?.('warn', `leader switch: ${why}; its outward doors stay closed: put the section back and start again, or remove ${takeoverRanFile(home)} and ${progressFile(home)} once the standby can no longer take over`)
  sayClosed(`${clause(why)}. Put the leader_switch section back and start Walnut again, or, once the standby can no longer take over (its watch stopped, its copy gone), remove ${takeoverRanFile(home)} and ${progressFile(home)}.`)
}

let watches = 0

/** `act` once the experiment is off in `home`'s config, read at every config:changed (Settings writes one). */
export function standDownWhenExperimentOff(home: string, act: () => void): { stop(): void } {
  const name = `leader-stand-down-${++watches}`
  let stopped = false
  const check = () => {
    if (stopped) return
    if (!readHomeSwitchConfig(home).flag) { stopped = true; act() }
  }
  void import('../../event-bus.js').then(({ bus }) => {
    if (!stopped) bus.subscribe(name, check, { global: true, interest: ['config:changed'] })
  }).catch(() => {})
  return {
    stop() {
      stopped = true
      void import('../../event-bus.js').then(({ bus }) => bus.unsubscribe(name)).catch(() => {})
    },
  }
}
