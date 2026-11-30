/**
 * The leader's side of a placed plugin's outward sends (the experiment plugin_backend_on_host):
 * the two routes on the backend door (backend-leader-door.ts) a host replica asks before and after
 * each send of a plugin it runs for this leader (replica/leader-sends.ts).
 *
 *   send/begin  {pluginId, kind, opId}          the leader's write permission counts the send, once
 *   send/report {pluginId, opId, outcome}       how it ended: sent, not-sent or unknown
 *   send/status {pluginId, opId}                where the op stands now (read only): what a replica
 *                                               that lost a begin's answer asks before it sends again
 *
 * The send is counted by the permit runtime exactly as a mail send is (runtime.ts beginSend): the op
 * id is registered with a majority of the witnesses, marked sending, and its outcome kept in the
 * permit record and in the data (cache/leader-op-outcomes.json), so an id is sent once across a
 * retry, a handover and a restart of either machine. The op id is namespaced by plugin
 * (`plugin-backend:<pluginId>:<opId>`), so a plugin can count nothing under another's name. The
 * door already checked that the caller is the host this plugin is held on now.
 *
 * With no permit that can count it (the switchable leader off, a trial, no witnesses reached) a
 * begin is refused with words that say so: a send from another machine cannot be counted once, so
 * nothing was sent. Only account-reach kinds (doors.ts DOOR_REACH) are counted here.
 *
 * A 'not-sent' report for an op still being sent is taken only for one this route began (the replica
 * settling a begin whose answer it lost, replica/leader-sends.ts): an op the leader is sending itself
 * under the same id (outward-send.ts, a plugin it once held for that machine) is never ended by the
 * replica's word.
 */
import { pluginSendIdProblem, pluginSendOpId } from '../../lib/plugin-backend-names.js'
import { DOOR_REACH, isPermitRefusal, knownOpState, type OutwardDoorKind } from '../leader/switch/doors.js'
import type { OpStatus } from '../leader/permit/ops.js'
import { registerBackendLeaderRoute, type BackendLeaderAnswer } from './backend-leader-door.js'
import { clause } from '../../utils/format.js'
import { placedSendsCounted } from './placed-sends.js'

/** The part of the permit the routes use (leader/switch/runtime.ts PermitRuntime). */
export interface SendPermit {
  runtime: {
    beginSend(kind: OutwardDoorKind, opId: string): Promise<void>
    reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void
    sendStatus(opId: string): OpStatus
  }
  trial: boolean
}

export interface BackendLeaderSendsDeps {
  /** The running permit of this server, or null (leader/switch/boot.ts currentLeaderPermit). */
  permit?(): Promise<SendPermit | null>
}

const NO_PERMIT = "Walnut's leader cannot count a send from another machine once (it holds no write permission to count it against, or it runs as a trial), so nothing was sent."

function refuse(status: number, message: string, extra: Record<string, unknown> = {}): BackendLeaderAnswer {
  return { status, json: { ok: false, message, ...extra } }
}

let permitOverride: (() => Promise<SendPermit | null>) | null = null
/** Tests: the permit this leader holds (null: the real one, leader/switch/boot.ts currentLeaderPermit). */
export function _setLeaderSendPermitForTest(fn: (() => Promise<SendPermit | null>) | null): void {
  permitOverride = fn
}

async function defaultPermit(): Promise<SendPermit | null> {
  if (permitOverride) return permitOverride()
  return (await import('../leader/switch/boot.js')).currentLeaderPermit()
}

/**
 * Whether this leader can count a send from another machine once: the very question the send routes
 * answer before they count one (no permit, or a trial, refuses with no-permit). A placement asks it before it
 * is accepted, so a plugin is never put where every send it makes is refused.
 */
export async function leaderCountsSends(deps: BackendLeaderSendsDeps = {}): Promise<boolean> {
  const permit = await (deps.permit ?? defaultPermit)()
  return !!permit && !permit.trial
}

