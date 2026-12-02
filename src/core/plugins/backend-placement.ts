/**
 * Where a plugin's backend may run when it is not this server (the experiment
 * `plugin_backend_on_host`, capabilities/plugin-backends.ts): the leader's own rules, pure. The
 * person picks the machine with the plugin's one "Runs on" setting (`plugin_jobs.<id>.run_on`,
 * config-manager.ts setPluginJobsRunOn).
 *
 *   checkBackendPlacement   a choice is taken for the leader itself, for the machine that led before
 *                           the switch (machine-facts.ts, plugins-on-hosts.ts formerLeaderHost), and
 *                           for any other machine that has what the plugin needs. The machine that
 *                           led before already keeps the plugin's settings and credentials in its
 *                           handed-over home (the plugin runs there in `home` mode, read from it into
 *                           memory). Any other machine holds none: the plugin runs there in `own`
 *                           mode, with the leader's non-secret settings and that machine's own
 *                           sign-ins only, which start empty (the person signs in on that machine).
 *                           Nothing is ever copied: copying credentials is the person's own decision.
 *   backendPlaceOf          the one rule of where a plugin's backend is placed, for the runner, a
 *                           host's spec and the UI alike: the person's pick of a machine, or with no
 *                           pick ("Automatic") the machine that led before when the plugin belongs
 *                           there by what it needs (plugin-placement.ts placePlugin, rule 4:
 *                           Calendar needs macOS, the leader is a Linux box). Automatic never picks
 *                           any other machine (it could be someone else's). Either way through the
 *                           same hold-until-live, op ids and refusals.
 *   backendsPlacedOn        the plugins a host's replica is told to run in `home` mode (its spec's
 *                           `settings.pluginBackends`; a plugin turned off is placed nowhere):
 *                           sorted and deduplicated, so the spec is the same bytes for the same
 *                           choice; empty with the experiment off. Their non-secret settings go with
 *                           it from the leader (`settings.pluginBackendSettings`).
 *   backendsOwnPlacedOn     the same for every other machine, in `own` mode (`settings.pluginBackendsOwn`).
 *   leaderRunsBackend       one runner: the leader runs a placed plugin itself until that host's
 *                           replica reports it live there, and again as soon as the report is gone
 *                           (the host away, its daemon's fallback program, an older build), except
 *                           while the leader's record holds it (backend-record.ts: it wrote a
 *                           credential of its own there) or its boot hold waits for the first report.
 *
 * Placeable (integration-loader.ts pluginBackendPlaceable): a built-in plugin whose every credential
 * place is listed (credential-places.ts) and whose account writes are counted (placed-sends.ts). A
 * plugin the person installed is placeable on a machine that did not lead before only (its sends
 * cannot be counted, so its handover never overlaps: backend-runner.ts); one with jobs keeps its
 * "Runs on" meaning of today (where its background jobs run, plugin-jobs/).
 */
import { validatePluginId } from './ids.js'
import { handoverWords } from './backend-handover.js'
import { HOST_SERVER_POLL_MS } from '../host-server/manager-types.js'

export const LEADER_HOST = '__local__'

/** Why a machine that has what a plugin needs still cannot run it: one phrase, the same everywhere
    (this refusal, and the row's help and its menu: runs-on-view.ts). Nothing is copied there. */
export function settingsNotThereWords(pluginName: string): string {
  return `${pluginName}'s settings and sign-in are not there`
}

/** What a host's replica reports per plugin backend (replica/plugin-backends.ts). */
export interface PluginBackendReport {
  state: 'live' | 'not-loaded'
  /** Why it does not run there, in words a person reads. */
  why?: string
  /** The plugin wrote a credential of its own there (its handed-over copy is older now), in any state. */
  wroteSecret?: true
  /** It signs in on that machine alone (`own` mode): no handed-over copy exists anywhere. */
  own?: true
  /** It does not run there for a reason that does not pass by itself (its code is not there, it did not load). */
  blocked?: true
  /** When it was loaded there (live only): the leader forwards its tools again after a new load. */
  loadedAt?: string
}

