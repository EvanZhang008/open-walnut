/**
 * Where a plugin's backend may run when it is not this server (the experiment
 * `plugin_backend_on_host`, capabilities/plugin-backends.ts): the leader's own rules, pure. The
 * person picks the machine with the plugin's one "Runs on" setting (`plugin_jobs.<id>.run_on`,
 * config-manager.ts setPluginJobsRunOn).
 *
 *   checkBackendPlacement   a choice is taken only for the leader itself or the machine that led
 *                           before the switch (machine-facts.ts, plugins-on-hosts.ts
 *                           formerLeaderHost): that machine already keeps the plugin's settings and
 *                           credentials in its handed-over home. Any other machine is refused at
 *                           once, and nothing is copied: copying credentials is the person's own
 *                           decision. Whether that home really holds the plugin's settings is read
 *                           on that machine (replica/plugin-backends.ts) and comes back in its report.
 *   backendPlaceOf          the one rule of where a plugin's backend is placed, for the runner, a
 *                           host's spec and the UI alike: the person's pick of the machine that led
 *                           before, or with no pick ("Automatic") that machine when the plugin
 *                           belongs there by what it needs (plugin-placement.ts placePlugin, rule 4:
 *                           Calendar needs macOS, the leader is a Linux box). Either way through the
 *                           same hold-until-live, op ids and refusals.
 *   backendsPlacedOn        the plugins a host's replica is told to run (its spec's
 *                           `settings.pluginBackends`; a plugin turned off is placed nowhere):
 *                           sorted and deduplicated, so the spec is the same bytes for the same
 *                           choice; empty with the experiment off. Their non-secret settings go with
 *                           it from the leader (`settings.pluginBackendSettings`).
 *   leaderRunsBackend       one runner: the leader runs a placed plugin itself until that host's
 *                           replica reports it live there, and again as soon as the report is gone
 *                           (the host away, its daemon's fallback program, an older build), except
 *                           while the leader's record holds it (backend-record.ts: it wrote a
 *                           credential of its own there) or its boot hold waits for the first report.
 *
 * Placeable (integration-loader.ts pluginBackendPlaceable): a built-in plugin whose every credential
 * place is listed (credential-places.ts) and whose account writes are counted (placed-sends.ts). A
 * plugin the person installed is refused with the reason (phase 1 places built-in plugins only); one
 * with jobs keeps its "Runs on" meaning of today (where its background jobs run, plugin-jobs/).
 */
import { validatePluginId } from './ids.js'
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
  /** When it was loaded there (live only): the leader forwards its tools again after a new load. */
  loadedAt?: string
}

export type BackendPlacementCheck =
  | { ok: true; where: 'leader' }
  | { ok: true; where: 'former-leader'; host: string }
  | { ok: false; why: string }

/** A host key that means this server's own machine. */
export function isLeaderHost(host: string | null | undefined): boolean {
  const h = (host ?? '').trim()
  return h === '' || h === LEADER_HOST
}

/**
 * Whether a plugin's backend may be placed on `host` (a host key, '' or `__local__` for the
 * leader). `formerLeader`: the host key of the machine that led before the switch, or null.
 */
