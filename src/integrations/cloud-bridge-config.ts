/**
 * Mac-side bridge provisioning: derive where daemons should dial (from the
 * data repo's `cloud` git remote) and mint per-host machine tokens on the
 * cloud box. DaemonConnection pushes the result to each daemon via the
 * `bridge.configure` RPC after its capability handshake.
 *
 * Token distribution: auth.json NEVER git-syncs (CRITICAL_IGNORES), so a
 * token minted locally would be unknown to the cloud box. Instead the Mac
 * uses its existing cloud credential (the device token embedded in the
 * `cloud` remote URL) to call the cloud's POST /api/devices with
 * kind:'machine' — the hash lands directly in the CLOUD box's auth.json.
 * The plaintext comes back once and is cached under sync/ (gitignored by
 * the `sync/*.json` rule) so reconnects don't re-mint.
 *
 * Only the companion's owner may mint (core/machine-credentials.ts): the Mac
 * that claimed it. A companion from before owners were recorded learns that
 * this Mac is it from the first `bridge-local` token, which only this Mac's
 * own daemon ever held: every request that needs ownership carries it
 * (machineProofHeaders), and once per start it is offered on its own
 * (adoptOnce), so the console's cloud relay and a lost token cache keep
 * working after the companion upgrades.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { getCloudRemoteCredentialsAsync } from './git-sync.js'
import { getConfig } from '../core/config-manager.js'
import { MACHINE_PROOF_HEADER } from '../core/device-actor.js'
import { log } from '../logging/index.js'
import { isFollower } from '../core/server-role.js'
import { accountDoorsGuarded, assertLinkCutDoor, isPermitRefusal, isSwitchCommitHeld, linkCutDoorHeld, linkCutDoorRefusal, onceSwitchCommitConfirmed, outwardDoorRefusal } from '../core/leader/switch/doors.js'
import { writeJsonFile } from '../utils/fs.js'
import { withFileLock } from '../utils/file-lock.js'
import { homeWritesStopped } from '../lib/leader-clocks.js'
import { BridgeCredentialUnavailable, forgetCompanionEndpoint } from '../core/companion-endpoint.js'
import { trialDialRefusal } from '../providers/daemon-dial-gate.js'
import { thisMachineLabel } from '../core/own-machine.js'
import { inFlightSettled, trackInFlight } from '../utils/in-flight.js'
import { callerHeaders } from '../lib/caller-name.js'

export interface BridgeConfigPayload {
  enabled: boolean
  url?: string
  token?: string
  hostAlias?: string
}

const TOKEN_CACHE_FILE = () => path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json')

/** hostKey '__local__' fails device-name validation — use a clean alias. */
function bridgeDeviceName(hostAlias: string): string {
  return `bridge-${hostAlias === '__local__' ? 'local' : hostAlias}`
}

/** A cache file that is there but is no token list (an older Walnut's write cut short): never a passing I/O error. */
class TokenCacheDamaged extends Error {}

/**
 * The token cache: empty with no file yet, or an empty one. A file that is no token list throws TokenCacheDamaged;
 * any other failure to read it (EMFILE, EIO, a permission) throws as it came, and is never taken for an empty cache:
 * read as empty, it would send its hosts to a mint whose "already exists" path revokes the credential each still dials
 * with. Read directly (no git-history self-heal: sync/*.json is never tracked, and a restored file would hold old
 * tokens at another mode).
 */
