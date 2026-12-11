/**
 * POST /bridge/approvals on a box that keeps led asks (core/approvals/led-asks.ts): the Mac's
 * relay of a call on an ask this box made while it led the asking host (core/approvals/led-relay.ts).
 * The ask stays this box's for its whole life; once the Mac leads the host again, the host's wait,
 * consume and cancel reach the Mac, and a person may answer in the Mac's console. The Mac relays
 * each of them here, and this box's own store answers, as it does for the phone and for a host it
 * still leads.
 *
 *   { op: 'get',     id, viewer? }                               -> { approval }            (the whole view)
 *   { op: 'wait',    id, token, wait_ms?, reader? }              -> { approval, used, stale? } (the host view)
 *   { op: 'consume', id, token, digest, detail, requester }      -> { approval, used }      (the host view)
 *   { op: 'cancel',  id, token?, reason?, requester? }           -> { approval }            (the host view)
 *   { op: 'answer',  id, decision, digest?, device, viewer? }    -> { approval }            (the whole view)
 *   { op: 'tell',    id }                                        -> { first }
 *
 * `tell` is the Mac asking for the one telling of an answer before it tells the asking session
 * (core/approvals/led-mirror-effects.ts): `first` is true for the one caller that marked the ask
 * told, here or through the host this box leads (led-state.ts), and false once it was read or told.
 * A `cancel` with `duplicateOf: { id, askKeyHash }` and no token withdraws an ask whose asking
 * write also reached the Mac (its answer from here was lost): only when the hash is the ask's own.
 *
 * A refusal is `{ error, code }` with the store's own status; one made before the store was touched
 * carries `notRun: true`. The store's 404 `not_found` (no such ask here) carries none: the Mac
 * tells its asker the ask is lost.
 *
 * Who passes: only the paired Mac's own machine credential, the check of every `/bridge/*` write
 * (bridge-ingest.ts authenticate), before the body is read. No session, agent, host or phone
 * reaches this door: a host's own calls come through the backup gateway, a phone's through
 * /api/v1. What the Mac checked before it relayed is its word here, as its copies are: that a
 * person answered (its own person check), and who the asker of a consume or of a withdrawal with
 * no token is (its own reading of the session and of the host's caller proof).
 *
 * With led asks off on this box (the experiment, or the capability) the door is not there: the
 * request goes on to what answers an unknown path, as before this door existed.
 */
import express, { Router, type NextFunction, type Request, type Response } from 'express'
import { authenticate, parseErrors } from './bridge-ingest.js'
import { ownerOfApprovalId } from '../../core/approvals/approval-owner.js'
import { hostAnswer, takesLedAsks } from '../../core/approvals/led-asks.js'
import { LED_DOOR_OPS, type LedDoorOp } from '../../core/approvals/led-relay.js'
import * as store from '../../core/approvals/store.js'
import { APPROVAL_WAIT_MAX_MS, type ApprovalDeviceKind, type ApprovalRequester } from '../../core/approvals/types.js'

export const BRIDGE_APPROVALS_PATH = '/bridge/approvals'
const BODY_LIMIT = '256kb'

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/** A refusal made before the store was touched: the Mac tells its asker that nothing ran. */
function notRun(res: Response, status: number, code: string, error: string): void {
  res.status(status).json({ error, code, notRun: true })
}

/** The asker as the Mac judged it; only the fields the store compares. */
function requesterOf(raw: unknown): ApprovalRequester {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const identity = r.identity === 'verified' || r.identity === 'unverified' ? r.identity : 'none'
  const check = r.check === 'outside' || r.check === 'unchecked' ? r.check : undefined
  return {
    host: str(r.host, 200) ?? 'unknown',
    ...(str(r.taskId, 200) ? { taskId: str(r.taskId, 200) } : {}),
    ...(str(r.sessionId, 200) ? { sessionId: str(r.sessionId, 200) } : {}),
    identity,
    ...(check ? { check } : {}),
  }
}

