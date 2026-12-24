/**
 * Mac side of POST /bridge/ingest (src/web/routes/bridge-ingest.ts): the lane
 * that carries projection and transcript uploads to the cloud companion over
 * short HTTPS requests instead of the daemon's long-lived bridge socket.
 *
 * The rule that matters is what a failure does. A network error, a timeout or a
 * 5xx is 'failed', and the caller must NOT retry the same bytes on the bridge:
 * the field failure this lane exists for damages upload bytes in transit, and
 * the bridge is the one connection whose loss costs the phone everything at
 * once. A request whose connection broke under it (that damage, seen as a TLS
 * error or a reset) goes again on this lane, on a fresh connection, at most
 * twice more; anything else waits for the self-heal sweep. Only a replica that does
 * not have the route (404/405, older code) or refuses the credential (401/403)
 * answers 'unsupported', which sends the payload down the legacy bridge lane and
 * rests this lane for UNSUPPORTED_BACKOFF_MS.
 *
 * Bodies are gzip'd off the event loop (libuv pool): the 1.6MB task list is
 * ~150KB on the wire, ten times fewer bytes exposed to the same damage.
 */

import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { log } from '../logging/index.js'
import { fetchErrorCode, fetchErrorDetail, fetchErrorText, isFetchAbort } from '../lib/fetch-error.js'
import { awakeTimeoutSignal } from '../lib/awake-deadline.js'
import { thisMachine } from './own-machine.js'
import { answered, noteRoundFailure, noteRoundReached, noteWriteTaken } from './replication/round-outage.js'
import { SEND_WITHDRAWN, type SendLeave } from './replication/send-withdrawn.js'
import { DISK_FULL_ERROR, DISK_FULL_STATUS } from './replication/disk-full.js'
import { accountDoorsGuarded, assertOutwardDoor, outwardDoorRefusal } from './leader/switch/doors.js'
import {
  CompanionPairingUnreadable, _resetCompanionEndpointForTesting, forgetCompanionEndpoint, ingestUrlFromBridgeUrl,
  resolveCompanionEndpoint as resolveEndpoint, type CompanionEndpoint,
} from './companion-endpoint.js'

const gzip = promisify(zlib.gzip)
/** The outage scope of this lane's pushes (round-outage.ts): its lines read `cloud ingest: ...`. */
const INGEST_SCOPE = 'cloud ingest'

/**
 * 'unread': delivered, and the companion said it no longer reads this payload (a
 * session projection once it lists sessions from its copy, stage 2c of
 * docs/plan/walnut-companion-unified-replica.md): the caller stops pushing it there.
 */
export type CloudIngestOutcome = 'sent' | 'unread' | 'failed' | 'unsupported'

const INGEST_TIMEOUT_MS = 30_000
const UNSUPPORTED_BACKOFF_MS = 10 * 60_000
let timeoutMs = INGEST_TIMEOUT_MS
let unsupportedUntil = 0

/** The ingest URL for a bridge URL (companion-endpoint.ts). */
export { ingestUrlFromBridgeUrl }

let unreadableNotedAt = 0

/**
 * The companion's endpoint, 'none' when none is set up, or the failed read of its pairing
 * (companion-endpoint.ts): a lane that cannot read it fails for now and never says "none",
 * which would park the work as if no companion existed (2026-11-28). One info line a minute.
 */
const isAddress = (ep: CompanionEndpoint | 'none' | CompanionPairingUnreadable): ep is CompanionEndpoint =>
  ep !== 'none' && !(ep instanceof CompanionPairingUnreadable)

async function endpointOrWhy(): Promise<CompanionEndpoint | 'none' | CompanionPairingUnreadable> {
  try {
    return (await resolveEndpoint()) ?? 'none'
  } catch (err) {
    const why = err instanceof CompanionPairingUnreadable ? err : new CompanionPairingUnreadable(err)
    if (Date.now() - unreadableNotedAt > 60_000) {
      unreadableNotedAt = Date.now()
      log.session.info('cloud ingest: the companion pairing could not be read; trying again on the next call', { error: why.message })
    }
    return why
  }
}

