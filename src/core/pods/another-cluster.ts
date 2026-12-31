/**
 * An open that failed in one cluster goes to the next before its start goes to an ordinary machine
 * (docs/reference/kubernetes-pods.md, "Which start gets one").
 *
 * The task's start stays queued all the while and the record changes in one write, so its words go
 * once. A pod has the same name in every cluster, so the first one must be out of the way: deleted, its
 * invite called back, its host row gone. One that could not be deleted then (its controller is away) can no
 * longer join; it stays on the record as `left`, and the minute's pass deletes it.
 */
import { log } from '../../logging/index.js'
import { clause, errClause } from '../../utils/format.js'
import type { Config } from '../types.js'
import { NetError } from '../net/net-error.js'
import { openingBackends, podBackend } from './config.js'
import { freePodName } from './host.js'
import { patience } from './patience.js'
import type { PodBackendConfig, TaskPod } from './types.js'

/** No cluster would do better. */
export class NoClusterHelpsError extends Error {}
/** Said by this machine or the companion for good (none is paired, the network is off): no wait and no other cluster helps. */
export const isFinalNetError = (err: unknown): boolean => err instanceof NetError && err.status < 500 && err.status !== 429

const POLL_MS = 3_000
const manager = () => import('./manager.js')
const configNow = async () => (await import('../config-manager.js')).getConfig()
const labelOf = (config: Config, id: string) => podBackend(config, id)?.label?.trim() || id

/** `open` in the cluster its record names, then in each other one with room. It throws once none opened it, saying why of each. */
export async function openInAny(taskId: string, open: () => Promise<void>): Promise<void> {
  for (;;) {
    try { return await open() } catch (err) {
      const next = await moveOn(taskId, err).catch((e: unknown) => {
        log.session.warn('pods: an open that failed could not go to another cluster', { taskId, error: String(e) })
        return { why: `no other cluster was tried: ${errClause(e)}` }
      })
      if (next === 'moved') continue
      const pod = (await (await manager()).taskOf(taskId))?.pod
      const before = (pod?.tried ?? []).filter((t) => t.why && t.backend !== pod!.backend)
      if (!pod || (!next.why && !before.length)) throw err
      const config = await configNow()
      const said = [...before, { backend: pod.backend, why: errClause(err) }].map((t) => `${labelOf(config, t.backend)}: ${clause(t.why)}`)
      throw new Error([...said, ...(next.why ? [next.why] : [])].join('; '))
    }
  }
}

/**
 * 'moved': its record names another cluster now. Not when no cluster could help, nobody waits for it any
 * more, or a pod is opened again: what was kept of that one may be in its own cluster's bucket.
 */
async function moveOn(taskId: string, err: unknown): Promise<'moved' | { why?: string }> {
  const { AWAY_MS, backendWithRoom, editTaskPod, nobodyWaits, taskOf } = await manager()
  const task = await taskOf(taskId)
  const pod = task?.pod
  if (!task || !pod || pod.wants !== 'open' || pod.again || pod.ready_at) return {}
  if (err instanceof NoClusterHelpsError || isFinalNetError(err) || await nobodyWaits(task)) return {}
  const config = await configNow()
  const not = new Set([pod.backend, ...(pod.tried ?? []).filter((t) => t.why).map((t) => t.backend)])
  if (!openingBackends(config).some((b) => !not.has(b.id))) return {}
  let room = await backendWithRoom(undefined, not)
  // One that cannot be asked now may be back in a moment, as the first one's own is waited for. Its record goes on asking for a pod.
  for (const away = patience(AWAY_MS); !room.backend && room.away && !away.over();) {
    await editTaskPod(taskId, (p) => (p?.wants === 'open' ? { ...p, message: 'It did not open; waiting for the connection to another cluster.' } : undefined))
    await new Promise((r) => setTimeout(r, POLL_MS))
    const cur = await taskOf(taskId)
    if (!cur?.pod || await nobodyWaits(cur)) return {}
    room = await backendWithRoom(undefined, not)
  }
  const { backend: next, why: full } = room
  if (!next) return { why: `no other cluster could take it: ${clause(full ?? 'it did not say why')}` }
  const b = podBackend(config, pod.backend)
  const gone = !!b && await (await import('./closing.js')).dropUnusedPod(b, pod.name).then(() => true, (e: unknown) => {
    log.session.warn('pods: a pod that failed to open could not be dropped; the next pass tries again', { taskId, backend: pod.backend, error: String(e) })
    return false
  })
  await freePodName(pod.name, pod.invites ?? [], gone)
  // Cancelled while the first one was put away: no pod is asked for in vain.
  const still = await taskOf(taskId)
  if (!still?.pod || await nobodyWaits(still)) return {}
  const why = errClause(err).slice(0, 300) || 'it did not say why'
  const at = new Date().toISOString()
  const moved = await editTaskPod(taskId, (p) => (p?.wants === 'open' && p.backend === pod.backend ? {
    ...p, backend: next.id, state: 'wanted', at, opened_at: at, invites: undefined,
    message: `It did not open in ${labelOf(config, pod.backend)}; asking ${labelOf(config, next.id)} for a pod.`,
    tried: [...(p.tried ?? []).filter((t) => t.backend !== p.backend), { backend: p.backend, why, ...(gone ? {} : { left: true as const }) }],
  } : undefined))
  if (moved?.backend === next.id) log.session.info('pods: an open that failed goes to another cluster', { taskId, pod: pod.name, from: pod.backend, to: next.id, why, left: !gone })
  return 'moved'
}

/** What a new record of the task's pod keeps of the one before: pods left in a cluster, still to be deleted. */
export function leftOf(pod: TaskPod | null | undefined): Pick<TaskPod, 'tried'> {
  const left = pod?.tried?.filter((t) => t.left)
  return left?.length ? { tried: left.map((t) => ({ backend: t.backend, why: '', left: true as const })) } : {}
}

/** Delete what a failed open left in this cluster, and forget it on the task. */
export async function dropLeft(b: PodBackendConfig, taskId: string): Promise<void> {
  await (await import('./closing.js')).dropTriedPod(b, taskId)
  await (await manager()).editTaskPod(taskId, (p) => {
    if (!p) return undefined
    const tried = (p.tried ?? []).map((t) => (t.backend === b.id ? { backend: t.backend, why: t.why } : t)).filter((t) => t.why || 'left' in t)
    // Its start was cancelled: the record was kept for this alone.
    if (p.state === 'closed' && !p.wants && !p.ready_at && !p.saved && !p.bucket && !tried.some((t) => 'left' in t)) return null
    return { ...p, tried: tried.length ? tried : undefined }
  })
}