export type BackendPlacementCheck =
  | { ok: true; where: 'leader' }
  | { ok: true; where: 'former-leader'; host: string }
  /** Any other machine: the plugin runs there with that machine's own sign-ins only. */
  | { ok: true; where: 'other-host'; host: string }
  | { ok: false; why: string }

/** A host key that means this server's own machine. */
export function isLeaderHost(host: string | null | undefined): boolean {
  const h = (host ?? '').trim()
  return h === '' || h === LEADER_HOST
}

/**
 * Whether a plugin's backend may be placed on `host` (a host key, '' or `__local__` for the
 * leader). `formerLeader`: the host key of the machine that led before the switch, or null.
 * `misfit`: why `host` cannot do the plugin's work (backend-fit.ts hostMisfit: it lacks what the
 * plugin needs, or has not reported it yet), as a clause after "which", or null when it can. The machine
 * that led before is taken as it was in phase 1 (its home holds the plugin's settings and sign-in).
 */
export function checkBackendPlacement(o: { pluginName: string; host: string; hostLabel?: string; formerLeader: string | null; misfit?: string | null }): BackendPlacementCheck {
  if (isLeaderHost(o.host)) return { ok: true, where: 'leader' }
  const host = o.host.trim()
  const label = o.hostLabel?.trim() && o.hostLabel.trim() !== host ? `${o.hostLabel.trim()} (${host})` : host
  if (o.misfit) return { ok: false, why: `${o.pluginName} cannot run on ${label}, which ${o.misfit.replace(/\.$/, '')}.` }
  if (o.formerLeader && host === o.formerLeader) return { ok: true, where: 'former-leader', host }
  return { ok: true, where: 'other-host', host }
}

/** How a placed plugin gets its sign-in on `host`: from that machine's handed-over home (`home`, the machine that led before) or none (`own`). */
export function placementModeOn(host: string, formerLeader: string | null): 'home' | 'own' {
  return formerLeader && host === formerLeader ? 'home' : 'own'
}

/** Why a plugin whose sends the leader counts cannot be placed while this leader holds no write permission to count them against. */
export function noPermitReason(pluginName: string): string {
  return `this Walnut holds no write permission to count what ${pluginName} sends from there`
}

/** The refusal of a pick for that reason. */
export function noPermitRefusal(pluginName: string, host: string): string {
  return `${pluginName} cannot run on ${host}: ${noPermitReason(pluginName)}, so a send from there could not be counted once. It stays here. Nothing was copied.`
}

/** The sentence under a placement on a machine that never led: whose sign-in it uses, and that nothing is copied. */
export function ownSignInWords(host: string, pluginName = 'it'): string {
  return `${pluginName} uses ${host}'s own sign-in: nothing is copied there. If it moves back here, it uses this machine's own sign-in.`
}

/*
 * What a placed plugin's sign-in does on the machine it runs on (review round 2, N1), said where the
 * person places it, while it runs there, and when it is held for it. A renewal (a new access token, a
 * rotated refresh token) is no new credential; a sign-in that changes there (another account, a new
 * password, signed out: credential-overlay.ts pluginWroteCredential) is only on that machine, so the
 * leader never runs the plugin again by itself, until the person signs it in here again
 * (POST /api/plugin-runtime/<id>/backend/sign-in-here, plugin-jobs-routes.ts). Nothing is copied.
 */

/** The sentence a placement and a plugin running there carry: what a sign-in there does. */
export function placedSignInWords(host: string, pluginName = 'it'): string {
  return `Its sign-in renews there as usual; if its sign-in changes there (another account, a new password, or signed out), the new one is only on ${host}, and ${pluginName} then runs only there until you sign it in here again.`
}

