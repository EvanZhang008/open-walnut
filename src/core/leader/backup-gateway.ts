/**
 * What the cloud companion answers for a host's sessions while it leads
 * (docs/plan/walnut-control-plane.md). Cloud box only.
 *
 * A host's daemon answers everything it can from its own copy first (the
 * offline host). Only what it cannot answer reaches here, as a
 * `gateway-request` over the bridge:
 *   - a message to a session on another host (task_send): routed to that
 *     host's daemon with `leader.deliver`, which owns the reply request. A target stopped there is
 *     started with it by that host, by its own rules and limits, when it can (LEADER_DELIVER_START_CAPABILITY)
 *     and the experiment companion_own_machine is on; what it does not start is held for the primary;
 *   - a reply or a notice another host built for a session here
 *     (`leader.deliverText`): handed to the asker's host the same way;
 *   - reads and task writes outside the host's copy: run against this box's
 *     replica through the op registry, on the same routes the phone's calls
 *     reach (writes reach the primary through the replica's own task queue;
 *     the calls prove themselves with this server's self-call credential).
 *     A task this box made while it leads is on it alone until the primary's
 *     drain: the host's copy lacks it, so the host sends its calls on that task here
 *     (replica/row-source.ts copyMayLackTasks) and this box's replica answers them;
 *   - for a session on this very machine, with the experiment companion_own_machine on: every op a
 *     host's own server answers while the primary is away (companion-own-server.ts), since for that machine
 *     this box is that server;
 *   - a start (task_start): this box starts none, but for its own machine's (start-here.ts). A session's start of a task it
 *     made itself while it leads (its create not taken by the primary yet) is kept for the
 *     primary, which starts it when it is back (start-kept.ts, 2026-12-03); with a primary
 *     that does not take kept starts it is refused with when it can run (2026-12-02: such a
 *     task read "no such task" on its host).
 *     Every other start needs the primary: the host's own refusal stands (the daemon
 *     keeps it when this box takes nothing), with its reason the caller can act on;
 *   - the fleet (host_list, host_get): this box's own view, each host's link to it, said as that view;
 *   - an approval a session asks for, on a box that keeps led asks (led-asks-gateway.ts): made in
 *     this box's own store while it leads the asking host, and waited on, spent and withdrawn here;
 *   - the Threads of the tasks that run on this very machine, asked by a session on it (thread_list,
 *     thread_get: BOX_THREAD_READS), from this box's copy of them (replication/kinds/threads.ts), with
 *     what that machine's daemon still holds for the primary shown over it;
 *   - a task's watch and a node's Brief (task_watch, brief_write: companion-field-calls.ts), on this
 *     box's copy, while the primary said it merges them (offline-merge/companion-task-fields.ts).
 * Everything else needs the primary and says so, with a code for why (not-taken-why.ts).
 */

import { log } from '../../logging/index.js'
import { clause } from '../../utils/format.js'
import { matchIdRef } from '../../lib/id-ref.js'
import type { BackupLeader } from './backup-leader.js'
import { DaemonFrameTooLargeError, tooLargeGatewayReply } from '../../providers/daemon-frame-cap.js'
import { gatewayErrorReplyFields, gatewayHubTimeoutMs, isExternalCallerSid } from '../../providers/gateway-core.js'
import { agentSurfaceOf, type AnswerSurface } from '../../ops/answer.js'
import { isCallId, messageIdOfCall } from '../../lib/op-call-id.js'
import { START_KEPT_WHY, keptStartAnswer, startKeptWhy, startedAlready, type StartedAlready } from './start-kept.js'
import { relayedCallerUnproven } from '../../lib/caller-unproven.js'
// Which calls close which task, read as the op executor reads them: one rule with the host and the primary.
import { closesOfCall, readAsExecutor } from '../../ops/close-call.js'
import { askAgainRefusal, isLedAskOp, ledAskNotTaken, ownsLedAskCall, planLedAsk, type LedAskDeps } from './led-asks-gateway.js'
import { COMPANION_FIELD_OPS } from '../offline-merge/companion-task-fields.js'
import { planCompanionFieldCall } from './companion-field-calls.js'
import { notTakenForLog, type NotTakenWhy } from './not-taken-why.js'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { isOwnServerOp, isOwnStopOp, linkFailed, mayHaveRunWords, needsPrimaryOf, wroteNothing } from './companion-own-server.js'
import { takeOwnMachineWrites } from './own-machine-writes.js'
import { noteTurnGoesOn } from './stopped-turns.js'
import { OWN_ANSWERS_CAPABILITY, OWN_TASK_WRITES_CAPABILITY } from '../../providers/wait-hand-core.js'
import { holdRelayedThreadWrites, releaseRelayedThreadWrites } from '../../replica/threads-overlay.js'
import { threadsCopyAsOf } from '../replication/kinds/threads-follower.js'

export interface GatewayRequestFrame {
  relayId?: unknown
  capability?: unknown
  callerSid?: unknown
  payload?: unknown
  walnutId?: unknown
  epoch?: unknown
  caller?: unknown
  /** What the host's daemon still waits for, in ms (absent from an older daemon: its hub timeout). */
  answerInMs?: unknown
  /**
   * The host's daemon holds a session's close of its own task for the primary (offline-host-core.ts
   * holdOwnClose): this box takes none (ownCloseRefusal). Absent (an older daemon, or a primary that
   * does not take held closes): taken as before.
   */
  holdsOwnCloses?: unknown
  /** Its process manager asks before this box leads, as this machine's own Walnut server (providers/unled-calls-core.ts). */
  unled?: unknown
  /** The thread ops held on this box's own machine, and how many more the frame had no room for (offline-host-core.ts threadWritesFor). */
  threadWrites?: unknown
  threadWritesCut?: unknown
}

type Outcome =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; code: string; message: string; detail?: unknown; api?: { status: number; code?: string }; readOnly?: true }

/** The ops that act on a host or a session there: only the leader of that host does (answersUnled). */
const ACTS_ON_A_HOST: ReadonlySet<string> = new Set(['task_send', 'session_send', 'task_start', 'task_stop', 'session_stop'])
/**
 * ...and a create that starts its task: made before the lead, the task was there with its start refused, and nobody
 * started it later. Only a record of one (`record_only`) is a write alone.
 */
function actsOnAHost(name: string, args: Record<string, unknown>): boolean {
  if (name !== 'task_create') return ACTS_ON_A_HOST.has(name)
  return !(args.record_only === true || args.start_session === false)
}