async function readTokenCache(): Promise<Record<string, string>> {
  let raw: string
  try {
    raw = await fs.readFile(TOKEN_CACHE_FILE(), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
  if (!raw.trim()) return {}
  let c: unknown
  try { c = JSON.parse(raw) } catch { c = undefined }
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new TokenCacheDamaged(`the bridge token cache ${TOKEN_CACHE_FILE()} is not a token list`)
  return c as Record<string, string>
}

/** The cache as a reader takes it: a damaged one holds no token (its hosts are minted again, which heals it); an I/O failure throws. */
const tokensNow = (): Promise<Record<string, string>> => readTokenCache().then((c) => { cacheFault('read', null); return c }, (err: unknown) => {
  if (err instanceof TokenCacheDamaged) { cacheFault('read', null); return {} }
  cacheFault('read', err)
  throw err
})

/** Failures a retry does not end (the file's mode, a folder in its place): the person must see them. */
const LASTING_FAULTS = new Set(['EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EROFS'])
export const TOKEN_CACHE_HEALTH_KEY = 'bridge-token-cache'
/** The sides (read, write) whose lasting failure stands in Walnut Health now, as this process raised it. */
const faultsRaised = new Set<'read' | 'write'>()

/**
 * A token cache that cannot be read or written for a lasting cause leaves every host without its bridge (no mint while
 * it does not read) or minting again at each push (a write that never lands): a Walnut Health condition says so, and
 * the next read or write that works (the side that failed) recovers it. A passing failure (EMFILE, EIO) is only the
 * log line: the next push tries again.
 */
function cacheFault(side: 'read' | 'write', err: unknown): void {
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (!err) {
    if (!faultsRaised.delete(side) || faultsRaised.size) return
    void import('../core/notifications/health-items.js').then((h) => h.recoverHealthItems([TOKEN_CACHE_HEALTH_KEY], 'bridge')).catch(() => {})
    return
  }
  if (!code || !LASTING_FAULTS.has(code)) return
  faultsRaised.add(side)
  const file = TOKEN_CACHE_FILE()
  const body = `Walnut cannot ${side} its file of host bridge tokens (${file}: ${code}). A host with no token kept there `
    + 'gets no bridge to the cloud companion, or a new token at each connect. Give the file back to the account Walnut runs as, '
    + 'or remove it: each host then gets a new token at its next connect.'
  void import('../core/notifications/health-items.js').then((h) => h.raiseHealthItem({
    kind: 'operation-error', severity: 'warning', category: 'Sessions',
    title: 'Hosts cannot get their bridge tokens', body, detail: (err as Error).message,
    dedupKey: TOKEN_CACHE_HEALTH_KEY, recoveryKey: TOKEN_CACHE_HEALTH_KEY,
  }, 'bridge')).catch(() => {})
}

/**
 * The one way the token cache is written: `change` runs on the file as it is NOW, under its lock, and the result
 * replaces it whole (writeJsonFile: a `.open-walnut-<hex>.tmp` renamed over it, which git sync ignores and the tmp
 * sweep removes when a crash leaves it). The mints of several hosts run at once (a server that just got the write
 * permission pushes every host's bridge): each read the cache before its own call to the companion, so a write of
 * what it read then dropped the token another one had written meanwhile; the next leader, with no token for that
 * host, revoked the host's live one to mint again (2026-11-29, the leader switch's Mac-shaped rehearsal: H's bridge,
 * and the witness relay on it, gone mid-commit).
 * A damaged file (an older Walnut's write cut short) is removed and the cache starts again: its hosts get new tokens,
 * as a lost cache always did, with no hand needed (its tokens are revoked as each is minted again, so none is kept
 * where the credential rules do not look). A read that fails otherwise writes nothing and throws.
 */
function updateTokenCache(change: (cache: Record<string, string>) => void): Promise<void> {
  const file = TOKEN_CACHE_FILE()
  return fs.mkdir(path.dirname(file), { recursive: true }).then(() => withFileLock(file, async () => {
    let cache: Record<string, string>
    try {
      cache = await readTokenCache()
    } catch (err) {
      if (!(err instanceof TokenCacheDamaged)) { cacheFault('read', err); throw err }
      await fs.rm(file, { force: true })
      log.session.warn('bridge: the token cache was no token list: removed, its hosts get new tokens', { file, error: err.message })
      cache = {}
    }
    change(cache)
    await writeJsonFile(file, cache, { mode: 0o600 }).then(() => cacheFault('write', null), (err: unknown) => { cacheFault('write', err); throw err })
  }))
}

const PRIMARY_DEVICE_NAME = bridgeDeviceName('__local__')

/**
 * The header proving this Mac holds its first `bridge-local` token, for a
 * request to the companion that needs its owner (a mint, a re-pair, a
 * removal). Empty when this Mac has none cached.
 */
export async function machineProofHeaders(): Promise<Record<string, string>> {
  const local = (await tokensNow().catch(() => ({} as Record<string, string>)))[PRIMARY_DEVICE_NAME]
  return local ? { [MACHINE_PROOF_HEADER]: local } : {}
}

const mintsInFlight = new Map<string, Promise<string | null>>()

/**
 * Mint (or reuse) a machine token for one host on the cloud box. Returns null
 * on any failure — bridge provisioning is best-effort and must never break a
 * daemon connect.
 */
async function ensureMachineToken(
  hostAlias: string,
  cloud: { domain: string; token: string; secure: boolean },
  opts: { remint?: boolean } = {},
): Promise<string | null> {
  // One mint per name at a time: `bridge-local` has two users now (the local
  // daemon's bridge push and the cloud box tunnel), and two concurrent mints
  // would revoke each other's token on the "already exists" path below.
  const deviceName = bridgeDeviceName(hostAlias)
  const pending = mintsInFlight.get(deviceName)
  if (pending) return pending
  const mint = mintMachineToken(deviceName, hostAlias, cloud, opts).finally(() => mintsInFlight.delete(deviceName))
  mintsInFlight.set(deviceName, mint)
  return mint
}

type MintRefusal = { status: number; code?: string; error?: string }

/**
 * Names whose last mint the companion refused by its ownership rules (403 or
 * 409, core/machine-credentials.ts), with its code and sentence. Cleared by the
 * next successful mint.
 */
const mintRefusals = new Map<string, MintRefusal>()

/** Why the companion last refused this host's machine token (its code and its sentence), if it did. */
export function machineTokenRefusal(hostAlias: string): MintRefusal | undefined {
  return mintRefusals.get(bridgeDeviceName(hostAlias))
}

/** Did the companion refuse this host's machine token because it belongs to another Mac? */
export function machineTokenConflict(hostAlias: string): boolean {
  const code = machineTokenRefusal(hostAlias)?.code
  return code === 'other_mac_connected' || code === 'not_companion_owner'
}

/** Names already offered for adoption by this process (once per start is enough). */
const adoptionsSent = new Set<string>()
/** Offers still in flight (fire-and-forget); a test waits on them through adoptionsSettledForTesting. */
const adoptionsInFlight = new Set<Promise<void>>()

/** Test seam: resolves once every adoption offer started so far has been answered or has failed. */
export async function adoptionsSettledForTesting(): Promise<void> {
  await inFlightSettled(adoptionsInFlight)
}

/**
 * Offer the first bridge-local token as proof that this Mac is the companion's
 * owner, once per start. Best-effort: a companion without the route answers
 * 404, a companion that already knows answers 'owned', and either changes
 * nothing.
 */
function adoptOnce(localToken: string | undefined, cloud: { domain: string; token: string; secure: boolean }): void {
  if (!localToken || adoptionsSent.has(PRIMARY_DEVICE_NAME)) return
  // The outward door (leader switch: a no-op with the experiment off): a machine without the
  // write permission offers nothing, and the offer stays for its next mint or start.
  if (accountDoorsGuarded() && outwardDoorRefusal('companion-upload', `bridge-adopt:${PRIMARY_DEVICE_NAME}`)) return
  adoptionsSent.add(PRIMARY_DEVICE_NAME)
  const base = `${cloud.secure ? 'https' : 'http'}://${cloud.domain}`
  const offer = fetch(`${base}/api/devices/${encodeURIComponent(PRIMARY_DEVICE_NAME)}/adopt`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cloud.token}`, [MACHINE_PROOF_HEADER]: localToken, ...callerHeaders({ kind: 'server', detail: 'bridge-config' }) },
    signal: AbortSignal.timeout(10_000),
  }).then(async (res) => {
    const body = await res.json().catch(() => ({})) as { outcome?: string; error?: string }
    if (res.status === 200 && body.outcome === 'adopted') log.session.info('bridge: the companion recorded this Mac as its owner', { deviceName: PRIMARY_DEVICE_NAME })
    else if (res.status === 403 || res.status === 409) log.session.warn('bridge: the companion did not take this Mac as its owner', { status: res.status, error: body.error })
  }).catch(() => { /* offline or an older companion: try again next start */ })
  trackInFlight(adoptionsInFlight, offer)
}

/** A refusal by the companion's ownership rules (not a network or server failure), read from its answer. */
async function ownershipRefusal(res: Response): Promise<MintRefusal | null> {
  if (res.status !== 403 && res.status !== 409) return null
  const body = await res.clone().json().catch(() => ({})) as { code?: string; error?: string }
  return { status: res.status, code: body.code, error: body.error }
}

async function mintMachineToken(
  deviceName: string,
  hostAlias: string,
  cloud: { domain: string; token: string; secure: boolean },
  opts: { remint?: boolean } = {},
): Promise<string | null> {
  const cache = await tokensNow().catch((err: Error) => err)
  if (cache instanceof Error) {
    log.session.warn('bridge: no machine token now: the token cache did not read (tried again at the next push)', { hostAlias, deviceName, error: cache.message })
    return null
  }
  if (cache[deviceName]) {
    adoptOnce(cache[PRIMARY_DEVICE_NAME], cloud)
    return cache[deviceName]
  }
  // A token the companion refused was dropped moments ago and the one re-mint
  // this window allows is spent: wait out the window, or a Retry (allowNextRemint).
  if (!opts.remint && remintBlocked(deviceName)) {
    log.session.info('bridge: no machine token until the re-mint window passes or Retry', { hostAlias, deviceName })
    return null
  }
  // The outward door before the companion's devices are touched (a create, a revoke): a machine
  // without the write permission mints nothing and does not spend the re-mint window; the
  // periodic bridge push of the server holding the permission mints it. A new leader whose switch
  // has not committed yet mints nothing either: the name may exist at the companion, and its
  // "already exists" path below revokes the host's credential, which cuts the host's bridge and
  // the witness the commit may reach over it (the witness relay). Held: minted once it stands.
  if (accountDoorsGuarded()) {
    try {
      assertLinkCutDoor('companion-upload', `bridge-token:${deviceName}`)
    } catch (err) {
      if (!isPermitRefusal(err)) throw err
      if (isSwitchCommitHeld(err)) holdMintForCommit(hostAlias, deviceName)
      else log.session.info('bridge: no machine token minted: this server does not hold the write permission', { hostAlias, deviceName })
      return null
    }
  }
  if (opts.remint) lastRemintAt.set(deviceName, Date.now())

  const base = `${cloud.secure ? 'https' : 'http'}://${cloud.domain}`
  // Proof that this Mac is the companion's owner, for a companion from before
  // owners were recorded: its own first bridge-local token, the only one that counts.
  const proof = cache[PRIMARY_DEVICE_NAME]
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cloud.token}`,
    ...(proof ? { [MACHINE_PROOF_HEADER]: proof } : {}),
    ...callerHeaders({ kind: 'server', detail: 'bridge-config' }),
  }
  const create = () => fetch(`${base}/api/devices`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: deviceName, kind: 'machine' }),
    signal: AbortSignal.timeout(10_000),
  })
  const refusedMint = (refused: MintRefusal): null => {
    mintRefusals.set(deviceName, refused)
    log.session.warn('bridge: the companion refused a machine token for this Mac', { hostAlias, deviceName, status: refused.status, code: refused.code, error: refused.error })
    return null
  }
  try {
    let res = await create()
    if (res.status === 400) {
      const body = await res.json().catch(() => ({})) as { error?: string }
      if (typeof body.error === 'string' && body.error.includes('already exists')) {
        // Cloud has the device but we lost the plaintext (cache wiped / new
        // Mac). Tokens are unrecoverable by design, so revoke and re-mint. The
        // companion allows that only to its owner, so a refusal ends it here.
        const del = await deleteMachineTokens([hostAlias], cloud, deviceName, { ownProof: true })
        if (del.refused) return refusedMint(del.refused)
        res = await create()
      }
    }
    const refused = await ownershipRefusal(res)
    if (refused) return refusedMint(refused)
    if (res.status !== 201) {
      log.session.warn('bridge: machine token mint failed', { hostAlias, status: res.status })
      return null
    }
    const { token } = await res.json() as { token: string }
    // The host gets it now either way; one not kept is minted again at its next push.
    await updateTokenCache((now) => { now[deviceName] = token }).catch((err: unknown) => {
      log.session.warn('bridge: machine token minted but not kept: the token cache write failed', { hostAlias, deviceName, error: err instanceof Error ? err.message : String(err) })
    })
    mintRefusals.delete(deviceName)
    log.session.info('bridge: machine token minted', { hostAlias, deviceName })
    return token
  } catch (err) {
    log.session.warn('bridge: machine token mint errored', {
      hostAlias, error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/** Hosts whose machine token a leader switch's commit holds back (mintMachineToken), minted once it stands. */
const heldForCommit = new Set<string>()

/**
 * Record that `hostAlias` has no machine token yet because the switch's commit has not stood, and
 * mint it once it does (releaseHeldMint), then push its bridge.
 */
function holdMintForCommit(hostAlias: string, deviceName: string): void {
  if (!heldForCommit.has(hostAlias)) {
    log.session.info('bridge: no machine token minted until the leader switch\'s commit is confirmed (a mint may revoke the host\'s credential)', { hostAlias, deviceName })
  }
  heldForCommit.add(hostAlias)
  onceSwitchCommitConfirmed('bridge-mint', () => {
    const hosts = [...heldForCommit]
    heldForCommit.clear()
    log.session.info('bridge: the leader switch\'s commit is confirmed; minting the machine tokens it held back', { hosts })
    for (const h of hosts) void releaseHeldMint(h, 0)
  })
}

/**
 * How soon a held mint is tried again when it fails after the commit. Its re-mint may already
 * have deleted the host's credential at the companion ("already exists", then a create that
 * failed), so the host is cut until one lands: the bridge push's own backoff was spent by the
 * pushes held before the commit, and its next tick is up to 5 minutes away, past the permit's lease.
 */
export const HELD_MINT_RETRY_MS: readonly number[] = [2_000, 5_000, 10_000, 20_000]
let heldMintRetryMs: readonly number[] = HELD_MINT_RETRY_MS

/** Tests only: shorter delays (null: the real ones). */
export function _setHeldMintRetryForTesting(d: readonly number[] | null): void {
  heldMintRetryMs = d ?? HELD_MINT_RETRY_MS
}

/**
 * Mint a host's token the switch's commit held, then push its bridge (DaemonConnection's push,
 * which reads the token from the cache). A mint that fails is tried again after
 * HELD_MINT_RETRY_MS, never one the companion refused by its ownership rules (the host card says
 * that one); after the last, the periodic push carries it.
 */
async function releaseHeldMint(hostAlias: string, attempt: number): Promise<void> {
  // A leader switch's stop under way (this home is being handed over): no mint, no cache write; the next leader mints.
  if (homeWritesStopped()) return
  const cloud = await getCloudRemoteCredentialsAsync({ strict: true }).catch(() => null)
  const token = cloud ? await ensureMachineToken(hostAlias, cloud).catch(() => null) : null
  if (token) {
    void import('../providers/daemon-connection.js')
      .then((m) => m.pushBridgeConfigToHost(hostAlias))
      .catch(() => { /* the periodic re-push still carries it */ })
    return
  }
  if (!cloud || mintRefusals.has(bridgeDeviceName(hostAlias)) || attempt >= heldMintRetryMs.length) return
  const ms = heldMintRetryMs[attempt]!
  log.session.warn('bridge: a machine token held for the leader switch\'s commit did not mint; tried again soon', { hostAlias, attempt: attempt + 1, inMs: ms })
  setTimeout(() => { void releaseHeldMint(hostAlias, attempt + 1) }, ms).unref?.()
}

/** The hosts whose machine token waits for a leader switch's commit now. */
export function machineTokensHeldForCommit(): string[] {
  return [...heldForCommit]
}

/**
 * At most one AUTOMATIC re-mint per name per window: a companion that keeps
 * refusing fresh tokens is not hammered. A person's Retry lifts it
 * (allowNextRemint); a refused token is dropped either way, so no path ever
 * dials with it again.
 */
const REMINT_MIN_INTERVAL_MS = 10 * 60_000
const lastRemintAt = new Map<string, number>()

function remintBlocked(deviceName: string): boolean {
  const last = lastRemintAt.get(deviceName)
  return last !== undefined && Date.now() - last < REMINT_MIN_INTERVAL_MS
}

/** Is this host's machine token held back by the re-mint window (its dead token already dropped)? */
export function machineTokenAwaitsRetry(hostAlias: string): boolean {
  const deviceName = bridgeDeviceName(hostAlias)
  return remintBlocked(deviceName) && !mintRefusals.has(deviceName)
}

/** A person pressed Retry: the next mint for this host runs now, whatever the window says. */
export function allowNextRemint(hostAlias: string): void {
  lastRemintAt.delete(bridgeDeviceName(hostAlias))
}

/**
 * The companion refused `deadToken` (401 on the tunnel or the bridge): drop it
 * from the cache and mint a fresh one, once. 'reminted' = the cache now holds a
 * different token (this call's, or a concurrent caller's); 'conflict' = the
 * companion belongs to another Mac; 'failed' = anything else (the window's one
 * re-mint is spent, the mint failed or was refused for another reason, which
 * machineTokenRefusal names), and the caller keeps its own error.
 */
export async function recoverMachineToken(
  hostAlias: string,
  deadToken: string,
  cloud: { domain: string; token: string; secure: boolean },
): Promise<'reminted' | 'conflict' | 'failed'> {
  if (isFollower()) return 'failed'
  const deviceName = bridgeDeviceName(hostAlias)
  const cache = await tokensNow().catch(() => null)
  if (!cache) return 'failed'
  if (cache[deviceName] && cache[deviceName] !== deadToken) return 'reminted'
  if (cache[deviceName] === deadToken) {
    // Whoever saw the refusal, no lane dials with it again (companion-endpoint.ts keeps the last address).
    forgetCompanionEndpoint()
    // Left cached, the dead token would be what the mint below returns.
    const dropped = await updateTokenCache((now) => { if (now[deviceName] === deadToken) delete now[deviceName] }).then(() => true, () => false)
    if (!dropped) return 'failed'
  }
  if (remintBlocked(deviceName)) {
    log.session.warn('bridge: the companion refused this machine token again inside the re-mint window; dropped it, Retry mints a new one', { hostAlias, deviceName })
    return 'failed'
  }
  log.session.warn('bridge: the companion no longer accepts this machine token, minting a new one', { hostAlias, deviceName })
  const token = await ensureMachineToken(hostAlias, cloud, { remint: true })
  if (token) {
    // The daemon that dials /bridge with this credential still holds the dead one
    // (the tunnel and the Mac's own daemon share bridge-local): hand it the new one
    // now, not at its next periodic re-push, up to 5 minutes away.
    void import('../providers/daemon-connection.js')
      .then((m) => m.pushBridgeConfigToHost(hostAlias))
      .catch(() => { /* the periodic re-push still carries it */ })
    return 'reminted'
  }
  return machineTokenConflict(hostAlias) ? 'conflict' : 'failed'
}

/**
 * Is `token` a machine credential the companion accepts? Asked on the tunnel
 * route with TUNNEL_PROBE_HEADER, which starts nothing: 'valid' (204),
 * 'refused' (401), 'unknown' (an older companion, the network, anything else).
 */
export async function probeMachineToken(
  cloud: { domain: string; secure: boolean },
  token: string,
): Promise<'valid' | 'refused' | 'unknown'> {
  // A trial start speaks to no host, the companion included (daemon-dial-gate.ts): it cannot tell.
  if (trialDialRefusal(cloud.domain)) return 'unknown'
  const [{ WebSocket }, { TUNNEL_PROBE_HEADER, DAEMON_TUNNEL_PATH }] = await Promise.all([
    import('#ws'), import('../core/hosts/cloud-box-host.js'),
  ])
  return new Promise((resolve) => {
    let settled = false
    const ws = new WebSocket(`${cloud.secure ? 'wss' : 'ws'}://${cloud.domain}${DAEMON_TUNNEL_PATH}`, {
      headers: { Authorization: `Bearer ${token}`, [TUNNEL_PROBE_HEADER]: 'credential' },
      handshakeTimeout: 10_000,
    })
    const done = (v: 'valid' | 'refused' | 'unknown') => {
      if (settled) return
      settled = true
      try { ws.terminate() } catch { /* gone */ }
      resolve(v)
    }
    ws.on('unexpected-response', (_req, res) => {
      res.resume()
      done(res.statusCode === 204 ? 'valid' : res.statusCode === 401 ? 'refused' : 'unknown')
    })
    // An older companion that opened a real tunnel instead: close it at once.
    ws.on('open', () => done('unknown'))
    ws.on('error', () => done('unknown'))
  })
}

