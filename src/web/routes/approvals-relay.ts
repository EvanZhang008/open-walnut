/**
 * The leader's side of a led ask's routes (approvals-v1.ts, by approvals-led.ts approvalOwnerRule):
 * an id the cloud companion made is never read or written in the leader's store. The route runs its
 * own checks, as it does for its own asks, then relays the call to the companion that keeps the ask
 * (core/approvals/led-relay.ts) and hands its answer back:
 *
 *   get      nothing to check; a host's caller gets the host view
 *   wait     nothing to check: the wait token is checked by the store that holds its hash
 *   consume  who asks (requesterOf: the session, its task, its host) and that the asking process
 *            was seen inside that session (the daemon's caller proof, read here as for the
 *            leader's own asks); the judged requester goes with the call, and the companion's
 *            store compares it with the ask's
 *   cancel   with the token, nothing; without it, who asks (as consume), which the store compares
 *   answer   that a person answers (the route's person check, made before this file is reached)
 *
 * The companion's "no such ask" (410 `ask_lost`) also marks this leader's mirror of the ask as lost
 * (core/approvals/led-mirrors.ts), so its card does not stay open with nobody behind it.
 *
 * What goes back to a host is the host view (led-asks.ts hostViewOf) for wait, consume and cancel
 * whatever the companion sent, so a task's title, the asker context or a summary never reaches a
 * host through this relay either.
 *
 * The asking host's name: the companion wrote the name of the link that carried the ask (its bridge
 * alias, the name this Mac minted that host's machine credential for, so this Mac's own host key).
 * This Mac names a caller's host by the link its call came in over, which is the same key unless one
 * Walnut server is reached under two host names (hosts/session-host-origin.ts), or the asker is on
 * this Mac itself (`__local__` on the bridge, this machine's name here). For those two cases the
 * relay takes the ask's own host and, when this Mac knows both names as one machine, sends that
 * name; any other difference is sent as judged, and the companion's store refuses it. The ask's
 * own host is read from this Mac's mirror of the ask (core/approvals/led-mirrors.ts), with no call
 * to the companion; only an ask this Mac holds no mirror of yet is read there first, briefly.
 *
 * Inside the asking command's deadline: a consume and a withdrawal are sent by a command that
 * waits 10 s for each (ops/executor.ts REQUEST_TIMEOUT_MS) and never sends a consume again. So
 * this server's own checks, the read of the host's name and the relayed call together take at most
 * LED_ASKER_CHAIN_MS: the relayed call gets what is left of it. A consume the command gave up on
 * must not still be on its way to be spent.
 *
 * A person's click (the answer route) that meets a companion that does not answer reads words
 * written for a person; a session's or a host's command keeps the command's words.
 */
import type { NextFunction, Request, Response } from 'express'
import { requestOrigin } from '../middleware/request-origin.js'
import { LOCAL_ORIGIN } from '../../lib/caller-origin.js'
import { ambientTestRun } from '../../core/test-run.js'
import type { ApprovalRequester } from '../../core/approvals/types.js'
import { hostAnswer } from '../../core/approvals/led-asks.js'
import {
  ASK_LOST_CODE, LED_RELAY_NAME_MS, OWNER_UNREACHABLE_CODE, ownerUnreachable, relayLedAsk,
  type LedRelayAnswer, type LedRelayCall, type LedRelayRequester,
} from '../../core/approvals/led-relay.js'
import { answerOf, bodyOf, cancelOf, consumeOf, waitOf } from './approvals-body.js'

/**
 * One route's relay: the call, whether its answer goes back as the host view, and, for a call
 * inside an asker's chain, the deadline it has left.
 */
export interface RelayPlan { call: LedRelayCall; hostView: boolean; timeoutMs?: number }

/**
 * What a relayed consume or withdrawal may take in all, this server's own checks included: under
 * the asking command's own deadline for one call (ops/executor.ts REQUEST_TIMEOUT_MS, 10 s), with
 * room for the way there and back (tests/core/approvals/led-relay.test.ts keeps the two apart).
 */
export const LED_ASKER_CHAIN_MS = 8_000
/** The least the relayed call itself gets, however long the checks before it took. */
export const LED_ASKER_CALL_MIN_MS = 1_500

/** What is left of an asker's chain that began at `startedAt`. */
export function chainLeftMs(startedAt: number, now = Date.now()): number {
  return Math.max(LED_ASKER_CALL_MIN_MS, LED_ASKER_CHAIN_MS - (now - startedAt))
}

/** The checks of the leader's own routes, handed in by approvals-v1.ts (which imports this file). */
export interface RelayChecks {
  requesterOf: (req: Request, body: Record<string, unknown>) => Promise<ApprovalRequester>
  /** Throws the route's 403 when the asking process was not seen inside its session. */
  assertSeenInside: (requester: ApprovalRequester) => Promise<void>
}

const judged = (r: ApprovalRequester): LedRelayRequester => ({
  host: r.host,
  ...(r.taskId ? { taskId: r.taskId } : {}),
  ...(r.sessionId ? { sessionId: r.sessionId } : {}),
  ...(r.identity ? { identity: r.identity } : {}),
  ...(r.check ? { check: r.check } : {}),
})

const viewer = (): { viewer?: string } => {
  const run = ambientTestRun()
  return run ? { viewer: run } : {}
}

/** The asking host as this Mac's mirror of the ask names it (the companion's own word), or undefined with no mirror. */
async function mirroredHost(id: string): Promise<string | undefined> {
  const { ledMirror } = await import('../../core/approvals/led-mirrors.js')
  return (await ledMirror(id).catch(() => undefined))?.view.requester.host
}

