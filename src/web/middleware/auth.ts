/**
 * API authentication middleware.
 *
 * Primary mode (default, the user's Mac):
 * - Requests from THIS machine skip auth: a direct loopback socket with a
 *   loopback Host and Origin (see local-trust.ts for why all three matter).
 * - Every other caller, private networks included, sends
 *   `Authorization: Bearer <credential>`: a device token (the pairing QR
 *   carries one) or a config.yaml `api_keys[]` key. Daemon machine tokens
 *   are refused here, as everywhere outside /bridge.
 *
 * Cloud mode (WALNUT_CLOUD_MODE=1, public EC2 box):
 * - The private-network bypass is DISABLED — every request must present a
 *   Bearer credential: a device token (auth.json, see src/core/device-auth.ts)
 *   or a legacy config.yaml API key.
 * - Exempt paths: the first-boot claim endpoints (/api/v1/setup/*) and the
 *   monitoring health check (/api/system/health). Static SPA assets are served
 *   outside the /api mount, so they are inherently exempt.
 * - Auth failures are rate-limited in-app (10/min per IP → 429).
 *
 * Host replica (`walnut web --replica`, placement host): replica/auth.ts. A
 * token counts only when it hashes to a row of the Mac's device copy.
 *
 * Both modes: `GET /api/v1/instance` is public (PUBLIC_GET_PATHS below). Primary
 * mode: `POST /api/v1/browser-pair` too (PUBLIC_POST_PATHS).
 */

import type { Request, Response, NextFunction } from 'express'
import { getConfig } from '../../core/config-manager.js'
import { CLOUD_MODE } from '../../constants.js'
import { isExpiredAccessToken, isPairedDeviceId, verifyDeviceToken } from '../../core/device-auth.js'
import { recordAuthFailure, isAuthRateLimited, RATE_LIMITED_BODY, RATE_LIMIT_RETRY_AFTER_S } from './auth-rate-limit.js'
import { classifyLocalRequest, isCrossSiteRefusal } from './local-trust.js'
import { HELPER_SCOPE_REFUSAL, helperCallAllowed, isHelperCallToken, isSelfCallToken } from '../../lib/self-api-root.js'
import { log } from '../../logging/index.js'
import { isHostReplica } from '../../core/server-role.js'
import { cookieCredential } from './device-cookie.js'
import { stampCredential, type Credential } from './credential-class.js'

// Paths (relative to the /api mount) that stay public in cloud mode:
// - /v1/setup/*: first-boot claim flow — must work before any token exists.
// - /system/health: monitoring / load-balancer health checks.
// - /v1/net/join: a new machine trades its invite code for a place on the host
//   network (routes/net-v1.ts); the code is its credential, wrong ones rate limited.
// - /v1/net/relay-access: this box's own relay asks whether a key is a member; the
//   route takes only loopback with the relay's token file.
const CLOUD_EXEMPT_PREFIXES = ['/v1/setup/']
const CLOUD_EXEMPT_PATHS = new Set(['/system/health', '/v1/net/join', '/v1/net/relay-access'])

function isCloudExemptPath(mountRelativePath: string): boolean {
  if (CLOUD_EXEMPT_PATHS.has(mountRelativePath)) return true
  return CLOUD_EXEMPT_PREFIXES.some((p) => mountRelativePath.startsWith(p))
}

// GETs (relative to the /api mount) that are public in BOTH modes:
// - /v1/instance: which box this is ({ instance, mode }), so a client can check an
//   address before it sends its token there. It answers nothing else.
const PUBLIC_GET_PATHS = new Set(['/v1/instance'])
// POSTs public on a PRIMARY only:
// - /v1/browser-pair: a browser trades a one-time sign-in code for its device
//   token (routes/browser-pair.ts); it has nothing else to present yet. Wrong
//   codes are rate limited there, per caller address. Never on a replica: its
//   /api/v1 forward would hand the internet a way to try the primary's codes.
// - /auth/browser/refresh: a browser renews its sign-in with its refresh cookie
//   (routes/browser-sign-in.ts), which is how an expired access token is
//   replaced; the route checks what it was given, and wrong tokens count there.
const PUBLIC_POST_PATHS = new Set(['/v1/browser-pair', '/auth/browser/refresh'])

function isPublicGet(req: Request): boolean {
  return req.method === 'GET' && PUBLIC_GET_PATHS.has(req.path)
}