function unreadAnswer(text: string): boolean {
  try {
    return (JSON.parse(text) as { unread?: unknown } | null)?.unread === true
  } catch {
    return false
  }
}

/** Is the lane worth trying right now (no known refusal in the last 10 minutes)? */
export function cloudIngestResting(): boolean {
  return Date.now() < unsupportedUntil
}

/**
 * POST one cache payload. `dataJson` is the payload already serialized (the
 * caller hashed and sized exactly these bytes). Never rejects.
 *
 * The rest is checked again once a slot is ours: pushes queued behind the
 * in-flight cap when a 401 lands must not go out. On the companion every wrong
 * token is a strike on the caller's IP (10 in 60s = 429 for everything from it,
 * the phone behind the same NAT and the daemon's bridge re-dial included), and a
 * queued burst used to deliver 11 of them. Now at most MAX_IN_FLIGHT per rest.
 */
export async function postToCloudIngest(
  kind: 'projection-upsert' | 'transcript-upsert',
  dataJson: string,
): Promise<CloudIngestOutcome> {
  // The outward door: a machine without the write permission uploads nothing (its copy may be
  // behind the leader's). 'failed', never 'unsupported' (that would send it down the bridge):
  // the self-heal sweep of a server that may send carries it.
  if (accountDoorsGuarded() && outwardDoorRefusal('companion-upload', kind)) return 'failed'
  if (cloudIngestResting()) return 'unsupported'
  const ep = await endpointOrWhy()
  if (ep === 'none') return 'unsupported' // no companion configured: the legacy lane decides
  if (ep instanceof CompanionPairingUnreadable) return 'failed' // the self-heal sweep carries it
  await acquireSlot()
  const started = Date.now()
  let status = 0
  try {
    if (cloudIngestResting()) return 'unsupported' // refused while this one waited for a slot
    const body = await gzip(Buffer.from(`{"kind":${JSON.stringify(kind)},"data":${dataJson}}`, 'utf8'))
    // An upsert is idempotent, so one whose connection broke under it goes again
    // on a fresh one (brokenInTransit): never after a refused connection, a DNS
    // miss or the deadline, which a retry seconds later would only repeat.
    const res = await sendStep(() => fetch(ep.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ep.token}`,
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    }), brokenInTransit)
    status = res.status
    if (answered(res)) noteRoundReached(log.session, INGEST_SCOPE, ep.url)
    // Read whole (it also releases the socket): a few bytes of JSON.
    const answer = await res.text().catch(() => '')
    // The disk state is the companion's, named as every other round names it (one gauge per box).
    if (res.ok) {
      noteWriteTaken(log.session, INGEST_SCOPE, 'companion')
      return unreadAnswer(answer) ? 'unread' : 'sent'
    }
    if (status === 404 || status === 405 || status === 401 || status === 403) {
      unsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      forgetCompanionEndpoint() // a refused token may be re-minted before the lane is tried again
      log.session.info('cloud ingest: lane unavailable, using the bridge for 10 minutes', { kind, status })
      return 'unsupported'
    }
    // A companion whose disk takes no new file: one standing state, not a warn per push.
    if (status === DISK_FULL_STATUS) {
      noteRoundFailure(log.session, INGEST_SCOPE, 'companion', DISK_FULL_ERROR, { kind, status, url: ep.url }, { message: 'cloud ingest: push failed' })
      return 'failed'
    }
    log.session.warn('cloud ingest: push refused', { kind, status, ms: Date.now() - started })
    return 'failed'
  } catch (err) {
    // A companion this Mac cannot reach (no DNS, no route, nothing listening) is
    // a wait: one info line when it starts and one when it answers again, never
    // a warn per push (2026-11-17: the Mac's DNS was down for over an hour and
    // every projection and transcript push wrote one, 31 an hour).
    noteRoundFailure(log.session, INGEST_SCOPE, ep.url, fetchErrorDetail(err), { kind, status, ms: Date.now() - started }, { message: 'cloud ingest: push failed' })
    return 'failed'
  } finally {
    releaseSlot()
  }
}

export type CloudReplicaReply =
  | { ok: true; reply: Record<string, unknown> }
  | { ok: false; outcome: 'failed' | 'unsupported'; status?: number; error?: string; body?: Record<string, unknown> }

let replicaUnsupportedUntil = 0

/** The pooled keep-alive socket was closed by the far side just as this request
 *  went out on it (ECONNRESET / EPIPE / undici "other side closed"): no answer
 *  was read, and a fresh connection is worth one more try. Never a timeout. */
function staleSocketReset(err: unknown): boolean {
  if (!(err instanceof Error) || isFetchAbort(err)) return false
  const code = fetchErrorCode(err)
  return code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET'
}

/**
 * The connection broke while a request was on it, so the request never reached
 * the companion whole: a reset socket (staleSocketReset), or a TLS error. The
 * TLS one is the field failure (2026-10-29): some network paths damage upload
 * bytes, the far side's TLS layer fails the record's integrity check, sends a
 * `bad_record_mac` alert and closes, and bun's fetch reports that as EPROTO "The
 * TLS handshake failed" (Node: an ERR_SSL_* cause). From one Mac 3 to 10 in 100
 * requests with a 1 MB body broke this way against three unrelated TLS servers,
 * and none of 60 from another network. A fresh connection almost always gets through.
 */
function brokenInTransit(err: unknown): boolean {
  if (!(err instanceof Error) || isFetchAbort(err)) return false
  const code = fetchErrorCode(err)
  return code === 'EPROTO' || code.startsWith('ERR_SSL_') || staleSocketReset(err)
}

/** The waits before a step goes once more after its connection broke. */
const STEP_RETRY_MS = [2_000, 5_000]
let stepRetryMs = STEP_RETRY_MS

/**
 * Send an idempotent step, again on a fresh connection when one broke before an
 * answer, at most twice more: the first retry at once after a reused socket was
 * reset, else after 2 s; the second after 5 s (a 4 MB letter body sent across the
 * internet lost its connection on the first inbox copy round, 2026-10-21, as the
 * build upload's chunks did). A deadline is never sent again: the companion may
 * still be working on it. `retryable` narrows which errors go again (the ingest
 * lane: only a connection that broke, see brokenInTransit).
 */
async function sendStep(
  send: () => Promise<globalThis.Response>,
  retryable: (err: unknown) => boolean = (err) => err instanceof Error && !isFetchAbort(err),
): Promise<globalThis.Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send()
    } catch (err) {
      if (!(err instanceof Error) || isFetchAbort(err) || !retryable(err) || attempt >= stepRetryMs.length) throw err
      const wait = attempt === 0 && staleSocketReset(err) ? 0 : stepRetryMs[attempt]
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    }
  }
}

/** A request's error with the code fetch hides (src/lib/fetch-error.ts). */
const stepError = fetchErrorText

/** A companion is set up and the replica lane is not resting: worth building a manifest for. */
export async function cloudReplicaAvailable(): Promise<boolean> {
  if (Date.now() < replicaUnsupportedUntil || cloudIngestResting()) return false
  // Only an address (found, or the one found before standing in): a pairing that cannot be
  // read skips this round (a manifest built for a post that would fail costs a full one next).
  return isAddress(await endpointOrWhy())
}

/**
 * POST one step of the companion's task copy to /bridge/replica (the route
 * beside /bridge/ingest, same machine credential, same gzip) and return its
 * JSON answer. Never rejects. A companion without the route (404/405) rests
 * this lane for 10 minutes without resting the ingest lane: an older companion
 * still takes projections. A refused credential rests both.
 *
 * Both steps are idempotent (a manifest, or rows written as they are), so a
 * request whose connection broke before any answer goes out again on a fresh one
 * (sendStep) instead of failing the whole round.
 *
 * `direct` (texts a follower embeds, search-embed-leader.ts): sent at once and once, beside the uploads
 * that hold the slots. It carries a few KB, and the companion computes for up to a minute before it
 * answers: in a slot, that left the transcripts and the copies one of the two. Who may read its texts
 * was asked just before, and a slot to wait for, or a second send, would leave that answer behind.
 */
export async function postToCloudReplica(payload: Record<string, unknown>, opts: { timeoutMs?: number; direct?: boolean } & SendLeave = {}): Promise<CloudReplicaReply> {
  // The outward door: a machine without the write permission writes nothing into the companion's copy.
  const refused = accountDoorsGuarded() ? outwardDoorRefusal('companion-upload', 'replica') : null
  if (refused) return { ok: false, outcome: 'failed', error: refused }
  if (Date.now() < replicaUnsupportedUntil || cloudIngestResting()) return { ok: false, outcome: 'unsupported' }
  const ep = await endpointOrWhy()
  if (ep === 'none') return { ok: false, outcome: 'unsupported' }
  if (ep instanceof CompanionPairingUnreadable) return { ok: false, outcome: 'failed', error: ep.message }
  const url = ep.url.replace(/\/ingest$/, '/replica')
  if (!opts.direct) await acquireSlot()
  let status = 0
  try {
    const body = await gzip(Buffer.from(JSON.stringify(payload), 'utf8'))
    const send = (): Promise<globalThis.Response> => fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? timeoutMs),
    })
    if (opts.stillMay && !await opts.stillMay()) return { ok: false, outcome: 'failed', error: SEND_WITHDRAWN }
    const res = await (opts.direct ? send() : sendStep(send))
    status = res.status
    const json = await res.json().catch(() => null) as Record<string, unknown> | null
    if (res.ok && json) return { ok: true, reply: json }
    // The route is there but this one kind is not (core/replication/kind-follower.ts):
    // the kind rests on its own (kind-leader.ts), the other kinds keep going.
    if (status === 404 && json?.error === 'unknown_kind') return { ok: false, outcome: 'unsupported', status, error: 'unknown_kind' }
    // An older companion without the route: a 404, or its app shell for an unknown path.
    if (status === 404 || status === 405 || (res.ok && !json)) {
      replicaUnsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      log.session.info('cloud replica: the companion keeps no task copy yet (older build), asking again in 10 minutes', { status })
      return { ok: false, outcome: 'unsupported', status }
    }
    if (status === 401 || status === 403) {
      unsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      forgetCompanionEndpoint()
      return { ok: false, outcome: 'unsupported', status }
    }
    // The answer's own fields (a refusal names how many rows it would remove) go with it.
    return { ok: false, outcome: 'failed', status, error: typeof json?.error === 'string' ? json.error : undefined, ...(json ? { body: json } : {}) }
  } catch (err) {
    return { ok: false, outcome: 'failed', status, error: stepError(err) }
  } finally {
    if (!opts.direct) releaseSlot()
  }
}

/**
 * One command of the Mac's handover to the companion's journal (`POST
 * /bridge/journal`, web/routes/bridge-journal.ts; stage 3 of
 * docs/plan/walnut-companion-unified-replica.md): `offline.drain`, `offline.ack`
 * or `offline.blob`, answered with a daemon's reply shape. Throws when it got no
 * answer (the handover keeps the records for its next run); a refusal is the
 * answer `{ok:false, error}`. Each command is idempotent (a redrain hands out the
 * same frozen records), so a connection that broke before any answer is tried
 * again (sendStep).
 */
export async function postToCloudJournal(cmd: string, params: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<Record<string, unknown>> {
  // The outward door: a machine without the write permission drains and acks nothing (the
  // records are the leader's); the throw keeps them for the handover's next run.
  if (accountDoorsGuarded()) assertOutwardDoor('companion-upload', `journal:${cmd}`)
  if (cloudIngestResting()) throw new Error(`the companion refused ${thisMachine()}'s credential`)
  const ep = await endpointOrWhy()
  if (ep === 'none') throw new Error('no cloud companion is set up')
  if (ep instanceof CompanionPairingUnreadable) throw ep // the handover keeps the records; the next ask reads again
  const url = ep.url.replace(/\/ingest$/, '/journal')
  await acquireSlot()
  try {
    const body = await gzip(Buffer.from(JSON.stringify({ cmd, params }), 'utf8'))
    const send = (): Promise<globalThis.Response> => fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? timeoutMs),
    })
    const res = await sendStep(send)
    const json = await res.json().catch(() => null) as Record<string, unknown> | null
    if (res.status === 401 || res.status === 403) {
      unsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      forgetCompanionEndpoint()
      throw new Error(`the companion refused ${thisMachine()}'s credential (${res.status})`)
    }
    if (!json) throw new Error(`the companion answered ${res.status} without a journal answer (an older build)`)
    return json
  } finally {
    releaseSlot()
  }
}