export function checkBackendPlacement(o: { pluginName: string; host: string; hostLabel?: string; formerLeader: string | null }): BackendPlacementCheck {
  if (isLeaderHost(o.host)) return { ok: true, where: 'leader' }
  const host = o.host.trim()
  if (o.formerLeader && host === o.formerLeader) return { ok: true, where: 'former-leader', host }
  const label = o.hostLabel?.trim() && o.hostLabel.trim() !== host ? `${o.hostLabel.trim()} (${host})` : host
  return {
    ok: false,
    why: `${o.pluginName} cannot run on ${label}: ${settingsNotThereWords(o.pluginName)}, and putting them there means copying them, which is your own decision. Nothing was copied.`,
  }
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

/** Why the leader holds a plugin whose sign-in changed on `host` (backend-record.ts recordHold). */
export function wroteSecretHoldWords(host: string): string {
  return `Its sign-in changed on ${host} while it ran there, and the new one is only on ${host}, so it runs there and not here. Ask Walnut to sign it in here again to run it here with this machine's own sign-in; carrying the one from ${host} over means copying credentials, which is your own decision.`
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
export function placementReceipt(pluginName: string, host: string, o: { now: PlacedNow; runsHere: boolean | null; automatic?: 'none' | 'this-machine' }): BackendReceipt {
  // Here meanwhile only where this machine does its work (runs-on-view.ts facts); else it waits. Not
  // known (the facts were not read in time: 2026-11-30 review, blocker 3): only that it is saved, and
  // the row under it says where it runs once read.
  const where = o.now === 'running' ? `${pluginName} runs on ${host}.`
    : o.runsHere === null ? ''
    : o.runsHere
      ? o.now === 'starting' ? `Waiting for ${host} to start ${pluginName}; until then it runs here.` : `Waiting for ${host}, which is not answering; until then it runs here.`
      : o.now === 'starting' ? `${pluginName} waits for ${host} to start it.` : `${pluginName} waits for ${host}, which is not answering.`
  const saved = o.automatic === 'this-machine' ? 'Saved as Automatic: this machine lacks what it needs.' : 'Saved.'
  const off = o.automatic === 'this-machine' ? ` To keep it off ${host}, turn ${pluginName} off.` : ''
  return { words: where ? `${saved} ${where}` : saved, more: `${placedSignInWords(host, pluginName)}${off}` }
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

/** Where one plugin's backend is placed: on `host` (the machine that led before), or null (the leader runs it). */
export interface BackendPlace {
  host: string | null
  /** Placed with no pick of the person's ("Automatic"): where it belongs by what it needs. */
  automatic: boolean
}

const NOT_PLACED: BackendPlace = { host: null, automatic: false }

/**
 * Where `pluginId`'s backend is placed (the module comment's rule). `automatic`: where
 * plugin-placement.ts placePlugin puts it with nothing chosen (its `placeOn`), or null; only the
 * machine that led before counts. A pick of any other machine places nothing here (checkBackendPlacement
 * refuses it when it is made; a plugin the person installed keeps it as where its jobs run).
 */
export function backendPlaceOf(pluginId: string, o: {
  experimentOn: boolean
  formerLeader: string | null
  /** Its "Runs on" choice (`plugin_jobs.<id>.run_on`): empty or `__local__` is Automatic. */
  runOn: unknown
  /** `plugins.<id>.enabled` of the leader's config: a plugin turned off is placed nowhere. */
  enabled?: unknown
  /** Whether its backend may be placed elsewhere (integration-loader.ts pluginBackendPlaceable). */
  placeable: boolean
  automatic?: string | null
}): BackendPlace {
  const former = o.formerLeader
  if (!o.experimentOn || !former || isLeaderHost(former) || pluginId === 'local' || o.enabled === false || !o.placeable) return NOT_PLACED
  const on = typeof o.runOn === 'string' ? o.runOn.trim() : ''
  if (on && on !== '__local__') return on === former ? { host: former, automatic: false } : NOT_PLACED
  return o.automatic === former ? { host: former, automatic: true } : NOT_PLACED
}

/**
 * The built-in plugins whose backend `hostKey`'s replica is told to run (backendPlaceOf for each).
 * Empty unless the experiment is on and `hostKey` is the machine that led before the switch.
 */
export function backendsPlacedOn(hostKey: string, o: {
  experimentOn: boolean
  formerLeader: string | null
  /** `plugin_jobs` of the config: each plugin's "Runs on" choice. */
  runOn: Readonly<Record<string, { run_on?: unknown } | undefined>> | undefined
  /** `plugins` of the leader's config: a plugin turned off there is placed nowhere and runs nowhere. */
  plugins?: Readonly<Record<string, { enabled?: unknown } | undefined>> | undefined
  /** Whether its backend may be placed elsewhere (integration-loader.ts pluginBackendPlaceable). */
  placeable: (pluginId: string) => boolean
  /** Where each plugin with no pick belongs by what it needs (placePlugin's placeOn), by id. */
  automatic?: ReadonlyMap<string, string>
}): string[] {
  if (!o.experimentOn || !o.formerLeader || isLeaderHost(hostKey) || hostKey !== o.formerLeader) return []
  const ids: string[] = []
  for (const id of new Set([...Object.keys(o.runOn ?? {}), ...(o.automatic?.keys() ?? [])])) {
    const place = backendPlaceOf(id, {
      experimentOn: true, formerLeader: o.formerLeader, runOn: o.runOn?.[id]?.run_on, enabled: o.plugins?.[id]?.enabled,
      placeable: o.placeable(id), automatic: o.automatic?.get(id) ?? null,
    })
    if (place.host === hostKey) ids.push(id)
  }
  return backendIdList(ids)
}

/** What the leader reads of a host's replica (a host server view, manager-types.ts). */
export interface BackendHostView {
  phase: string
  program?: string
  server?: { pluginBackends?: unknown } | null
  /** When its replica last reported (ms since the epoch). */
  lastReportAt?: number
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
  return { runs: false, why: `Its backend runs on ${placedOn}, the machine that led before the switch. ${placedSignInWords(placedOn)}` }
}
