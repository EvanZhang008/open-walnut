/**
 * How every browser route answers a refusal, in one place: a BrowserError through browser-v1.ts
 * run() (which the Browser view's routes use too), and a gate's refusal (a site not allowed, an
 * outward ask denied or expired) through sendBrowserAnswer.
 *
 * A caller that repeats a step the browser refuses gets the same refusal each time. 2026-11-29: an
 * agent outside any task read the text of a tab its click had left unreachable (`page_not_ready`:
 * "reload the tab and try again"), and asked again every 2 s for 90 s: 34 `POST /api/v1/browser/act
 * → 409` warn lines, until the log-spike alarm rang. The first refusal of a step is the signal and
 * logs at warn; the same step refused the same way again (same caller, route, action, tab and
 * answer, within the hour: core/hosts/repeat-answers.ts) is marked a repeat answer and logs at info
 * (web/middleware/handled-failure.ts). Its body says how many came before (`repeats`) to a caller
 * that reads the HTTP answer itself. Another step, tab, caller or answer is its own signal, a warn.
 * A repeat counts within an hour of the last one, a success between them included.
 * A 5xx keeps its own line every time (the request log never quiets one).
 */
import type { Request, Response } from 'express'
import { noteFinalAnswer } from '../../core/hosts/repeat-answers.js'
import { callerOf, markRepeatAnswer, routeOf } from '../middleware/handled-failure.js'
import { sendVaultRefusal } from './vault-answer.js'

interface Refusal { status: number; message: string; code: string; extra: Record<string, unknown> }

/** The step a request asked for: its action, tab and browser, from the body or the query. */
function stepOf(req: Request): string {
  const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const q = (req.query ?? {}) as Record<string, unknown>
  const pick = (k: string) => String(b[k] ?? q[k] ?? '').slice(0, 120)
  return [pick('action'), pick('tab'), pick('device')].join('\u0000')
}

/** Send a browser route's answer: a refusal (a 4xx) is marked a repeat when it is one (above); anything else as given. */
export function sendBrowserAnswer(res: Response, status: number, body: Record<string, unknown>): void {
  const req = res.req as Request | undefined
  if (req && status >= 400 && status < 500) {
    const key = `browser\u0000${req.method} ${routeOf(req)}\u0000${callerOf(req)}\u0000${stepOf(req)}\u0000${status} ${String(body.code ?? '')}\u0000${String(body.error ?? '').slice(0, 300)}`
    const repeats = noteFinalAnswer(key)
    if (repeats > 0) { markRepeatAnswer(res); body = { ...body, repeats } }
  }
  sendVaultRefusal(res, status, body)
}

/** Send a BrowserError as its refusal. */
export function sendBrowserRefusal(res: Response, err: Refusal): void {
  sendBrowserAnswer(res, err.status, { error: err.message, code: err.code, ...err.extra })
}
