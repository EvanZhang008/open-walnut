/**
 * What Settings > Remote Hosts shows of the switchable leader (GET /api/leader-hosts, web/routes/leader-hosts.ts):
 * which machine is the main Walnut and which keeps its standby copy, how far behind that copy is and how its batch
 * under way stands, how the witnesses answer this machine, which host rows a switch could go to, and the readiness
 * check running or last run. Facts only: the window writes the words (web/src/.../leader/leader-hosts-model.ts).
 *
 * Off (the experiment switchable_leader off): `{ on: false }` and nothing else is read, so the page stays as it is.
 * The witnesses are read at most every WITNESS_READ_MS (a read is a round to each witness, serialised with the
 * permission's own renews), each read within its deadline; a read that fails keeps the last one with its error.
 */
import { withDeadline } from '../../../lib/with-deadline.js'
import type { CopyState } from '../../standby/copy-state.js'
import type { ReadinessCheckState } from './readiness.js'
import type { LeaderSwitchSettings, WitnessPlace } from './settings.js'
import { machineOfHost } from '../../hosts/own-host-row.js'
import { hostOfMachine } from './switch-facts.js'

/** How often the witnesses are read for the page at most, and how long one read may take. */
export const WITNESS_READ_MS = 15_000
const WITNESS_DEADLINE_MS = 3_000

export interface WitnessFacts {
  answered: number
  of: number
  need: number
  /** Witnesses holding this server's own record. */
  naming: number
  /** Witnesses that did not confirm this machine in the last read, with when they last did (ms, null: not since this server started). */
  unconfirmed: Array<{ id: string; since: number | null }>
  /** When the read was made (ms), and why the last one failed (the read before it stands). */
  at: number
  error?: string
}

export interface WitnessPlaceFacts {
  id: string
  /** The Remote Hosts row it is kept by (a hosts alias), when the config names one. */
  host?: string
  /** Kept by this machine itself. */
  here?: boolean
  /** Reached at a direct door (the host name of its url), and how many other witnesses are relayed through it. */
  doorHost?: string
  relays?: number
  /** Its door is the paired Cloud companion's. */
  companion?: true
}

export interface HostRoleFacts {
  /** The machine of leader_switch.machines this row is, when one is. */
  machine?: string
  role: 'standby' | null
  /** A switch could go to this row: it keeps the standby copy and is a machine of the switch. */
  switchTarget: boolean
}

export interface LeaderHostsFacts {
  on: boolean
  /** This caller may start a check, a switch or a change here (the person at this machine); else the page is read only. */
  canAct?: boolean
  at?: number
  /** leader_switch read from config.yaml: ok, or why not. */
  section?: {
    ok: boolean; problem?: string; relayCommit: boolean; takeover: { afterS: number; maxBehindS: number } | null
    /** Why a window may not turn the automatic takeover on (takeover-window.ts), or null. */
    takeoverRefusal: import('./takeover-window.js').TakeoverWindowRefusal | null
    /** What the standby's copy has of the takeover's wait and limit (takeover-limits.ts), while it is on. */
    takeoverInUse?: import('./takeover-limits.js').TakeoverInUse | null
  }
  /** This server: its machine id, whether it is the main Walnut, and its permission. */
  /** `host`: this machine's own host row, when the config has one (the new leader after a switch is a host of the old one's
   * config); `atCaller`: the caller sits at this machine (false through the old leader's console, a phone, a browser elsewhere). */
  here?: { machine: string | null; name: string; host?: string | null; label?: string | null; atCaller?: boolean; leads: boolean; permit: { state: string; mayAct: boolean; remainingMs: number; /** The machine the witnesses named when this server lost the permission. */ lostTo?: string } | null }
  /** The standby copy (null: standby.dir not set), with how far behind it is by this server's clock. */
  standby?: (CopyState & { behindS: number | null }) | null
  witnesses?: WitnessFacts | null
  witnessPlaces?: WitnessPlaceFacts[]
  hosts?: Record<string, HostRoleFacts>
  check?: ReadinessCheckState | null
  /** A setup from Settings (setup-facts.ts): its record, the restart, and before one, the places a witness may be kept. */
  setup?: import('./setup-facts.js').SetupView
  /** The switch from this home (window-switch.ts), and whether the window offers one to the last check's host. */
  switch?: (import('./window-switch.js').WindowSwitchFacts & { host: string | null }) | null
  switchOffer?: { host: string; refusal: { code: string; why: string } | null } | null
  switchResume?: { host: string; refusal: { code: string; why: string } | null } | null
  /** A follower's answer while the leader is away: the standby watch's newest note at this server's witness (watch-view.ts). */
  away?: import('./watch-view.js').AwayFacts
  /** The automatic takeover that made this home the leader, while it is the last change of leader (takenOverOf). */
  takenOver?: TakenOverFacts | null
  /** While a switch runs from this home: each host row it needs (switch-host-needs.ts), whose edits the server refuses. */
  switchNeeds?: import('./switch-host-needs.js').HostNeeds | null
  /** The last stop of the standby copy asked in this process (standby-stop.ts), or null. */
  standbyStop?: import('./standby-stop.js').StandbyStopResult | null
  /** The automatic takeover's last read back after this server turned it off (standby-stop.ts lastTakeoverOff). */
  takeoverOff?: import('./standby-stop.js').TakeoverOffResult | null
  /** The confirm's lists for the last ready check's host (switch-plan.ts), for a caller who may start a switch. */
  switchPlan?: import('./switch-plan.js').SwitchPlanFacts | null
  /** On the new leader: the switch by hand that made it lead, for SWITCHED_SHOWN_MS (switch-plan.ts). */
  switched?: import('./switch-plan.js').SwitchedFacts | null
}