/**
 * The asker's host as the ask's owner names it (see the header): the ask's own host when this Mac
 * knows it and the judged one as the same machine, else the judged one unchanged. `known`: the
 * ask's own host as this Mac already holds it (its mirror); without it the companion is asked,
 * with a short deadline of its own.
 */
export async function ownersNameOfHost(
  id: string, requester: ApprovalRequester, relay: typeof relayLedAsk = relayLedAsk, known: (id: string) => Promise<string | undefined> = mirroredHost,
): Promise<string> {
  let askHost: unknown = await known(id)
  if (typeof askHost !== 'string' || !askHost) {
    const got = await relay({ op: 'get', id, ...viewer() }, undefined, LED_RELAY_NAME_MS)
    askHost = got.status === 200 ? (got.body.approval as { requester?: { host?: unknown } } | undefined)?.requester?.host : undefined
  }
  if (typeof askHost !== 'string' || !askHost || askHost === requester.host) return requester.host
  if (requester.local) return askHost === LOCAL_ORIGIN ? askHost : requester.host
  const { oneHost } = await import('../../core/hosts/session-host-origin.js')
  return (await oneHost(requester.host, askHost)) ? askHost : requester.host
}

export function relayGet(req: Request, id: string): RelayPlan {
  return { call: { op: 'get', id, ...viewer() }, hostView: requestOrigin(req).startsWith('host:') }
}

export function relayWait(req: Request, id: string): RelayPlan {
  const { token, waitMs, reader } = waitOf(bodyOf(req.body))
  return { call: { op: 'wait', id, ...(token !== undefined ? { token } : {}), wait_ms: waitMs, ...(reader ? { reader } : {}) }, hostView: true }
}

export async function relayConsume(req: Request, id: string, checks: RelayChecks): Promise<RelayPlan> {
  const startedAt = Date.now()
  const body = bodyOf(req.body)
  const requester = await checks.requesterOf(req, body)
  await checks.assertSeenInside(requester)
  const host = await ownersNameOfHost(id, requester)
  return { call: { op: 'consume', id, ...consumeOf(body), requester: { ...judged(requester), host } }, hostView: true, timeoutMs: chainLeftMs(startedAt) }
}

export async function relayCancel(req: Request, id: string, checks: RelayChecks): Promise<RelayPlan> {
  const startedAt = Date.now()
  const body = bodyOf(req.body)
  const { token, reason } = cancelOf(body)
  // No token: the asking task's own session withdraws it, named by this server's reading of the caller.
  const requester = token ? undefined : judged(await checks.requesterOf(req, body))
  return { call: { op: 'cancel', id, ...(token ? { token } : {}), ...(reason ? { reason } : {}), ...(requester ? { requester } : {}) }, hostView: true, timeoutMs: chainLeftMs(startedAt) }
}

export function relayAnswer(req: Request, id: string): RelayPlan {
  return { call: { op: 'answer', id, ...answerOf(bodyOf(req.body), (req as Request & { deviceName?: string }).deviceName), ...viewer() }, hostView: false }
}

const PERSON_NOT_RUN_WORDS = 'The cloud companion keeps this approval, and it cannot be reached right now. Nothing was decided. Try again in a little while.'
const PERSON_MAYBE_RAN_WORDS = 'The cloud companion keeps this approval, and it did not answer in time. Your answer may or may not have reached it. This card shows what the companion says once it can be reached again; if it is still open then, answer it again.'

/**
 * The companion did not answer a person's click (the answer route lets only a person through):
 * the same code and `notRun`, in words for a person. Any other answer, and every other op (a
 * session's or a host's command reads those), as it is.
 */
export function forPerson(plan: Pick<RelayPlan, 'call'>, out: LedRelayAnswer): LedRelayAnswer {
  if (plan.call.op !== 'answer' || out.status !== 503 || out.body.code !== OWNER_UNREACHABLE_CODE) return out
  return { status: out.status, body: { ...out.body, error: out.body.notRun === true ? PERSON_NOT_RUN_WORDS : PERSON_MAYBE_RAN_WORDS } }
}

/** What the relay answered, as the caller reads it: a host's caller only ever the host view. */
export function relayedBody(plan: RelayPlan, out: LedRelayAnswer): Record<string, unknown> {
  const approval = out.body.approval
  if (!plan.hostView || out.status < 200 || out.status >= 300 || !approval || typeof approval !== 'object') return out.body
  return hostAnswer(out.body as { approval: Parameters<typeof hostAnswer>[0]['approval'] }) as unknown as Record<string, unknown>
}

/** Answer one route by its relay. A check of this server's own that refuses is the answer (ApprovalError). */
export async function answerByRelay(res: Response, next: NextFunction, plan: (() => RelayPlan | Promise<RelayPlan>) | undefined): Promise<void> {
  try {
    // A route that names no way to relay took nothing anywhere.
    if (!plan) { const none = ownerUnreachable('no'); res.status(none.status).json(none.body); return }
    const p = await plan()
    const out = forPerson(p, await relayLedAsk(p.call, undefined, p.timeoutMs))
    // The companion's own store has no such ask: this leader's mirror of it is shown as lost (led-mirrors.ts), never left open.
    if (out.status === 410 && out.body.code === ASK_LOST_CODE) void import('../../core/approvals/led-mirrors.js').then((m) => m.noteLedAskLost(p.call.id)).catch(() => undefined)
    res.status(out.status).json(relayedBody(p, out))
  } catch (err) {
    const { ApprovalError } = await import('../../core/approvals/store.js')
    if (err instanceof ApprovalError) { res.status(err.status).json({ error: err.message, code: err.code }); return }
    next(err)
  }
}