/** Why `pluginName` may not move back to the leader: its sign-in changed on `host` while it ran there. */
export function moveBackRefusal(pluginName: string, host: string): string {
  return `${pluginName} cannot move back to this machine yet: its sign-in changed on ${host} while it ran there, and the new one is only on ${host}. Ask Walnut to sign ${pluginName} in here again to run it here with this machine's own sign-in; carrying the one from ${host} over means copying credentials, which is your own decision. Nothing was copied.`
}

/**
 * Why the leader holds a plugin whose sign-in changed on `host` (backend-record.ts recordHold). `there`: it is placed on that
 * machine now; otherwise (plugins on other machines turned off, or it is picked elsewhere) nothing runs it on that machine either.
 */
export function wroteSecretHoldWords(host: string, there = true): string {
  const now = there ? 'so it runs there and not here'
    : `so it does not run here, and it does not run on ${host} now either: it runs there only while it is set to run there and plugins on other machines are turned on (Settings > Experimental)`
  return `Its sign-in changed on ${host} while it ran there, and the new one is only on ${host}, ${now}. Ask Walnut to sign it in here again to run it here with this machine's own sign-in; carrying the one from ${host} over means copying credentials, which is your own decision.`
}

/** One short line the page shows right after a write, and the detail it opens on request. */
export interface BackendReceipt {
  words: string
  more: string
}

/**
 * What the person is told once they sign `pluginName` in here again. `stays`: Automatic still places
 * it on `host` (this machine lacks what it needs), so nothing about where it runs changes.
 */
export function signedInHereWords(pluginName: string, host: string, o: { stays?: boolean } = {}): BackendReceipt {
  if (o.stays) {
    return {
      words: `Saved. ${pluginName} still runs on ${host}: this machine lacks what it needs.`,
      more: `${pluginName} may use this machine's own sign-in, which is older than the one on ${host}, if it ever runs here. Nothing was copied.`,
    }
  }
  return {
    words: `${pluginName} runs here again with this machine's own sign-in.`,
    more: `That sign-in is older than the one on ${host}; if it no longer works, ${pluginName} asks you to sign in here. Nothing was copied.`,
  }
}

/** Where a plugin placed on another machine stands now, as its host's last report says it (backend-runner.ts). */
export type PlacedNow = 'running' | 'starting' | 'away'

/**
 * The receipt of a placement on the machine that led before, worded by where the plugin really stands
 * (`now`) and whether this machine does its work meanwhile (`runsHere`, null when not known: it runs here now and this
 * machine has what it needs, the view's facts (runs-on-view.ts); the leader keeps running it until that
 * machine reports it live, backend-runner.ts. false: held from boot, or this machine lacks what it
 * needs, so it waits for that machine).
 * `automatic`: placed there with no pick, since it needs what this machine lacks (backendPlaceOf):
 * `'none'` for Automatic, `'this-machine'` for a pick of this machine, which then counts as Automatic
 * (design 1b; review of the Automatic commit, A2): the only way to keep it off that machine is to
 * turn it off. The detail is what a sign-in there does.
 */