/** Whether a placement of `ids` (a plugin and what moves with it) is refused for want of a write permission to count its sends against. */
export async function placementLacksPermit(ids: readonly string[], deps: BackendLeaderSendsDeps = {}): Promise<boolean> {
  return ids.some((id) => placedSendsCounted(id)) && !(await leaderCountsSends(deps))
}

/**
 * Ops send/begin began and no report ended yet (the replica's sends in flight). Kept across the
 * routes' installs: a report that arrives after the experiment was turned off (only the settling
 * routes then, backend-runner.ts) still ends the op its begin counted.
 */
const fromReplica = new Set<string>()

/**
 * Serve send/begin, send/report and send/status on the backend door; with `settlesOnly`, only the
 * two that settle what a host began (the experiment off, while the leader's record still names a
 * plugin placed before). Returns their removal.
 */
export function installBackendLeaderSends(deps: BackendLeaderSendsDeps = {}, o: { settlesOnly?: boolean } = {}): () => void {
  const permitNow = deps.permit ?? defaultPermit

  const removeBegin = o.settlesOnly ? () => {} : registerBackendLeaderRoute('send/begin', async ({ pluginId, body }) => {
    const kind = body.kind
    if (typeof kind !== 'string' || !(kind in DOOR_REACH) || DOOR_REACH[kind as OutwardDoorKind] !== 'account') {
      return refuse(400, `A plugin send is counted only for a door that reaches an account: ${JSON.stringify(kind)} is not one, so nothing was sent.`)
    }
    const problem = pluginSendIdProblem(body.opId)
    if (problem) return refuse(400, `This plugin send cannot be counted: ${problem}, so nothing was sent.`)
    const permit = await permitNow()
    if (!permit || permit.trial) return refuse(503, NO_PERMIT, { refused: 'no-permit' })
    try {
      const opId = pluginSendOpId(pluginId, body.opId as string)
      await permit.runtime.beginSend(kind as OutwardDoorKind, opId)
      fromReplica.add(opId)
      return { status: 200, json: { ok: true } }
    } catch (err) {
      if (!isPermitRefusal(err)) throw err
      const known = knownOpState(err)
      const message = (err as Error).message
      // A known op is never sent again under its id; any other refusal (no permission now) a later try may pass.
      return known
        ? refuse(409, `${clause(message)}. Nothing was sent now.`, { known, refused: 'known' })
        : refuse(503, `${clause(message)}. Nothing was sent.`, { refused: 'permit' })
    }
  })

  const removeReport = registerBackendLeaderRoute('send/report', async ({ pluginId, body }) => {
    const outcome = body.outcome
    if (outcome !== 'sent' && outcome !== 'not-sent' && outcome !== 'unknown') return refuse(400, 'A send ends as sent, not-sent or unknown.')
    const problem = pluginSendIdProblem(body.opId)
    if (problem) return refuse(400, `This plugin send cannot be reported: ${clause(problem)}.`)
    const permit = await permitNow()
    if (!permit || permit.trial) return refuse(503, NO_PERMIT, { refused: 'no-permit' })
    const opId = pluginSendOpId(pluginId, body.opId as string)
    if (outcome === 'not-sent' && !fromReplica.has(opId) && permit.runtime.sendStatus(opId) === 'sending') {
      return refuse(409, 'This send is being made by the leader itself under the same id: the other machine cannot end it, and does not send it.', { known: 'sending', refused: 'known' })
    }
    fromReplica.delete(opId)
    permit.runtime.reportSend(opId, outcome)
    return { status: 200, json: { ok: true } }
  }, { settles: true })

  const removeStatus = registerBackendLeaderRoute('send/status', async ({ pluginId, body }) => {
    const problem = pluginSendIdProblem(body.opId)
    if (problem) return refuse(400, `This plugin send cannot be looked up: ${clause(problem)}.`)
    const permit = await permitNow()
    if (!permit || permit.trial) return refuse(503, NO_PERMIT, { refused: 'no-permit' })
    return { status: 200, json: { ok: true, state: permit.runtime.sendStatus(pluginSendOpId(pluginId, body.opId as string)) } }
  }, { settles: true })

  return () => { removeBegin(); removeReport(); removeStatus() }
}
