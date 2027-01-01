/**
 * What the task routes that start a new session for a task (switch-engine, move) share: who
 * called, how long the call waits, how a refusal is answered (its status, its words, its code and
 * its facts), and who hears of one that comes after the answer.
 */
import type { NextFunction, Request, Response } from 'express'
import { endOfFailure, tellSwitchAsker, type SwitchEnd } from '../../core/sessions/switch-asker.js'
import { QuickStartError } from '../../core/sessions/quick-start.js'
import { callerSidOrOutside } from './changed-by.js'

/** Who called: its session, none only for the person's own request, else an outside caller (changed-by.ts). */
export const callerSid: (req: Request) => string | undefined = callerSidOrOutside

/** A follower's refusal of a switch, a move or a transfer: the backstop behind the forward to the leader, so the leader is away. */
export const NEEDS_MAIN_COMPUTER = 'The computer your tasks live on cannot be reached now, so nothing was changed. Try again once it is back.'

/** A refusal with a status answers as itself; `detail` (a sign-in refusal's engine and host) rides along, never over error or code. */
export function sendSwitchError(res: Response, err: unknown, next: NextFunction): void {
  const status = (err as { status?: number }).status
  if (typeof status === 'number') {
    const detail = (err as { detail?: Record<string, unknown> }).detail
    res.status(status).json({ ...(detail ?? {}), error: err instanceof Error ? err.message : String(err), code: (err as { code?: string }).code })
    return
  }
  // The new session's start was refused with its own answer (task-start.ts): a setting is 422 engine_config.
  if (err instanceof QuickStartError && typeof err.body?.code === 'string') {
    res.status(err.statusCode).json({ error: err.message, code: err.body.code })
    return
  }
  next(err)
}

/** A failure its caller did not get as its answer: told to the session that asked (switch-asker.ts). */
export function tellLateFailure(req: Request, err: unknown, asked: Omit<SwitchEnd, 'by' | 'error'>): void {
  const caller = callerSid(req)
  const by = caller && `caller:${caller}`
  const end = by && endOfFailure(err, { ...asked, by })
  if (end) void tellSwitchAsker([{ ...end, by }])
}

/**
 * What `work` came to within `waitFor` ms, or `late`: the caller is then answered "still under way".
 * A failure after that, or one whose caller hung up first, is told to it instead (`asked`: what it asked for).
 */
export async function switchWithin<T>(
  req: Request, res: Response, work: Promise<T>, waitFor: number, asked: Omit<SwitchEnd, 'by' | 'error'>,
): Promise<{ r: T } | { e: unknown } | { late: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    work.then((r) => ({ r }), (e: unknown) => ({ e })),
    new Promise<{ late: true }>((resolve) => { timer = setTimeout(() => resolve({ late: true }), waitFor) }),
  ])
  if (timer) clearTimeout(timer)
  if ('late' in outcome) work.catch((err: unknown) => tellLateFailure(req, err, asked))
  else if ('e' in outcome && res.destroyed) tellLateFailure(req, outcome.e, asked)
  return outcome
}
