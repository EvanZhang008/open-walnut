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
 * relay reads the ask's own host first and, when this Mac knows both names as one machine, sends
 * that name; any other difference is sent as judged, and the companion's store refuses it.
 */
import type { NextFunction, Request, Response } from 'express'
import { requestOrigin } from '../middleware/request-origin.js'
import { LOCAL_ORIGIN } from '../../lib/caller-origin.js'
import { ambientTestRun } from '../../core/test-run.js'
import { APPROVAL_WAIT_MAX_MS, type ApprovalDeviceKind, type ApprovalRequester } from '../../core/approvals/types.js'
import { hostAnswer } from '../../core/approvals/led-asks.js'
import { ASK_LOST_CODE, ownerUnreachable, relayLedAsk, type LedRelayAnswer, type LedRelayCall, type LedRelayRequester } from '../../core/approvals/led-relay.js'
import { str } from './approvals-led.js'

/** One route's relay: the call, and whether its answer goes back as the host view. */
export interface RelayPlan { call: LedRelayCall; hostView: boolean }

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

/**
 * The asker's host as the ask's owner names it (see the header): the ask's own host when this Mac
 * knows it and the judged one as the same machine, else the judged one unchanged.
 */
export async function ownersNameOfHost(id: string, requester: ApprovalRequester, relay: typeof relayLedAsk = relayLedAsk): Promise<string> {
  const got = await relay({ op: 'get', id, ...viewer() })
  const askHost = got.status === 200 ? (got.body.approval as { requester?: { host?: unknown } } | undefined)?.requester?.host : undefined
  if (typeof askHost !== 'string' || !askHost || askHost === requester.host) return requester.host
  if (requester.local) return askHost === LOCAL_ORIGIN ? askHost : requester.host
  const { oneHost } = await import('../../core/hosts/session-host-origin.js')
  return (await oneHost(requester.host, askHost)) ? askHost : requester.host
}

export function relayGet(req: Request, id: string): RelayPlan {
  return { call: { op: 'get', id, ...viewer() }, hostView: requestOrigin(req).startsWith('host:') }
}

export function relayWait(req: Request, id: string): RelayPlan {
  const body = (req.body ?? {}) as Record<string, unknown>
  const reader = typeof body.reader === 'string' && body.reader.length >= 8 && body.reader.length <= 80 ? body.reader : undefined
  return {
    call: {
      op: 'wait', id,
      ...(typeof body.token === 'string' ? { token: body.token } : {}),
      wait_ms: typeof body.wait_ms === 'number' && body.wait_ms >= 0 ? Math.min(APPROVAL_WAIT_MAX_MS, body.wait_ms) : APPROVAL_WAIT_MAX_MS,
      ...(reader ? { reader } : {}),
    },
    hostView: true,
  }
}

export async function relayConsume(req: Request, id: string, checks: RelayChecks): Promise<RelayPlan> {
  const body = (req.body ?? {}) as Record<string, unknown>
  const requester = await checks.requesterOf(req, body)
  await checks.assertSeenInside(requester)
  const host = await ownersNameOfHost(id, requester)
  return {
    call: {
      op: 'consume', id,
      token: typeof body.token === 'string' ? body.token : '',
      digest: typeof body.digest === 'string' ? body.digest : '',
      detail: typeof body.detail === 'string' ? body.detail : '',
      requester: { ...judged(requester), host },
    },
    hostView: true,
  }
}

export async function relayCancel(req: Request, id: string, checks: RelayChecks): Promise<RelayPlan> {
  const body = (req.body ?? {}) as Record<string, unknown>
  const token = typeof body.token === 'string' && body.token ? body.token : undefined
  const reason = str(body.reason, 200)
  // No token: the asking task's own session withdraws it, named by this server's reading of the caller.
  const requester = token ? undefined : judged(await checks.requesterOf(req, body))
  return { call: { op: 'cancel', id, ...(token ? { token } : {}), ...(reason ? { reason } : {}), ...(requester ? { requester } : {}) }, hostView: true }
}

export function relayAnswer(req: Request, id: string): RelayPlan {
  const body = (req.body ?? {}) as Record<string, unknown>
  const device = (body.device ?? {}) as Record<string, unknown>
  const deviceName = (req as Request & { deviceName?: string }).deviceName
  const kinds: ApprovalDeviceKind[] = ['iphone', 'mac-app', 'web']
  const kind = kinds.includes(device.kind as ApprovalDeviceKind) ? device.kind as ApprovalDeviceKind : deviceName ? 'iphone' : 'web'
  return {
    call: {
      op: 'answer', id,
      decision: String(body.decision ?? ''),
      ...(typeof body.digest === 'string' ? { digest: body.digest } : {}),
      device: { name: deviceName ?? str(device.name, 80) ?? (kind === 'web' ? 'Web console' : kind), kind },
      ...viewer(),
    },
    hostView: false,
  }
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
    const out = await relayLedAsk(p.call)
    // The companion's own store has no such ask: this leader's mirror of it is shown as lost (led-mirrors.ts), never left open.
    if (out.status === 410 && out.body.code === ASK_LOST_CODE) void import('../../core/approvals/led-mirrors.js').then((m) => m.noteLedAskLost(p.call.id)).catch(() => undefined)
    res.status(out.status).json(relayedBody(p, out))
  } catch (err) {
    const { ApprovalError } = await import('../../core/approvals/store.js')
    if (err instanceof ApprovalError) { res.status(err.status).json({ error: err.message, code: err.code }); return }
    next(err)
  }
}
