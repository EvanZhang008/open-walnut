/**
 * /api/devices — manage device tokens from the web console (the UI companion
 * to the `walnut device` CLI). The POST response carries the plaintext token
 * and a wn://pair URI exactly once — the console renders it as a QR code for
 * the iOS app to scan; only the hash is stored.
 *
 * Auth: inherited from the global /api authMiddleware (device Bearer tokens
 * in cloud mode, LAN bypass otherwise) — same trust level as the rest of the
 * console. A paired device minting more devices is by design (the console
 * itself is a paired device in cloud mode), except a phone.
 *
 * Changing an EXISTING device (re-pair, remove) is for that device itself, the
 * companion's owner (the Mac it belongs to), or this machine itself
 * (core/device-actor.ts). The caller is the token it presented, never a name,
 * and an API key changes no device.
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { thisMachine } from '../../core/own-machine.js'
import { createDeviceAs, revokePairingAs, rotateDevice, listDevices, listDeviceRecords, readDeviceRegistry, type DeviceInfo, type DeviceSelfInfo } from '../../core/device-auth.js'
import { CLOUD_LIST_WITHHELD, DeviceChangeRefused, LOCAL_ACTOR, cloudRelayDecision, companionOwnerRecord, recordForToken, type DeviceActor, type DeviceChange } from '../../core/device-actor.js'
import { CLOUD_UNPAIRED_SENTENCE, isCloudUnpaired, markCloudUnpaired } from '../../core/cloud-unpaired.js'
import { getPairingTargets, getCloudPairingEndpoint } from '../../core/pairing-targets.js'
import { tailscaleSummary } from '../../core/tailnet.js'
import { isCompanion, isFollower } from '../../core/server-role.js'
import { hasCapability } from '../../core/capabilities.js'
import { log } from '../../logging/index.js'
import { requestOrigin } from '../middleware/request-origin.js'
import { pageIsSecure, refreshCookieHeaders } from '../middleware/device-cookie.js'
import { isLocalOrigin } from '../../lib/caller-origin.js'
import { fetchErrorCode, fetchErrorDetail, isFetchAbort } from '../../lib/fetch-error.js'
import {
  MACHINE_PROOF_HEADER, MachineCredentialRefused, adoptMachineCredential, mintMachineCredential, revokeMachineCredential,
} from '../../core/machine-credentials.js'
import { machineProofHeaders } from '../../integrations/cloud-bridge-config.js'
import { SWITCH_COMMIT_PENDING, accountDoorsGuarded, linkCutDoorHeld } from '../../core/leader/switch/doors.js'
import { markHandledFailure } from '../middleware/handled-failure.js'
import { cloudListGeneration, dropCloudList, forgetCloudDevice, keepCloudList, keepTailscale, lastCloudList, lastTailscale } from '../../core/devices/last-known.js'
import { callerHeaders } from '../../lib/caller-name.js'

export const devicesRouter = Router()

/**
 * Who is asking. This machine itself only for a request this machine trusts
 * that also acts for a caller on this Mac (the console, a local client, a
 * session on this Mac): the op executor's loopback self-calls carry the
 * ORIGINAL caller's class in x-walnut-origin (src/lib/caller-origin.ts), and one
 * made for a session on another exec host or for a paired client is that
 * caller, never this Mac (request-origin.ts: the header only lowers trust).
 * Never this Mac on a replica (the Mac is elsewhere; the companion's public
 * traffic reaches it through a local proxy). Else the paired device whose bearer token the auth middleware
 * accepted, else an API key (or a bearer the rules do not know). A self-call
 * for a caller off this Mac that carries no credential is its origin alone.
 */
export function actorOf(req: Request): DeviceActor {
  const origin = requestOrigin(req)
  if (!isFollower() && isLocalOrigin(origin)) return LOCAL_ACTOR
  const r = req as Request & { deviceName?: string; apiKeyName?: string }
  const header = req.headers.authorization
  if (r.deviceName && header?.startsWith('Bearer ')) return { token: header.slice(7) }
  if (header?.startsWith('Bearer ')) return { apiKey: r.apiKeyName ?? '' }
  return { onBehalfOf: origin }
}

/** Name of the caller for logs (the auth middleware's; absent for an API key). */
function callerDevice(req: Request): string | undefined {
  return (req as Request & { deviceName?: string }).deviceName
}

/** A refusal from the device rules, as the console shows it. */
export function sendRefusal(res: Response, err: unknown): boolean {
  if (err instanceof MachineCredentialRefused || err instanceof DeviceChangeRefused) {
    res.status(err.status).json({ error: err.message, code: err.code })
    return true
  }
  return false
}

