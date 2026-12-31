/**
 * Device adoption: one pairing, usable on both boxes.
 *
 * auth.json never syncs, so a phone paired with the Mac holds a token only the
 * Mac knows, and one paired with the cloud companion a token only the companion
 * knows. To let the same phone reach the other box too (the Mac over the LAN or
 * a tailnet, the companion from anywhere), the box it is paired with copies the
 * pairing's HASH into the other box's registry. The token itself never travels.
 *
 * Rules, all inside the auth.json lock:
 *  - a record with the same hash already here: nothing changes (idempotent);
 *  - the name free: a new record, marked `adoptedFrom`;
 *  - the name taken by another pairing: the copy gets the first free `name-2`,
 *    `name-3`, ... (the device-name rule allows no spaces or brackets). An
 *    existing record is never replaced, rotated or renamed;
 *  - never a machine credential, and neither a phone nor an API key can adopt
 *    (the same rule as pairing a new device: deviceChangeDecision 'create');
 *  - never a hash revoked here or by the other box (auth.json `revokedHashes`),
 *    however long ago.
 *
 * Revoking works by hash in the other direction: a revoke on one box removes
 * the twin on the other, so "remove this phone" holds everywhere. Each box
 * records the hash as revoked in the same write, so neither ever takes it back.
 * The box asked for a twin it does not have records the hash too: the adoption
 * may still be on its way, and one that landed after its own removal would keep
 * the revoked token working here with nothing left to remove it.
 */

import { isCompanion } from './server-role.js'
import { log } from '../logging/index.js'
import {
  mutateDeviceRecords, notifyPaired, readDeviceRegistry, revokePairing, validateDeviceName,
  type DeviceRecord, type DeviceSelfInfo,
} from './device-auth.js'
import {
  deviceChangeDecision, hasOwnerRights, newDeviceId, platformFromInfo,
  type DeviceActor, type DevicePlatform,
} from './device-actor.js'
import { recordRevokedUnlessPaired } from './device-store.js'
import type { PushRevokeOutcome } from './push/device-revoke.js'
import { twinRemovalPending } from './devices/revoke-queue.js'

/** A request the adoption rules cannot take as given. */
export class AdoptionError extends Error {
  readonly status = 400
  readonly code = 'bad_request'
  constructor(message: string) {
    super(message)
    this.name = 'AdoptionError'
  }
}

const HASH_RE = /^[0-9a-f]{64}$/
/** The shape newDeviceId() mints. */
const ID_RE = /^d[0-9a-f]{16}$/
/** Same clamp as setDeviceInfo: these strings are another box's, so untrusted here. */
const INFO_FIELD_MAX = 120
const NAME_MAX = 64

export interface AdoptInput {
  name: unknown
  tokenHash: unknown
  id?: unknown
  platform?: unknown
  info?: unknown
  /** Which box the pairing came from. */
  adoptedFrom: 'cloud' | 'primary'
}

export function isTokenHash(v: unknown): v is string {
  return typeof v === 'string' && HASH_RE.test(v)
}

function cleanInfo(raw: unknown): DeviceSelfInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const clean = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined
    const t = v.trim().slice(0, INFO_FIELD_MAX)
    return t || undefined
  }
  const reportedAt = clean(r.reportedAt)
  const info: DeviceSelfInfo = {
    model: clean(r.model),
    os: clean(r.os),
    deviceName: clean(r.deviceName),
    appVersion: clean(r.appVersion),
    ...(reportedAt && !Number.isNaN(Date.parse(reportedAt)) ? { reportedAt } : {}),
  }
  for (const k of Object.keys(info) as Array<keyof DeviceSelfInfo>) if (info[k] === undefined) delete info[k]
  return Object.keys(info).length > 0 ? info : undefined
}

function cleanPlatform(raw: unknown): DevicePlatform | undefined {
  return raw === 'ios' || raw === 'other' ? raw : undefined
}

