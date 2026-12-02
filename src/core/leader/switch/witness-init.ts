/**
 * Set up the witnesses kept by machines, through this leader server's own permit (POST /api/leader/witnesses/init, and
 * a setup from Settings once Walnut restarted: setup-run.ts). Before this server leads it opens no link that describes
 * this Walnut to a host as its leader: its first setups go only where that needs none (its own machine's witness, a
 * registered reach, the companion's lane). Once it leads, records exist: a witness still missing is added through the
 * permit core's list change, over its link (docs/reference/leader-switch.md, "Setup only from nothing" and "A witness
 * that joins later").
 */
import { WALNUT_HOME } from '../../../constants.js'
import { currentLeaderPermit } from './boot.js'
import { witnessRoot } from './machine-id.js'
import { isLocalWitness, isRemoteWitness, readHomeSwitchConfig } from './settings.js'
import { setUpCompanionWitness } from './witness-direct.js'
import { setUpRemoteWitnesses, type WitnessSetupReport } from './witness-setup.js'
import { hostLinkCall, thisWalnutId } from './witness-transport.js'

/** How long the setup's read of the witnesses waits for one that has not answered yet. */
export const SETUP_READ_WAIT_MS = 10_000

export type WitnessInitAnswer = { ok: boolean; results: WitnessSetupReport[] } | { ok: false; why: string }

/** The remote witnesses' setup, as the route answers it. */
export async function initRemoteWitnesses(home: string = WALNUT_HOME): Promise<WitnessInitAnswer> {
  const p = currentLeaderPermit()
  if (!p || p.trial) return { ok: false, why: 'this server is not running the write permission (start it as the leader with the experiment and leader_switch set)' }
  const cfg = readHomeSwitchConfig(home)
  if (!cfg.settings) return { ok: false, why: cfg.problem ?? 'no leader_switch section' }
  const list = cfg.settings.witnesses.map((w) => w.id)
  const walnutId = await thisWalnutId()
  // The ways and keys init just wrote, for this server's own permit client: only the same fixed list (ids and order).
  if (!p.runtime.setWitnessPlaces(cfg.settings.witnesses)) {
    return { ok: false, why: 'leader_switch.witnesses names other witnesses than this server started with: restart the leader server, then run this again' }
  }
  // The setup's evidence: a witness not heard from in time counts as unreached and stops a first setup, so this read
  // waits longer than a status read (a first TLS handshake to a door, a busy link); it ends once every witness answered.
  const seen = await p.runtime.readWitnesses(SETUP_READ_WAIT_MS)
  const runtime = p.runtime
  // Read live at each call: a link opens only while this server leads.
  const leading = () => runtime.status().state === 'leading'
  const results = await setUpRemoteWitnesses({
    places: cfg.settings.witnesses.filter(isRemoteWitness), list, walnutId, sightings: seen.sightings, here: { machineId: p.machine, root: witnessRoot() },
    call: hostLinkCall({ daemonLink: leading }),
    companion: (w, evidence, join) => setUpCompanionWitness(w, list, walnutId, evidence, undefined, join),
    ...(leading() ? { join: { current: () => runtime.witnessList(), change: (next: string[]) => runtime.changeWitnessList(next), generation: () => runtime.joinGeneration() } } : {}),
  })
  return { ok: results.every((r) => r.ok), results }
}

/**
 * Everything `walnut leader witnesses init` does, in this server's process: mint the keys a witness kept by a machine
 * lacks (config.yaml, only on the leader), set up the witnesses of this computer's own directories, then the remote ones.
 */
export async function initAllWitnesses(home: string = WALNUT_HOME): Promise<WitnessInitAnswer> {
  const cfg = readHomeSwitchConfig(home)
  if (!cfg.settings) return { ok: false, why: cfg.problem ?? 'no leader_switch section' }
  const p = currentLeaderPermit()
  if (!p || p.trial) return { ok: false, why: 'this server is not running the write permission yet: restart Walnut first' }
  const { mintWitnessKeys } = await import('./witness-keys.js')
  await mintWitnessKeys(home)
  const after = readHomeSwitchConfig(home)
  if (!after.settings) return { ok: false, why: after.problem ?? 'no leader_switch section' }
  const local = after.settings.witnesses.filter(isLocalWitness)
  if (local.length) (await import('./local-witnesses.js')).setUpLocalWitnesses(local, after.settings.witnesses.map((w) => w.id))
  if (!after.settings.witnesses.some(isRemoteWitness)) return { ok: true, results: [] }
  return initRemoteWitnesses(home)
}