async function run(op: LedDoorOp, id: string, body: Record<string, unknown>): Promise<unknown> {
  const viewer = str(body.viewer, 200)
  switch (op) {
    case 'get': {
      const rec = await store.getApproval(id)
      if (!rec || !store.visibleTo(rec, viewer)) throw new store.ApprovalError(404, 'not_found', 'No such approval.')
      return { approval: store.viewOf(rec) }
    }
    case 'wait': {
      const waitMs = typeof body.wait_ms === 'number' && body.wait_ms >= 0 ? Math.min(APPROVAL_WAIT_MAX_MS, body.wait_ms) : APPROVAL_WAIT_MAX_MS
      const reader = typeof body.reader === 'string' && body.reader.length >= 8 && body.reader.length <= 80 ? body.reader : undefined
      return hostAnswer(await store.waitApproval(id, typeof body.token === 'string' ? body.token : undefined, waitMs, reader))
    }
    case 'consume':
      return hostAnswer(await store.consumeApproval(id, { token: text(body.token), digest: text(body.digest), detail: text(body.detail), requester: requesterOf(body.requester) }))
    case 'cancel': {
      const token = typeof body.token === 'string' && body.token ? body.token : undefined
      const reason = str(body.reason, 200) ?? 'the asker stopped waiting'
      const dup = !token && body.duplicateOf && typeof body.duplicateOf === 'object' ? body.duplicateOf as Record<string, unknown> : null
      if (dup) {
        // The Mac's store took the same asking write: this ask's answer was lost, nobody holds its token.
        const rec = await store.getApproval(id)
        if (!rec) throw new store.ApprovalError(404, 'not_found', 'No such approval.')
        if (!rec.askKeyHash || rec.askKeyHash !== dup.askKeyHash) throw new store.ApprovalError(409, 'not_duplicate', 'This approval was not asked by that write; it is not withdrawn.')
        return hostAnswer({ approval: await store.cancelInternal(id, reason) })
      }
      return hostAnswer({ approval: await store.cancelApproval(id, token, reason, token ? undefined : requesterOf(body.requester)) })
    }
    case 'answer': {
      // A test run answers only its own asks, and the person never one of a test run's by accident.
      const target = await store.getApproval(id)
      if (!target || !store.visibleTo(target, viewer)) throw new store.ApprovalError(404, 'not_found', 'No such approval.')
      const device = (body.device && typeof body.device === 'object' ? body.device : {}) as Record<string, unknown>
      const kinds: ApprovalDeviceKind[] = ['iphone', 'mac-app', 'web']
      const kind = kinds.includes(device.kind as ApprovalDeviceKind) ? device.kind as ApprovalDeviceKind : 'web'
      return {
        approval: await store.answerApproval(id, {
          decision: body.decision === 'approve' ? 'approve' : body.decision === 'deny' ? 'deny' : (String(body.decision ?? '') as 'approve'),
          ...(typeof body.digest === 'string' ? { digest: body.digest } : {}),
          device: { name: str(device.name, 80) ?? (kind === 'web' ? 'Web console' : kind), kind },
        }),
      }
    }
    case 'tell': {
      const rec = await store.getApproval(id)
      if (!rec) throw new store.ApprovalError(404, 'not_found', 'No such approval.')
      // Only a decision is told (tell-asker.ts): an ask still open, or withdrawn by its asker, has no telling to give.
      const decided = rec.status === 'approved' || rec.status === 'denied' || rec.status === 'expired'
      return { first: decided && await store.markAskerTold(id) }
    }
  }
}

async function relayed(req: Request, res: Response): Promise<void> {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const op = body.op
  if (typeof op !== 'string' || !(LED_DOOR_OPS as readonly string[]).includes(op)) return notRun(res, 400, 'bad_request', 'unknown op')
  const id = typeof body.id === 'string' ? body.id : ''
  // One owner per ask: this box answers only the ids it made (approval-owner.ts).
  if (ownerOfApprovalId(id) !== 'companion') return notRun(res, 400, 'bad_request', 'not an approval this box keeps')
  try {
    res.json(await run(op as LedDoorOp, id, body))
  } catch (err) {
    if (!(err instanceof store.ApprovalError)) throw err
    res.status(err.status).json({ error: err.message, code: err.code })
  }
}

export function createBridgeApprovalsRouter(): Router {
  const router = Router()
  router.post(
    '/',
    // Led asks off on this box: no door, as before it existed.
    (_req: Request, _res: Response, next: NextFunction) => { void takesLedAsks().then((on) => next(on ? undefined : 'router')).catch(next) },
    (req, res, next) => { void authenticate(req, res, next).catch(next) },
    express.json({ limit: BODY_LIMIT }),
    (req, res, next) => { void relayed(req, res).catch(next) },
  )
  router.use(parseErrors)
  return router
}