const TOKEN_PROBE_MIN_INTERVAL_MS = 10 * 60_000
const lastTokenProbeAt = new Map<string, number>()

/**
 * A host's bridge is enabled but not connected: the network, or a token the
 * companion stopped accepting? Asks the companion at most every 10 minutes per
 * host and re-mints on a 401. True = the cache holds a new token (push again).
 */
export async function revalidateBridgeToken(hostAlias: string): Promise<boolean> {
  if (isFollower()) return false
  const deviceName = bridgeDeviceName(hostAlias)
  const last = lastTokenProbeAt.get(deviceName)
  if (last !== undefined && Date.now() - last < TOKEN_PROBE_MIN_INTERVAL_MS) return false
  lastTokenProbeAt.set(deviceName, Date.now())
  const { getCloudRemoteCredentialsAsync } = await import('./git-sync.js')
  const cloud = await getCloudRemoteCredentialsAsync()
  if (!cloud) return false
  const token = (await tokensNow().catch(() => ({} as Record<string, string>)))[deviceName]
  if (!token) return false
  if (await probeMachineToken(cloud, token) !== 'refused') return false
  return (await recoverMachineToken(hostAlias, token, cloud)) === 'reminted'
}

/** Test seam: forget the per-process rate limits, refusals and adoption offers. */
export function resetMachineTokenStateForTest(): void {
  lastRemintAt.clear()
  lastTokenProbeAt.clear()
  mintRefusals.clear()
  adoptionsSent.clear()
  faultsRaised.clear()
  heldForCommit.clear()
}