/**
 * What one relayed approvals call met (approvals/led-relay.ts reads it): nothing left this machine
 * (`sent: false`, proven not run), the companion's answer (`body` null when it was not JSON: an
 * older build, a proxy's page), or a request that left and got no answer (`lost`: it may have run).
 */
export type CloudApprovalsReply =
  | { sent: false; why: string }
  | { sent: true; status: number; body: Record<string, unknown> | null }
  | { sent: true; lost: string }

/** A connection that was never made: the request did not leave. */
const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

/**
 * One op on an approval the cloud companion keeps (`POST /bridge/approvals`,
 * web/routes/bridge-approvals.ts): a led ask is answered, waited on, spent and withdrawn only in
 * the store that made it, so this Mac relays. Never rejects and never retries: a consume is not
 * idempotent, and the caller's own loop asks again. Outside the upload slots: a wait holds for
 * seconds and must not stand in the way of the copies.
 */
export async function postToCloudApprovals(call: Record<string, unknown>, opts: { timeoutMs: number }): Promise<CloudApprovalsReply> {
  // The outward door: a machine without the write permission relays nothing into the companion's store.
  const refused = accountDoorsGuarded() ? outwardDoorRefusal('companion-upload', `approvals:${String(call.op ?? '')}`) : null
  if (refused) return { sent: false, why: refused }
  if (cloudIngestResting()) return { sent: false, why: `the companion refused ${thisMachine()}'s credential` }
  const ep = await endpointOrWhy()
  if (ep === 'none') return { sent: false, why: 'no cloud companion is set up' }
  if (ep instanceof CompanionPairingUnreadable) return { sent: false, why: ep.message }
  try {
    const res = await fetch(ep.url.replace(/\/ingest$/, '/approvals'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(call),
      // Counted awake: a Mac that slept under the call does not cut it short on wake.
      signal: awakeTimeoutSignal(opts.timeoutMs),
    })
    const body = await res.json().catch(() => null) as Record<string, unknown> | null
    // The door checks the credential before it reads the body, and its refusal carries no `code`
    // (a store's own 403, a wrong wait token, does): nothing ran, and every lane rests as on the journal's.
    if ((res.status === 401 || res.status === 403) && typeof body?.code !== 'string') {
      unsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      forgetCompanionEndpoint()
      return { sent: false, why: `the companion refused ${thisMachine()}'s credential (${res.status})` }
    }
    return { sent: true, status: res.status, body }
  } catch (err) {
    return NEVER_CONNECTED.has(fetchErrorCode(err)) ? { sent: false, why: fetchErrorText(err) } : { sent: true, lost: fetchErrorText(err) }
  }
}

