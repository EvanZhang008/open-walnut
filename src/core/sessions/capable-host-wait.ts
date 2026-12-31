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
 *
 * Work that needs a Mac's tools on a server that is no Mac (hosts/mac-tools-place.ts) waits the same
 * way, under the same flag and clock, whether it is a start or a routine run (waitForMac,
 * mayWaitForMachine): its entry names no host, so the replay is placed again and goes to the Mac that is
 * back. A person's own start, a Mac no host Walnut knows, or the flag off: refused at once.
 */
import type { StartQueueEntry } from '../types.js'
import type { SessionStartParams, SessionStartResult } from './task-start.js'
import { machineWanted } from '../user-status.js'

/** A night's sleep of the Mac and a working day after it. */
export const CAPABLE_HOST_WAIT_MS = 12 * 3600_000

async function flagOn(): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
  return experimentalEnabled((await getConfig({ view: true })).experimental, 'wait_for_capable_host')
}

/** The words a queued entry carries: which machines it waits for. */
export function waitReason(outOfReach: readonly string[]): string {
  const names = outOfReach.length > 3 ? `${outOfReach.slice(0, 3).join(', ')} and ${outOfReach.length - 3} more` : outOfReach.join(', ')
  return `${names} ${outOfReach.length === 1 ? 'is' : 'are'} out of reach`
}

/**
 * Whether a `@tag` start that no connected machine can take may wait for one: the flag on, an
 * agent's automatic start, not a replay, not bound to a workspace or a frozen plan. Off, it is
 * refused at once, before anything else is read (as before the experiment).
 */
export async function mayWaitForCapableHost(params: SessionStartParams): Promise<boolean> {
  if (!params.host || params.workspace || params.startAttemptId) return false
  return mayWaitForMachine(params.queuedAt, () => automaticStart(params))
}

async function automaticStart(params: SessionStartParams): Promise<boolean> {
  const { isAutomaticStart } = await import('./host-admission.js')
  return isAutomaticStart(params)
}

/**
 * The one rule for every wait for a machine (a `@tag` start, a start or a routine run that needs a
 * Mac): a first try (not a replay, which the queue holds by stillWaitingForHost), the flag on, and
 * then an automatic start, never a person's.
 */
export async function mayWaitForMachine(queuedAt: string | undefined, automatic: () => Promise<boolean> | boolean): Promise<boolean> {
  if (queuedAt || !await flagOn()) return false
  return automatic()
}

/** What a wait for a Mac is filed under: its entry's `host` reads "a machine with macos" (endWords). */
export const MAC_WAIT_SELECTOR = '@macos'

/**
 * Queue a first start that needs a Mac's tools while the Macs that could take it are out of reach
 * (start-placement.ts noMacStart); null when it must be refused now. `why`: why it needs a Mac
 * (macToolsNeed), kept on the entry for its status and task_get.
 */
export async function waitForMac(params: SessionStartParams, outOfReach: readonly string[], why: string): Promise<SessionStartResult | null> {
  if (!outOfReach.length || params.host !== undefined || params.cwd !== undefined || params.workspace || params.startAttemptId) return null
  if (!await mayWaitForMachine(params.queuedAt, () => automaticStart(params))) return null
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(params.taskIdPrefix)
  if (task.workspace && !task.workspace.left) return null
  const { queueStart } = await import('./start-queue.js')
  return queueStart(params, task.id, { host: MAC_WAIT_SELECTOR, reason: waitReason(outOfReach), wait: 'host', placed: true, macWhy: why })
}

/**
 * Queue a `@tag` start that no connected machine can take while some that could are away, once the
 * start's other checks passed (task-start.ts); null when it must be refused now.
 */
export async function waitForCapableHost(params: SessionStartParams, outOfReach: readonly string[]): Promise<SessionStartResult | null> {
  const selector = params.host
  if (!outOfReach.length || !selector || !await mayWaitForCapableHost(params)) return null
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(params.taskIdPrefix)
  if (task.workspace && !task.workspace.left) return null
  const { queueStart } = await import('./start-queue.js')
  return queueStart(params, task.id, { host: selector, reason: waitReason(outOfReach), wait: 'host' })
}

/** Replays in a row that failed for some other reason while the machine came back (a link not up yet). */
const shaky = new Map<string, number>()
/** A machine that just woke can fail a start or two before its link settles: that many passes stay held. */
export const SHAKY_PASSES = 3

const isSelectorRefusal = (err: unknown): boolean => {
  const e = err as { body?: { code?: unknown }; outOfReach?: unknown } | null
  return e?.body?.code === 'no_capable_host' && Array.isArray(e.outOfReach) && e.outOfReach.length > 0
}

/**
 * A replay's failure that still means "wait": the machines that have it are away (or one just came
 * back and its start failed for a reason that is not an answer, its link not up yet, for a few
 * passes), within the time, with the flag still on.
 */
export async function stillWaitingForHost(entry: StartQueueEntry, err: unknown, taskId: string): Promise<boolean> {
  // Counted per wait (its entry's time): a later wait of the same task starts from none.
  const key = `${taskId}\0${entry.at}`
  if (!entry.wait_for_host || Date.now() - Date.parse(entry.at) >= CAPABLE_HOST_WAIT_MS || !await flagOn()) { shaky.delete(key); return false }
  if (isSelectorRefusal(err)) { shaky.delete(key); return true }
  // An answer (a 4xx the start gave) is final; anything else may be the link of a machine just back.
  const status = (err as { statusCode?: unknown } | null)?.statusCode
  if (typeof status === 'number' && status >= 400 && status < 500) { shaky.delete(key); return false }
  // A failure that left a session behind is told now: the next pass would drop the entry unsaid.
  const { getSessionsForTask } = await import('../session-tracker.js')
  const began = (await getSessionsForTask(taskId).catch(() => [])).some((r) => (r.startedAt ?? '') > entry.at)
  const n = (shaky.get(key) ?? 0) + 1
  if (began || n > SHAKY_PASSES) { shaky.delete(key); return false }
  shaky.set(key, n)
  return true
}

/** What its asker reads when the wait ends without a start: how long it waited only when that is why. */
export function endWords(entry: StartQueueEntry, err: unknown, error: string): string {
  if (!isSelectorRefusal(err)) return error
  const hours = Math.round((Date.now() - Date.parse(entry.at)) / 3600_000)
  return `It waited ${hours >= 1 ? `${hours} hour${hours === 1 ? '' : 's'}` : 'under an hour'} for ${machineWanted(String(entry.host ?? ''))}: ${error}`
}
