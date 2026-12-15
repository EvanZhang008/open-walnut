/**
 * The test push (core/push/push-test.ts), mounted at /api/push/test by routes/push.ts.
 *
 * POST /api/push/test  `{ box?: 'here' | 'companion', whenMacAway?: boolean }`
 *   - `here` (default): one notification from THIS box, never relayed (on the companion too,
 *     unlike every other /api/push route). `whenMacAway`: kept on a box with a backup leader and
 *     sent once the Mac is away (409 `no_backup_leader` elsewhere).
 *   - `companion`, on the Mac: the same call made on the cloud companion over the Mac's pairing
 *     with it (core/net/companion-request.ts), and its answer. A follower refuses it (400).
 *   - 409 `test_run` for a test-run caller (`x-walnut-test-run`): nothing is sent to a real phone.
 *   - 429 `rate_limited` within 30 s of this box's last test sent now.
 * GET /api/push/test   this box's report: can it send now (APNs key, rows), its last result, its
 *                      pending request. `?box=companion` on the Mac reads the companion's.
 *
 * Any caller may call it, an agent too (tests/core/agent-parity-ratchet.test.ts). No answer
 * carries a token: rows are counted, never listed.
 */
import { Router, type Request, type Response } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { TEST_RUN_HEADER, parseTestRunLabel } from '../../core/test-run.js'
import { pushTestNow, pushTestReport, requestPushTestWhenMacAway } from '../../core/push/push-test.js'

export const pushTestRouter = Router()

function refuse(res: Response, status: number, code: string, message: string, extra: Record<string, unknown> = {}): void {
  res.status(status).json({ error: { code, message }, ...extra })
}

/** The same call on the cloud companion, from the Mac. Its answer as it is, or the reason it could not be asked. */
async function onCompanion(method: 'GET' | 'POST', body?: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const [{ companionRequest }, { NetError }] = await Promise.all([import('../../core/net/companion-request.js'), import('../../core/net/net-error.js')])
  try {
    const r = await companionRequest('/api/push/test', { method, ...(body ? { body } : {}) })
    if (r.status === 404) return { status: 409, body: { error: { code: 'companion_too_old', message: 'Your cloud companion predates the test push; it has it after its next update.' } } }
    return r
  } catch (err) {
    if (err instanceof NetError) return { status: err.status, body: { error: { code: err.code, message: err.message } } }
    log.notif.warn('push test: the cloud companion could not be asked', { error: err instanceof Error ? err.message : String(err) })
    return { status: 502, body: { error: { code: 'companion_unreachable', message: 'Your cloud companion did not answer, so it was not asked to send a test push.' } } }
  }
}

pushTestRouter.post('/', async (req: Request, res: Response, next) => {
  try {
    const body = (req.body ?? {}) as { box?: unknown; whenMacAway?: unknown }
    const box = body.box ?? 'here'
    if (box !== 'here' && box !== 'companion') return refuse(res, 400, 'bad_box', 'box is "here" (this server) or "companion" (asked of the cloud companion, from the Mac).')
    if (body.whenMacAway !== undefined && typeof body.whenMacAway !== 'boolean') return refuse(res, 400, 'bad_when_mac_away', 'whenMacAway is true or false.')
    // A test run never rings a real phone, on this box or on the companion.
    if (parseTestRunLabel(req.headers[TEST_RUN_HEADER])) return refuse(res, 409, 'test_run', 'A test run sends no push to a real phone; nothing was sent.')
    const whenMacAway = body.whenMacAway === true
    if (box === 'companion') {
      if (isFollower()) return refuse(res, 400, 'not_the_mac', 'Only the Mac asks its cloud companion for a test push. This server sends from itself: call it without box.')
      const r = await onCompanion('POST', whenMacAway ? { whenMacAway: true } : {})
      res.status(r.status).json({ ...r.body, via: 'companion' })
      return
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
})

pushTestRouter.get('/', async (req: Request, res: Response, next) => {
  try {
    if (req.query.box === 'companion') {
      if (isFollower()) return refuse(res, 400, 'not_the_mac', 'Only the Mac reads its cloud companion\'s test push. Call it without box.')
      const r = await onCompanion('GET')
      res.status(r.status).json({ ...r.body, via: 'companion' })
      return
    }
    res.json(await pushTestReport())
  } catch (err) {
    next(err)
  }
})