let hostReplicaUnsupportedUntil = 0

/** The companion takes the notes, memory and skills copy: set up, not resting, and not an older build. */
export async function cloudHostReplicaAvailable(): Promise<boolean> {
  if (Date.now() < hostReplicaUnsupportedUntil || cloudIngestResting()) return false
  return isAddress(await endpointOrWhy())
}

/**
 * One command of the Mac's notes, memory and skills round for the companion
 * (`POST /bridge/host-replica`, web/routes/bridge-host-replica.ts; stage 4 of
 * docs/plan/walnut-companion-unified-replica.md), answered with a daemon's reply
 * shape: `{ok:true, ...}` or `{ok:false, error, errorKind?}`. Never rejects: no
 * answer is `{ok:false}`. An older companion without the door (a 404, or its app
 * shell for an unknown path) rests this lane for 10 minutes. Each command is
 * idempotent, so a connection that broke before any answer is tried again (sendStep).
 */
export async function postToCloudHostReplica(cmd: string, params: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<Record<string, unknown>> {
  // The outward door: a machine without the write permission writes nothing into the companion's copy.
  const refused = accountDoorsGuarded() ? outwardDoorRefusal('companion-upload', `host-replica:${cmd}`) : null
  if (refused) return { ok: false, error: refused, errorKind: 'not-permitted' }
  if (Date.now() < hostReplicaUnsupportedUntil || cloudIngestResting()) return { ok: false, error: 'the companion does not take this copy now', errorKind: 'unsupported' }
  const ep = await endpointOrWhy()
  if (ep === 'none') return { ok: false, error: 'no cloud companion is set up', errorKind: 'unsupported' }
  if (ep instanceof CompanionPairingUnreadable) return { ok: false, error: ep.message }
  const url = ep.url.replace(/\/ingest$/, '/host-replica')
  await acquireSlot()
  try {
    const body = await gzip(Buffer.from(JSON.stringify({ cmd, params }), 'utf8'))
    const send = (): Promise<globalThis.Response> => fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? timeoutMs),
    })
    const res = await sendStep(send)
    const json = await res.json().catch(() => null) as Record<string, unknown> | null
    if (res.status === 401 || res.status === 403) {
      unsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      forgetCompanionEndpoint()
      return { ok: false, error: `the companion refused ${thisMachine()}'s credential (${res.status})`, errorKind: 'unsupported' }
    }
    if (res.status === 404 || res.status === 405 || !json || typeof json.ok !== 'boolean') {
      hostReplicaUnsupportedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS
      log.session.info('cloud replica: the companion keeps no notes copy yet (older build), asking again in 10 minutes', { status: res.status })
      return { ok: false, error: `the companion answered ${res.status} without a copy answer (an older build)`, errorKind: 'unsupported' }
    }
    return json
  } catch (err) {
    return { ok: false, error: stepError(err) }
  } finally {
    releaseSlot()
  }
}

