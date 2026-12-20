/**
 * A host replica's answer to its own host's `walnut` calls while the Mac is away (the
 * `host-local-calls` capability; the daemon's side: providers/follower-gateway-core.ts).
 *
 * The daemon hands a call of a session or a plugin job on this host here as a
 * `gateway-request` event on the follower link, when no leader takes it. It runs through
 * the leader's own path (core/peers/gateway-answer.ts: dedupe, the capability router,
 * executeOp), whose API calls reach this replica's own routes with its in-process
 * credential and the caller's identity (write-actor.ts): reads answer from the copies, and
 * writes go to the write port and this host's journal, as a person's away write does.
 *
 *   the Mac answers again   `needs_leader` before anything runs: the daemon relays it there,
 *                           except a same-host send the daemon handed over marked `online`
 *                           (follower-peer-v1): away-sends.ts takes it as handleLocal would, and
 *                           whatever it does not deliver goes to the Mac (onlineReply)
 *   a route that needs the Mac   its 503 `needs_leader` goes back with that code, marked
 *                                `detail.final`: this server's decision is the caller's answer,
 *                                never the daemon's own away answer (awayReply; the daemon still
 *                                sends it on while the Mac or the companion answers again,
 *                                follower-gateway-core.ts). Only the refusals in AWAY_NOT_FINAL
 *                                go on to the daemon: they are meant to be answered elsewhere
 *   a full journal, the brake    `queue_full` / `throttled` with the route's wait: retryable
 *   no host key yet             every call refused: an empty key would take the Mac's own origin
 *   a task the Mac keeps local  (core/replication/host-private.ts: this host's copies hold none of it)
 *                               a call whose subject it is, by naming it or one of its sessions or as
 *                               a call of its own session that falls back on its own task
 *                               (kept-local-calls.ts): `needs_leader {why:'task_kept_local', final}`,
 *                               the caller's answer, never the daemon's own away answer; a message to
 *                               it is held for the Mac (away-sends.ts); a pause, resume, delete, change
 *                               or test of its OWN trigger by one of its sessions runs here
 *                               (OWN_TRIGGER_OPS), another session's is refused, and so is a caller this
 *                               host could not prove; whose the trigger is could not be read (the kept
 *                               list is not empty, or was itself not read): not done, `hub_unreachable`
 *                               {why:'kept_trigger_unread'}, the caller tries again; any other call of its
 *                               session runs here as any other. While the Mac answers, a same-host send that
 *                               touches it goes to the Mac (not final), as any other. With led asks on
 *                               (core/approvals/led-asks.ts) an approval's asker ops leave that check:
 *                               their route's plain final `needs_leader` is the answer, which the
 *                               process manager relays to a cloud companion that leads this host
 *   a command or a copy on a    `needs_leader {why:'host_acts_wait_for_mac', final}` at once
 *   host                        (hostActsRefusal): the companion never runs one, so the daemon
 *                               never relays it; the words name the session's own shell when its
 *                               target is this host
 *   too little time left        a call the daemon held while the Mac went quiet comes with what
 *                                is left of its time (`answerInMs`): it runs within that, and when
 *                                that is too short for the op (a start needs its start budget) it
 *                                is refused before anything runs, retryable, never "may have run"
 */
import { log } from '../logging/index.js'
import { packRelayResult, relayedCallOf, serveRelayedCall, type KeptRelay, type RelayedCall } from '../core/peers/gateway-answer.js'
import { gatewayHubTimeoutMs } from '../providers/gateway-core.js'
import { DaemonFrameTooLargeError, tooLargeGatewayReply } from '../providers/daemon-frame-cap.js'
import { refreshLocalTasksHere, type LocalTasksHere } from '../core/replication/kinds/local-tasks.js'
import { keptLocalRefusal, leavesKeptLocalCheck, namesLedAsk, triggerIdOf, type KeptTrigger } from './kept-local-calls.js'
import { leaderWords } from '../core/replication/needs-leader.js'
import { ledAsksSwitchOn } from '../core/approvals/led-asks.js'
import { HOST_ACTS_WHY, hostActsWords, isHostActsOp } from '../providers/away-host-answers-core.js'

/** A route's refusal code about a task the Mac keeps local (away-sends.ts KEPT_LOCAL_CODE, away-triggers.ts). */
const KEPT_LOCAL_CODE = 'task_kept_local'