export function placementReceipt(pluginName: string, host: string, o: {
  now: PlacedNow; runsHere: boolean | null; automatic?: 'none' | 'this-machine'; own?: true; strict?: true; together?: readonly string[]
  /** The pick is the one it already has (a retry after a fallback): "Trying H again." */
  again?: true
  /** (`own`) the plugin's own sign-in step on that machine (own-sign-in.ts), said in Details once it runs there. */
  signIn?: string | null
  /** What the leader's pages stop reading while it runs there (own-sign-in.ts placedLimits). */
  limits?: string | null
}): BackendReceipt {
  // Here meanwhile only where this machine does its work (runs-on-view.ts facts); else it waits. Not
  // known (the facts were not read in time: 2026-11-30 review, blocker 3): only that it is saved, and
  // the row under it says where it runs once read.
  // A plugin whose sends nothing counts is never run on two machines: stopped here first, never run here meanwhile.
  const where = o.now === 'running' ? `${pluginName} runs on ${host}.`
    : o.strict ? (o.now === 'starting' ? `${pluginName} stops here first, then starts on ${host}.` : `${pluginName} stops here first, then starts on ${host} once it answers.`)
    : o.runsHere === null ? ''
    : o.runsHere
      ? o.now === 'starting' ? `Waiting for ${host} to start ${pluginName}; until then it runs here.` : `Waiting for ${host}, which is not answering; until then it runs here.`
      : o.now === 'starting' ? `${pluginName} waits for ${host} to start it.` : `${pluginName} waits for ${host}, which is not answering.`
  const saved = o.again ? `Trying ${host} again.` : o.automatic === 'this-machine' ? 'Saved as Automatic: this machine lacks what it needs.' : 'Saved.'
  const off = o.automatic === 'this-machine' ? ` To keep it off ${host}, turn ${pluginName} off.` : ''
  const together = o.together?.length ? ` It moves with ${listOf(o.together)}, which it needs.` : ''
  const words = where ? `${saved} ${where}` : saved
  // The short line says where it stands; whose sign-in, what to do there and how the handover goes are Details.
  const handover = o.strict ? ` ${handoverWords(pluginName, host, { own: !!o.own })}` : ''
  if (o.own) return { words, more: `${ownSignInWords(host, pluginName)}${o.now === 'running' && o.signIn ? ` ${o.signIn}.` : ''}${o.limits ? ` ${o.limits}.` : ''}${handover}${together}` }
  return { words, more: `${placedSignInWords(host, pluginName)}${off}${o.limits ? ` ${o.limits}.` : ''}${handover}${together}` }
}

function listOf(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** A plugin id list as a spec carries it: valid ids only, sorted, deduplicated. */
export function backendIdList(ids: Iterable<unknown>): string[] {
  const out = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string') continue
    try { out.add(validatePluginId(id)) } catch { /* not a plugin id: never named */ }
  }
  return [...out].sort()
}

/** Where one plugin's backend is placed: on `host`, or null (the leader runs it). */
export interface BackendPlace {
  host: string | null
  /** Placed with no pick of the person's ("Automatic"): where it belongs by what it needs. */
  automatic: boolean
  /** How it gets its sign-in there: `home` (the machine that led before), `own` (that machine's own, empty to start). */
  mode?: 'home' | 'own'
}

const NOT_PLACED: BackendPlace = { host: null, automatic: false }

/**
 * Where `pluginId`'s backend is placed (the module comment's rule). `automatic`: where
 * plugin-placement.ts placePlugin puts it with nothing chosen (its `placeOn`), or null; only the
 * machine that led before counts. A pick of any other machine places it there too, in `own` mode
 * (checkBackendPlacement refused it when it was made, if the machine cannot do its work; `knownHost`
 * drops a pick of a machine that is no longer one of Walnut's, so the leader runs it again).
 */
export function backendPlaceOf(pluginId: string, o: {
  experimentOn: boolean
  formerLeader: string | null
  /** Its "Runs on" choice (`plugin_jobs.<id>.run_on`): empty or `__local__` is Automatic. */
  runOn: unknown
  /** `plugins.<id>.enabled` of the leader's config: a plugin turned off is placed nowhere. */
  enabled?: unknown
  /** Whether its backend may be placed on the machine that led before (integration-loader.ts pluginBackendPlaceable). */
  placeable: boolean
  /** Whether it may be placed on any other machine (`own` mode); absent: as `placeable`. */
  placeableOwn?: boolean
  automatic?: string | null
  /** Whether a machine other than the one that led before is one of Walnut's now (absent: every pick counts). */
  knownHost?: (host: string) => boolean
  /** Whether `host` may not run it in `own` mode: a plugin the person installed on a machine that keeps a handed-over home (any former leader). */
  ownRefused?: (host: string) => boolean
  /**
   * Whether `host` may not run it for want of a lease: a built-in plugin on a leader that counts with the solo ledger runs only on a machine
   * whose Walnut reports it stops such a plugin at its lease (leaseHonouredOn), so with no report it waits (the leader keeps it).
   */
  leaseRefused?: (host: string) => boolean
}): BackendPlace {
  const former = o.formerLeader && !isLeaderHost(o.formerLeader) ? o.formerLeader : null
  if (!o.experimentOn || pluginId === 'local' || o.enabled === false) return NOT_PLACED
  const on = typeof o.runOn === 'string' ? o.runOn.trim() : ''
  if (on && on !== LEADER_HOST) {
    if (o.leaseRefused?.(on)) return NOT_PLACED
    if (former && on === former) return o.placeable ? { host: former, automatic: false, mode: 'home' } : NOT_PLACED
    return (o.placeableOwn ?? o.placeable) && (!o.knownHost || o.knownHost(on)) && !o.ownRefused?.(on) ? { host: on, automatic: false, mode: 'own' } : NOT_PLACED
  }
  return o.placeable && former && o.automatic === former && !o.leaseRefused?.(former) ? { host: former, automatic: true, mode: 'home' } : NOT_PLACED
}