/** An automatic takeover this home led after (takeover-job.ts TakeoverRecord), as the page says it. */
export interface TakenOverFacts {
  id: string
  from: string
  to: string
  /** When this machine led (ISO), and the moment its copy stops at, by the old leader's clock (ISO, '' unknown). */
  ledAt: string
  takenAt: string
  behindAtMostMs?: number
  /** A person took over past the copy's proof (walnut leader takeover --accept-behind). */
  byHand: boolean
}

/** How long the page says the takeover after it led: the old leader's tail may need the person for days. */
export const TAKEN_OVER_SHOWN_MS = 7 * 86_400_000

/**
 * The takeover the page says, or null: the last switch this home committed (records.ts history) is a takeover that made
 * `machine` the leader, it led, and it led under TAKEN_OVER_SHOWN_MS ago. A later switch (back, or to a third machine)
 * ends it.
 */
export function takenOverOf(o: { history: Array<{ switchId: string; to: string }>; takeovers: Array<{ id: string; from: string; to: string; ledAt?: string; takenAt: string; behindAtMostMs?: number; acceptedBehind?: true }>; machine: string | null; now: number }): TakenOverFacts | null {
  const last = o.history.at(-1)
  if (!last || !o.machine || last.to !== o.machine) return null
  const t = o.takeovers.find((r) => r.id === last.switchId && r.to === o.machine && r.ledAt)
  if (!t?.ledAt || !(o.now - Date.parse(t.ledAt) < TAKEN_OVER_SHOWN_MS)) return null
  return { id: t.id, from: t.from, to: t.to, ledAt: t.ledAt, takenAt: t.takenAt, ...(t.behindAtMostMs !== undefined ? { behindAtMostMs: t.behindAtMostMs } : {}), byHand: !!t.acceptedBehind }
}


export function hostRoles(o: { aliases: readonly string[]; standbyHost: string | null; settings: LeaderSwitchSettings | null }): Record<string, HostRoleFacts> {
  const out: Record<string, HostRoleFacts> = {}
  for (const alias of o.aliases) {
    const machine = machineOfHost(o.settings, alias)
    const standby = o.standbyHost === alias
    out[alias] = { ...(machine ? { machine } : {}), role: standby ? 'standby' : null, switchTarget: standby && !!machine }
  }
  return out
}

/** A machine of leader_switch.machines as its row in `hosts` (its host_key, else its id), when this config has that row. */
export function rowOfMachine(settings: LeaderSwitchSettings | null, hosts: Record<string, unknown> | null | undefined): (machine: string) => string | undefined {
  return (machine) => {
    const alias = hostOfMachine(settings, machine)
    return hosts && Object.prototype.hasOwnProperty.call(hosts, alias) ? alias : undefined
  }
}