export interface BackupGatewayDeps {
  leader: BackupLeader
  /** When the primary's tasks were last copied to this box, ms; null: not known. */
  copyAsOf?: () => Promise<number | null>
  request: (host: string, cmd: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>
  /** This box's sessions as the primary last pushed them. */
  sessions: () => Promise<Array<{ id: string; host: string; task_id?: string; title?: string; task_title?: string; process_status: string; last_active_at?: string }>>
  /** A task of this box's replica by id or unique prefix, with its current session (`sessionId`). */
  findTask: (ref: string) => Promise<{ id: string; title: string; sessionId?: string } | { ambiguous: number } | null>
  /**
   * Whether this box made the task itself and the primary has not taken that create yet (its
   * journal's `task-create`, or a create still in its task queue): the one task a host's copy lacks
   * for want of the primary. Absent: none is.
   */
  madeWhileAway?: (taskId: string) => Promise<boolean>
  /**
   * Keep a session's start of a task this box made (startWhileAway found it so) for the primary, which
   * runs it when it is back (start-kept.ts journalKeptStart): true when kept. `callerHost`: the host
   * whose session asks; `unproven`: its daemon could not prove the session (lib/caller-unproven.ts).
   * Absent, or false (a primary that does not take kept starts): refused with when it can start, as before.
   */
  keepStart?: (input: { taskId: string; args: Record<string, unknown>; callerSid: string; callerHost: string; unproven: boolean; callId?: string }) => Promise<boolean>
  /**
   * `forAgent`: a session's call, whose answer its client prints (ops/answer.ts), as on the Mac's gateway
   * (capability-router.ts). `callerUnproven`: the daemon's mark on the payload, so a start the op makes
   * (task_create's) meets the same mode ceiling as through the Mac's gateway.
   */
  executeOp: (name: string, args: Record<string, unknown>, ctx: { callerSid: string; callerHost: string; callId?: string; forAgent?: AnswerSurface; callerUnproven?: boolean; callerProof?: string; callerName?: 'cli' | 'mcp' | 'trigger-check' }) => Promise<{ ok: boolean; result?: unknown; message?: string; lost?: boolean; unreachable?: boolean; status?: number; code?: string; notSent?: boolean }>
  /**
   * The approvals this box keeps for a host it leads (led-asks-gateway.ts). Absent (a box without
   * them): every approvals op needs the primary, as before. `callerProof` in executeOp's ctx is
   * the hold its plan made, which the op's own calls carry.
   */
  ledAsks?: LedAskDeps
  /**
   * Whether the primary said it merges the fields only this box writes (companion-journal.ts
   * macMergesCompanionFields). Absent, or false (an older primary): task_watch and brief_write take
   * nothing here, and the host holds them for the primary as before.
   */
  macMergesFields?: () => Promise<boolean>
  /**
   * Whether any of these tasks is kept off that host's copies (replication/host-private.ts): a call
   * that names one takes nothing here. Absent: every such call takes nothing (no answer about a task
   * this box cannot tell is not kept).
   */
  keptFromHosts?: (taskIds: readonly string[], host: string) => Promise<boolean>
  /**
   * This box answers `host` as that machine's own Walnut server (companion-own-server.ts answersAsOwnServer).
   * Absent, or false: the host gets LEADER_OPS and the rest as every host does.
   */
  ownServerOf?: (host: string) => Promise<boolean>
  /** A start of task `ref` is this companion's to answer for a session of its own machine (start-here.ts startsOnOwnMachine). */
  startsHere?: (ref: string) => Promise<boolean>
  /** Why no start of a task made here is kept beside what runs, or may run, on this companion's machine; null: nothing does (start-kept.ts startedAlready). */
  startedAlready?: (task: { id: string; title: string }) => Promise<StartedAlready | null>
  /** Why a start asked here does not run now (start-kept.ts startKeptWhy). Absent: this box runs no sessions. */
  startKeptWhy?: () => Promise<string>
  /**
   * Whether `host` may start a session stopped there with a message this box routes to it: its process
   * manager can, and the user's switch is on (companion-own-server.ts startsStoppedSessions). Absent, or
   * false: only a running session takes a message through here, as before.
   */
  startsStoppedOn?: (host: string) => Promise<boolean>
}

/**
 * Ops the companion runs on its replica for a host while it leads. host_list and host_get answer
 * the companion's own view of the fleet (core/hosts/companion-fleet.ts): each host's link to this
 * box and nothing it cannot know, each card saying it is that view.
 */
export const LEADER_OPS = [
  'task_get', 'task_get_bulk', 'task_list', 'search', 'project_list',
  'task_create', 'task_update', 'task_complete', 'task_update_bulk', 'task_complete_bulk',
  'note_read', 'note_search', 'memory_read', 'skill_read',
  // A note change from a host that keeps no copy of the notes: this box's own route journals it against
  // its copy for the primary's merge (replica/companion-note-writes.ts), or says it needs the primary.
  'note_write', 'note_edit',
  'host_list', 'host_get',
  // On this box's copy while the primary merges them (companion-field-calls.ts); else they take nothing.
  'task_watch', 'brief_write',
] as const

/**
 * Read from this box's copy of the Threads, for a call from this box's own machine alone: no other host
 * reads through here what the primary keeps off it, nor holds a copy of. Any other host's call takes
 * nothing, and its own answer stands.
 */
export const BOX_THREAD_READS = ['thread_list', 'thread_get'] as const

/** The ops answer() routes itself: a message to a session elsewhere (routeSend), a start (startWhileAway). */
export const ROUTED_OPS = ['task_send', 'session_send', 'task_start'] as const

/**
 * Whether this box's gateway takes op `name` from a host at all (answer() below): a LEADER_OPS op,
 * a routed one, or an approval's ask on a box that keeps led asks. What it takes may still refuse
 * for its own reason; what it does not take it answers needsPrimary ("took nothing"). The host's
 * decision table says which ops reach here and what comes of each (replica/away-op-decisions.ts
 * `companion`; tests/replica/away-companion-class.test.ts holds the two together).
 */
export function gatewayTakes(name: string): boolean {
  return takenFromEveryHost(name) || (BOX_THREAD_READS as readonly string[]).includes(name)
}

/** ...and from any host alike: what the companion's own machine adds (companion-own-server.ts) never changes how these end. */
export function takenFromEveryHost(name: string): boolean {
  return (LEADER_OPS as readonly string[]).includes(name) || (ROUTED_OPS as readonly string[]).includes(name) || isLedAskOp(name)
}

/**
 * Why this box refuses a session's close of its own task from a host whose daemon holds such closes
 * (ownCloseRefusal), in words that say only what is true: this box completed nothing and saved
 * nothing. The daemon offers the refusal to its own hold, which holds the close when it can (then
 * the session hears the hold's answer); when it cannot, the session reads this (round 1 review: the
 * words said "held by its host" for a close no journal held, and the session did not retry).
 */
export function ownCloseNotTakenWords(op: string, taskId: string): string {
  return `Not completed: ${op} closes this session's own task ${taskId}, which only the Walnut server closes while it is away, `
    + 'with every check it makes online. The cloud companion does not take it, and this host did not hold it for the server: '
    + 'nothing was saved. Complete the task again once the Walnut server answers.'
}

const DELIVER_TIMEOUT_MS = 15_000
/** The longest wait for a delivery that may start its session first. */
const START_TIMEOUT_MAX_MS = 60_000
/** A session is started before its message is written, which a big one needs longer for: all the time its caller still waits. */
function startTimeoutMs(frame: GatewayRequestFrame): number {
  const left = (typeof frame.answerInMs === 'number' && frame.answerInMs > 0 ? frame.answerInMs : gatewayHubTimeoutMs()) - ANSWER_MARGIN_MS
  return Math.max(DELIVER_TIMEOUT_MS, Math.min(START_TIMEOUT_MAX_MS, left))
}

/**
 * What a message to another host's session may carry that this box does not deliver: each needs the
 * primary's own send route (an answer recorded for the user, a hand-off between requests, a
 * structured reply kept on the replier's task, a thread handed on, the user's own words). routeSend
 * delivers a plain peer note, so a message with any of them is refused whole (needsPrimary), and the
 * host holds the call for the primary as it was made: delivered here it would lose them.
 */
export const SEND_FIELDS_FOR_PRIMARY = ['answers_ask', 'ask_id', 'withdraw_ask', 'hands_on', 'result', 'evidence', 'not_done', 'score', 'thread', 'user_words', 'wake'] as const

/**
 * The SEND_FIELDS_FOR_PRIMARY of `args` whose value changes the message: one that says nothing
 * (false, null, a blank string, an empty list or object) is left out, so a plain note carrying it is
 * delivered. `wake` counts only as a quiet note, false and not forced (send-rules.ts holdsQuietly):
 * the primary holds one for its target's next message and opens no request, and the host this box
 * delivers to has no such hold, nor reads `wake` at all (offline-host-core.ts deliverLeaderOnce), so
 * delivered here it would start a turn at once and ask for a reply nobody wanted.
 */
export function sendFieldsForPrimary(args: Record<string, unknown>): string[] {
  return SEND_FIELDS_FOR_PRIMARY.filter((k) => (k === 'wake' ? args.wake === false && args.force !== true : saysSomething(args[k])))
}

/**
 * What a task write may name that the primary never takes from this box: the task merge carries no
 * `director` or `threads_on`, and a task's report is set on the primary alone. A write naming one is refused whole,
 * else it is answered as saved and lost when the primary is back (2026-12-27 review). Every input of
 * task_update is merged, a word of the call itself, or listed here (tests/core/backup-gateway-task-fields.test.ts).
 */
export const TASK_FIELDS_FOR_PRIMARY = ['director', 'report', 'threads_on'] as const

function taskFieldsForPrimary(name: string, args: Record<string, unknown>): string[] {
  if (name !== 'task_update' && name !== 'task_update_bulk') return []
  const read = readAsExecutor(name, args) ?? args
  const rows = name === 'task_update' ? [read] : Array.isArray(read.updates) ? read.updates.map(asRecord) : []
  return TASK_FIELDS_FOR_PRIMARY.filter((f) => rows.some((r) => r[f] !== undefined))
}

function saysSomething(v: unknown): boolean {
  if (v === undefined || v === null || v === false) return false
  if (typeof v === 'string') return v.trim() !== ''
  if (Array.isArray(v)) return v.some(saysSomething)
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).some(saysSomething)
  return true
}