/** A call auth lets through without a credential (it answers it nothing else), by its method and its path under /api. */
export function isPublicCall(method: string | undefined, apiPath: string): boolean {
  // A request with no method (a test's or a proxy's bare object) is no public call, as req.method === 'GET' read it.
  const m = (method ?? '').toUpperCase()
  return (m === 'GET' && PUBLIC_GET_PATHS.has(apiPath)) || (m === 'POST' && PUBLIC_POST_PATHS.has(apiPath))
}

/** isPublicCall of a request under the /api mount. */
export function isPublicRequest(req: Request): boolean {
  return isPublicCall(req.method, req.path)
}

function requestIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown'
}

export { DEVICE_COOKIE, cookieCredential } from './device-cookie.js'

/**
 * Validate a Bearer credential string: device token first (cloud credential),
 * then legacy config.yaml API keys. Returns the credential's display name.
 * kind 'machine' = daemon bridge credential — valid ONLY for the /bridge WS
 * upgrade; every other consumer must reject it.
 */
export async function validateBearerCredential(token: string): Promise<Credential | null> {
  // A host replica checks the Mac's device copy only (replica/auth.ts): no API key, no machine token.
  if (isHostReplica()) return (await import('../../replica/auth.js')).verifyReplicaToken(token)
  const device = await verifyDeviceToken(token)
  if (device) return { name: device.name, kind: device.kind === 'machine' ? 'machine' : 'device', ...(device.bridgeScope ? { bridgeScope: device.bridgeScope } : {}), ...(device.console ? { console: device.console } : {}), ...(device.ownerServer ? { ownerServer: true } : {}) }
  const keyName = await validateApiKey(token)
  if (keyName) return { name: keyName, kind: 'api_key' }
  return null
}

/**
 * Express middleware: authenticate requests via Bearer token.
 */
export async function authMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  // This server's own op calls (src/lib/self-api-root.ts), in both modes: a
  // cloud-mode server has no loopback waiver to let them through.
  const selfHeader = req.headers.authorization
  if (selfHeader?.startsWith('Bearer ') && isSelfCallToken(selfHeader.slice(7))) {
    next()
    return
  }
  // A model helper this server spawned with a shell (the AI search child), in every role: it
  // reads the helper paths and nothing else, and a refusal is no wrong device token (not counted).
  if (selfHeader?.startsWith('Bearer ') && isHelperCallToken(selfHeader.slice(7))) {
    if (helperCallAllowed(req.method, `${req.baseUrl}${req.path}`)) { next(); return }
    res.status(403).json(HELPER_SCOPE_REFUSAL)
    return
  }
  if (CLOUD_MODE) {
    await cloudAuthMiddleware(req, res, next)
    return
  }
  if (isHostReplica()) {
    await (await import('../../replica/auth.js')).replicaAuthMiddleware(req, res, next)
    return
  }

  const trust = classifyLocalRequest(req)
  const header = req.headers.authorization
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : cookieCredential(req)

  if (trust.trusted) {
    // Still IDENTIFY a device that bothered to present a token. The waiver only
    // drops the requirement to authenticate; it must not erase who the caller
    // is, or routes keyed on device identity (POST /api/v1/devices/self) break.
    if (bearer) {
      try {
        const cred = await validateBearerCredential(bearer)
        if (cred) {
          stampCredential(req, cred)
          ;(req as Request & { apiKeyName?: string }).apiKeyName = cred.name
          ;(req as Request & { deviceName?: string }).deviceName = cred.kind === 'device' ? cred.name : undefined
    ;(req as Request & { deviceConsole?: string }).deviceConsole = cred.kind === 'device' ? cred.console : undefined
        }
      } catch { /* identification is best-effort here; the waiver still applies */ }
    }
    next()
    return
  }

  if (isPublicRequest(req)) {
    next()
    return
  }

  const ip = requestIp(req)
  if (!bearer) {
    if (isCrossSiteRefusal(trust)) {
      // A page on another site (or a DNS-rebound name) driving this machine's
      // browser. Say so: "authentication required" would send a developer
      // hunting for a token they do not need from their own origin.
      log.web.warn('auth: cross-site request refused', { reason: trust.reason, origin: req.headers.origin, host: req.headers.host, path: req.path })
      res.status(403).json({ error: 'Refused: this request came from another site. Open Walnut at http://localhost instead.' })
      return
    }
    // `code` lets the web console tell "this browser is not paired" apart from
    // any other 401 (web/src/api/unpaired.ts).
    res.status(401).json({ error: 'Authentication required. Pair this device in the Walnut console (Settings > Phones & Cloud) or with `walnut device add <name>`, and send Authorization: Bearer <token>', code: 'not_paired' })
    return
  }

  if (isAuthRateLimited(ip)) {
    log.web.warn('auth: rate limited', { ip })
    res.status(429).set('Retry-After', RATE_LIMIT_RETRY_AFTER_S).json(RATE_LIMITED_BODY)
    return
  }

  try {
    const cred = await validateBearerCredential(bearer)
    if (!cred || cred.kind === 'machine') {
      // A browser's access token that ran out: its page renews it (routes/browser-sign-in.ts)
      // instead of saying it was signed out. A real token, so no failure is counted.
      if (!cred && await isExpiredAccessToken(bearer)) {
        res.status(401).json({ error: 'This sign-in needs renewing.', code: 'token_expired' })
        return
      }
      recordAuthFailure(ip, bearer)
      log.web.warn('auth: invalid credential', { ip, machine: cred?.kind === 'machine' })
      res.status(401).json({ error: 'Invalid or revoked token', code: 'token_refused' })
      return
    }
    stampCredential(req, cred)
    ;(req as Request & { apiKeyName?: string }).apiKeyName = cred.name
    ;(req as Request & { deviceName?: string }).deviceName = cred.kind === 'device' ? cred.name : undefined
    ;(req as Request & { deviceConsole?: string }).deviceConsole = cred.kind === 'device' ? cred.console : undefined
    next()
  } catch (err) {
    log.web.error('auth middleware error', { error: err instanceof Error ? err.message : String(err) })
    res.status(500).json({ error: 'Internal auth error' })
  }
}

