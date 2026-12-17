/**
 * The test push (core/push/push-test.ts), mounted at /api/push/test by routes/push.ts.
 *
 * POST /api/push/test  `{ box?: 'here' | 'companion', whenMacAway?: boolean }`
 *   - `here` (default): one notification from THIS box, never relayed (on the companion too,
 *     unlike every other /api/push route). `whenMacAway`: kept on a box with a backup leader that
 *     has heard the Mac and sent once the Mac is away (409 `no_backup_leader` or `mac_never_heard`).
 *   - `companion`, on the Mac: the same call made on the cloud companion over the Mac's pairing
 *     with it (core/net/companion-request.ts), and its answer, marked `via: 'companion'` (its 429
 *     keeps its Retry-After). A follower refuses it (400). When the companion gave no answer of its
 *     own, the Mac says why in its own words, never marked `via`: 502 `companion_refused` (it no
 *     longer accepts the Mac's pairing), 409 `companion_too_old` (it has no such route), 502
 *     `companion_unreachable`, 504 `companion_timeout` (the request may have reached it: read GET
 *     ?box=companion), 503 `pairing_unreadable`, 400 `no_companion`, 409 `test_server`.
 *   - 409 `test_run` for a test-run caller (`x-walnut-test-run`): nothing is sent to a real phone.
 *   - 429 `rate_limited` within 30 s of this box's last test sent now.
 * GET /api/push/test   this box's report: can it send now (APNs key, rows), its last result, its
 *                      pending request, and on the companion what it knows of the Mac.
 *                      `?box=companion` on the Mac reads the companion's.
 *
 * Any caller may call it, an agent too (tests/core/agent-parity-ratchet.test.ts). No answer
 * carries a token: rows are counted, never listed. Errors are `{ error: { code, message } }`.
 */
import type { NextFunction, Request, Response, Router } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { TEST_RUN_HEADER, parseTestRunLabel } from '../../core/test-run.js'
import { thisMachine } from '../../core/own-machine.js'
import { pushTestNow, pushTestReport, requestPushTestWhenMacAway } from '../../core/push/push-test.js'


const BAD_BOX_WORDS = 'box is "here" (this server) or "companion" (asked of the cloud companion, from the Mac).'

/** How long the Mac waits on its companion's answer (companion-request.ts's own deadline). */
let companionTimeoutMs = 15_000

/** Tests only: a shorter wait on the companion. */
export function _setCompanionTimeoutForTesting(ms: number | null): void {
  companionTimeoutMs = ms ?? 15_000
}

/** `own`: the companion's own answer, passed on as it is; else the Mac's words for why there is none. */
interface Answer { status: number; body: Record<string, unknown>; retryAfter?: string; own?: true }

const refusal = (status: number, code: string, message: string): Answer => ({ status, body: { error: { code, message } } })

function refuse(res: Response, status: number, code: string, message: string, extra: Record<string, unknown> = {}): void {
  res.status(status).json({ error: { code, message }, ...extra })
}

/** The same call on the cloud companion, from the Mac. Its answer as it is, or the reason it could not be asked. */
async function onCompanion(method: 'GET' | 'POST', body?: Record<string, unknown>): Promise<Answer> {
  const [{ companionRequest }, { NetError }] = await Promise.all([import('../../core/net/companion-request.js'), import('../../core/net/net-error.js')])
  try {
    const r = await companionRequest('/api/push/test', { method, timeoutMs: companionTimeoutMs, ...(body ? { body } : {}) })
    if (r.status === 404) return refusal(409, 'companion_too_old', 'Your cloud companion predates the test push; it has it after its next update.')
    // Its 401 is about the Mac's pairing there, never about the caller's own sign-in here.
    if (r.status === 401) return refusal(502, 'companion_refused', `Your cloud companion no longer accepts ${thisMachine()}'s pairing (it may have been unpaired there), so it was not asked. Pair it again in Settings > Phones & Cloud.`)
    return { ...r, own: true }
  } catch (err) {
    if (err instanceof NetError) return refusal(err.status, err.code, err.message)
    if ((err as { name?: unknown } | null)?.name === 'TimeoutError') {
      return refusal(504, 'companion_timeout', method === 'POST'
        ? 'Your cloud companion did not answer in time. The request may have reached it and the test may have been sent: GET /api/push/test?box=companion shows its last result.'
        : 'Your cloud companion did not answer in time.')
    }
    log.notif.warn('push test: the cloud companion could not be asked', { error: err instanceof Error ? err.message : String(err) })
    return refusal(502, 'companion_unreachable', 'Your cloud companion did not answer, so it was not asked.')
  }
}