/**
 * A `leader.deliver` that went out and got no answer: the target host may have written it. Answered
 * `hub_timeout`, which the host reads as "it may have run" (follower-gateway-core.ts tookNothing): never
 * held for the primary and never sent again blindly. A link that was down before it went is
 * `hub_unreachable`: nothing was sent.
 */
export function deliverMayHaveRunWords(host: string): string {
  return `The message went to ${host === '__local__' ? 'the Walnut server\'s host' : host} through the cloud companion, but no answer came back in time: it may have been delivered. Do NOT resend it.`
}
/** The API code of a start refused while this box leads: not one it runs. */
export const START_WAITS_CODE = 'start_waits_for_mac'

/**
 * The words of a start this box cannot run (task_start from a host while it leads):
 * the task exists, nothing started, and when it can.
 */
export function startWaitsWords(task: { id: string; title?: string }, why = START_KEPT_WHY): string {
  const named = task.title ? `"${task.title}" (${task.id})` : task.id
  return `Task ${named} exists but did not start: ${clause(why)}. `
    + `Your Mac takes the task in when it is back; start it then with task_start '{"id":"${task.id}"}'. Do not create another task, and do not do its work yourself.`
}
export const LIVE_STATUSES = new Set(['running', 'idle', 'processing', 'waiting', 'starting'])

/** How the Walnut names a host in envelopes ('local' = the primary box) → its bridge alias. */
export function bridgeAliasOf(host: string): string {
  return !host || host === 'local' ? '__local__' : host
}

/** Nothing of the call was taken (`hub_unreachable`), the listed code for why, and the target's host when that is the cause. */
function notTaken(why: NotTakenWhy, message: string, fields?: readonly string[], targetHost?: string): Outcome {
  return { ok: false, code: 'hub_unreachable', message, detail: { why, ...(fields ? { fields: [...fields] } : {}), ...(targetHost ? { targetHost } : {}) } }
}

/** `fields`: the names of the arguments that need the primary, never a value. */
function needsPrimary(why: NotTakenWhy, what: string, fields?: readonly string[]): Outcome {
  return notTaken(
    why,
    `${what} needs the Walnut server, which is away. The cloud companion leads meanwhile and answers: messages to sessions on other hosts, ${LEADER_OPS.join(', ')}.`,
    fields,
  )
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
}