/**
 * The PRIMARY's machine credential on the companion: the very token its own
 * daemon dials /bridge with (`bridge-local`, bound to `__local__`). The daemon
 * tunnel (core/hosts/cloud-box-probe.ts) authenticates with it too, so there is
 * one machine identity per Mac and no second auth scheme. Minted on first use
 * and cached exactly like the bridge's copy; null on any failure.
 */
export async function getPrimaryMachineToken(
  cloud: { domain: string; token: string; secure: boolean },
): Promise<string | null> {
  if (isFollower()) return null
  return ensureMachineToken('__local__', cloud)
}

/**
 * The one revoke step: delete these hosts' machine tokens at the companion (DELETE
 * /api/devices/bridge-<alias>, the Mac's device token as the bearer and its bridge-local token as the
 * owner's proof) and drop each deleted one from the cache, so the next mint makes a fresh one. A 404
 * counts as deleted. `refused`: the companion's ownership rules said no to one (nothing deleted for
 * it). The outward door comes first: without the write permission nothing is deleted and every name
 * answers failed. Shared by a ban (revokeBridgeTokens) and a rotation (rotateBridgeToken).
 *
 * `bridge-local`, this Mac's own token and its proof of owning the companion, is never deleted here
 * (whatever alias maps to it: `__local__`, or a host named `local`), except by the one re-mint of a
 * lost bridge-local itself (`ownProof`). The cache is changed only for the names deleted, under its lock
 * (updateTokenCache); a cache that cannot be read or written throws after the companion's deletes.
 */