/** The plugins `hostKey` runs in `mode` (backendPlaceOf for each): sorted ids. */
function placedIdsOn(hostKey: string, mode: 'home' | 'own', o: {
  experimentOn: boolean
  formerLeader: string | null
  runOn: Readonly<Record<string, { run_on?: unknown } | undefined>> | undefined
  plugins?: Readonly<Record<string, { enabled?: unknown } | undefined>> | undefined
  placeable: (pluginId: string) => boolean
  /** Whether it may be placed on any other machine (absent: as `placeable`). */
  placeableOwn?: (pluginId: string) => boolean
  automatic?: ReadonlyMap<string, string>
  knownHost?: (host: string) => boolean
  ownRefusedOn?: (pluginId: string, host: string) => boolean
  leaseRefusedOn?: (pluginId: string, host: string) => boolean
}): string[] {
  if (!o.experimentOn || isLeaderHost(hostKey)) return []
  const ids: string[] = []
  for (const id of new Set([...Object.keys(o.runOn ?? {}), ...(o.automatic?.keys() ?? [])])) {
    const place = backendPlaceOf(id, {
      experimentOn: true, formerLeader: o.formerLeader, runOn: o.runOn?.[id]?.run_on, enabled: o.plugins?.[id]?.enabled,
      placeable: o.placeable(id), ...(o.placeableOwn ? { placeableOwn: o.placeableOwn(id) } : {}),
      automatic: o.automatic?.get(id) ?? null, ...(o.knownHost ? { knownHost: o.knownHost } : {}),
      ...(o.ownRefusedOn ? { ownRefused: (h: string) => o.ownRefusedOn!(id, h) } : {}),
      ...(o.leaseRefusedOn ? { leaseRefused: (h: string) => o.leaseRefusedOn!(id, h) } : {}),
    })
    if (place.host === hostKey && place.mode === mode) ids.push(id)
  }
  return backendIdList(ids)
}

/**
 * The built-in plugins whose backend `hostKey`'s replica is told to run in `home` mode (backendPlaceOf
 * for each). Empty unless the experiment is on and `hostKey` is the machine that led before the switch.
 */
export function backendsPlacedOn(hostKey: string, o: Parameters<typeof placedIdsOn>[2]): string[] {
  return placedIdsOn(hostKey, 'home', o)
}

/** The plugins `hostKey`'s replica runs in `own` mode: placed there by a pick, a machine other than the one that led before. */
export function backendsOwnPlacedOn(hostKey: string, o: Parameters<typeof placedIdsOn>[2]): string[] {
  return placedIdsOn(hostKey, 'own', o)
}