/** A companion build changed: an older one's rest of the notes copy ends. */
export function forgetCloudHostReplicaRest(): void {
  hostReplicaUnsupportedUntil = 0
}

export interface CloudSessionSend {
  host: string
  sessionId: string
  message: string
  uuid: string
  markers: Array<{ message: string; messageId: string }>
  stopFence: string | null
  lostPid?: number
}

let sendCredentialRecovery: Promise<void> | null = null

export function recoverCloudSessionCredential(deadToken: string): Promise<void> {
  forgetCompanionEndpoint()
  sendCredentialRecovery ??= (async () => {
    const { getCloudRemoteCredentialsAsync } = await import('../integrations/git-sync.js')
    const cloud = await getCloudRemoteCredentialsAsync({ strict: true })
    if (cloud) {
      const { recoverMachineToken } = await import('../integrations/cloud-bridge-config.js')
      await recoverMachineToken('__local__', deadToken, cloud)
    }
  })().catch(() => {}).finally(() => { forgetCompanionEndpoint(); sendCredentialRecovery = null })
  return sendCredentialRecovery
}

/**
 * The companion's bridge base (`.../bridge`) and the machine token; null when no companion is
 * set up. Rejects with CompanionPairingUnreadable when the pairing could not be read: a caller
 * says so, never "no companion".
 */
