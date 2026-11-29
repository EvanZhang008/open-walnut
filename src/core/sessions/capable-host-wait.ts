/**
 * A start that asks for what a machine has (`host: "@ios"`, core/hosts/host-select.ts) while every
 * machine that has it is out of reach (the Mac asleep while Walnut leads from a cloud box) waits in
 * the start queue for one to come back, instead of being refused. Behind the experimental flag
 * `wait_for_capable_host`; off, such a start is refused as before.
 *
 * Only an agent's automatic start waits (host-admission.ts isAutomaticStart), as with the slot wait
 * (start-queue.ts): a person's own start answers at once. A selector no machine Walnut knows has is
 * still refused at once: nothing would come back. The entry keeps the selector as its host, so the
 * queue's replay picks again among the machines connected then (a second Mac that woke first
 * serves as well). It waits at most CAPABLE_HOST_WAIT_MS, then fails loudly to its asker like any
 * queued start that could not start.
 */
import type { StartQueueEntry } from '../types.js'
import type { SessionStartParams, SessionStartResult } from './task-start.js'

/** A night's sleep of the Mac and a working day after it. */
export const CAPABLE_HOST_WAIT_MS = 12 * 3600_000

async function flagOn(): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
  return experimentalEnabled((await getConfig()).experimental, 'wait_for_capable_host')
}

/** The words a queued entry carries: which machines it waits for. */
export function waitReason(outOfReach: readonly string[]): string {
  const names = outOfReach.length > 3 ? `${outOfReach.slice(0, 3).join(', ')} and ${outOfReach.length - 3} more` : outOfReach.join(', ')
  return `${names} ${outOfReach.length === 1 ? 'is' : 'are'} out of reach`
}

/**
 * Queue a `@tag` start that no connected machine can take while some that could are away; null
 * when it must be refused now (the flag off, a person's start, a replay, nothing to wait for, a
 * start bound to a workspace or a frozen plan).
 */
export async function waitForCapableHost(params: SessionStartParams, outOfReach: readonly string[]): Promise<SessionStartResult | null> {
  if (!outOfReach.length || params.queuedAt || !params.host || params.workspace || params.startAttemptId) return null
  if (!await flagOn()) return null
  const { isAutomaticStart } = await import('./host-admission.js')
  if (!await isAutomaticStart(params)) return null
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(params.taskIdPrefix)
  if (task.workspace) return null
  const { queueStart } = await import('./start-queue.js')
  return queueStart(params, task.id, { host: params.host, reason: waitReason(outOfReach), wait: 'host' })
}

/** A replay's refusal that still means "wait": the machines that have it are away, within the time, the flag still on. */
export async function stillWaitingForHost(entry: StartQueueEntry, err: unknown): Promise<boolean> {
  if (!entry.wait_for_host || Date.now() - Date.parse(entry.at) >= CAPABLE_HOST_WAIT_MS) return false
  const e = err as { body?: { code?: unknown }; outOfReach?: unknown } | null
  if (e?.body?.code !== 'no_capable_host' || !Array.isArray(e.outOfReach) || !e.outOfReach.length) return false
  return flagOn()
}

/** What its asker reads when the wait ends without a start. */
export function gaveUpWords(entry: StartQueueEntry, error: string): string {
  const hours = Math.round((Date.now() - Date.parse(entry.at)) / 3600_000)
  return `It waited ${hours >= 1 ? `${hours} hour${hours === 1 ? '' : 's'}` : 'under an hour'} for a machine with ${String(entry.host ?? '').replace(/^@/, '').split('+').join(' and ')}: ${error}`
}