async function deleteMachineTokens(
  keys: readonly string[],
  cloud: { domain: string; token: string; secure: boolean },
  opId: string,
  opts: { ownProof?: boolean } = {},
): Promise<{ revoked: string[]; failed: string[]; refused?: MintRefusal }> {
  if (!opts.ownProof) keys = keys.filter((k) => bridgeDeviceName(k) !== PRIMARY_DEVICE_NAME)
  if (keys.length === 0) return { revoked: [], failed: [] }
  // Before a leader switch's commit stands, too: a deleted token cuts that host's bridge (doors.ts cutsLinks).
  if (accountDoorsGuarded() && linkCutDoorRefusal('companion-upload', `bridge-token:${opId}`)) return { revoked: [], failed: [...keys] }
  // Only the proof is read here: a cache that does not read leaves it out, and the delete goes on (a ban must happen).
  const proof = (await tokensNow().catch(() => ({} as Record<string, string>)))[PRIMARY_DEVICE_NAME]
  const headers: Record<string, string> = { Authorization: `Bearer ${cloud.token}`, ...(proof ? { [MACHINE_PROOF_HEADER]: proof } : {}), ...callerHeaders({ kind: 'server', detail: 'bridge-config' }) }
  const base = `${cloud.secure ? 'https' : 'http'}://${cloud.domain}`
  const revoked: string[] = []
  const failed: string[] = []
  let refused: MintRefusal | undefined
  await Promise.all(keys.map(async (k) => {
    const name = bridgeDeviceName(k)
    const res = await fetch(`${base}/api/devices/${encodeURIComponent(name)}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(10_000) }).catch(() => null)
    if (res && (res.ok || res.status === 404)) { revoked.push(k); return }
    failed.push(k)
    if (res) refused ??= await ownershipRefusal(res) ?? undefined
  }))
  if (revoked.length) await updateTokenCache((c) => { for (const k of revoked) delete c[bridgeDeviceName(k)] })
  return { revoked, failed, ...(refused ? { refused } : {}) }
}

/**
 * Delete the companion's machine tokens of these host keys (a revoke: session-channel/leader-issue.ts,
 * R2-S2 of the C7 review). A revoked host ignores the bridge pushed turned off; with its token gone
 * at the companion it can no longer dial it under any of these names, whoever leads. The cached
 * plaintext goes too, so an allow mints a fresh one at its next bridge push. `failed`: the companion
 * did not answer for these (the leader retries them at its next ban read). No companion: nothing to do.
 */
export async function revokeBridgeTokens(hostAliases: readonly string[]): Promise<{ revoked: string[]; failed: string[] }> {
  const keys = [...new Set(hostAliases.filter((k) => k && bridgeDeviceName(k) !== PRIMARY_DEVICE_NAME))]
  if (keys.length === 0 || isFollower()) return { revoked: [], failed: [] }
  const cloud = await getCloudRemoteCredentialsAsync({ strict: true }).catch(() => null)
  if (!cloud) return { revoked: [], failed: [] }
  const { revoked, failed } = await deleteMachineTokens(keys, cloud, 'revoke')
  log.session.info('bridge: machine tokens of a revoked host deleted at the companion', { revoked, failed })
  return { revoked, failed }
}

/**
 * What a rotation did. `rotated`: the old token is deleted at the companion and a new one is cached
 * (the caller pushes it). `revoked_only`: the old one is deleted but the companion minted no new one
 * (`why`); the host has no bridge until a mint succeeds, which every bridge push of the host tries
 * again (DaemonConnection's retry at 10 to 80 s, then its 5-minute tick). `refused`: nothing changed.
 */
export type BridgeRotation =
  | { outcome: 'rotated'; deviceName: string }
  | { outcome: 'revoked_only'; deviceName: string; why: string }
  | { outcome: 'refused'; deviceName: string; status: number; code: string; error: string }

const rotationsInFlight = new Map<string, Promise<BridgeRotation>>()

/**
 * Revoke one host's machine token at the companion and mint it a new one, with no ban: only
 * `bridge-<hostAlias>` changes, the host stays allowed, every other name keeps its token. For a
 * daemon that is not ours dialing with a copy of our token (2026-11-29: two daemons on one machine
 * took the bridge from each other every 1.5 s): once the old token is gone, only a daemon the new
 * one is pushed to dials in. Refused up front, with nothing deleted, when a mint would be refused
 * now (no companion, the bridge turned off, no write permission, a token cache that does not
 * read, a companion that belongs to another Mac). Runs once per name at a time; a mint asked for meanwhile waits for it and gets the
 * new token. Never `bridge-local` (this Mac's own token is the owner's proof, whatever alias names it). The caller pushes the
 * bridge config to the host's links (core/hosts/host-bridge-token.ts).
 */
export function rotateBridgeToken(hostAlias: string): Promise<BridgeRotation> {
  const deviceName = bridgeDeviceName(hostAlias)
  const running = rotationsInFlight.get(deviceName)
  if (running) return running
  const work = rotateOnce(hostAlias, deviceName).finally(() => rotationsInFlight.delete(deviceName))
  rotationsInFlight.set(deviceName, work)
  return work
}

async function rotateOnce(hostAlias: string, deviceName: string): Promise<BridgeRotation> {
  const no = (status: number, code: string, error: string): BridgeRotation => ({ outcome: 'refused', deviceName, status, code, error })
  if (isFollower()) return no(404, 'leader_only', 'Machine tokens are minted by the leader.')
  if (deviceName === PRIMARY_DEVICE_NAME) return no(409, 'own_credential', `${thisMachineLabel()}'s own machine token is its proof of owning the companion; it is not rotated this way.`)
  const cloud = await getCloudRemoteCredentialsAsync({ strict: true }).catch(() => null)
  if (!cloud) return no(409, 'no_companion', 'This Walnut has no cloud companion, so there is no bridge token to rotate.')
  if ((await getConfig()).cloud_bridge?.enabled === false) return no(409, 'bridge_off', 'The cloud bridge is turned off in config.yaml (cloud_bridge.enabled: false); no token was changed.')
  // Before a leader switch's commit stands too (doors.ts cutsLinks): the delete would cut the host's bridge.
  const held = accountDoorsGuarded() ? linkCutDoorHeld('companion-upload', `bridge-token:rotate:${deviceName}`) : null
  if (held?.code === 'switch_commit_pending') return no(503, held.code, `${held.message} No token was changed.`)
  if (held) return no(503, 'not_permitted', 'This server does not hold the write permission, so it could not mint a new token; the old one was kept.')
  // A cache that does not read mints nothing (mintMachineToken): refused before the delete, so the old token stays.
  const cached = await tokensNow().catch((err: Error) => err)
  if (cached instanceof Error) return no(503, 'token_cache_unreadable', `The bridge token cache did not read (${cached.message}), so no new token could be kept; nothing was changed.`)
  if (machineTokenConflict(hostAlias)) return no(409, 'not_companion_owner', machineTokenRefusal(hostAlias)?.error ?? 'The companion belongs to another Mac; no token was changed.')
  // Take the name's mint slot: a mint already out finishes first, and one asked for while this runs waits for its token.
  for (let p = mintsInFlight.get(deviceName); p; p = mintsInFlight.get(deviceName)) await p.catch(() => null)
  let settle!: (token: string | null) => void
  mintsInFlight.set(deviceName, new Promise<string | null>((resolve) => { settle = resolve }))
  let token: string | null = null
  try {
    const del = await deleteMachineTokens([hostAlias], cloud, `rotate:${deviceName}`).catch((err: Error) => err)
    if (del instanceof Error) {
      // The companion took the delete but the cache kept the dead token: no mint now (it would hand that one out). The
      // host's next push finds it refused and drops it through the cache again (recoverMachineToken), then mints.
      const why = `the token cache did not take the change (${del.message})`
      log.session.warn('bridge: machine token revoked but the cache still holds it; the next bridge push drops it and mints', { hostAlias, deviceName, why })
      return { outcome: 'revoked_only', deviceName, why }
    }
    if (del.refused) return no(del.refused.status, del.refused.code ?? 'companion_refused', del.refused.error ?? 'The companion refused to delete the token; nothing was changed.')
    if (!del.revoked.length) {
      return no(503, 'companion_unreachable', 'The companion did not answer the delete (unreachable or an error), so no new token was minted and the cached one was kept. If the companion did take the delete, this host has no bridge until a new token is minted: call host_bridge_token_rotate again.')
    }
    // An explicit ask, as a person's Retry: the automatic re-mint window does not hold it, and it spends none.
    lastRemintAt.delete(deviceName)
    token = await mintMachineToken(deviceName, hostAlias, cloud)
    if (token) {
      log.session.info('bridge: machine token rotated at the companion', { hostAlias, deviceName })
      return { outcome: 'rotated', deviceName }
    }
    const why = machineTokenRefusal(hostAlias)?.error ?? 'the companion did not mint a new token'
    log.session.warn('bridge: machine token revoked but no new one minted; the next bridge push mints it', { hostAlias, deviceName, why })
    return { outcome: 'revoked_only', deviceName, why }
  } finally {
    mintsInFlight.delete(deviceName)
    settle(token)
  }
}

/**
 * Build the bridge.configure payload for one host. Zero-config default: if
 * cloud sync is set up (a `cloud` remote with an embedded token exists), the
 * bridge is on; config.yaml `cloud_bridge.enabled: false` opts out,
 * `cloud_bridge.url` overrides the derived endpoint.
 */
export async function getBridgeConfigForHost(hostAlias: string): Promise<BridgeConfigPayload> {
  if (isFollower()) return { enabled: false }
  // A revoked host is never minted or handed a machine token (session-channel/revoked-reach.ts `copy:pushBridgeConfig`).
  if ((await import('../core/session-channel/revoked-hosts.js')).hostRevokedNow(hostAlias)) return { enabled: false }
  const cfg = await getConfig()
  if (cfg.cloud_bridge?.enabled === false) return { enabled: false }

  const cloud = await getCloudRemoteCredentialsAsync({ strict: true })
  if (!cloud) return { enabled: false }

  const url = cfg?.cloud_bridge?.url
    ?? `${cloud.secure ? 'wss' : 'ws'}://${cloud.domain}/bridge`
  const token = await ensureMachineToken(hostAlias, cloud)
  if (!token) throw new BridgeCredentialUnavailable()

  return { enabled: true, url, token, hostAlias }
}