/**
 * Before any relay to the cloud companion, which speaks with this Mac's own
 * token there: the caller must be this Mac itself (device-actor.ts
 * cloudRelayDecision). Otherwise answers the refusal and returns false.
 */
async function cloudRelayAllowed(req: Request, res: Response, change: DeviceChange): Promise<boolean> {
  const decision = cloudRelayDecision(await listDeviceRecords(), actorOf(req), change)
  if (decision.ok) return true
  log.web.warn('devices: cloud relay refused', { caller: callerDevice(req), change, code: decision.refusal.code })
  sendRefusal(res, decision.refusal)
  return false
}

/** The first bridge-local's token, presented as proof of being the Mac that holds it (device-actor.ts proofClaim). */
function machineProof(req: Request): string | undefined {
  const v = req.get(MACHINE_PROOF_HEADER)
  return v && v.length <= 128 ? v : undefined
}

/** What the cloud companion said about its devices, as the console lists them. */
interface CloudDeviceList {
  devices: DeviceInfo[]
  /** The record this Mac's own cloud token matched (the companion says which). */
  caller?: string
  /** Why the list is missing, in a sentence; absent when it loaded or no cloud is set up. */
  error?: string
  /** This Mac unpaired itself from the companion at this origin (core/cloud-unpaired.ts): nothing to list, nothing wrong. */
  unpaired?: string
  /** The companion refused this Mac's token (401) and this Mac did not unpair itself: the operator revoked it there. */
  refused?: boolean
  /** `devices` is the last list the companion answered, read at this time (ISO): this read failed (`error`). */
  staleAt?: string
}

/**
 * A failed fetch in plain words. `AbortSignal.timeout` rejects with "The
 * operation was aborted due to timeout" (bun: "The operation timed out.") and
 * an unreachable host with "fetch failed" (bun: "ECONNREFUSED: Unable to
 * connect..."): none of it means anything to a person reading Settings. The
 * code is on `cause` on Node and on the error itself on bun (src/lib/fetch-error.ts).
 */
export function plainFetchFailure(err: unknown, timeoutMs: number): string {
  if (isFetchAbort(err)) return `timed out after ${Math.round(timeoutMs / 1000)}s`
  const code = fetchErrorCode(err)
  const byCode: Record<string, string> = {
    ECONNREFUSED: 'the connection was refused',
    ECONNRESET: 'the connection was reset',
    ENOTFOUND: 'its address could not be found',
    EAI_AGAIN: 'its address could not be found',
    ETIMEDOUT: `timed out after ${Math.round(timeoutMs / 1000)}s`,
    UND_ERR_CONNECT_TIMEOUT: `timed out after ${Math.round(timeoutMs / 1000)}s`,
    EHOSTUNREACH: 'the network has no route to it',
    ENETUNREACH: 'the network has no route to it',
  }
  if (byCode[code]) return byCode[code]
  const detail = fetchErrorDetail(err)
  if (/certificate|CERT_|SSL|TLS/i.test(`${code} ${detail}`)) return 'its TLS certificate was not accepted'
  return detail
}

/** A computer that runs Walnut, by its own report: another Mac, never a phone. */
function reportsAsComputer(info?: DeviceSelfInfo): boolean {
  return /^(Mac|Computer)$/.test(info?.model?.trim() ?? '') || /^macOS\b/i.test(info?.os?.trim() ?? '')
}

/**
 * An iOS Simulator reports the Mac's CPU as its model (`arm64`, `x86_64`); a real
 * phone reports a hardware id (`iPhone18,2`). Named `sim2-…`, one was listed as a phone.
 */
function reportsAsSimulator(info?: DeviceSelfInfo): boolean {
  return /^(arm64|x86_64|i386)$/.test(info?.model?.trim() ?? '')
}

type DeviceRole = 'phone' | 'simulator' | 'browser' | 'mac' | 'self'

/**
 * What a credential is, for the console. Display only: who may change a
 * record is device-actor.ts, which this never feeds. A Mac is the companion's
 * owner (`macs`) or a record that reported itself as a computer; it was listed
 * as a phone (Show QR, "Model unknown until the app opens on this phone"),
 * which invited minting a phone QR over a Mac's pairing.
 */