/** What the leader reads of a host's replica (a host server view, manager-types.ts). */
export interface BackendHostView {
  phase: string
  program?: string
  server?: { pluginBackends?: unknown; installedPlugins?: unknown; pluginBackendsLeasesBuiltins?: unknown; pluginBackendsAsksPlacement?: unknown } | null
  /** When its replica last reported (ms since the epoch). */
  lastReportAt?: number
  /** Its daemon's answer to the last status poll (host-server/manager.ts refreshStatus); absent when that poll got none. */
  daemon?: unknown
  /** The connection of the link that answer was asked on (host-server/manager.ts daemonEpoch). */
  daemonEpoch?: number
}

/**
 * How long a report stays the replica's own while the leader looks at the host again ('checking',
 * 'starting': a settings change of its spec, a reconnect's reconcile): two polls and a half, one
 * missed and the next one slow (75 s at the 30 s poll). Past it, or in any other
 * phase, the report is gone. 2026-11-29, the plugin backend rehearsal: a settings change on the
 * leader set the phase to 'checking' for a moment, the leader ran both placed plugins itself for a
 * fifth of a second while the machine that led before still ran them.
 */
export const BACKEND_REPORT_FRESH_MS = 2.5 * HOST_SERVER_POLL_MS

/**
 * How long a plugin held at boot (placed on the machine that led before) waits for that host's first
 * report before it runs here: three polls, so one slow or missed poll does not run it twice. After
 * the leader held it once, a flap no longer sends anything twice (the same op ids count it).
 */
export const BACKEND_BOOT_GRACE_MS = 3 * HOST_SERVER_POLL_MS

/** Whether `view` holds a report of its replica that still stands at `now`. */
export function backendReportStands(view: BackendHostView | undefined, now: number = Date.now()): boolean {
  if (!view || !view.server) return false
  if (view.phase === 'running') return true
  if (view.phase !== 'checking' && view.phase !== 'starting') return false
  return typeof view.lastReportAt === 'number' && now - view.lastReportAt <= BACKEND_REPORT_FRESH_MS
}

/**
 * Whether the machine `view` is of holds an installed plugin's code: false when its replica said which
 * installed plugins it holds and this one is not among them, true when it is, null when it did not say
 * (an older replica, or one that was not asked yet: read as unknown, never as missing).
 */
export function codeHeldOn(view: BackendHostView | undefined, pluginId: string, now: number = Date.now()): boolean | null {
  if (!view || view.program !== 'replica' || !backendReportStands(view, now)) return null
  const held = view.server?.installedPlugins
  return Array.isArray(held) ? held.includes(pluginId) : null
}

/**
 * Whether the machine `view` is of stops a built-in plugin at its lease, as a leader with no leader switch needs for the strict
 * handover: true when its replica says so, false when its replica reports and does not (an older build), null when no report
 * stands (not known: never read as a lack).
 */
export function leaseHonouredOn(view: BackendHostView | undefined, now: number = Date.now()): boolean | null {
  return reportSays(view, 'pluginBackendsLeasesBuiltins', now)
}

/**
 * Whether the machine `view` is of asks this leader before it starts again a plugin its lease stopped, or one its spec names
 * when its server starts (replica/plugin-lease.ts): true when its replica says so, false when its replica reports an applied
 * list and does not (a build that runs placed plugins from before the ask: it starts one again from the spec it kept while
 * the leader may run it too), null when no report stands or it sends no applied list (older still: the gate keeps such a
 * plugin stopped as too old, backend-handover-gate.ts tooOld). Every plugin whose handover never overlaps needs it there
 * (review round 1, finding 3).
 */
export function asksPlacementOn(view: BackendHostView | undefined, now: number = Date.now()): boolean | null {
  const says = reportSays(view, 'pluginBackendsAsksPlacement', now)
  return says === false && !Array.isArray((view?.server as { pluginBackendsApplied?: unknown } | null | undefined)?.pluginBackendsApplied) ? null : says
}

/** A capability a standing report of a replica carries: true, false (it reports without it), or null (no report stands). */
function reportSays(view: BackendHostView | undefined, key: 'pluginBackendsLeasesBuiltins' | 'pluginBackendsAsksPlacement', now: number): boolean | null {
  if (!view || view.program !== 'replica' || !backendReportStands(view, now)) return null
  return view.server?.[key] === true
}

