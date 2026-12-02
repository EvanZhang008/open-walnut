/**
 * What the witnesses of a setup from Settings hold, read the ways this server's first lead takes, so a save never
 * writes witnesses its first setup would refuse (witness-wire.ts setupAllowed: every other witness reached, and holding
 * nothing), and an undo never leaves a witness of this Walnut behind (setup-follow.ts).
 *
 * The ways: the companion's direct door, and a host's witness over the door that host dialed into this server (a
 * registered reach). Never the daemon link (it describes this Walnut to the host as its leader) nor the relay (no key
 * proves an absence over it). Before a save no key exists: the direct door needs one to answer at all, so the read sends
 * a made-up one; a witness that holds nothing says so (`no_witness_here`) before any key check, and one that keeps a key
 * of an earlier setup does not answer it, which counts as unreached. An undo reads with the keys the setup minted.
 */
import crypto from 'node:crypto'
import { DEFAULT_PERMIT_PARAMS } from '../permit/types.js'
import { permitHolderId } from './machine-id.js'
import { openPermitClient, readStanding } from './permit-ops.js'
import type { SetupWitness } from './setup-plan.js'
import type { RemoteWitnessPlace } from './settings.js'
import { WITNESS_REQUEST_TIMEOUT_MS, thisWalnutId, type RemoteCall } from './witness-transport.js'
import { witnessSeenOf, sightingsOf } from './witness-setup.js'
import { SETUP_READ_WAIT_MS } from './witness-init.js'
import type { WitnessSeen } from './witness-wire.js'

type DialedCall = (method: string, path: string, body: unknown, timeoutMs: number) => Promise<{ status: number; body: unknown }>

/** One witness as read: what it holds, and for one not reached, why in words when its answer said. */
export interface WitnessRead { id: string; seen: WitnessSeen; why?: string }

export interface ReadOptions { waitMs?: number; direct?: RemoteCall; dialed?: (host: string) => DialedCall | null; walnutId?: string }

/** A host's witness over the door that host dialed into this server, and no other way. */
export function dialedDoorCall(dialed: (host: string) => DialedCall | null, walnutId: string, timeoutMs = WITNESS_REQUEST_TIMEOUT_MS): RemoteCall {
  return (place, path, body, done) => {
    const call = (place.host ? dialed(place.host) : null) ?? (place.machine ? dialed(place.machine) : null)
    if (!call) { done(null); return }
    let gone = false
    void call('POST', path, 'walnutId' in body && body.walnutId ? body : { ...body, walnutId }, timeoutMs)
      .then((r) => r, () => null)
      .then((r) => { if (!gone) done(r) })
    return () => { gone = true }
  }
}

/** Why a witness that refused a read did, in words (its last refusal); null for one that never answered. */
export function refusalWords(status: number | undefined, error: string | undefined): string | null {
  if (status === undefined) return null
  if (status === 403 && error === 'not_callable') return 'its Walnut service does not answer witness calls (an older version, or the experiment Switchable leader off there)'
  if (status === 404 && error === 'not_a_witness') return 'its door keeps no witness this read may see (the experiment Switchable leader off there, or a witness of this Walnut under another key)'
  if (status === 403 && error === 'not_this_walnut') return 'its Walnut service follows another Walnut'
  if (status === 503 && error === 'no_walnut_id') return 'its Walnut service does not know yet which Walnut it follows'
  return `it answered ${status}${error ? ` ${error}` : ''}`
}

/** Read `places` (each one's own key, if any) and classify each witness. */
export async function readWitnessPlaces(places: RemoteWitnessPlace[], o: ReadOptions = {}): Promise<WitnessRead[]> {
  const dialed = o.dialed ?? (await import('../../session-channel/host-door.js')).dialedHostCall
  const walnutId = o.walnutId ?? await thisWalnutId()
  const refused = new Map<string, { status?: number; error?: string }>()
  const h = openPermitClient(`${permitHolderId() ?? 'unknown'}-setup-reader`, places, DEFAULT_PERMIT_PARAMS, undefined, {
    ways: ['direct', 'link'], walnutId, remote: dialedDoorCall(dialed, walnutId), ...(o.direct ? { direct: o.direct } : {}),
    onDrop: (why, d) => { if (why === 'bad-status') refused.set(d.witness, { ...(d.status !== undefined ? { status: d.status } : {}), ...(d.error ? { error: d.error } : {}) }) },
  })
  try {
    const r = await readStanding(h, o.waitMs ?? SETUP_READ_WAIT_MS, places.length)
    const sightings = sightingsOf(r.replies, r.absent)
    return places.map((p) => {
      const seen = witnessSeenOf(sightings.find((s) => s.witness === p.id))
      const why = seen === 'unreached' ? refusalWords(refused.get(p.id)?.status, refused.get(p.id)?.error) : null
      return { id: p.id, seen, ...(why ? { why } : {}) }
    })
  } finally {
    h.client.stop('the setup read closed')
  }
}

/** Before a save: the picked witnesses, with no key kept (the companion's door gets a made-up one). */
export function readPickedWitnesses(entries: readonly SetupWitness[], o: ReadOptions = {}): Promise<WitnessRead[]> {
  return readWitnessPlaces(entries.map((e) => ('url' in e ? { id: e.id, url: e.url, key: crypto.randomBytes(32).toString('hex') } : { id: e.id, machine: e.machine, host: e.host })), o)
}