/** The route refusals that go back with their own code: the daemon's away answer, and the two a caller retries. */
const LIFTED = ['needs_leader', 'queue_full', 'throttled'] as const

/** Answered this much before the daemon's own timer ends the relay. */
const ANSWER_MARGIN_MS = 500
/** What a call needs left to be done here: a start (a CLI spawned and its first turn sent), and any other. */
export const START_LEFT_MS = 10_000
export const CALL_LEFT_MS = 2_000

/** The time `call` needs here: a start's budget for one that may start a session. */
export function neededMs(call: RelayedCall): number {
  const p = call.payload as { name?: unknown; args?: { record_only?: unknown } } | null
  const name = call.capability === 'tools.call' && p && typeof p.name === 'string' ? p.name : ''
  return name === 'task_start' || (name === 'task_create' && p?.args?.record_only !== true) ? START_LEFT_MS : CALL_LEFT_MS
}

/** The ops a same-host send is (offline-host-core.ts LOCAL_SEND_OPS): the one call taken while the Mac answers. */
const ONLINE_OPS = ['task_send', 'session_send']

/** A same-host send the daemon handed over while the Mac answers ('follower-peer-v1'). */
export function isOnlineSend(event: Record<string, unknown>, call: RelayedCall): boolean {
  const p = call.payload as { name?: unknown } | null
  return event.online === true && call.capability === 'tools.call' && !!p && typeof p.name === 'string' && ONLINE_OPS.includes(p.name)
}

/** What a same-host send's answer is final with while the Mac answers: the daemon's own brakes, as its handleLocal answered them. */
const ONLINE_FINAL = ['throttled', 'queue_full']

/**
 * A same-host send's answer while the Mac answers: only a delivery made here (or the daemon's brake)
 * is final. Anything else this server could not finish (an error, a give-up, too little time left, a
 * refusal) goes to the Mac as handleLocal left it: `needs_leader`, the daemon relays it, and the
 * daemon's claim of the message id keeps it written once (offline-host-core.ts endOnline).
 */
export function onlineReply(reply: Record<string, unknown>): Record<string, unknown> {
  if (reply.result && typeof reply.result === 'object' && !reply.error) return reply
  if (typeof reply.errorCode === 'string' && (reply.errorCode === 'needs_leader' || ONLINE_FINAL.includes(reply.errorCode))) return reply
  const why = typeof reply.error === 'string' ? reply.error.slice(0, 300) : 'this host could not deliver it'
  return { relayId: reply.relayId, errorCode: 'needs_leader', error: `${why}; your Mac delivers it`, detail: { why: 'server_delivers' } }
}

/**
 * The `needs_leader` refusals of an away call that are not this server's last word, by `detail.why`:
 * each is meant to be answered elsewhere, so the daemon takes the call on. Every other away
 * `needs_leader` (a route's, a write port's, a kept-local task's) is final.
 */
export const AWAY_NOT_FINAL: Readonly<Record<string, string>> = {
  leader_answers: 'the Mac answers again: this host\'s process manager relays the call to it',
  no_host_key: 'this server cannot act for its host yet: this host\'s process manager answers the call as before',
}

/**
 * An away call's answer: a `needs_leader` is final (the caller's answer, nothing ran) unless its
 * why is in AWAY_NOT_FINAL. The route's own why does not come through the op's executor, only its
 * code and words, which the caller hears as they are. One why is carried: a route's refusal about a
 * task the Mac keeps local (its API code `task_kept_local`: away-sends.ts, away-triggers.ts) goes
 * back as the gate's own refusal (kept-local-calls.ts), `needs_leader {why: 'task_kept_local',
 * final}`, which the daemon never relays to the cloud companion, and holds where it holds such a
 * call (follower-gateway-core.ts settle). Read as any other code, it was relayed there.
 */