function answer(res: Response, r: Answer): void {
  if (r.retryAfter) res.setHeader('Retry-After', r.retryAfter)
  res.status(r.status).json(r.own ? { ...r.body, via: 'companion' } : r.body)
}

/** POST /api/push/test: send one test push now, or (whenMacAway) once the companion stops hearing the Mac. */
async function postPushTest(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body ?? {}) as { box?: unknown; whenMacAway?: unknown }
    const box = body.box ?? 'here'
    if (box !== 'here' && box !== 'companion') return refuse(res, 400, 'bad_box', BAD_BOX_WORDS)
    if (body.whenMacAway !== undefined && typeof body.whenMacAway !== 'boolean') return refuse(res, 400, 'bad_when_mac_away', 'whenMacAway is true or false.')
    // A test run never rings a real phone, on this box or on the companion.
    if (parseTestRunLabel(req.headers[TEST_RUN_HEADER])) return refuse(res, 409, 'test_run', 'A test run sends no push to a real phone; nothing was sent.')
    const whenMacAway = body.whenMacAway === true
    if (box === 'companion') {
      if (isFollower()) return refuse(res, 400, 'not_the_mac', 'Only the Mac asks its cloud companion for a test push. This server sends from itself: call it without box.')
      return answer(res, await onCompanion('POST', whenMacAway ? { whenMacAway: true } : {}))
    }
    if (whenMacAway) {
      const r = await requestPushTestWhenMacAway()
      if (!r.ok) return refuse(res, 409, r.code, r.message)
      res.json({ ok: true, pending: r.pending })
      return
    }
    const r = await pushTestNow()
    if (!r.ok) {
      res.setHeader('Retry-After', String(Math.ceil(r.retryAfterMs / 1000)))
      return refuse(res, 429, 'rate_limited', 'One test push every 30 seconds; try again shortly.', { retryAfterMs: r.retryAfterMs })
    }
    res.json({ ok: r.result.sent > 0, result: r.result })
  } catch (err) {
    next(err)
  }
}

/** GET /api/push/test: whether this box (or its companion) can send, and the last test push. */
async function getPushTest(req: Request, res: Response, next: NextFunction) {
  try {
    const box = req.query.box ?? 'here'
    if (box !== 'here' && box !== 'companion') return refuse(res, 400, 'bad_box', BAD_BOX_WORDS)
    if (box === 'companion') {
      if (isFollower()) return refuse(res, 400, 'not_the_mac', 'Only the Mac reads its cloud companion\'s test push. Call it without box.')
      return answer(res, await onCompanion('GET'))
    }
    res.json(await pushTestReport())
  } catch (err) {
    next(err)
  }
}

/**
 * The two routes, as routes of `router` itself (mounted at /api/push) with their whole path, never
 * a sub-router under `use('/test')`: a route keeps its path where a walk of the app reads it, so
 * every /api route stays a usage watch target (tests/e2e/usage-watch-route-targets.test.ts).
 * Registered before the push router's other routes, so nothing there can take /test first.
 */
export function mountPushTestRoutes(router: Router): void {
  router.post('/test', postPushTest)
  router.get('/test', getPushTest)
}