/** `name` when free, else the first free `name-N`, kept within the 64-char name rule. */
function freeName(devices: readonly DeviceRecord[], name: string): string {
  const taken = new Set(devices.map((d) => d.name))
  if (!taken.has(name)) return name
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const candidate = name.slice(0, NAME_MAX - suffix.length) + suffix
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * Copy another box's pairing into this registry (see the file comment).
 * `by` = who asks over HTTP; absent = this box itself (a relayed request from
 * the companion, whose caller already authenticated as that very pairing).
 * Throws AdoptionError on bad input, DeviceChangeRefused when `by` may not.
 */
export async function adoptDeviceRecord(
  input: AdoptInput,
  opts: { by?: DeviceActor } = {},
): Promise<{ name: string; adopted: boolean }> {
  if (!isTokenHash(input.tokenHash)) throw new AdoptionError('token_hash must be 64 lowercase hex characters')
  const tokenHash = input.tokenHash
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  try {
    validateDeviceName(name)
  } catch (err) {
    throw new AdoptionError(err instanceof Error ? err.message : String(err))
  }
  const info = cleanInfo(input.info)
  // The source's platform, else what its report says: a phone stays a phone here.
  const platform = cleanPlatform(input.platform) ?? platformFromInfo(info)
  // Revoked here, and the copy on the asking box is not removed yet: that box
  // still takes the revoked token, so the phone's routes call there would copy
  // the pairing straight back. Refused until the removal lands; after that the
  // asking box holds no copy to send.
  if (await twinRemovalPending(tokenHash)) {
    log.web.warn('device-adoption: refused to adopt back a pairing revoked here', { name, from: input.adoptedFrom })
    throw new AdoptionError('this pairing was revoked here')
  }

  const out = await mutateDeviceRecords((devices, reg, revoked) => {
    if (opts.by) {
      const decision = deviceChangeDecision(reg, opts.by, 'create', name, isCompanion())
      if (!decision.ok) throw decision.refusal
    }
    // Revoked here for good: the other box may still hold its copy (its removal
    // was refused, or given up on after 7 days), and would copy it straight back.
    if (revoked.has(tokenHash)) {
      log.web.warn('device-adoption: refused to adopt back a pairing revoked here', { name, from: input.adoptedFrom })
      throw new AdoptionError('this pairing was revoked here')
    }
    const existing = devices.find((d) => d.tokenHash === tokenHash)
    if (existing) return { result: { name: existing.name, adopted: false } }
    const finalName = freeName(devices, name)
    // Keep the source's id only while no record here uses it as its own or as
    // an owner: ownership of machine credentials is keyed by id. (The companion's
    // owner is a record here, so its id is taken too; a vanished owner is
    // cleared before any rule reads the file, device-store.ts upgrade.)
    const wanted = typeof input.id === 'string' && ID_RE.test(input.id) ? input.id : undefined
    const idFree = wanted !== undefined && !devices.some((d) => d.id === wanted || d.ownerId === wanted)
    const record: DeviceRecord = {
      name: finalName,
      id: idFree ? wanted : newDeviceId(),
      tokenHash,
      createdAt: new Date().toISOString(),
      ...(platform ? { platform } : {}),
      ...(info ? { info } : {}),
      adoptedFrom: input.adoptedFrom,
    }
    return { devices: [...devices, record], result: { name: finalName, adopted: true } }
  })
  if (out.adopted) {
    log.web.info('device-adoption: pairing adopted', { name: out.name, requested: name, from: input.adoptedFrom, platform: platform ?? null })
    // A phone adopted onto the Mac may turn to a host replica next: its hash goes there at once.
    notifyPaired(out.name)
  }
  return out
}

/** What a revoke by hash did: removed `name`; nothing was here (done); or not done, ask again (`refused`). */
export type RevokeByHashOutcome = { name: string; refused: false } | { name: null; refused: boolean }

/**
 * Revoke the pairing whose token hashes to `tokenHash`, the way any revoke
 * does (revokePairing: its listeners run and its push rows go). Returns the
 * revoked name, or null when nothing was removed (revokeAdopted says whether
 * that is "not here", which is done, or a refusal, which is not).
 */
export async function revokeAdoptedByHash(tokenHash: unknown): Promise<string | null> {
  return (await revokeAdopted(tokenHash)).name
}

/**
 * `revokeAdoptedByHash`, with the refusal and the push outcome for a caller
 * that reports them. Never a machine credential, and never the pairing with
 * the owner's rights (device-actor.ts hasOwnerRights: on a companion that is
 * the Mac itself, and removing it would cut the Mac's git sync and bridge; on
 * the Mac, the rule of the builds before owners were recorded, the pairing that
 * owns machine credentials there). A pairing that is not here is done once its
 * hash is recorded as revoked, so it cannot arrive later. Everything else is not
 * done and says so (`refused`), so the box that asked asks again: a pairing this
 * box keeps, a removal or a record that could not be written, an auth.json that
 * does not read.
 */
export async function revokeAdopted(tokenHash: unknown): Promise<RevokeAnswer> {
  if (!isTokenHash(tokenHash)) throw new AdoptionError('token_hash must be 64 lowercase hex characters')
  const reg = await readDeviceRegistry()
  const record = reg.devices.find((d) => d.tokenHash === tokenHash)
  if (!record) return revokeAbsent(tokenHash)
  if (record.kind === 'machine' || hasOwnerRights(reg, record, isCompanion())) {
    log.web.warn('device-adoption: a revoke by hash was refused: that pairing is not a twin this box may remove', {
      name: record.name, machine: record.kind === 'machine',
    })
    return { name: null, refused: true, push: null }
  }
  // Hash-guarded: a re-pairing of the same name in between is a different pairing.
  // `fromTwin`: the box asking is the one holding the other copy, and it removed its own.
  let out: Awaited<ReturnType<typeof revokePairing>>
  try {
    out = await revokePairing(record.name, { tokenHash, fromTwin: true })
  } catch (err) {
    log.web.warn('device-adoption: could not remove a pairing the other box revoked', { name: record.name, error: errorText(err) })
    return ASK_AGAIN
  }
  // Gone since the read above, or auth.json stopped reading: only the locked look can say which.
  if (!out.revoked) return revokeAbsent(tokenHash)
  log.web.info('device-adoption: twin pairing revoked', { name: record.name, adoptedFrom: record.adoptedFrom ?? null })
  return { name: record.name, refused: false, push: out.push }
}

type RevokeAnswer = RevokeByHashOutcome & { push: PushRevokeOutcome | null }

/**
 * Not done, for a passing reason. An answer and not an error: a companion from before 2026-12-31
 * took an error over the bridge for a final answer and never asked again.
 */
const ASK_AGAIN: RevokeAnswer = { name: null, refused: true, push: null }

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** No pairing here has the hash: done once it is recorded as revoked, else the other box asks again. */
async function revokeAbsent(tokenHash: string): Promise<RevokeAnswer> {
  let noted: Awaited<ReturnType<typeof recordRevokedUnlessPaired>>
  try {
    noted = await recordRevokedUnlessPaired(tokenHash)
  } catch (err) {
    log.web.warn('device-adoption: could not record a pairing the other box revoked', { error: errorText(err) })
    return ASK_AGAIN
  }
  // Its copy landed since the caller looked.
  if (noted === 'paired') return revokeAdopted(tokenHash)
  return noted === 'recorded' ? { name: null, refused: false, push: null } : ASK_AGAIN
}