export function createBackupGateway(deps: BackupGatewayDeps) {
  /** The lead this companion holds on `host` for this frame's Walnut, or why not. */
  function leadOf(host: string, frame: GatewayRequestFrame): { walnutId: string; epoch: number } | Outcome {
    const lead = deps.leader.leadFor(host)
    if (!lead || lead.walnutId !== frame.walnutId || lead.epoch !== frame.epoch) {
      return notTaken('not_leading', 'the cloud companion does not lead this host right now; retry in a minute')
    }
    return lead
  }

  /** `sid`: the session the delivery goes to, when `delivery.to` names its task (its host then picks). */
  async function deliver(targetAlias: string, delivery: Record<string, unknown>, frame: GatewayRequestFrame, sid?: string): Promise<Outcome> {
    const lead = deps.leader.leadFor(targetAlias)
    if (!lead && targetAlias === '__local__') return notTaken('target_on_primary', 'the host of the Walnut server is not reachable while the Walnut server is away')
    if (!lead) {
      return notTaken('target_host_unreachable', `the host ${targetAlias} is not reachable while the Walnut server is away`, undefined, targetAlias)
    }
    // A session its host judges takes its messages through that host, never leader.deliver behind it
    // (session-channel/host-judged-direct.ts): the sender is told to retry, nothing is lost.
    const toSid = sid ?? (typeof delivery.to === 'string' ? delivery.to : typeof delivery.toSid === 'string' ? delivery.toSid : '')
    const { directToDaemonAllowed } = await import('../session-channel/host-judged-direct.js')
    if (toSid && !(await directToDaemonAllowed(toSid, 'leader.deliver'))) {
      return notTaken('target_host_judged', 'that session is run by its own host, which is not reachable through the cloud companion right now; retry in a minute')
    }
    let reply: Record<string, unknown>
    try {
      reply = await deps.request(targetAlias, 'leader.deliver', { walnutId: lead.walnutId, epoch: lead.epoch, delivery }, delivery.start === true ? startTimeoutMs(frame) : DELIVER_TIMEOUT_MS)
    } catch (err) {
      // Sent, then no answer (its time ran out, or the link closed while it waited): it may be there.
      const { BridgeTimeoutError, BridgeLostError } = await import('../../web/ws/bridge-registry.js')
      if (err instanceof BridgeTimeoutError || err instanceof BridgeLostError) {
        log.leader.warn('backup leader: a delivery got no answer; it may have been written', { host: targetAlias, error: err.message })
        return { ok: false, code: 'hub_timeout', message: deliverMayHaveRunWords(targetAlias) }
      }
      return notTaken('target_host_unreachable', `could not reach ${targetAlias}: ${err instanceof Error ? err.message : String(err)}`, undefined, targetAlias)
    }
    if (reply.ok === true) return { ok: true, result: asRecord(reply.result) }
    const kind = String(reply.errorKind ?? 'internal')
    if (kind === 'stale_epoch' || kind === 'not_leader') {
      deps.leader.lostHost(targetAlias, kind)
      return notTaken('target_lead_lost', String(reply.error ?? 'delivery refused'))
    }
    // Stopped, and its host did not start it now (full, its own rules): nothing was written, so the sender's host keeps the message for the primary.
    if (kind === 'needs_leader' && asRecord(reply.detail).why === 'not_started') return notTaken('target_not_started', String(reply.error ?? 'the target was not started'))
    return { ok: false, code: kind, message: String(reply.error ?? 'delivery refused'), ...(reply.detail !== undefined ? { detail: reply.detail } : {}) }
  }

  /** task_send from a session on `host` to a session that does not run there. */
  async function routeSend(host: string, frame: GatewayRequestFrame, args: Record<string, unknown>): Promise<Outcome> {
    const callerSid = typeof frame.callerSid === 'string' ? frame.callerSid : ''
    if (args.in_reply_to !== undefined) return needsPrimary('answer_not_held', 'Answering a request this host does not hold')
    const forPrimary = sendFieldsForPrimary(args)
    if (forPrimary.length) return needsPrimary('primary_fields', `A message with ${forPrimary.join(', ')}`, forPrimary)
    const to = typeof args.to === 'string' ? args.to.trim() : ''
    const text = typeof args.text === 'string' ? args.text.trim() : ''
    if (!to) return { ok: false, code: 'bad_request', message: '`to` is required (or pass in_reply_to)' }
    if (!text) return { ok: false, code: 'bad_request', message: 'text must be a non-empty string' }
    // A walnut run outside any session (a terminal, a script) owes no request, as on
    // the server (session-send-core.ts): nobody could take its reply.
    const outside = !callerSid || callerSid === 'external'
    if (outside && args.expect_reply === true) {
      return { ok: false, code: 'bad_request', message: 'expect_reply needs a session caller — a reply can only be routed back to a tracked session' }
    }
    const all = await deps.sessions()
    let candidates = matchIdRef(all, to).filter((s) => s.id === to || to.length >= 8)
    let targetTitle: string | undefined
    let current: string | undefined
    let taskId: string | undefined
    if (candidates.length !== 1) {
      const task = await deps.findTask(to)
      if (task && 'ambiguous' in task) return { ok: false, code: 'ambiguous_peer', message: `"${to}" matches ${task.ambiguous} tasks` }
      if (!task) return { ok: false, code: 'unknown_peer', message: `no task or session "${to}"` }
      targetTitle = task.title
      current = task.sessionId
      taskId = task.id
      candidates = all.filter((s) => s.task_id === task.id)
    }
    candidates = [...candidates].sort((a, b) => (b.last_active_at ?? '').localeCompare(a.last_active_at ?? ''))
    // As the server picks (session-send-core.ts): the task's current session, else the newest.
    const pick = (from: typeof candidates) => from.find((s) => s.id === current) ?? from[0]
    const live = pick(candidates.filter((s) => LIVE_STATUSES.has(s.process_status)))
    const target = live ?? pick(candidates)
    // This box's list may be behind what runs there: a session it shows running is started too when it stopped since.
    const start = !!target && !!deps.startsStoppedOn && await deps.startsStoppedOn(bridgeAliasOf(target.host))
    if (!target || !(live || start)) return needsPrimary('no_running_session', `"${to}" has no running session; starting one`)
    if (target.id === callerSid) return { ok: false, code: 'self_send', message: 'target resolves to the calling session itself' }
    const caller = asRecord(frame.caller)
    const alias = bridgeAliasOf(target.host)
    const r = await deliver(alias, {
      kind: 'peer',
      from: {
        sid: callerSid,
        ...(typeof caller.taskId === 'string' ? { taskId: caller.taskId } : {}),
        title: typeof caller.title === 'string' ? caller.title : '',
        host: typeof caller.host === 'string' && caller.host ? caller.host : host,
      },
      // A stopped one named by its task: its host picks which session of the task it starts.
      to: live || !taskId ? target.id : taskId,
      text,
      ...(start ? { start: true } : {}),
      ...(typeof args.title === 'string' ? { title: args.title } : {}),
      ...(outside ? { expect_reply: false } : typeof args.expect_reply === 'boolean' ? { expect_reply: args.expect_reply } : {}),
      ...(args.force === true ? { force: true } : {}),
      ...(typeof args.reason === 'string' ? { reason: args.reason } : {}),
      ...(typeof args.reply_timeout === 'number' ? { reply_timeout: args.reply_timeout } : {}),
      // The caller's call id names the message when it gave none: a retry is written once.
      ...(typeof args.messageId === 'string' ? { messageId: args.messageId }
        : isCallId(asRecord(frame.payload).callId) ? { messageId: messageIdOfCall(asRecord(frame.payload).callId as string) } : {}),
    }, frame, target.id)
    if (!r.ok) return r
    const res = r.result
    const name = targetTitle ?? target.task_title ?? target.title ?? target.id
    const requestId = typeof res.requestId === 'string' ? res.requestId : undefined
    return {
      ok: true,
      result: {
        ...res,
        viaLeader: true,
        outcome: `Message delivered to "${name}" on ${target.host || 'the Walnut server\'s host'} through the cloud companion, which leads while the Walnut server is away${res.resumed === true ? '; its session was stopped, and was started again with it' : ''}. Do NOT resend.`,
        next: requestId
          ? `You asked for a reply (${requestId}). It arrives in your session on its own; do not poll.`
          : 'Its reply arrives in your session on its own; do not poll.',
      },
    }
  }

  /**
   * task_start as this box leads. Only a task it made itself meanwhile, madeWhileAway, is its to
   * answer: that one no host holds yet, so the answer says it exists and when it can start. Any other
   * start, a task a host holds and refused for a reason of its own (a field that needs the primary,
   * the task's project running elsewhere, an engine) or an id nobody here made, takes nothing here
   * (needsPrimary): the daemon keeps the host's own refusal, an older daemon too (follower-gateway-core.ts
   * notTaken). Coded as any op's refusal is through a leader's gateway (capability-router.ts:
   * `internal` with how the API answered), so an older daemon shows the words as they are.
   */
  async function startWhileAway(host: string, frame: GatewayRequestFrame, args: Record<string, unknown>): Promise<Outcome> {
    const ref = typeof args.id === 'string' ? args.id.trim() : ''
    const task = ref ? await deps.findTask(ref) : null
    if (!task || 'ambiguous' in task || !deps.madeWhileAway || !(await deps.madeWhileAway(task.id))) return needsPrimary('start', '"task_start"')
    // A session's start is kept for the primary, which starts it when it is back (2026-12-03: a
    // caller told to start it then never did): accepted, not started, and not to be started again.
    // Never beside a session on this companion's own machine: one there, one that may be, or one it cannot rule out now.
    const runsHere = async (): Promise<Outcome | null> => {
      const at = await deps.startedAlready?.(task)
      return at ? { ok: false, code: 'internal', api: { status: at.status, code: at.code }, message: at.message, detail: { taskId: task.id, ...(at.sessionId ? { sessionId: at.sessionId } : {}) } } : null
    }
    const already = await runsHere()
    if (already) return already
    const why = await deps.startKeptWhy?.()
    const callerSid = typeof frame.callerSid === 'string' ? frame.callerSid : ''
    const callId = isCallId(asRecord(frame.payload).callId) ? String(asRecord(frame.payload).callId) : undefined
    if (callerSid && !isExternalCallerSid(callerSid) && deps.keepStart
      && await deps.keepStart({ taskId: task.id, args, callerSid, callerHost: host, unproven: relayedCallerUnproven(frame.payload), ...(callId ? { callId } : {}) })) {
      const { startTaskKeptOutcome } = await import('../../ops/task-execution.js')
      return { ok: true, result: { ...startTaskKeptOutcome(task.id, keptStartAnswer(task.id, why), args), viaLeader: true } }
    }
    // Asked again: a start of it may have gone out while this one was on its way to the journal, which kept none then.
    return await runsHere() ?? {
      ok: false, code: 'internal', api: { status: 503, code: START_WAITS_CODE },
      message: startWaitsWords(task, why),
      detail: { taskId: task.id, execution: { state: 'not_started' } },
    }
  }

  /**
   * A session's close of its own task, from a host whose daemon holds such closes for the primary
   * (frame.holdsOwnCloses): never taken here (2026-12-08: this box completed one at once, on data
   * with no ship or watch of the task, and nothing checked it when the primary came back). The call
   * is read as the executor reads it (ops/close-call.ts, the host's rule too), so `task_id`, `taskId`
   * or `Phase` close here what they close there. The refusal takes nothing (a `hub_unreachable`), so
   * the daemon offers it to its hold (follower-gateway-core.ts tookNothing); it reaches here only when
   * the daemon did not hold it (its copy lacks the session, or names the task otherwise), and its
   * words say so (ownCloseNotTakenWords). A bulk call that holds one is refused whole (the daemon
   * sends one only when it could not hold that row). A close of another task, a lead's of its worker,
   * is taken as before. Its own task: the one the daemon named for the caller (callerOf), else the
   * session's in this box's copy; a row names it as the server resolves a task reference.
   */
  async function ownCloseRefusal(name: string, args: Record<string, unknown>, frame: GatewayRequestFrame): Promise<Outcome | null> {
    const callerSid = typeof frame.callerSid === 'string' ? frame.callerSid : ''
    if (!callerSid || isExternalCallerSid(callerSid)) return null
    const call = closesOfCall(name, args)
    if (!call) return null
    const named = asRecord(frame.caller).taskId
    const own = typeof named === 'string' && named ? named : (await deps.sessions()).find((s) => s.id === callerSid)?.task_id
    if (!own) return null
    for (const row of call.rows) {
      // A whole id wins over a prefix (src/lib/id-ref.ts), as the route that would run it resolves it.
      if (row.ref !== own) {
        const found: Awaited<ReturnType<BackupGatewayDeps['findTask']>> = await deps.findTask(row.ref)
        if (!found || !('id' in found) || found.id !== own) continue
      }
      log.leader.info('backup leader: a session\'s close of its own task is not taken; its host did not hold it', { op: name, callerSid, taskId: own })
      return notTaken('own_close', ownCloseNotTakenWords(name, own))
    }
    return null
  }

  /**
   * A host's `WALNUT_TEST_RUN=<label> walnut ...` rides the relay as `testRun`, and is read here as on
   * the Mac's gateway (capability-router.ts): what the call makes is a test object, and a write whose
   * label does not name this Walnut is refused (core/test-run.ts). The routes refuse an op's write
   * themselves; a send and a kept start (ROUTED_OPS) never reach a route, so the refusal is here for all.
   */
  async function answer(host: string, frame: GatewayRequestFrame): Promise<Outcome> {
    const payload = asRecord(frame.payload)
    const { parseTestRunLabel, testRunMarkingEnabled, testRunsHeldOff, withTestRun } = await import('../test-run.js')
    const label = frame.capability === 'tools.call' ? parseTestRunLabel(payload.testRun) : undefined
    if (!label || !(await testRunsHeldOff() || await testRunMarkingEnabled())) return answerCall(host, frame)
    let open = true
    return withTestRun(label, () => answerCall(host, frame).finally(() => { open = false }), () => open)
  }

  /** Why a write this box would take is refused to the test run it belongs to; null: it is not, or is none's. */
  async function testRunRefusal(name: string): Promise<Outcome | null> {
    const { TEST_RUN_CODE, ambientTestRun, heldOffMessage, meansProduction, testRunsHeldOff } = await import('../test-run.js')
    const label = ambientTestRun()
    if (!label || meansProduction(label) || !(await testRunsHeldOff())) return null
    const { getOp } = await import('../../ops/index.js')
    if (getOp(name)?.tags.readonly === true) return null
    return { ok: false, code: 'bad_request', message: heldOffMessage(label), api: { status: 409, code: TEST_RUN_CODE } }
  }

  async function answerCall(host: string, raw: GatewayRequestFrame): Promise<Outcome> {
    // An ACP session's worker runtime id names its session record from here on.
    const frame = typeof raw.callerSid === 'string' && raw.callerSid.startsWith('acp-')
      ? { ...raw, callerSid: (await import('../sessions/acp-caller-sid.js')).canonicalCallerSid(raw.callerSid) }
      : raw
    // A claim of this host's lead on its way: the host hands over a wait right after it grants one (backup-leader.ts claimSettled).
    await deps.leader.claimSettled?.(host)
    // This box restarted and may take its own machine's lead up again: this very call says that machine is linked.
    if (await deps.leader.mayResume?.()) await deps.leader.tick()
    const lead = leadOf(host, frame)
    const payload = asRecord(frame.payload)
    const name = typeof payload.name === 'string' ? payload.name : ''
    if ('ok' in lead && await answersUnled(host, frame, name)) {
      const r = await answerLed(host, frame, null, raw)
      if (!r.ok || !(await readsOnly(name, asRecord(payload.args)))) return r
      // No lead yet: the reader hears that it is the copy's word, and how old that is.
      const asOf = await deps.copyAsOf?.()
      return { ok: true, result: { offline: true, ...(asOf ? { as_of: new Date(asOf).toISOString() } : {}), ...r.result } }
    }
    return answerLed(host, frame, lead, raw)
  }

  /**
   * A call of this box's own machine that needs no lead: this box is that machine's Walnut server, so a read
   * is answered from the copy and a write goes to the journal here, as a person's from the phone does. What
   * acts on a host (a message, a start, a delivery) or is an ask for the user's yes waits for the lead.
   * The frame says that its process manager asks so (`unled`, providers/unled-calls-core.ts).
   */
  async function answersUnled(host: string, frame: GatewayRequestFrame, name: string): Promise<boolean> {
    return frame.unled === true && frame.capability === 'tools.call' && !isLedAskOp(name) && !actsOnAHost(name, asRecord(asRecord(frame.payload).args))
      && !!deps.ownServerOf && await deps.ownServerOf(host)
  }

  /** `lead`: the lead this box holds of the host, the refusal without one, or null: the call needs none. `raw`: the frame as it came. */
  async function answerLed(host: string, frame: GatewayRequestFrame, lead: { walnutId: string; epoch: number } | Outcome | null, raw: GatewayRequestFrame): Promise<Outcome> {
    const payload = asRecord(frame.payload)
    // A session that makes a call runs a turn (a trigger's check runs beside it).
    if (!payload.triggerCaller) noteTurnGoesOn(frame.callerSid)
    const ledAsk = deps.ledAsks && frame.capability === 'tools.call' && typeof payload.argsFile !== 'string' && isLedAskOp(payload.name) ? payload.name : null
    // A wait, consume or cancel of an ask this box made is answered whoever leads the host now: the
    // ask's owner never changes (led-asks-gateway.ts). Every other call needs the lead, as before.
    if (lead && 'ok' in lead && !(ledAsk && await ownsLedAskCall(deps.ledAsks!, ledAsk, asRecord(payload.args)))) return lead
    if (frame.capability === 'leader.deliverText') {
      const toHost = typeof payload.toHost === 'string' ? payload.toHost : ''
      if (!toHost || typeof payload.toSid !== 'string' || typeof payload.text !== 'string') {
        return { ok: false, code: 'bad_request', message: 'leader.deliverText needs toHost, toSid and text' }
      }
      return deliver(bridgeAliasOf(toHost), {
        kind: 'text', toSid: payload.toSid, text: payload.text,
        // An answer may start its asker, stopped since; a notice starts nothing.
        ...(payload.reply === true && deps.startsStoppedOn && await deps.startsStoppedOn(bridgeAliasOf(toHost)) ? { start: true } : {}),
        ...(typeof payload.messageId === 'string' ? { messageId: payload.messageId } : {}),
        ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {}),
        ...(payload.reply === true ? { reply: true } : {}),
        ...(typeof payload.fromSessionId === 'string' ? { fromSessionId: payload.fromSessionId } : {}),
      }, frame)
    }
    // What this box's own machine kept while nobody led: this box's to hold, as that machine's Walnut server.
    if (frame.capability === OWN_TASK_WRITES_CAPABILITY && deps.ownServerOf && await deps.ownServerOf(host)) {
      return { ok: true, result: { ...await takeOwnMachineWrites(payload.writes) } }
    }
    if (frame.capability === OWN_ANSWERS_CAPABILITY && deps.ownServerOf && await deps.ownServerOf(host)) {
      const [{ answersNow }, { listOps }] = await Promise.all([import('./companion-answers.js'), import('../../ops/index.js')])
      // As a call is judged below: an ask only where this box keeps them, its Threads for this machine alone.
      const everyHost = (name: string) => (isLedAskOp(name) ? !!deps.ledAsks : gatewayTakes(name))
      return { ok: true, result: { ...await answersNow({ ops: listOps(), everyHost }) } }
    }
    // The first start of a task the primary made, on the host that asks: yes to one machine alone (start-given.ts).
    if (frame.capability === 'start.give' && typeof payload.taskId === 'string') {
      // Its process manager's own question, before it makes the start itself: a caller there would hold the task and start nothing.
      if (frame.callerSid) return { ok: false, code: 'bad_request', message: 'start.give is asked by the Walnut server on that machine alone; a session starts a task with task_start' }
      return { ok: true, result: { ...await (await import('./start-given.js')).giveStart(host, payload.taskId) } }
    }
    if (frame.capability !== 'tools.call') return needsPrimary('capability', `"${String(frame.capability)}"`)
    const name = typeof payload.name === 'string' ? payload.name : ''
    let args = asRecord(payload.args)
    if (typeof payload.argsFile === 'string') return needsPrimary('args_in_file', 'A call whose arguments ride in a file')
    const ownServer = !!deps.ownServerOf && await deps.ownServerOf(host)
    // Taken only because this box is that machine's own server: what is taken from every host is answered as for every host.
    const added = ownServer && !takenFromEveryHost(name) && (isOwnServerOp(name) || isOwnStopOp(name))
    const refusedTest = gatewayTakes(name) || added ? await testRunRefusal(name) : null
    if (refusedTest) return refusedTest
    if (name === 'task_send' || name === 'session_send') return routeSend(host, frame, args)
    // A session on this very machine, for a task to run here: the start route decides (start-here.ts). Any other is answered below.
    // A script or a terminal there is no session: it starts nothing here, as anywhere else while the primary is away.
    const callerSid = typeof frame.callerSid === 'string' ? frame.callerSid : ''
    const startsHere = name === 'task_start' && ownServer && !!callerSid && !isExternalCallerSid(callerSid) && !!deps.startsHere && await deps.startsHere(String(args.id ?? ''))
    if (name === 'task_start' && !startsHere) return startWhileAway(host, frame, args)
    let ledProof: string | undefined
    let threadsHeld: string | undefined
    if (ledAsk) {
      const named = asRecord(frame.caller).taskId
      const plan = await planLedAsk(deps.ledAsks!, {
        host, name: ledAsk, args, payload, callerSid,
        ...(typeof named === 'string' && named ? { namedTaskId: named } : {}),
        ...(!lead || 'ok' in lead ? {} : { leadEpoch: lead.epoch }),
        ...(typeof frame.epoch === 'number' && Number.isInteger(frame.epoch) ? { frameEpoch: frame.epoch } : {}),
        sessions: deps.sessions, aliasOf: bridgeAliasOf, live: (status) => LIVE_STATUSES.has(status),
      })
      if (!plan.take) {
        if (plan.why !== 'off') log.leader.info('backup leader: an approvals call is not taken here', { host, op: ledAsk, why: plan.why })
        // A wait on an ask the Mac keeps: its command is told to ask the step again, of this box (led-asks-gateway.ts).
        return plan.askAgain ? askAgainRefusal() : needsPrimary('led_ask', `"${name}"`)
      }
      ledProof = plan.callerProof
    } else if ((BOX_THREAD_READS as readonly string[]).includes(name) && host === CLOUD_BOX_HOST_ALIAS) {
      // A process manager from before it sent what it holds: an answer without that would pass for whole.
      if (!Array.isArray(frame.threadWrites)) return needsPrimary('op', `"${name}"`)
      threadsHeld = holdRelayedThreadWrites(frame.threadWrites, frame.threadWritesCut, threadsCopyAsOf())
    } else if (!(LEADER_OPS as readonly string[]).includes(name) && !added && !startsHere) return needsPrimary('op', name ? `"${name}"` : 'That call')
    if (name in COMPANION_FIELD_OPS) {
      const planned = await planCompanionFieldCall(ownServer ? { ...deps, keptFromHosts: async () => false } : deps, name, args, frame, host)
      if ('notTaken' in planned) return needsPrimary('companion_field', planned.notTaken)
      args = planned.args
    }
    const primaryFields = taskFieldsForPrimary(name, args)
    if (primaryFields.length) return needsPrimary('primary_fields', `"${name}" with ${primaryFields.join(', ')}`, primaryFields)
    if (frame.holdsOwnCloses === true) {
      const refused = await ownCloseRefusal(name, args, frame)
      if (refused) return refused
    }
    // The caller's call id (src/lib/op-call-id.ts): a resend runs it once here too.
    const callId = isCallId(payload.callId) ? payload.callId : undefined
    // A session reads a receipt or capped content, held to what its client keeps (ops/answer.ts), as
    // through the Mac's gateway; a check script or a call no session made reads the result as it is.
    const forAgent = callerSid && !isExternalCallerSid(callerSid) && !payload.triggerCaller ? agentSurfaceOf(payload.client) : undefined
    const r = await deps.executeOp(name, args, {
      callerSid, callerHost: host, ...(callId ? { callId } : {}), ...(forAgent ? { forAgent } : {}),
      ...(relayedCallerUnproven(payload) ? { callerUnproven: true } : {}),
      // A token of this process, for the op's own request: an ask's plan, or what a thread read shows over the copy.
      ...(ledProof ?? threadsHeld ? { callerProof: ledProof ?? threadsHeld } : {}),
      // Which program on that host made the call, for the request log (ops/op-caller-name.ts): a label only.
      callerName: payload.triggerCaller ? 'trigger-check' : agentSurfaceOf(payload.client) === 'mcp' ? 'mcp' : 'cli',
    }).finally(() => { if (threadsHeld) releaseRelayedThreadWrites(threadsHeld) })
    // An ask this box's store did not make and the primary may still take (a cap, the fence's "not
    // now", a session it did not accept): nothing was taken, so the host keeps the step for the
    // primary. A refusal the primary would give too (his no) stays the answer (led-asks-gateway.ts).
    if (ledAsk && ledAskNotTaken(ledAsk, r)) {
      log.leader.info('backup leader: an approval request was not made here', { host, status: r.status, code: r.code })
      return r.status === 403 ? needsPrimary('led_ask', `"${name}"`) : needsPrimary('led_ask_not_now', `"${name}"`)
    }
    // Its own call went out and got no answer: the caller hears the answer was lost, and names
    // the call. A refused connection ran nothing and stays `internal`.
    const lost = !r.ok && r.lost === true
    // `api`: how the API answered, for a trigger check's machine faults (trigger-check-core.ts machineFaultOf).
    const api = !lost && typeof r.status === 'number' ? { status: r.status, ...(r.code ? { code: r.code } : {}) } : undefined
    // A lost read says so, as on the Mac's relay (lost-answer.ts): its client sends it again at once.
    if (!r.ok && lost) {
      const [{ lostSelfCallError }, { getOp, getOpOwner }] = await Promise.all([import('../peers/lost-answer.js'), import('../../ops/registry.js')])
      return { ok: false, ...lostSelfCallError(getOp(name) ?? { name, tags: { readonly: false } }, r, getOpOwner(name)) }
    }
    // Its own machine's call the route leaves to the primary: a read is refused at once, final. A write is
    // "nothing taken" only when that is known, so that machine's process manager holds it or waits; else it
    // may have run, and its words say so. Never `hub_timeout`: that is an answer that did not come, so the
    // client asks op_result itself and shows the route's bare refusal, which reads as "try again".
    if (added && !r.ok) {
      const reads = await readsOnly(name, args)
      const wantsPrimary = needsPrimaryOf(r, reads)
      if (wantsPrimary !== null && reads) return readNeedsPrimary(wantsPrimary)
      if (wantsPrimary !== null && await wroteNothing(callId)) return notTaken('own_machine', wantsPrimary)
      if (!reads && (wantsPrimary !== null || linkFailed(r))) return { ok: false, code: 'internal', message: mayHaveRunWords(name, r.message) }
    }
    if (!r.ok) return { ok: false, code: 'internal', message: r.message ?? `${name} failed`, ...(r.result !== undefined ? { detail: r.result } : {}), ...(api ? { api } : {}) }
    const result = r.result && typeof r.result === 'object' && !Array.isArray(r.result) ? r.result as Record<string, unknown> : { value: r.result }
    return { ok: true, result: { ...result, viaLeader: true } }
  }

  /** A read of its own machine only the primary answers: final, since that machine's process manager holds no read. */
  function readNeedsPrimary(message: string): Outcome {
    return { ok: false, code: 'needs_leader', message, detail: { why: 'own_machine', final: true }, api: { status: 503, code: 'needs_leader' } }
  }

  /** The call changes nothing: a readonly op, or the passthrough's GET. */
  async function readsOnly(name: string, args: Record<string, unknown>): Promise<boolean> {
    if (name === 'api') return /^(?:GET|HEAD)$/i.test(String(args.method ?? ''))
    return (await import('../../ops/registry.js')).getOp(name)?.tags.readonly === true
  }

  /** One frame from `host`'s daemon. Answers with gateway-result; never throws. */
  async function handle(host: string, frame: GatewayRequestFrame): Promise<void> {
    const relayId = frame.relayId
    if (typeof relayId !== 'number') return
    let out: Outcome
    try {
      out = await answer(host, frame)
    } catch (err) {
      out = { ok: false, code: 'internal', message: err instanceof Error ? err.message : String(err) }
    }
    log.leader.info('backup leader: answered a host', {
      host, relayId, capability: String(frame.capability ?? ''), op: String(asRecord(frame.payload).name ?? ''),
      ok: out.ok, code: out.ok ? undefined : out.code, ...(out.ok ? {} : { api: out.api?.code, ...notTakenForLog(out.detail) }),
    })
    const params = out.ok
      ? { relayId, result: out.result }
      : { relayId, ...gatewayErrorReplyFields(out), ...(out.detail !== undefined ? { detail: out.detail } : {}) }
    try {
      try {
        await deps.request(host, 'gateway-result', params)
      } catch (err) {
        if (!(err instanceof DaemonFrameTooLargeError)) throw err
        // Sent, it would close the host's bridge and come back asked again: the caller gets why.
        log.leader.warn('backup leader: answer too large for one frame, answered with an error', { host, relayId, bytes: err.bytes })
        await deps.request(host, 'gateway-result', tooLargeGatewayReply(relayId, err.bytes, host))
      }
    } catch (err) {
      log.leader.warn('backup leader: could not answer a host', { host, relayId, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return { handle }
}

// ── The cloud box's wiring ──

/** Answered this much before the host's daemon gives up, so the answer reaches it in time. */
const ANSWER_MARGIN_MS = 500

/** What the led asks read of this box (led-asks-gateway.ts): one wiring for the gateway's answers and the lead's claim (backup-leader.ts takesWaits). */
export async function ledAskDeps(): Promise<LedAskDeps> {
  const [registry, relayProof] = await Promise.all([import('../../web/ws/bridge-registry.js'), import('../approvals/relay-proof.js')])
  return {
    takes: async () => (await import('../approvals/led-asks.js')).takesLedAsks(),
    serves: async (id) => (await import('../approvals/led-asks.js')).servesLedAsk(id),
    macTakesBack: async () => (await import('../approvals/led-state.js')).macTakesLedAsksBack(),
    linkHas: (h, capability) => registry.bridgeHasCapability(h, capability),
    hold: (proof, sid, h, epoch, hostNames) => relayProof.holdLedAsk(proof, sid, h, epoch, hostNames),
  }
}

/** Answer one `gateway-request` frame a host's bridge carried (bridge-registry.ts). */
export async function handleBackupGatewayFrame(host: string, frame: GatewayRequestFrame): Promise<void> {
  const receivedAt = Date.now()
  const { getBackupLeader } = await import('./backup-leader.js')
  const leader = await getBackupLeader()
  const registry = await import('../../web/ws/bridge-registry.js')
  if (!leader) return
  const gateway = createBackupGateway({
    leader,
    request: (h, cmd, params, timeoutMs) => registry.bridgeRequest(h, cmd, params, timeoutMs),
    sessions: async () => {
      const { readSessionProjection } = await import('../session-projection.js')
      return (await readSessionProjection())?.sessions ?? []
    },
    madeWhileAway: async (taskId) => (await import('./start-kept.js')).madeWhileAway(taskId),
    keepStart: async ({ taskId, args, callerSid, callerHost, unproven, callId }) => {
      const { journalKeptStart } = await import('./start-kept.js')
      return journalKeptStart(taskId, args, { callerSid, callerHost, unproven, ...(callId ? { opId: `start-${callId}` } : {}) })
    },
    findTask: async (ref) => {
      const { getTask } = await import('../task-manager.js')
      try {
        const t = await getTask(ref)
        const sessionId = t.session_id || t.exec_session_id
        return { id: t.id, title: t.title, ...(sessionId ? { sessionId } : {}) }
      } catch (err) {
        // getTask resolves a unique prefix and names an ambiguous one.
        const m = /matches (\d+) tasks/.exec(err instanceof Error ? err.message : '')
        return m ? { ambiguous: Number(m[1]) } : null
      }
    },
    ledAsks: await ledAskDeps(),
    macMergesFields: async () => (await import('../companion-journal.js')).macMergesCompanionFields(),
    keptFromHosts: async (ids, h) => {
      const { hostPrivacyNow, privacyForTarget } = await import('../replication/host-private.js')
      const privacy = await privacyForTarget(await hostPrivacyNow(), { id: h })
      return ids.some((id) => privacy.tasks.has(id))
    },
    ownServerOf: async (h) => (await import('./companion-own-server.js')).answersAsOwnServer(h),
    copyAsOf: async () => (await (await import('../replication/kinds/gate.js')).copyKindAsOf('sessions')) || null,
    startsHere: async (ref) => !!ref && (await (await import('./start-here.js')).startsOnOwnMachine(ref)) !== null,
    startedAlready,
    startKeptWhy,
    startsStoppedOn: async (h) => (await import('./companion-own-server.js')).startsStoppedSessions(h, registry.bridgeHasCapability),
    executeOp: async (name, args, ctx) => {
      const [{ executeOp }, { hostOrigin }, { withAnswerBy }, { gatewayHubTimeoutMs }] = await Promise.all([
        import('../../ops/index.js'), import('../../lib/caller-origin.js'), import('../../lib/answer-by.js'), import('../../providers/gateway-core.js'),
      ])
      // The host's gateway gives up on this call at its hub timeout, or sooner when it says so
      // (answerInMs: the rest of a call's time it first gave this host's own server): work that
      // holds an answer (host_exec, a read's wait) is held to it, as on the Mac's relay (daemon-connection.ts).
      const hub = gatewayHubTimeoutMs()
      const answerIn = typeof frame.answerInMs === 'number' && frame.answerInMs > 0 ? Math.min(hub, frame.answerInMs - ANSWER_MARGIN_MS) : hub
      // A bridge relay is one attempt: the host's caller waits answerInMs for it, so a wait_ms past it is cut (ops/hold-clamp.ts).
      const callerWaits = typeof frame.answerInMs === 'number' && Number.isFinite(frame.answerInMs) && frame.answerInMs > 0 ? Math.min(frame.answerInMs, 600_000) : undefined
      return withAnswerBy(receivedAt + Math.max(0, answerIn), () => executeOp(name, args, {
        callerSid: ctx.callerSid, callerHost: ctx.callerHost, origin: hostOrigin(ctx.callerHost), ...(ctx.callId ? { callId: ctx.callId } : {}),
        ...(callerWaits !== undefined ? { callerWaitsUntil: receivedAt + callerWaits } : {}),
        ...(ctx.forAgent ? { forAgent: ctx.forAgent } : {}), ...(ctx.callerUnproven ? { callerUnproven: true } : {}),
        ...(ctx.callerProof ? { callerProof: ctx.callerProof } : {}),
        ...(ctx.callerName ? { callerName: ctx.callerName } : {}),
      }), { fresh: true })
    },
  })
  await gateway.handle(host, frame)
}