export function roleOf(d: DeviceInfo & { role?: unknown }, macs: ReadonlySet<string>): DeviceRole {
  if (d.role === 'mac' || macs.has(d.name) || reportsAsComputer(d.info)) return 'mac'
  if (/(^|-)sim\d*(-|$)|simulator/i.test(d.name) || reportsAsSimulator(d.info)) return 'simulator'
  // A browser signed in with a code (routes/browser-pair.ts) is named browser-<6 hex>, the
  // Walnut browser extension extension-<6 hex>: neither is a phone (no QR, no phone wording).
  return /^(browser|extension)-[0-9a-f]{6}$/.test(d.name) ? 'browser' : 'phone'
}

/**
 * Devices registered on the cloud companion. Never throws: a list that cannot
 * load comes back empty WITH the reason, so the console says so instead of
 * showing "no phones" (a 401 here used to read as an empty list).
 * `bridge-*` entries are daemon machine credentials, not user devices.
 */
async function listCloudDevices(): Promise<CloudDeviceList> {
  const cloud = getCloudPairingEndpoint()
  if (!cloud) return { devices: [] }
  // Our own unpair: the token is revoked there, and asking again only earns the 401.
  if (isCloudUnpaired(cloud)) {
    void dropCloudList()
    return { devices: [], unpaired: cloud.origin }
  }
  const gen = cloudListGeneration()
  const read = await readCloudDevices(cloud)
  if (!read.error) {
    void keepCloudList(cloud.origin, read.devices, read.caller, gen)
    return read
  }
  // A failed read keeps showing the last list the companion answered, with the reason beside it.
  const kept = await lastCloudList(cloud.origin)
  return kept ? { ...read, devices: kept.devices, ...(kept.caller ? { caller: kept.caller } : {}), staleAt: kept.at } : read
}

async function readCloudDevices(cloud: { origin: string; token: string }): Promise<CloudDeviceList> {
  const missing = "so the phones paired there can't be listed."
  try {
    const res = await fetch(`${cloud.origin}/api/devices`, {
      headers: { Authorization: `Bearer ${cloud.token}`, ...callerHeaders({ kind: 'server', detail: 'devices' }) },
      signal: AbortSignal.timeout(CLOUD_LIST_TIMEOUT_MS),
    })
    if (res.status === 401) {
      return { devices: [], refused: true, error: `The cloud companion no longer accepts ${thisMachine()}'s token, ${missing.slice(0, -1)} (${thisMachine()} may have been unpaired there).` }
    }
    if (!res.ok) return { devices: [], error: `The cloud companion could not answer just now, ${missing}` }
    const body = await res.json() as { devices?: Array<DeviceInfo & { role?: unknown }>; caller?: unknown }
    return {
      devices: (body.devices ?? []).filter((d) => !d.name.startsWith('bridge-')),
      ...(typeof body.caller === 'string' ? { caller: body.caller } : {}),
    }
  } catch (err) {
    return { devices: [], error: `Could not reach the cloud companion (${plainFetchFailure(err, CLOUD_LIST_TIMEOUT_MS)}), ${missing}` }
  }
}

export const CLOUD_LIST_TIMEOUT_MS = 8_000
export const CLOUD_CHANGE_TIMEOUT_MS = 15_000
/**
 * The longest this Mac waits on its companion for one console request: a
 * re-pair is a removal and a mint in a row, a removal one call and a list. The
 * console waits longer (web/src/components/settings/sections/cloud/cloud-change-timeout.ts).
 */
export const CLOUD_RELAY_WORST_MS = Math.max(2 * CLOUD_CHANGE_TIMEOUT_MS, CLOUD_CHANGE_TIMEOUT_MS + CLOUD_LIST_TIMEOUT_MS)

/** Pairing targets without Cloud once this Mac unpaired itself from it: a mint there can only fail. */
function liveTargets<T extends { kind: string }>(targets: T[]): T[] {
  return isCloudUnpaired(getCloudPairingEndpoint()) ? targets.filter((t) => t.kind !== 'cloud') : targets
}

/** Pairing again is the one way back, and the token for it is made on the companion. */
const UNPAIRED_CANNOT = `${CLOUD_UNPAIRED_SENTENCE} Pairing it again needs a new token made on the companion.`

/**
 * After a removal on the companion: was it this Mac's own record? The
 * companion then refuses the token we just used (401), and that is recorded,
 * so every surface says "no longer paired" instead of "connected" or "may have
 * been unpaired". Any other answer (or none) records nothing.
 */
async function noteIfSelfUnpaired(cloud: { origin: string; token: string }): Promise<boolean> {
  try {
    const res = await fetch(`${cloud.origin}/api/devices`, {
      headers: { Authorization: `Bearer ${cloud.token}`, ...callerHeaders({ kind: 'server', detail: 'devices' }) },
      signal: AbortSignal.timeout(CLOUD_LIST_TIMEOUT_MS),
    })
    if (res.status !== 401) return false
    await markCloudUnpaired(cloud)
    log.web.info('devices: this Mac unpaired itself from the cloud companion', { origin: cloud.origin })
    return true
  } catch {
    return false
  }
}

