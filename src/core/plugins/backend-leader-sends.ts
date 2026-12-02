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
 * The send is counted by the leader's counter (leader/switch/boot.ts currentSendCounter): the permit runtime when the leader switch
 * is set up (runtime.ts beginSend), else the solo send ledger of a leader with none (leader/switch/local-sends.ts), both with the
 * same meaning: the op id is marked sending before the send, and its outcome kept, so an id is sent once across a retry, a handover
 * and a restart of either machine (under the permit the id is also registered with a majority of the witnesses, and its outcome kept
 * in the permit record and in the data, cache/leader-op-outcomes.json). The op id is namespaced by plugin
 * (`plugin-backend:<pluginId>:<opId>`), so a plugin can count nothing under another's name. The
 * door already checked that the caller is the host this plugin is held on now.
 *
 * With nothing that can count it (a trial, no witnesses reached under a permit, a server on a copy of the person's data) a begin is
 * refused with words that say so: a send from another machine cannot be counted once, so nothing was sent. Only account-reach
 * kinds (doors.ts DOOR_REACH) are counted here.
 *
 * A 'not-sent' report for an op still being sent is taken only for one this route began (the replica
 * settling a begin whose answer it lost, replica/leader-sends.ts): an op the leader is sending itself
 * under the same id (outward-send.ts, a plugin it once held for that machine) is never ended by the
 * replica's word.
 */
import { pluginSendIdProblem, pluginSendOpId } from '../../lib/plugin-backend-names.js'
import { DOOR_REACH, accountDoorsClosedWhy, isPermitRefusal, knownOpState, leaderPermitActive, permitCountsSends, type OutwardDoorKind } from '../leader/switch/doors.js'
import type { SendCounter } from '../leader/switch/local-sends.js'
import { registerBackendLeaderRoute, type BackendLeaderAnswer } from './backend-leader-door.js'
import { clause } from '../../utils/format.js'
import { placedSendsCounted } from './placed-sends.js'
import { sendGateWords, type SendGateWhy } from './send-gate-words.js'

/** The part of the permit the routes use (leader/switch/runtime.ts PermitRuntime). */
export interface SendPermit {
  runtime: SendCounter
  trial: boolean
  /** Whether the permit's doors are open now (a send would pass): absent reads as open. The real one asks doors.ts outwardDoorsOpen, the gate every send passes. */
  open?(): boolean
}

export interface BackendLeaderSendsDeps {
  /** What counts this server's sends now, or null (leader/switch/boot.ts currentSendCounter). */
  permit?(): Promise<SendPermit | null>
}

/** What a route answers when the gate is shut: the reason in words (send-gate-words.ts), and that nothing was sent. */
const gateRefusal = (why: SendGateWhy, pluginId: string): string => `${sendGateWords(why, pluginId).words} Nothing was sent.`

function refuse(status: number, message: string, extra: Record<string, unknown> = {}): BackendLeaderAnswer {
  return { status, json: { ok: false, message, ...extra } }
}

let permitOverride: (() => Promise<SendPermit | null>) | null = null
/** Tests: the permit this leader holds (null: the real one, leader/switch/boot.ts currentSendCounter). */
export function _setLeaderSendPermitForTest(fn: (() => Promise<SendPermit | null>) | null): void {
  permitOverride = fn
}

/**
 * What counts this leader's plugin sends now: the routes' own counter, and the one the leader's own copy of a plugin it
 * once held for another machine counts its sends in (outward-send.ts), so both machines' sends of one op id meet in it.
 */
export async function leaderSendCounter(): Promise<SendPermit | null> {
  if (permitOverride) return permitOverride()
  return (await import('../leader/switch/boot.js')).currentSendCounter()
}
const defaultPermit = leaderSendCounter

/**
 * Why nothing counts here: a copy of the person's data (its account doors are closed) is `isolated`; a restore drill's trial
 * server holds a checker with no sender (`trial`); anything else (the permit runtime stopping or starting) is `waiting`.
 */
const noCounterWhy = (): SendGateWhy => (accountDoorsClosedWhy() !== null ? 'isolated' : leaderPermitActive() && !permitCountsSends() ? 'trial' : 'waiting')

/**
 * Whether a send from another machine can be counted once now, and if not, which way the gate is shut. The gate is the one
 * a send passes (the permit's checker and sender, and its doors open: leader/switch/runtime.ts), asked here with the same
 * routes' own counter, so a placement and a send never disagree:
 *   no counter       the restore drill's trial server (a checker with no sender): 'trial'; a server on a copy of the data: 'isolated';
 *   a trial permit   a move's trial: 'trial';
 *   doors shut       the permit exists but is not held now (witnesses not reached, a handover, a lease running low): 'waiting'.
 * A leader with no leader switch always has a counter (the solo send ledger, local-sends.ts) and its doors are never shut.
 */
export async function leaderSendGate(deps: BackendLeaderSendsDeps = {}): Promise<{ open: true } | { open: false; why: SendGateWhy }> {
  const permit = await (deps.permit ?? defaultPermit)()
  if (!permit) return { open: false, why: noCounterWhy() }
  if (permit.trial) return { open: false, why: 'trial' }
  if (permit.open && !permit.open()) return { open: false, why: 'waiting' }
  return { open: true }
}

export async function leaderCountsSends(deps: BackendLeaderSendsDeps = {}): Promise<boolean> {
  return (await leaderSendGate(deps)).open
}

/** The gate for a placement of `ids` (a plugin and what moves with it): shut with its reason only for a plugin that sends something the leader counts. */
export async function placementSendGate(ids: readonly string[], deps: BackendLeaderSendsDeps = {}): Promise<SendGateWhy | null> {
  if (!ids.some((id) => placedSendsCounted(id))) return null
  const gate = await leaderSendGate(deps)
  return gate.open ? null : gate.why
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

  const removeBegin = o.settlesOnly ? () => {} : registerBackendLeaderRoute('send/begin', async ({ pluginId, body, from }) => {
    const kind = body.kind
    if (typeof kind !== 'string' || !(kind in DOOR_REACH) || DOOR_REACH[kind as OutwardDoorKind] !== 'account') {
      return refuse(400, `A plugin send is counted only for a door that reaches an account: ${JSON.stringify(kind)} is not one, so nothing was sent.`)
    }
    const problem = pluginSendIdProblem(body.opId)
    if (problem) return refuse(400, `This plugin send cannot be counted: ${problem}, so nothing was sent.`)
    const gate = await leaderSendGate({ permit: permitNow })
    if (!gate.open) return refuse(503, gateRefusal(gate.why, pluginId), { refused: 'no-permit', gate: gate.why })
    const permit = (await permitNow())!
    try {
      const opId = pluginSendOpId(pluginId, body.opId as string)
      await permit.runtime.beginSend(kind as OutwardDoorKind, opId, { pluginId, host: from.hostKey })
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
    if (!permit || permit.trial) return refuse(503, gateRefusal(permit ? 'trial' : noCounterWhy(), pluginId), { refused: 'no-permit', gate: permit ? 'trial' : noCounterWhy() })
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
    if (!permit || permit.trial) return refuse(503, gateRefusal(permit ? 'trial' : noCounterWhy(), pluginId), { refused: 'no-permit', gate: permit ? 'trial' : noCounterWhy() })
    return { status: 200, json: { ok: true, state: permit.runtime.sendStatus(pluginSendOpId(pluginId, body.opId as string)) } }
  }, { settles: true })

  return () => { removeBegin(); removeReport(); removeStatus() }
}
