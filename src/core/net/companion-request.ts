/**
 * One call from the Mac to its cloud companion's own HTTP API, over the Mac's pairing with it
 * (its device token on the companion and its machine proof headers). The host network's calls
 * (net-mac.ts companionCall, under /api/v1/net) and the test push the Mac asks of the companion
 * (core/push/push-test.ts, /api/push/test) both go through here.
 *
 * Only the user's real Walnut calls: a test or throwaway server (the test runner, an ephemeral
 * child, a data home in a temp or task dir, a fake HOME) holds a copy of the real pairing, and one
 * call from it would act on the user's companion in the Mac's place (netActive).
 */
import { NetError } from './net-error.js'
import { awakeTimeoutSignal } from '../../lib/awake-deadline.js'
import { callerHeaders } from '../../lib/caller-name.js'

const CALL_TIMEOUT_MS = 15_000

/** Why a throwaway server (a developer's test server, or the Demo) takes no part in the host network. */
export async function notOnThisServer(): Promise<string> {
  const { IS_DEMO } = await import('../../constants.js')
  return `The host network runs only on your own Walnut, not ${IS_DEMO ? 'in the Demo' : 'on a test server'}.`
}

/**
 * Only the user's real Walnut runs the network: a test or throwaway server (the test
 * runner, an ephemeral child, a data home in a temp or task dir, a fake HOME) has a copied
 * config, and would put its own key in the Mac's place on the companion.
 * WALNUT_NET_ACTIVE=1 / 0 decides instead.
 */
export async function netActive(): Promise<boolean> {
  const flag = process.env.WALNUT_NET_ACTIVE
  if (flag === '1') return true
  if (flag === '0') return false
  return (await import('../search/semantic-default.js')).isRealInstall()
}

/** This machine could not read its own pairing (its data repo's git timed out): `outcome` says what did not happen. */
export function pairingUnreadable(err: unknown, outcome: string): NetError {
  return new NetError(503, 'pairing_unreadable', `This machine could not read its cloud companion pairing just now (${err instanceof Error ? err.message : String(err)}); ${outcome}. Try again in a minute.`)
}

/**
 * `fullPath` is the companion's own path (`/api/v1/net/...`, `/api/push/test`). Throws NetError:
 * 409 `test_server` on a throwaway server, 503 `pairing_unreadable` when this Mac could not read
 * its own pairing (nothing was sent), 400 `no_companion` when none is paired; a network failure or
 * the deadline throws as fetch does (a `TimeoutError` may come after the request reached the
 * companion). Any HTTP answer comes back as it is, for the caller to read, with its Retry-After.
 */
export async function companionRequest(
  fullPath: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; timeoutMs?: number; noCompanionWords?: string },
): Promise<{ status: number; body: Record<string, unknown>; retryAfter?: string }> {
  if (!await netActive()) throw new NetError(409, 'test_server', await notOnThisServer())
  const [{ getCloudPairingEndpointAsync }, { machineProofHeaders }] = await Promise.all([
    import('../pairing-targets.js'), import('../../integrations/cloud-bridge-config.js'),
  ])
  const cloud = await getCloudPairingEndpointAsync({ strict: true }).catch((err: unknown) => { throw pairingUnreadable(err, 'nothing was asked of the companion') })
  if (!cloud) throw new NetError(400, 'no_companion', init.noCompanionWords ?? 'This goes through your cloud companion; pair one first (Settings > Phones & Cloud).')
  const res = await fetch(`${cloud.origin}${fullPath}`, {
    method: init.method,
    headers: { Authorization: `Bearer ${cloud.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...await machineProofHeaders(), ...callerHeaders({ kind: 'server', detail: 'companion-request' }) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    // Awake time: a Mac that slept through the call does not fail it the moment it wakes.
    signal: awakeTimeoutSignal(init.timeoutMs ?? CALL_TIMEOUT_MS),
  })
  // `null` is JSON too: a companion that is restarting answers it, and every caller reads `body.error`.
  const said = await res.json().catch(() => null) as unknown
  const body = (said && typeof said === 'object' ? said : {}) as Record<string, unknown>
  const retryAfter = res.headers.get('retry-after')
  return { status: res.status, body, ...(retryAfter ? { retryAfter } : {}) }
}