/**
 * On the companion: the name of the record the caller's bearer token matched.
 * The Mac reads it to find ITS OWN row in the list (its cloud record lives only
 * in the companion's auth.json, so the Mac cannot look it up itself).
 */
async function callerRecordName(req: Request): Promise<string | undefined> {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return undefined
  const me = recordForToken(await listDeviceRecords(), header.slice(7))
  return me && me.kind !== 'machine' ? me.name : undefined
}

/**
 * `server` is omitted when no reachable address exists — see the POST handler.
 *
 * The `wn://` scheme is INTENTIONALLY not part of the internal wn→walnut rename:
 * it is the shipped iOS pairing contract (AppConfig.parsePairingURI, the QR
 * scanner, pasted links), so changing it would break already-installed builds.
 */
function buildPairingURI(name: string, token: string, origin?: string, connect?: string): string {
  const server = origin ? `&server=${encodeURIComponent(origin)}` : ''
  // Walnut Connect (core/connect/): the phone's key and where this Mac is, so a phone paired
  // away from this Wi-Fi reaches it at once. An older app ignores the parameter.
  const viaConnect = connect ? `&connect=${connect}` : ''
  return `wn://pair?name=${encodeURIComponent(name)}&token=${token}${server}${viaConnect}`
}

/**
 * The `connect` parameter for a new phone's QR, when Walnut Connect runs here: a key made for
 * it (its network id goes on its record now, so this Mac's walnut-net lets it in), this Mac's
 * network id, relay mode and relays, as base64url JSON. Null when it does not run.
 */
async function pairingConnect(name: string): Promise<string | null> {
  const [{ connectRoute, scheduleConnectSync }, { mintPhoneKey, setConnectEndpointByName }, { getInstanceId }] = await Promise.all([
    import('../../core/connect/connect-net.js'), import('../../core/connect/connect-phones.js'), import('../../core/device-auth.js'),
  ])
  const route = await connectRoute(await getInstanceId())
  if (!route) return null
  const { key, endpoint } = mintPhoneKey()
  if (!await setConnectEndpointByName(name, endpoint)) return null
  scheduleConnectSync('phone paired')
  const c = route.connect
  return Buffer.from(JSON.stringify({ k: key, id: c.id, m: c.relayMode, r: c.relays, i: route.instance })).toString('base64url')
}

/**
 * Why a change to `name` must wait now, or null: a `bridge-*` name is a host's machine credential
 * at the companion (cloud-bridge-config.ts bridgeDeviceName), and deleting it cuts that host's
 * bridge, so a server without the write permission, or a new leader whose switch has not committed
 * yet, changes none (doors.ts cutsLinks). Any other name (a phone, a browser) never waits here.
 * Asked before either record of a removal goes: the console removes this Mac's row and the cloud's
 * one after the other, so a refusal of the second would leave half a removal.
 */
type HeldAnswer = { code: string; message: string }

function bridgeCredentialHeld(name: string): HeldAnswer | null {
  if (!name.startsWith('bridge-') || !accountDoorsGuarded()) return null
  return linkCutDoorHeld('companion-upload', `device-delete:${name}`)
}

/** A request bridgeCredentialHeld holds: 503 with its code; a commit that is coming is no failure of the route. */
function answerHeld(res: Response, held: HeldAnswer): void {
  if (held.code === SWITCH_COMMIT_PENDING) markHandledFailure(res)
  res.status(503).json({ error: held.message, code: held.code })
}

/**
 * Remove a device's record on the companion: a re-pair's first step, a removal from the console.
 * `held`: bridgeCredentialHeld's answer (nothing was deleted); `failure`: the companion did not
 * answer (why, in plain words).
 */
async function deleteOnCloud(
  cloud: { origin: string; token: string },
  name: string,
): Promise<{ res: globalThis.Response } | { held: HeldAnswer } | { failure: string; error: string }> {
  const held = bridgeCredentialHeld(name)
  if (held) return { held }
  try {
    const res = await fetch(`${cloud.origin}/api/devices/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${cloud.token}`, ...await machineProofHeaders(), ...callerHeaders({ kind: 'server', detail: 'devices' }) },
      signal: AbortSignal.timeout(CLOUD_CHANGE_TIMEOUT_MS),
    })
    return { res }
  } catch (err) {
    return { failure: plainFetchFailure(err, CLOUD_CHANGE_TIMEOUT_MS), error: String(err) }
  }
}

