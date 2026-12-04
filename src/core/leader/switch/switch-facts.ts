/**
 * What a switch from this home reads as, from its files only: the source job's record, its lock and the cancel
 * request. The Settings window (window-switch.ts) and the old home's standby (standby-switch.ts) show these facts.
 * Read only, and it reaches no job, link or server: the standby's imports stay off every host link
 * (tests/core/leader/switch/standby-no-host-link.test.ts).
 */
import fs from 'node:fs'
import type { SourceStep, StartedBy, SwitchState } from './flow.js'
import type { LeaderSwitchSettings } from './settings.js'

/** How recent the readiness check of the host must be for a start from the window (and for a resume's kept verdict). */
export const START_CHECK_FRESH_MS = 10 * 60_000

/**
 * Steps a cancel is offered in: the handover, before the switch stop. The job reads a cancel between its steps
 * (source-job.ts) and never in its preflight (a new switch's record is first written at the handover), so one asked in
 * the handover is taken before the stop, while the old server still runs, and rolls the switch back. From the stop on
 * (stop-source, wait-target, still PRE_COMMIT to the job) the final mark is out and the new leader may commit whatever
 * this side does: a cancel then is a race this side can lose, so it is not offered (the command's `--cancel` still
 * asks). A cancel asked as the handover ends can still land at the stop: the job then goes on as for the command's,
 * and the page reads the outcome with the permission (Not cancelled when the new leader took over).
 */
const CANCELLABLE = new Set<SourceStep>(['handover'])

/** What the window shows of the switch from this home (the source job's record), read only. */
export interface WindowSwitchFacts {
  id: string
  to: string
  step: SourceStep
  /** The source job holds its lock now. */
  running: boolean
  /** A cancel still rolls it back (it keeps the main Walnut here). */
  cancellable: boolean
  /** The witnesses took the new leader's record: from here only forward. */
  committed: boolean
  /** The handover record's number, once written. */
  handover: number | null
  cancelAsked: boolean
  startedAt: string
  startedBy: StartedBy | null
  rollbackWhy: string | null
  /** The job's own refusal, as it wrote it (its preflight's, its lock's): nothing changed. */
  refused: string | null
  /** When a cancel asked after the final mark was asked (flow.ts SwitchState.cancelTooLate): the switch went on. */
  cancelTooLate: string | null
  /** The job's last line. */
  last: { step: string; at: string; note?: string } | null
  /** When the old leader's server began its switch stop (flow.ts SwitchState.stoppedAt): Walnut is down from then. */
  stoppedAt: string | null
}

/** The home's switch record and the pid holding its job's lock, as they read now. */
export async function readSwitchRecord(home: string): Promise<{ st: SwitchState | null; holder: number | null }> {
  const [{ readSwitchState }, { lockHolder, switchLockFile }] = await Promise.all([import('./flow.js'), import('./records.js')])
  return { st: readSwitchState(home), holder: lockHolder(switchLockFile(home)) }
}

/** The facts of the record `st` (null: none), its job's lock held by `holder`. */
export async function factsOf(home: string, st: SwitchState | null, holder: number | null): Promise<WindowSwitchFacts | null> {
  if (!st) return null
  const { sourceCancelFile } = await import('./flow.js')
  let cancelAsked = false
  try { cancelAsked = (JSON.parse(await fs.promises.readFile(sourceCancelFile(home), 'utf8')) as { switchId?: string }).switchId === st.id } catch { /* none */ }
  const committed = st.commit !== undefined || st.step === 'hand-off' || st.step === 'done'
  const refused = st.step === 'rolled-back' && st.rollbackWhy?.startsWith('refused') ? st.rollbackWhy.replace(/^refused:?\s*/, '') : null
  return {
    id: st.id, to: st.to, step: st.step, running: holder !== null, cancellable: !committed && CANCELLABLE.has(st.step), committed, handover: st.handover ?? null, cancelAsked,
    startedAt: st.startedAt, startedBy: st.startedBy ?? null, rollbackWhy: st.rollbackWhy ?? null, refused, cancelTooLate: st.cancelTooLate ?? null, last: st.log.at(-1) ?? null,
    stoppedAt: st.stoppedAt ?? null,
  }
}

/** The host row of a machine of leader_switch.machines: its host_key, else its id (own-host-row.ts machineOfHost the other way). */
export function hostOfMachine(settings: LeaderSwitchSettings | null, machine: string): string {
  return settings?.machines.find((m) => m.id === machine)?.hostKey ?? machine
}