/**
 * Whether a plugin whose handover never overlaps is kept off the machine `view` is of, and the leader keeps running it: a
 * built-in one on a leader with no leader switch until that machine reports it stops it at its lease (`leaseNeeded`), and
 * every one while that machine reports without asking before it starts one again. `known`: only what a report says,
 * never a missing report (the pick's refusal and the row's words).
 */
export function strictPlacementRefused(view: BackendHostView | undefined, o: { leaseNeeded: boolean; known?: boolean }, now: number = Date.now()): boolean {
  const lease = leaseHonouredOn(view, now)
  if (o.leaseNeeded && (o.known ? lease === false : lease !== true)) return true
  return asksPlacementOn(view, now) === false
}

/** The refusal of a pick of a machine whose Walnut cannot hand a strict plugin over (strictPlacementRefused): nothing is copied, nothing stops. */
export function leaseMissingRefusal(pluginName: string, hostLabel: string): string {
  return `${pluginName} cannot run on ${hostLabel}. Walnut on ${hostLabel} is too old to hand a plugin over without running it on two machines at once: update Walnut there first. Nothing was copied, and nothing was stopped.`
}

/** The words for a plugin whose code a machine does not hold. */
export function codeMissingWords(hostLabel: string): string {
  return `Its code is not on ${hostLabel}`
}

/** The refusal of a pick whose machine does not hold the plugin's code: nothing is copied, nothing stops. */
export function codeMissingRefusal(pluginName: string, hostLabel: string): string {
  return `${pluginName} cannot run on ${hostLabel}. ${codeMissingWords(hostLabel)}. Nothing was copied, and nothing was stopped.`
}

/**
 * Where `pluginId`, placed on the host `view` is of, stands now: live there (its replica's report
 * stands and names it live), starting (the replica answers, not live yet), or away (no report stands).
 * The receipt of a pick and the page's row read it alike (plugin-jobs-routes.ts, plugin-runs-on-route.ts).
 */
export function placedNowOf(view: BackendHostView | undefined, pluginId: string, now: number = Date.now()): PlacedNow {
  if (!view || view.program !== 'replica' || !backendReportStands(view, now)) return 'away'
  const reports = view.server?.pluginBackends as Record<string, { state?: unknown } | undefined> | undefined
  return reports?.[pluginId]?.state === 'live' ? 'running' : 'starting'
}

/**
 * Whether the leader runs `pluginId`'s backend itself: yes, unless it is placed on a host whose
 * replica reports it live now. `placedOn` null: not placed (the experiment off, or the leader).
 */
export function leaderRunsBackend(pluginId: string, placedOn: string | null, view: BackendHostView | undefined, now: number = Date.now()): { runs: boolean; why: string } {
  if (!placedOn) return { runs: true, why: 'it is not placed on another machine' }
  if (!view || !view.server || !backendReportStands(view, now)) return { runs: true, why: `${placedOn} has no fresh report` }
  if (view.program !== 'replica') return { runs: true, why: `${placedOn} runs ${view.program === 'fallback' ? 'its fallback program' : 'no Walnut replica'}` }
  const reports = view.server.pluginBackends
  const report = reports && typeof reports === 'object' && !Array.isArray(reports) ? (reports as Record<string, PluginBackendReport | undefined>)[pluginId] : undefined
  if (!report) return { runs: true, why: `${placedOn} does not report it` }
  if (report.state !== 'live') return { runs: true, why: `${placedOn} does not run it${report.why ? `: ${report.why}` : ''}` }
  // On a machine that never led its sign-in is its own (the hold of a changed sign-in never applies); on the one that led, the handed-over copy.
  if (report.own) return { runs: false, why: `Its backend runs on ${placedOn}, with that machine's own sign-in.` }
  return { runs: false, why: `Its backend runs on ${placedOn}, the machine that led before the switch. ${placedSignInWords(placedOn)}` }
}