export function awayReply(reply: Record<string, unknown>): Record<string, unknown> {
  const api = reply.api && typeof reply.api === 'object' ? reply.api as { code?: unknown } : undefined
  if (api?.code === KEPT_LOCAL_CODE && reply.errorCode !== 'needs_leader') {
    const kept = reply.detail && typeof reply.detail === 'object' && !Array.isArray(reply.detail) ? reply.detail as Record<string, unknown> : {}
    return { ...reply, errorCode: 'needs_leader', detail: { ...kept, why: KEPT_LOCAL_CODE, final: true } }
  }
  if (reply.errorCode !== 'needs_leader') return reply
  const detail = reply.detail && typeof reply.detail === 'object' && !Array.isArray(reply.detail) ? reply.detail as Record<string, unknown> : {}
  if (typeof detail.why === 'string' && Object.prototype.hasOwnProperty.call(AWAY_NOT_FINAL, detail.why)) return reply
  if (detail.final === true) return reply
  return { ...reply, detail: { ...detail, final: true } }
}

/**
 * A command or a copy on a host while the leader is away (away-host-answers-core.ts HOST_ACTS_OPS),
 * refused here before anything runs, final: the cloud companion never runs one, so the daemon gives
 * this answer at once and never relays the call (follower-gateway-core.ts settle). The words say the
 * call waits for the leader, and to use the session's own shell when its target is this host. Null:
 * any other call.
 */
export function hostActsRefusal(call: RelayedCall, hostKey: string): Record<string, unknown> | null {
  const p = call.payload as { name?: unknown; args?: unknown } | null
  if (call.capability !== 'tools.call' || !p || !isHostActsOp(p.name)) return null
  const args = p.args && typeof p.args === 'object' && !Array.isArray(p.args) ? p.args as Record<string, unknown> : {}
  return {
    relayId: call.relayId, errorCode: 'needs_leader',
    error: hostActsWords(String(p.name), args, hostKey || null),
    detail: { why: HOST_ACTS_WHY, final: true },
  }
}

/** How long the daemon may take to ack a result on the loopback link. */
const RESULT_ACK_MS = 10_000