/**
 * Mint a device on the cloud companion using the Mac's own cloud credential,
 * mirroring ensureMachineToken() in src/integrations/cloud-bridge-config.ts.
 * The plaintext token is relayed straight to the console and never stored.
 */
async function mintOnCloud(
  name: string,
  replace = false,
): Promise<
  { name: string; token: string; pairingURI: string; createdAt: string; server: string }
  | { error: string; status: number; code?: string }
> {
  const cloud = getCloudPairingEndpoint()
  if (!cloud) {
    return { error: 'Cloud pairing needs a cloud companion first (Settings → Cloud Companion).', status: 400 }
  }
  if (isCloudUnpaired(cloud)) return { error: UNPAIRED_CANNOT, status: 400 }
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${cloud.token}`, ...await machineProofHeaders(), ...callerHeaders({ kind: 'server', detail: 'devices' }) }
  try {
    if (replace) {
      // Rotate: the old hash must go before the cloud will accept the name.
      const out = await deleteOnCloud(cloud, name)
      if ('held' in out) return { error: out.held.message, status: 503, code: out.held.code }
      const del = 'res' in out ? out.res : null
      // The companion's own rules said no (this Mac may not re-pair that device): say its words.
      if (del && (del.status === 403 || del.status === 409)) {
        const body = await del.json().catch(() => ({})) as { error?: string }
        return { error: body.error ?? `The cloud companion would not re-pair ${name}.`, status: del.status }
      }
    }
    const res = await fetch(`${cloud.origin}/api/devices`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(CLOUD_CHANGE_TIMEOUT_MS),
    })
    if (res.status !== 201) {
      const body = await res.json().catch(() => ({})) as { error?: string }
      return {
        error: body.error ?? 'The cloud companion did not accept the pairing.',
        // A duplicate name is the caller's problem; anything else is upstream.
        status: res.status === 400 ? 400 : 502,
      }
    }
    const body = await res.json() as { name: string; token: string; createdAt: string }
    // Rebuild the URI against the cloud origin — never trust the cloud's own
    // idea of its host (it sits behind a proxy and may echo an internal name).
    return {
      name: body.name,
      token: body.token,
      createdAt: body.createdAt,
      server: cloud.origin,
      pairingURI: buildPairingURI(body.name, body.token, cloud.origin),
    }
  } catch (err) {
    log.web.warn('devices: cloud mint failed', { name, error: err instanceof Error ? err.message : String(err) })
    return { error: `Could not reach the cloud companion: ${plainFetchFailure(err, CLOUD_CHANGE_TIMEOUT_MS)}.`, status: 502 }
  }
}

/** The port this request arrived on — used to build a LAN pairing origin. */
function requestPort(req: Request): number {
  const fromHost = Number(req.get('host')?.split(':')[1])
  if (Number.isInteger(fromHost) && fromHost > 0) return fromHost
  const addr = req.socket.localPort
  return Number.isInteger(addr) && addr! > 0 ? addr! : 3456
}

// GET /api/devices — list (no secrets) + where a phone can actually reach us.
// The console needs `targets` BEFORE minting so it can offer LAN vs Cloud;
// see src/core/pairing-targets.ts for why the console's own origin isn't it.
devicesRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const origin = `${req.protocol}://${req.get('host') ?? ''}`
    // A box with a public door is its own pairing target; another replica has none
    // (pairing is the Mac's), and the Mac lists its LAN, tailnet and cloud.
    const targets = hasCapability('public-door')
      ? [{ kind: 'cloud' as const, origin, label: 'This server', remoteMint: false }]
      : isFollower() ? [] : liveTargets(await getPairingTargets(origin, requestPort(req)))
    // Cloud-paired devices live in the cloud's auth.json — fetch them so the
    // console can list and revoke them (a down cloud must not break the local
    // list, and says why its half is missing).
    // The cloud half is this Mac's view on its companion (its own token there):
    // for this Mac itself only, like every other relay (cloudRelayAllowed).
    const macServer = !isFollower()
    const relayed = macServer && cloudRelayDecision([], actorOf(req), 'list').ok
    const cloud = relayed ? await listCloudDevices() : { devices: [] } as CloudDeviceList
    // A caller off this Mac reads an empty cloud half as "no companion": say it is withheld,
    // but only when there is a Cloud target to withhold (liveTargets already dropped a self-unpaired one).
    const withheld = macServer && !relayed && targets.some((t) => t.kind === 'cloud')
    // On the companion, its owner is the Mac it belongs to (recorded, else the one owning its machine credentials).
    const owner = isCompanion() ? companionOwnerRecord(await readDeviceRegistry()) : undefined
    const macs = new Set(owner ? [owner.name] : [])
    // Only real, QR-pairable devices reach the console. Daemon bridge
    // credentials (kind:'machine' / the legacy `bridge-*` names) are plumbing —
    // listing them next to a "Show QR" button invited pairing a phone against a
    // daemon credential, and buried the one row that IS the user's phone.
    const devices = (await listDevices()).filter((d) => d.kind !== 'machine' && !d.name.startsWith('bridge-'))
    // Tell the console WHAT each credential is. Everything in auth.json is a
    // "device", but only some are phones — this Mac's own cloud credential and
    // the iOS simulator sit in the same list, and rendering all three
    // identically made the others look like unknown phones (seen 2026-07-29).
    const tailscale = isFollower() ? null : await tailscaleSummary()
    if (tailscale) void keepTailscale(tailscale)
    // While the first probe after a restart is still out, the last one it gave, marked with its time.
    // A replica never probes, so it shows none it may have kept either.
    const keptTailscale = tailscale || isFollower() ? null : await lastTailscale()
    // This Mac's own row is the cloud record its token matched, as the
    // companion says: never a name guess, and never a local lookup.
    // Other Macs are their own kind too (roleOf): no phone wording, no QR.
    res.json({
      devices: devices.map((d) => ({ ...d, role: roleOf(d, macs) })),
      cloudDevices: cloud.devices.map((d) => ({ ...d, role: d.name === cloud.caller ? 'self' : roleOf(d, macs) })),
      ...(cloud.error ? { cloudError: cloud.error } : {}),
      ...(cloud.staleAt ? { cloudStale: true, cloudDevicesAt: cloud.staleAt } : {}),
      ...(cloud.unpaired ? { cloudUnpaired: { origin: cloud.unpaired } } : {}),
      // So Cloud Companion stops saying "Connected" for a token the companion refuses.
      ...(cloud.refused ? { cloudRefused: true } : {}),
      ...(withheld ? { cloudWithheld: CLOUD_LIST_WITHHELD } : {}),
      // On the companion: which record the caller is (the Mac reads it, above).
      ...(isCompanion() ? { caller: await callerRecordName(req) } : {}),
      targets: targets.filter((t) => hasCapability('public-door') || relayed || t.kind !== 'cloud').map(({ kind, origin: o, label }) => ({ kind, origin: o, label })),
      // So the console can say "install Tailscale" when no tailnet target exists.
      // Absent = say nothing: on a companion, and while the first probe is still out.
      ...(tailscale ? { tailscale } : keptTailscale ? { tailscale: keptTailscale.value, tailscaleStale: true, tailscaleAt: keptTailscale.at } : {}),
    })
  } catch (err) {
    next(err)
  }
})

