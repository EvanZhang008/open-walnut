/**
 * Where this Mac reaches its cloud companion and as whom: exactly what the local
 * daemon's bridge is configured with (getBridgeConfigForHost('__local__'): the
 * companion's /bridge URL, honouring `cloud_bridge.enabled` / `cloud_bridge.url`,
 * and the `bridge-local` machine token), as the ingest URL every lane derives from
 * (cloud-ingest.ts).
 *
 * Two answers that must never be confused (2026-11-28: a pairing read that timed
 * out on a loaded Mac was cached as "no cloud companion is set up", and the
 * companion's journal waited a median 44 minutes, at most 177, for the Mac that had
 * just come back):
 *   - null: the read worked and there is no companion (none paired, the bridge
 *     turned off). Kept 1 minute.
 *   - CompanionPairingUnreadable: the read failed. A companion may well be set up,
 *     so it is never kept as "none". Reads rest a while (a loaded machine is not
 *     handed a git spawn per caller), then the next caller reads again:
 *       - the pairing's git read failed: 10 seconds, and an address found before
 *         stands in meanwhile (a slow read changes nothing about where the companion is);
 *       - this Mac has no machine token (a refused one was dropped, a mint was
 *         refused): a minute, as before, and nothing stands in, since the token
 *         found before is the one that was dropped.
 * A found address is kept 10 minutes. A refused token (seen here or anywhere a
 * machine token is dropped, cloud-bridge-config.ts) and a re-pair (git-sync.ts
 * setRemote) forget everything (forgetCompanionEndpoint), so it is never handed out again.
 *
 * One lookup at a time: concurrent cold callers share it. With an empty token
 * cache the lookup MINTS the machine token, and parallel mints of one name
 * revoke each other on the companion's "already exists" path.
 */

import { thisMachine } from './own-machine.js'

export interface CompanionEndpoint { url: string; token: string }

/** getBridgeConfigForHost's "no machine token for this Mac now" (cloud-bridge-config.ts). */
export class BridgeCredentialUnavailable extends Error {
  constructor() {
    super('Bridge credential unavailable; the host\'s existing bridge settings were not changed')
    this.name = 'BridgeCredentialUnavailable'
  }
}

/** The pairing could not be read: a companion may be set up, the caller tries again later. */
export class CompanionPairingUnreadable extends Error {
  constructor(cause: unknown) {
    super(cause instanceof BridgeCredentialUnavailable
      ? `${thisMachine()} has no companion machine token right now (a refused one was dropped, or a new one could not be minted)`
      : `could not read ${thisMachine()}'s companion pairing: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'CompanionPairingUnreadable'
  }
}

const FOUND_TTL_MS = 10 * 60_000
const NONE_TTL_MS = 60_000
const READ_FAILED_REST_MS = 10_000
const NO_TOKEN_REST_MS = 60_000

let kept: { at: number; value: CompanionEndpoint | null } | null = null
/** The last address a read found; it answers a pairing read that fails until it is forgotten. */
let lastFound: CompanionEndpoint | null = null
let lookup: Promise<CompanionEndpoint | null> | null = null
/** A test reset: a lookup out before it keeps nothing and is not joined. */
let gen = 0
/** A forget: a lookup out before it keeps nothing (it may hold the token just dropped), still joined. */
let epoch = 0
/** The last read that failed, while reads rest. */
let failed: { at: number; err: unknown } | null = null

/**
 * The ingest URL for a bridge URL: ws→http, wss→https, the `/bridge` path gains
 * `/ingest`. A bridge URL on another path means a proxy layout this side cannot
 * guess, so it answers the origin's /bridge/ingest. Null for anything unparseable.
 */
export function ingestUrlFromBridgeUrl(bridgeUrl: string): string | null {
  let u: URL
  try { u = new URL(bridgeUrl) } catch { return null }
  const proto = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:'
    : u.protocol === 'ws:' || u.protocol === 'http:' ? 'http:' : null
  if (!proto) return null
  const trimmed = u.pathname.replace(/\/+$/, '')
  const path = trimmed.endsWith('/bridge') ? `${trimmed}/ingest` : '/bridge/ingest'
  return `${proto}//${u.host}${path}`
}

const noToken = (err: unknown): boolean => err instanceof BridgeCredentialUnavailable

/** The companion's ingest endpoint; null when none is set up. Rejects with CompanionPairingUnreadable. */
export function resolveCompanionEndpoint(): Promise<CompanionEndpoint | null> {
  if (kept && Date.now() - kept.at < (kept.value ? FOUND_TTL_MS : NONE_TTL_MS)) return Promise.resolve(kept.value)
  if (lookup) return lookup
  if (failed && Date.now() - failed.at < (noToken(failed.err) ? NO_TOKEN_REST_MS : READ_FAILED_REST_MS)) {
    const standIn = noToken(failed.err) ? null : lastFound
    return standIn ? Promise.resolve(standIn) : Promise.reject(new CompanionPairingUnreadable(failed.err))
  }
  const mine = ++gen
  lookup = read(mine, epoch).finally(() => { if (mine === gen) lookup = null })
  return lookup
}

async function read(mine: number, since: number): Promise<CompanionEndpoint | null> {
  let value: CompanionEndpoint | null = null
  try {
    const { getBridgeConfigForHost } = await import('../integrations/cloud-bridge-config.js')
    const cfg = await getBridgeConfigForHost('__local__')
    const url = cfg.enabled && cfg.url ? ingestUrlFromBridgeUrl(cfg.url) : null
    if (url && cfg.token) value = { url, token: cfg.token }
  } catch (err) {
    if (mine !== gen || since !== epoch) throw new CompanionPairingUnreadable(err)
    failed = { at: Date.now(), err }
    if (lastFound && !noToken(err)) return lastFound
    throw new CompanionPairingUnreadable(err)
  }
  if (mine === gen && since === epoch) { // a reset or a forget in between wins
    kept = { at: Date.now(), value }
    lastFound = value
    failed = null
  }
  return value
}

/**
 * A refused credential, a dropped token or a re-pair: the next caller reads the pairing
 * again, with no stand-in. A read already out is still joined (two reads at once could
 * mint twice), but what it finds is not kept.
 */
export function forgetCompanionEndpoint(): void {
  kept = null
  lastFound = null
  failed = null
  epoch++
}

/** Tests only. */
export function _resetCompanionEndpointForTesting(): void {
  forgetCompanionEndpoint()
  lookup = null
  gen++
}