export async function cloudSessionEndpoint(): Promise<{ url: string; token: string } | null> {
  if (sendCredentialRecovery) await sendCredentialRecovery
  const ep = await endpointOrWhy()
  if (ep instanceof CompanionPairingUnreadable) throw ep
  return ep === 'none' ? null : { url: ep.url.replace(/\/ingest$/, ''), token: ep.token }
}

export function postToCloudSessionSend(payload: CloudSessionSend): Promise<Record<string, unknown> | null> {
  return postCloudSession('/send', payload)
}

export interface CloudSessionPermission {
  host: string
  sessionId: string
  requestId: string
  allow: boolean
  message?: string
  answers?: Record<string, string>
  /** A Claude prompt's remembering choice (claude-permission-options.ts); the host's daemon maps it to the rules. */
  optionId?: string
}

export function postToCloudSessionPermission(payload: CloudSessionPermission): Promise<Record<string, unknown> | null> {
  return postCloudSession('/send/permission', payload)
}

async function postCloudSession(path: string, payload: CloudSessionSend | CloudSessionPermission): Promise<Record<string, unknown> | null> {
  // An unreadable pairing sent nothing: the proven not-sent answer, as with no companion.
  const ep = await cloudSessionEndpoint().catch(() => null)
  if (!ep) return null
  const { SendOutcomeUnknownError } = await import('../providers/delivery-failure.js')
  let body: string
  try { body = await (await import('../lib/cloud-session-payload.js')).encodeCloudSessionPayload(payload) }
  catch { return null }
  try {
    const res = await fetch(`${ep.url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(25_000),
    })
    const reply = await res.json().catch(() => null) as Record<string, unknown> | null
    if (res.ok && reply && typeof reply.ok === 'boolean') return reply
    if (res.status === 401 || res.status === 403) {
      forgetCompanionEndpoint()
      if (res.status === 401) void recoverCloudSessionCredential(ep.token)
    }
    if ([401, 403, 404, 405, 413].includes(res.status) || reply?.sent === false) return null
    throw new SendOutcomeUnknownError('The companion did not confirm the session send')
  } catch (err) {
    if (err instanceof SendOutcomeUnknownError) throw err
    throw new SendOutcomeUnknownError('The connection to the companion failed during the session send')
  }
}

/** At most MAX_IN_FLIGHT requests at once: a burst of transcript exports must
 *  not open a TLS connection per session. */
const MAX_IN_FLIGHT = 2
let inFlight = 0
const slotWaiters: Array<() => void> = []

function acquireSlot(): Promise<void> {
  if (inFlight < MAX_IN_FLIGHT) { inFlight++; return Promise.resolve() }
  return new Promise((resolve) => { slotWaiters.push(() => { inFlight++; resolve() }) })
}

function releaseSlot(): void {
  inFlight--
  slotWaiters.shift()?.()
}

/**
 * Per-key latest-wins serialization: one request in flight per key, and while
 * it runs only the NEWEST waiting payload is kept (every caller that joined the
 * wait gets that send's outcome). Two task-list exports seconds apart must never
 * land out of order, and a slow link must not queue megabytes of stale copies.
 */
type Waiting = {
  run: () => Promise<unknown>
  promise: Promise<unknown>
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}
type Lane = { running: boolean; waiting: Waiting | null }
const lanes = new Map<string, Lane>()

export function runLatestPerKey<T>(key: string, run: () => Promise<T>): Promise<T> {
  let lane = lanes.get(key)
  if (!lane) { lane = { running: false, waiting: null }; lanes.set(key, lane) }
  if (!lane.running) return drive(key, lane, run)
  if (lane.waiting) {
    lane.waiting.run = run // newest payload wins; joiners share its outcome
    return lane.waiting.promise as Promise<T>
  }
  let resolve!: (v: unknown) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej })
  lane.waiting = { run, promise, resolve, reject }
  return promise as Promise<T>
}

function drive<T>(key: string, lane: Lane, run: () => Promise<T>): Promise<T> {
  lane.running = true
  const p = (async () => run())()
  const next = (): void => {
    const w = lane.waiting
    lane.waiting = null
    if (w) {
      drive(key, lane, w.run).then(w.resolve, w.reject)
      return
    }
    lane.running = false
    if (lanes.get(key) === lane) lanes.delete(key)
  }
  p.then(next, next)
  return p
}

/** Tests only. `timeoutMs` shortens the request deadline (default 30s). */
export function _resetCloudIngestForTesting(opts: { timeoutMs?: number; stepRetryMs?: number[] } = {}): void {
  stepRetryMs = opts.stepRetryMs ?? STEP_RETRY_MS
  unsupportedUntil = 0
  replicaUnsupportedUntil = 0
  hostReplicaUnsupportedUntil = 0
  _resetCompanionEndpointForTesting()
  sendCredentialRecovery = null
  lanes.clear()
  inFlight = 0
  slotWaiters.length = 0
  timeoutMs = opts.timeoutMs ?? INGEST_TIMEOUT_MS
}