export interface LocalCallsDeps {
  /** A command on the follower link (`gateway-result`). */
  request(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** The Mac's name for this host: where the calls come from. */
  hostKey: string | null
  /** What the daemon advertised (its `hello`), or null before it answered. */
  capabilities(): readonly string[] | null
  /** Whether the Mac answers now (server-role.ts leaderAnswers). */
  leaderAnswers(): boolean
  /** What this host's copy says the Mac keeps local (kinds/local-tasks.ts); absent: that copy. */
  localTasks?(): ReturnType<typeof refreshLocalTasksHere>
  /**
   * Whose trigger `id` of this host's set is (away-triggers.ts hostTriggers): no kept-local task's, the
   * task's of session `callerSid` (its own), another kept-local task's, or `unread` (it could not
   * tell; a throw reads the same); absent: none is kept.
   */
  keptTrigger?(id: string, callerSid: string): Promise<KeptTrigger>
  /** Whether led asks are on in this host's copy of the settings (led-asks.ts ledAsksSwitchOn); absent: that copy. */
  ledAsks?(): Promise<boolean>
}

/** Led asks in this host's copy of the settings: the experiment alone, as the leader reads it for a led ask's id. */
function ledAsksOn(deps: LocalCallsDeps): Promise<boolean> {
  return (deps.ledAsks ?? ledAsksSwitchOn)()
}

/**
 * Whose the trigger a call names is, for the check: not knowing is never "nobody's". The kept list
 * itself not read: it could not tell. Nothing kept: no kept-local task's, whatever the trigger read
 * said (nothing to protect, as before). Else what the trigger read answered (a failed one: `unread`).
 */
export function keptTriggerHere(triggerId: string | null, here: LocalTasksHere, listRead: boolean, asked: KeptTrigger): KeptTrigger {
  if (!triggerId) return 'no'
  if (!listRead) return 'unread'
  return here.tasks.size === 0 ? 'no' : asked
}

/** The handler for the daemon's `gateway-request` events; its promise ends when the call's answer is sent (the link ignores it, a test awaits it). */
export function createLocalCalls(deps: LocalCallsDeps): (event: Record<string, unknown>) => Promise<void> {
  // Never a stand-in name: '__local__' is the Mac's own origin, so a call would act as the Mac's.
  const hostKey = deps.hostKey ?? ''
  /** What the daemon advertised (its own capabilities, not this server's). */
  const daemonHas = (c: string) => deps.capabilities()?.includes(c) === true
  const send = async (answer: Record<string, unknown>, kept?: KeptRelay): Promise<boolean> => {
    // A refusal's words for this replica's leader (replication/leader-words.ts); a result is the op's own.
    const reply = typeof answer.error === 'string' ? { ...answer, error: leaderWords(answer.error) } : answer
    try {
      const packed = await packRelayResult(reply, daemonHas('gateway-result-gz-v1'))
      return (await deps.request('gateway-result', packed, RESULT_ACK_MS)).ok === true
    } catch (err) {
      // Too large for one frame, or the link went: the caller hears why, never a bare timeout.
      log.web.warn('replica: a local call\'s answer could not be sent', { relayId: reply.relayId, error: err instanceof Error ? err.message : String(err) })
      const small = err instanceof DaemonFrameTooLargeError
        ? tooLargeGatewayReply(Number(reply.relayId), err.bytes, hostKey)
        : { relayId: reply.relayId, error: 'this host\'s Walnut server could not send the answer: ' + (err instanceof Error ? err.message : String(err)), errorCode: 'internal' }
      // A resend of this relay gets the same small answer, never the one that cannot be sent.
      if (kept) kept.reply = Promise.resolve(small)
      return deps.request('gateway-result', small, RESULT_ACK_MS).then((r) => r.ok === true, () => false)
    }
  }
  return (event) => {
    const receivedAt = Date.now()
    const call = relayedCallOf(event)
    if (!call) return Promise.resolve()
    const online = isOnlineSend(event, call)
    // Within what the daemon still waits for (an older daemon names none: the hub timeout).
    const left = call.answerInMs === undefined ? gatewayHubTimeoutMs() : Math.min(gatewayHubTimeoutMs(), call.answerInMs - ANSWER_MARGIN_MS)
    // A trigger call naming one trigger, away: whose that trigger is (kept-local-calls.ts OWN_TRIGGER_OPS).
    const triggerId = !online && deps.keptTrigger && !deps.leaderAnswers() ? triggerIdOf(call) : null
    return Promise.all([
      (deps.localTasks ?? refreshLocalTasksHere)().then(
        (list): { here: LocalTasksHere; read: boolean } => ({ here: list, read: true }),
        (): { here: LocalTasksHere; read: boolean } => ({ here: { tasks: new Set<string>(), sessions: new Set<string>() }, read: false }),
      ),
      // Not read (the list of this host's triggers did not answer, the link went): it could not tell.
      triggerId ? deps.keptTrigger!(triggerId, call.callerSid).catch((): KeptTrigger => 'unread') : 'no' as KeptTrigger,
      // Read only for an approval's asker ops, the calls that leave the kept-local check with it on;
      // a call on an ask that was already taken leaves it with the switch off too (namesLedAsk).
      !online && leavesKeptLocalCheck(call) ? (namesLedAsk(call) || ledAsksOn(deps).catch(() => false)) : false,
    ]).then(([{ here, read }, asked, ledAsks]) => serveRelayedCall(call, {
      hostKey,
      hasCapability: daemonHas,
      label: 'replica',
      receivedAt,
      deadlineMs: Math.max(0, left),
      liftCodes: LIFTED,
      refuse: (c) => !hostKey
        ? { relayId: c.relayId, error: 'this host\'s Walnut server does not know its host name yet, so it cannot answer for it', errorCode: 'needs_leader', detail: { why: 'no_host_key' } }
        : deps.leaderAnswers() && !online
          ? { relayId: c.relayId, error: 'your Mac answers again; the call goes to it', errorCode: 'needs_leader', detail: { why: 'leader_answers' } }
          // Never below a call handed over with its whole time (a short hub timeout set on purpose).
          : left < Math.min(neededMs(c), gatewayHubTimeoutMs() - ANSWER_MARGIN_MS)
            ? {
                relayId: c.relayId, errorCode: 'hub_unreachable',
                error: `this call reached this host's Walnut server with ${Math.max(0, Math.round(left / 1000))}s of its time left, too little to do it; nothing was done, try again`,
                detail: { why: 'too_little_time', retryAfterMs: 1_000 },
              }
            : (!online ? hostActsRefusal(c, hostKey) : null)
              ?? keptLocalRefusal(c, here, online, { trigger: keptTriggerHere(triggerId, here, read, asked), ledAsks }),
      send: (reply, kept) => send(online ? onlineReply(reply) : awayReply(reply), kept),
    }))
  }
}