// POST /api/devices { name, kind?, target? } → { name, token, pairingURI, createdAt }
// The token/URI appear ONLY in this response. kind:'machine' mints a daemon
// bridge credential (accepted only on the /bridge WS upgrade, never on REST).
//
// target:'cloud' pairs the phone with the cloud companion instead of this Mac.
// That token MUST be minted by the cloud box: auth.json never git-syncs, so a
// locally-created hash is unknown there and would 401 on every request.
devicesRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name) {
      res.status(400).json({ error: 'name is required' })
      return
    }
    // `extension-<hex>` names only the Walnut browser extension, paired through /browser-pair:
    // agents' browser commands go to the device of that name (routes/browser-v1.ts).
    if (/^extension-/i.test(name)) {
      res.status(400).json({ error: 'Names starting with "extension-" are kept for the Walnut browser extension: connect it from its popup.', code: 'reserved_name' })
      return
    }
    // `console-<machine>` is the old leader's console after a leader switch (device-store.ts validateDeviceName refuses
    // it too; this answers before a pairing relayed to the companion, which may run an older version).
    if (/^console-/i.test(name)) {
      res.status(400).json({ error: 'Names starting with "console-" are kept for the old leader\'s console after a leader switch.', code: 'reserved_name' })
      return
    }
    // On the companion a name that already is a machine credential stays one:
    // a "re-pair" of it (replace:true, no kind) goes through the machine rules
    // too, or it would be a way around them.
    const existingMachine = hasCapability('bridge-door') && req.body?.kind !== 'machine'
      && (await listDeviceRecords()).some((d) => d.name === name && d.kind === 'machine')
    const kind = req.body?.kind === 'machine' || existingMachine ? 'machine' as const : undefined
    const wantsCloud = req.body?.target === 'cloud' && !isFollower()
    const bridgeScope = req.body?.bridge_scope
    if (bridgeScope !== undefined && (bridgeScope !== 'status-only' || kind !== 'machine' || !hasCapability('bridge-door'))) {
      res.status(400).json({ error: 'bridge_scope requires a status-only machine credential on the companion' })
      return
    }
    // replace:true = "show me a new QR for this phone". Tokens are one-time and
    // unrecoverable, so re-pairing an existing phone (app reinstalled → iOS
    // wipes UserDefaults → the app forgot the server URL) MUST rotate the
    // credential. Without this the console dead-ends on "already exists" and
    // the user has to Revoke-then-Add by hand.
    const replace = req.body?.replace === true

    if (wantsCloud) {
      if (!await cloudRelayAllowed(req, res, replace ? 'rotate' : 'create')) return
      const created = await mintOnCloud(name, replace)
      if ('error' in created) {
        if (created.code === SWITCH_COMMIT_PENDING) markHandledFailure(res)
        res.status(created.status).json({ error: created.error, ...(created.code ? { code: created.code } : {}) })
        return
      }
      log.web.info('devices: created on cloud via console', { name, target: 'cloud' })
      res.status(201).json({ ...created, target: 'cloud', server: created.server })
      return
    }

    // The scanning phone needs an address IT can reach. The console's origin is
    // that address only when it isn't loopback — otherwise fall back to this
    // machine's LAN IP (a QR carrying `localhost` points the phone at itself).
    const consoleOrigin = `${req.protocol}://${req.get('host') ?? ''}`
    // `target: 'lan' | 'tailnet'` picks that address for the QR when this Mac has it.
    const localTargets = isFollower() ? [] : liveTargets(await getPairingTargets(consoleOrigin, requestPort(req)))
    const target = hasCapability('public-door')
      ? { origin: consoleOrigin, kind: 'cloud' as const }
      : localTargets.find((t) => t.kind === req.body?.target) ?? localTargets[0]
    // No reachable address (no LAN, no cloud)? Emit the URI WITHOUT `server=`
    // so the app asks for the address. A loopback `server=` is worse than
    // none: it silently points the phone at itself.
    const by = actorOf(req)
    if (kind === 'machine' && hasCapability('bridge-door')) {
      // Machine credentials open /bridge and /daemon-tunnel on this box: only
      // the companion's owner may mint or rotate one (machine-credentials.ts).
      const minted = await mintMachineCredential(name, { by, replace, proof: machineProof(req), bridgeScope })
      log.web.info('devices: machine credential created via console', { name, caller: callerDevice(req) })
      res.status(201).json({ name, token: minted.token, pairingURI: buildPairingURI(name, minted.token, target?.origin), createdAt: minted.createdAt, target: target?.kind ?? null, server: target?.origin ?? null })
      return
    }
    // A re-pair is one locked step with the rules in it (device-auth.ts
    // rotateDevice), and it removes the old token's copy on the other box too.
    const { token, createdAt } = replace ? await rotateDevice(name, { by, proof: machineProof(req) }) : await createDeviceAs(name, { kind, by })
    // A pairing that could not get its key still pairs (the phone registers one itself later).
    const connect = kind === 'machine' ? null : await pairingConnect(name).catch((err: Error) => {
      log.web.warn('devices: no Walnut Connect key in the pairing', { name, error: err.message })
      return null
    })
    const pairingURI = buildPairingURI(name, token, target?.origin, connect ?? undefined)
    log.web.info('devices: created via console', { name, kind: kind ?? 'device', target: target?.kind ?? 'none', replace })
    res.status(201).json({
      name, token, pairingURI, createdAt,
      target: target?.kind ?? null, server: target?.origin ?? null,
    })
  } catch (err) {
    if (sendRefusal(res, err)) return
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('already exists') || message.includes('Invalid device name')) {
      res.status(400).json({ error: message })
      return
    }
    next(err)
  }
})

