/**
 * When a check trigger that comes back after a restart runs first: never before the slot its last
 * run set. Pure; the host's trigger runs (daemon-trigger-runs.ts newArmedTrigger) call it.
 */
import type { TriggerHostState } from './trigger-check-core.js'

/**
 * The slot a check's last run set, from its kept memory: the next run its latest check recorded, or,
 * when that check is not the last run (a fire clears it), the last run plus `cadenceMs`. Never run: none.
 */
export function keptSlotMs(state: Pick<TriggerHostState, 'lastRunAtMs' | 'lastCheck'>, cadenceMs: number): number | undefined {
  const last = state.lastRunAtMs
  if (typeof last !== 'number' || !Number.isFinite(last)) return undefined
  const recorded = state.lastCheck?.atMs === last ? state.lastCheck.nextRunAtMs : undefined
  return typeof recorded === 'number' && Number.isFinite(recorded) ? recorded : last + cadenceMs
}

/**
 * When a check trigger that comes back over the memory it kept (a restart of this server, a reboot)
 * first runs: at `slotMs`, the slot its last run set (keptSlotMs), never sooner. 2026-12-11 a 2 h check
 * on the Mac ran 15 s after each of six restarts, 30 min apart, because every boot armed it 15 s out.
 * Due or overdue (its slot passed while no server ran) it catches up after `delayMs`; never run (no
 * slot), it runs after `delayMs` as a new one does. A slot further than one cadence from now (the
 * clock went back) waits one cadence at most.
 */
export function firstCheckAtMs(slotMs: number | undefined, cadenceMs: number, now: number, delayMs: number): number {
  const soonest = now + Math.max(0, delayMs)
  if (typeof slotMs !== 'number' || !Number.isFinite(slotMs)) return soonest
  return Math.max(soonest, Math.min(slotMs, now + cadenceMs))
}