/**
 * Cloud-mode auth: no LAN bypass, device tokens (or legacy API keys) required
 * on every /api request except the claim flow and the health check.
 */
async function cloudAuthMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  // req.path here is relative to the /api mount point (e.g. '/tasks').
  if (isCloudExemptPath(req.path) || isPublicGet(req)) {
    next()
    return
  }

  const ip = requestIp(req)
  if (isAuthRateLimited(ip)) {
    log.web.warn('auth: rate limited', { ip })
    res.status(429).set('Retry-After', RATE_LIMIT_RETRY_AFTER_S).json(RATE_LIMITED_BODY)
    return
  }

  const header = req.headers.authorization
  const cookie = header?.startsWith('Bearer ') ? '' : cookieCredential(req)
  const authHeader = cookie ? `Bearer ${cookie}` : header
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    // A token-ABSENT request is the normal first contact (an unpaired browser
    // loading the SPA fires a dozen of these on boot), not a guessing attempt —
    // it cannot brute-force anything. Counting it burned the whole 10/min budget
    // on one page load and 429-locked the very device trying to pair. Only
    // invalid-token attempts (below) feed the limiter. Same rule as git-http.
    res.status(401).json({ error: 'Authentication required. Use Authorization: Bearer <device_token>' })
    return
  }

  try {
    const cred = await validateBearerCredential(authHeader.slice(7))
    if (!cred || cred.kind === 'machine') {
      // Machine tokens are bridge-upgrade-only: a leaked daemon credential
      // must not open the whole REST surface.
      recordAuthFailure(ip, authHeader.slice(7))
      log.web.warn('auth: invalid device token', { ip, machine: cred?.kind === 'machine' })
      res.status(401).json({ error: 'Invalid or revoked token' })
      return
    }
    stampCredential(req, cred)
    ;(req as Request & { apiKeyName?: string; deviceName?: string }).apiKeyName = cred.name
    ;(req as Request & { deviceName?: string }).deviceName = cred.kind === 'device' ? cred.name : undefined
    ;(req as Request & { deviceConsole?: string }).deviceConsole = cred.kind === 'device' ? cred.console : undefined
    next()
  } catch (err) {
    log.web.error('cloud auth middleware error', { error: err instanceof Error ? err.message : String(err) })
    res.status(500).json({ error: 'Internal auth error' })
  }
}

/**
 * Validate an API key string against config. Returns the key name or null. A
 * key a paired device made works only while that device stays paired, so
 * removing a device (by the console, the CLI, or a re-pair of its name) ends
 * its keys too.
 */
export async function validateApiKey(key: string): Promise<string | null> {
  try {
    const config = await getConfig()
    const keys = config.api_keys ?? []
    const match = keys.find((k) => k.key === key)
    if (!match) return null
    if (match.device_id && !(await isPairedDeviceId(match.device_id))) return null
    return match.name
  } catch {
    return null
  }
}
