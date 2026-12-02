/**
 * A setup's read of the witnesses it picked, before anything is saved (setup-run.ts SetupDeps.readWitnesses): what each
 * holds, read the ways this server's first lead will take, so a save never writes witnesses its first setup would
 * refuse (witness-wire.ts setupAllowed: every other witness reached, and holding nothing).
 *
 * The ways: the companion's direct door, and a host's witness over the door that host dialed into this server (a
 * registered reach). Never the daemon link (it describes this Walnut to the host as its leader) nor the relay (no key
 * proves an absence over it). No key is kept: the direct door needs one to answer at all, so the read sends a
 * throwaway one; a witness that holds nothing says so (`no_witness_here`) before any key check, and one that keeps a
 * key of an earlier setup does not answer it, which counts as unreached.
 */
import crypto from 'node:crypto'
import { DEFAULT_PERMIT_PARAMS } from '../permit/types.js'
import { permitHolderId } from './machine-id.js'
import { openPermitClient, readStanding } from './permit-ops.js'
import type { SetupWitness } from './setup-plan.js'
import type { RemoteWitnessPlace } from './settings.js'
import { WITNESS_REQUEST_TIMEOUT_MS, thisWalnutId, type RemoteCall } from './witness-transport.js'
import { seenOf, sightingsOf } from './witness-setup.js'
import { SETUP_READ_WAIT_MS } from './witness-init.js'
import type { WitnessSeen } from './witness-wire.js'

type DialedCall = (method: string, path: string, body: unknown, timeoutMs: number) => Promise<{ status: number; body: unknown }>

/** A host's witness over the door that host dialed into this server, and no other way. */
export function dialedDoorCall(dialed: (host: string) => DialedCall | null, walnutId: string, timeoutMs = WITNESS_REQUEST_TIMEOUT_MS): RemoteCall {
  return (place, path, body, done) => {
    const call = (place.host ? dialed(place.host) : null) ?? (place.machine ? dialed(place.machine) : null)
    if (!call) { done(null); return }
    let gone = false
    void call('POST', path, 'walnutId' in body && body.walnutId ? body : { ...body, walnutId }, timeoutMs)
      // A host that does not allow the route on its door (an older service) gave no answer.
      .then((r) => (r.status === 403 && (r.body as { error?: unknown } | null)?.error === 'not_callable' ? null : r), () => null)
      .then((r) => { if (!gone) done(r) })
    return () => { gone = true }
  }
}

/** `o`: stand-ins for a test (the direct door's call, the dialed doors, this Walnut's id). */
export async function readPickedWitnesses(entries: readonly SetupWitness[], o: { waitMs?: number; direct?: RemoteCall; dialed?: (host: string) => DialedCall | null; walnutId?: string } = {}): Promise<Array<{ id: string; seen: WitnessSeen }>> {
  const dialed = o.dialed ?? (await import('../../session-channel/host-door.js')).dialedHostCall
  const walnutId = o.walnutId ?? await thisWalnutId()
  const places: RemoteWitnessPlace[] = entries.map((e) => ('url' in e ? { id: e.id, url: e.url, key: crypto.randomBytes(32).toString('hex') } : { id: e.id, machine: e.machine, host: e.host }))
  const h = openPermitClient(`${permitHolderId() ?? 'unknown'}-setup-reader`, places, DEFAULT_PERMIT_PARAMS, undefined, {
    ways: ['direct', 'link'], walnutId, remote: dialedDoorCall(dialed, walnutId), ...(o.direct ? { direct: o.direct } : {}),
  })
  const waitMs = o.waitMs ?? SETUP_READ_WAIT_MS
  try {
    const r = await readStanding(h, waitMs, places.length)
    const sightings = sightingsOf(r.replies, r.absent)
    return places.map((p) => ({ id: p.id, seen: seenOf(sightings.find((s) => s.witness === p.id)) }))
  } finally {
    h.client.stop('the setup read closed')
  }
}