// POST /api/devices/:name/adopt (cloud mode): the calling Mac proves it is the
// owner of a companion from before owners were recorded, with the first
// bridge-local's token (machine-credentials.ts). 200 {adopted|owned}, 404
// missing, 403/409 refused.
devicesRouter.post('/:name/adopt', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!hasCapability('bridge-door')) { res.status(404).json({ error: 'Not found' }); return }
    const outcome = await adoptMachineCredential(String(req.params.name ?? ''), { by: actorOf(req), proof: machineProof(req) })
    if (outcome === 'missing') { res.status(404).json({ error: `Device "${String(req.params.name)}" not found` }); return }
    res.json({ ok: true, outcome })
  } catch (err) {
    if (sendRefusal(res, err)) return
    next(err)
  }
})

// DELETE /api/devices/:name[?target=cloud] — revoke. A cloud-paired device
// exists only in the CLOUD box's auth.json, so its revoke must go there too.
devicesRouter.delete('/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = String(req.params.name ?? '')
    // Before either record goes (bridgeCredentialHeld): never this Mac's row removed and the cloud's refused.
    const held = isFollower() ? null : bridgeCredentialHeld(name)
    if (held) {
      answerHeld(res, held)
      return
    }
    if (req.query.target === 'cloud' && !isFollower()) {
      if (!await cloudRelayAllowed(req, res, 'revoke')) return
      const cloud = getCloudPairingEndpoint()
      if (!cloud) {
        res.status(400).json({ error: 'Cloud sync is not configured.' })
        return
      }
      if (isCloudUnpaired(cloud)) {
        res.status(400).json({ error: UNPAIRED_CANNOT })
        return
      }
      const out = await deleteOnCloud(cloud, name)
      if ('held' in out) {
        answerHeld(res, out.held)
        return
      }
      if ('failure' in out) {
        log.web.warn('devices: cloud revoke failed', { name, error: out.error })
        res.status(502).json({ error: `Could not reach the cloud companion (${out.failure}).` })
        return
      }
      const upstream = out.res
      if (upstream.status === 404) {
        res.status(404).json({ error: `Device "${name}" not found on the cloud.` })
        return
      }
      if (upstream.status === 403 || upstream.status === 409) {
        // The companion's device rules said no: the console shows their sentence.
        const body = await upstream.json().catch(() => ({})) as { error?: string; code?: string }
        res.status(upstream.status).json({ error: body.error ?? `The cloud companion would not remove ${name}.`, ...(body.code ? { code: body.code } : {}) })
        return
      }
      if (!upstream.ok) {
        res.status(502).json({ error: `The cloud companion could not remove ${name}.` })
        return
      }
      log.web.info('devices: revoked on cloud via console', { name })
      void forgetCloudDevice(cloud.origin, name)
      // Removing this Mac's own record is an unpair: remember it (noteIfSelfUnpaired).
      const unpaired = await noteIfSelfUnpaired(cloud)
      res.json({ ok: true, target: 'cloud', ...(unpaired ? { unpaired: true } : {}) })
      return
    }
    const by = actorOf(req)
    try {
      if (hasCapability('bridge-door') && (await listDeviceRecords()).some((d) => d.name === name && d.kind === 'machine')) {
        // A machine credential: only the companion's owner may revoke it.
        if (!await revokeMachineCredential(name, { by, proof: machineProof(req) })) {
          res.status(404).json({ error: `Device "${name}" not found` })
          return
        }
        res.json({ ok: true })
        return
      }
    } catch (err) {
      if (sendRefusal(res, err)) return
      throw err
    }
    // A paired device: revoking the owner also revokes every machine
    // credential (that Mac is disconnected from this companion). Only that
    // device, the owner, or this machine itself may.
    let outcome: Awaited<ReturnType<typeof revokePairingAs>>
    try {
      // The revoke also stops the device's PUSHES and removes its copy on the
      // other box (device-auth.ts revokePairingAs owns both), or a lost phone
      // keeps showing letter subjects and previews on its lock screen. Best
      // effort by design: the pairing is gone either way, so a bridge outage
      // reports `pushRevokePending` (and queues the rest) instead of leaving it paired.
      outcome = await revokePairingAs(name, { by, proof: machineProof(req) })
    } catch (err) {
      if (sendRefusal(res, err)) return
      throw err
    }
    if (!outcome.revoked) {
      res.status(404).json({ error: `Device "${name}" not found` })
      return
    }
    const push = outcome.push ?? { removed: 0, relayed: false }
    log.web.info('devices: revoked via console', {
      name, pushTokensRevoked: push.removed,
      ...(push.pending ? { pushRevokePending: push.pending } : {}),
    })
    // A browser that signed itself out keeps no refresh cookie: its page, opened again
    // later, is a browser that was never signed in (not one removed on the computer).
    if (callerDevice(req) === name) {
      const secure = pageIsSecure(req)
      res.append('Set-Cookie', refreshCookieHeaders(req, null, secure))
    }
    res.json({
      ok: true,
      pushTokensRevoked: push.removed,
      ...(push.pending ? { pushRevokePending: true } : {}),
    })
  } catch (err) {
    next(err)
  }
})