/**
 * Each witness by where it is kept; `companionHost` is the paired Cloud companion's door host (null: not paired).
 * A witness another machine of the set keeps is named by that machine's row (`rowOf`) when its place names no host:
 * after a switch, the old leader's own witness is its row here, never its door (which may be the companion's relay).
 */
export function witnessPlaceFacts(places: readonly WitnessPlace[], here: string | null, companionHost: string | null = null, rowOf?: (machine: string) => string | undefined): WitnessPlaceFacts[] {
  return places.map((w) => {
    if ('dir' in w) return { id: w.id, here: true }
    let doorHost: string | undefined
    try { doorHost = w.url ? new URL(w.url).hostname : undefined } catch { /* no door */ }
    const relays = places.filter((v) => !('dir' in v) && v.relay === w.id).length
    const host = w.host ?? (here && w.machine && w.machine !== here ? rowOf?.(w.machine) : undefined)
    return { id: w.id, ...(host ? { host } : {}), ...(here && w.machine === here ? { here: true } : {}), ...(doorHost ? { doorHost } : {}), ...(relays ? { relays } : {}), ...(doorHost && doorHost === companionHost ? { companion: true as const } : {}) }
  })
}

/** How far behind the copy is (s), by the moment of the batch it holds; null when it holds none. */
export function behindSeconds(copy: CopyState | null, now: number): number | null {
  const at = copy?.held?.takenAt ? Date.parse(copy.held.takenAt) : NaN
  return Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 1000)) : null
}

/** The witnesses' last read for the page, and when each last confirmed this machine (in memory). */
interface WitnessCache { facts: WitnessFacts | null; triedAt: number; reading: Promise<void> | null; confirmedAt: Map<string, number> }
const cache: WitnessCache = { facts: null, triedAt: 0, reading: null, confirmedAt: new Map() }

/** Tests: forget the cached read. */
export function resetWitnessCacheForTests(): void {
  cache.facts = null
  cache.triedAt = 0
  cache.reading = null
  cache.confirmedAt.clear()
}

type WitnessRead = { answered: number; of: number; sightings: ReadonlyArray<{ witness: string; absent?: true }>; behind?: string[]; leading: boolean }

/**
 * The witnesses as this server reads them, read anew at most every WITNESS_READ_MS, a failed read too (one read at a
 * time, held until the permission's own read settles, since it waits in the permission's queue beside its renewals: a
 * caller meanwhile gets the last one). `read` is the permission runtime's (runtime.ts readWitnesses). The first read
 * is waited for up to WITNESS_DEADLINE_MS; one that answers later still lands.
 */
export async function witnessFacts(read: () => Promise<WitnessRead>, list: readonly string[], now = Date.now()): Promise<WitnessFacts | null> {
  const need = Math.floor(list.length / 2) + 1
  const failed = (error: string) => {
    cache.facts = cache.facts ? { ...cache.facts, error } : { answered: 0, of: list.length, need, naming: 0, unconfirmed: list.map((id) => ({ id, since: cache.confirmedAt.get(id) ?? null })), at: now, error }
  }
  if (now - cache.triedAt >= WITNESS_READ_MS && !cache.reading) {
    cache.triedAt = now
    cache.reading = read().then((r) => {
      const answeredIds = new Set(r.sightings.filter((x) => !x.absent).map((x) => x.witness))
      const behind = new Set(r.leading ? r.behind ?? [] : list)
      const confirmed = list.filter((id) => answeredIds.has(id) && !behind.has(id))
      for (const id of confirmed) cache.confirmedAt.set(id, now)
      cache.facts = {
        answered: r.answered, of: r.of, need, naming: confirmed.length, at: now,
        unconfirmed: list.filter((id) => !confirmed.includes(id)).map((id) => ({ id, since: cache.confirmedAt.get(id) ?? null })),
      }
    }, (err: unknown) => failed(err instanceof Error ? err.message : String(err))).finally(() => { cache.reading = null })
  }
  // The first read is waited for; later ones run beside the page's answer.
  if (!cache.facts && cache.reading) {
    await withDeadline(cache.reading, WITNESS_DEADLINE_MS, () => { if (!cache.facts) failed(`the witnesses did not answer within ${WITNESS_DEADLINE_MS / 1000} s`) })
  }
  return cache.facts ? { ...cache.facts, unconfirmed: cache.facts.unconfirmed.map((u) => ({ ...u })) } : null
}
