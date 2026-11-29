/**
 * The automatic takeover turned off on a home that ran with it (docs/reference/leader-switch.md, "Turning the takeover
 * off"). Turning the experiment off takes effect only once the witnesses recorded it, never through the standby: a
 * standby that reads no batch any more (the leader sends none with the experiment off, standby/runner.ts) still watches
 * the leader's record, and takes over once it ran out. So the leader stands down first:
 *
 *   - which home: one that ran with the takeover as this machine (its own progress stamp is in cache/leader-progress.json,
 *     written only then: progress.ts), at a boot with the experiment off (boot.ts), or while its server runs and the
 *     experiment goes off (Settings: config:changed);
 *   - the record: from then on no record of this machine carries a progress stamp (runtime.ts standDown), and the stand-
 *     down stood once a majority took one (a renew while it leads, a grant once its record ran out). A standby reads a
 *     record whose holder's own stamp is missing, after stamps of that holder, as a stand-down (takeover.ts
 *     judgeTakeover), and never takes over from it;
 *   - the doors: as the permit has them until then (open while it leads, closed while it cannot reach a majority), then
 *     the permission goes back (the planned stop's release, with no stamp either) and the server runs with no permit, as
 *     with the experiment off. The stamp file goes, so the next boot with the experiment off asks the witnesses nothing;
 *   - another machine took the lead first: this server learns it from the witnesses as with the takeover on (boot.ts
 *     marks the home, the server runs as its standby).
 *
 * Here: whether a home ran with the takeover, the stand-down's last steps, and the watch for the experiment going off.
 */
import fs from 'node:fs'
import { gated } from '../../../utils/write-gate.js'
import { appendMayAct } from './records.js'
import { progressFile, readProgress } from './progress.js'
import { permitHolderId } from './machine-id.js'
import { readHomeSwitchConfig } from './settings.js'
import type { PermitRuntime } from './runtime.js'

export interface StandDownState {
  /** standing-down: the witnesses have not taken it yet (the doors as the permit has them); stood-down: no permit from then. */
  state: 'standing-down' | 'stood-down'
  since: string
  at?: string
  /** The record of this machine with no stamp that a majority took. */
  record?: number
  why?: string
}

let state: StandDownState | null = null
const begun = new WeakSet<PermitRuntime>()

/** This server's stand-down, for `walnut leader status` (GET /api/leader/status); null when none began. */
export function standDownState(): StandDownState | null {
  return state
}

export function resetStandDownForTest(): void {
  state = null
}

/** Whether `home` ran with the automatic takeover as this machine: its own progress stamp is in it. */
export function ranTakeoverHere(home: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const stamp = readProgress(home)
  return !!stamp && stamp.by === permitHolderId(env)
}

type Log = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

/** Stand down through the witnesses, then run with no permit (once per runtime; resolves when it ended either way). */
export async function standDownHere(o: { runtime: PermitRuntime; home: string; me: string; log?: Log }): Promise<void> {
  if (begun.has(o.runtime)) return
  begun.add(o.runtime)
  const log = o.log ?? (() => {})
  const since = new Date().toISOString()
  state = { state: 'standing-down', since }
  log('warn', 'leader switch: the experiment switchable_leader is off on a home that ran with the automatic takeover: this server stands down through the witnesses first, its doors as the permit has them until a majority took that')
  const r = await o.runtime.standDown()
  if (!r.ok) {
    state = r.superseded ? null : { state: 'standing-down', since, why: r.why }
    return
  }
  // A server that began its own stop meanwhile keeps its doors closed: it ends.
  if (o.runtime.status().state === 'stopped') return
  await o.runtime.stop()
  const doors = await import('./doors.js')
  doors.setOutwardDoorChecker(null)
  doors.notifyOutwardDoorsOpened()
  await (await import('./witness-transport.js')).closeWitnessLinks().catch(() => {})
  await gated(async () => fs.rmSync(progressFile(o.home), { force: true }))
    .catch((err: unknown) => log('warn', 'leader switch: the progress stamp could not be removed after the stand-down (the next boot with the experiment off stands down again)', { error: err instanceof Error ? err.message : String(err) }))
  appendMayAct(o.home, { machine: o.me, event: 'lost', mayAct: false, record: r.record, why: 'stood down (the experiment is off): this server runs with no permit from here' })
  state = { state: 'stood-down', since, at: new Date().toISOString(), record: r.record }
  log('info', 'leader switch: stood down; this server runs with no permit, as with the experiment off', { record: r.record })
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
