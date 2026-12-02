/**
 * GET /api/plugin-runtime/:pluginId/runs-on: what the plugin's one "Runs on" row says (its page in
 * Apps, the experiment `plugin_backend_on_host`), from plugins/runs-on-view.ts. The pick itself is
 * the existing write, PUT /:pluginId/jobs/run-on (plugin-jobs-routes.ts), and the hold's way out
 * POST /:pluginId/backend/sign-in-here.
 *
 * Read only from what this server holds (the config, the plugins it found, each host's link and
 * durable facts, the host-server views): no host is dialled, and the whole read has a deadline, so a
 * slow file never pins the page's request. Where the backend is placed and runs is the runner's own
 * answer (backend-places.ts whereBackendRuns), and each machine's capabilities are the ones Automatic
 * reads (hosts/capability-reader.ts), so the row never says another thing than what runs. A replica
 * answers that the row does not apply: only the leader says what runs where.
 */
import type { Router } from 'express'
import { validatePluginId } from '../../core/plugins/ids.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { RUNS_ON_LOCAL, runsOnView, type RunsOnHost, type RunsOnInput, type RunsOnView } from '../../core/plugins/runs-on-view.js'
import type { BackendPlacementConfig } from '../../core/plugins/backend-places.js'
import { isFollower } from '../../core/server-role.js'
import { thisMachineLabel } from '../../core/own-machine.js'

const READ_DEADLINE_MS = 4_000

/** Every machine a plugin may run on, as this server knows it now: never the cloud box, no host asked. */
export async function runsOnHosts(): Promise<RunsOnHost[]> {
  const [fleet, { getConfig }, { readHostCapabilities }, { ownCapabilityWords }] = await Promise.all([
    import('../../core/hosts/fleet.js'), import('../../core/config-manager.js'), import('../../core/hosts/capability-reader.js'), import('../../core/plugins/backend-places.js'),
  ])
  const config = await getConfig()
  const conns = await fleet.fleetConnections()
  const entries = fleet.fleetEntries(config).filter((e) => e.kind !== 'bridge')
  return Promise.all(entries.map(async (e) => {
    const caps = await readHostCapabilities(e.local ? RUNS_ON_LOCAL : e.host).catch(() => null)
    // This machine's system is its process's, as Automatic reads it (backend-places.ts ownCapabilityWords).
    const own = e.local ? ownCapabilityWords(caps) : null
    const tags = own ? own.tags : caps?.tags ?? []
    return {
      key: e.local ? RUNS_ON_LOCAL : e.host,
      // Walnut's own machine as every view names it (own-machine.ts): This Mac, else This computer;
      // never its host name, which in a container or on a cloud box is an id.
      label: e.local ? thisMachineLabel() : e.label,
      local: e.local,
      os: own ? (SYSTEMS.find((s) => tags.includes(s)) ?? null) : caps?.os ?? null,
      tags,
      unknown: own?.unknown ?? (caps ? caps.unknown : ['*']),
      // Its link as its card in Remote Hosts says it (fleet.ts connectionStatus): read from memory.
      connected: fleet.connectionStatus(e, (conns.get(e.host) ?? [])[0]).connected,
    }
  }))
}

const SYSTEMS = ['macos', 'linux', 'windows'] as const

/** What the view is built from, for one plugin; null for a plugin this server did not find. */
export async function runsOnInputOf(pluginId: string): Promise<RunsOnInput | null> {
  const [{ registry }, loader, { getConfig }, runner, { placedNowOf }, { readFormerLeaderHosts }, { pluginBackendWroteSecretOn, pluginBackendTooOldOn, pluginBackendTryingOn, pluginBackendSilenceHeld }, hostServer] = await Promise.all([
    import('../../core/integration-registry.js'), import('../../core/integration-loader.js'), import('../../core/config-manager.js'),
    import('../../core/plugins/backend-places.js'), import('../../core/plugins/backend-placement.js'), import('../../core/plugins/plugins-on-hosts.js'),
    import('../../core/plugins/backend-elsewhere.js'), import('../../core/host-server/index.js'),
  ])
  const facts = loader.pluginRunsOnFacts(registry, pluginId)
  const record = loader.getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)
  if (!facts || !record || pluginId === 'local') return null
  const config = await getConfig()
  // Read once, without blocking, and handed to the runner's own read (L6 of the review).
  const keepers = await readFormerLeaderHosts()
  const former = keepers[0] ?? null
  const [hosts, where, automatic] = await Promise.all([
    runsOnHosts(), runner.whereBackendRuns(pluginId, { formerLeader: former }), runner.automaticBackendHosts(config as BackendPlacementConfig, former),
  ])
  const placedOn = where.placedOn
  // Its handover never overlaps: a plugin the person installed, or any plugin while the leader counts with the solo ledger.
  const strict = loader.pluginBackendHandoverStrict(registry, pluginId)
  // Only a plugin the person installed holds code of its own on a machine, and is refused there with a handed-over home.
  const installed = loader.pluginBackendHandoverStrict(registry, pluginId, false)
  const view = placedOn ? hostServer.peekHostServerViews().find((v) => v.hostKey === placedOn) : undefined
  const report = view?.server?.pluginBackends?.[pluginId]
  const now = placedOn ? placedNowOf(view, pluginId) : null
  return {
    plugin: { id: pluginId, name: record.name, requires: facts.requires, hasBackend: facts.hasBackend, hasJobs: facts.hasJobs },
    chosen: config.plugin_jobs?.[pluginId]?.run_on ?? null,
    hosts,
    formerLeader: former,
    experimentOn: runner.backendExperimentOn(config),
    movesBackend: facts.movesBackend,
    refusal: loader.pluginBackendPlacementRefusal(registry, pluginId, 'home'),
    ownRefusal: loader.pluginBackendPlacementRefusal(registry, pluginId, 'own'),
    ...(where.own ? { placedOwn: true } : {}),
    ...await sendGateInput(loader.pluginPlacementGroup(registry, pluginId)),
    ...(strict ? { strict: true, ...(installed ? { homeKeepers: keepers } : {}) } : {}),
    ...(strict ? await handoverGapOf(pluginId, hostServer, installed) : {}),
    ...(strict ? await leaseGapOf(hostServer, config.plugin_jobs?.[pluginId]?.run_on, !installed) : {}),
    ...(placedOn && pluginBackendTooOldOn(pluginId) === placedOn ? { tooOld: true } : {}),
    ...(placedOn && pluginBackendTryingOn(pluginId) === placedOn ? { tryingAgain: true } : {}),
    ...(strict && placedOn && pluginBackendSilenceHeld(placedOn) ? { waitHeld: pluginBackendSilenceHeld(placedOn)! } : {}),
    ...await mailCalendarApartInput(pluginId, former),
    placedOn,
    automaticOn: automatic.get(pluginId) ?? null,
    liveThere: !!placedOn && where.runsOn === placedOn,
    reportStands: now !== null && now !== 'away',
    notLiveWhy: report && report.state !== 'live' ? report.why ?? null : null,
    heldBy: pluginBackendWroteSecretOn(pluginId),
    // Whether this server runs it now (its lifecycle); the view says whether that does its work here.
    runsHereNow: record.state === 'active',
  }
}

/**
 * Calendar reads an IMAP account's calendar through the mail plugin's sign-in on the same server, so while the two run on
 * different machines those calendars cannot be read (the placement is allowed: the row says so).
 */
async function mailCalendarApartInput(pluginId: string, former: string | null): Promise<Pick<RunsOnInput, 'mailCalendarApart'>> {
  if (pluginId !== 'calendar' && pluginId !== 'mail-imap') return {}
  const runner = await import('../../core/plugins/backend-places.js')
  const [a, b] = await Promise.all([runner.whereBackendRuns('calendar', { formerLeader: former }), runner.whereBackendRuns('mail-imap', { formerLeader: former })])
  return (a.placedOn ?? '__local__') !== (b.placedOn ?? '__local__') ? { mailCalendarApart: true } : {}
}

/** The gate a send from another machine passes, when it is shut for a plugin that sends to accounts (the view greys the other machines for it). */
async function sendGateInput(group: readonly string[]): Promise<Pick<RunsOnInput, 'sendGate'>> {
  const why = await (await import('../../core/plugins/backend-leader-sends.js')).placementSendGate(group)
  return why ? { sendGate: why } : {}
}

/**
 * For a plugin whose handover never overlaps: the pick that fell back to this machine (backend-handover-gate.ts) and the
 * handover's stage, the runner's own state for an installed plugin and a built-in one on a solo leader alike; for an
 * installed one also the machines whose replica said it does not hold the plugin's code. Read from the host-server
 * views and the runner: nothing is dialled, and a machine that did not say is never listed (unknown).
 */
async function handoverGapOf(pluginId: string, hostServer: typeof import('../../core/host-server/index.js'), installed: boolean): Promise<Pick<RunsOnInput, 'codeMissing' | 'fellBack' | 'handover'>> {
  const [{ codeHeldOn }, { pluginBackendFellBack, pluginBackendHandoverStage }] = await Promise.all([
    import('../../core/plugins/backend-placement.js'), import('../../core/plugins/backend-elsewhere.js'),
  ])
  const missing = installed ? hostServer.peekHostServerViews().filter((v) => codeHeldOn(v, pluginId) === false).map((v) => v.hostKey) : []
  const fell = pluginBackendFellBack(pluginId)
  const stage = pluginBackendHandoverStage(pluginId)
  return { ...(missing.length ? { codeMissing: missing } : {}), ...(fell ? { fellBack: fell } : {}), ...(stage ? { handover: stage } : {}) }
}

/**
 * For a plugin whose handover never overlaps: the machines whose Walnut cannot hand it over (backend-placement.ts
 * strictPlacementRefused: a build older than that rule, by what its report says), and for a built-in one on a leader with
 * no leader switch (`leaseNeeded`) the picked machine that has not reported yet.
 */
async function leaseGapOf(hostServer: typeof import('../../core/host-server/index.js'), chosen: unknown, leaseNeeded: boolean): Promise<Pick<RunsOnInput, 'leaseMissing' | 'leaseUnreported'>> {
  const { leaseHonouredOn, strictPlacementRefused } = await import('../../core/plugins/backend-placement.js')
  const views = hostServer.peekHostServerViews()
  const missing = views.filter((v) => strictPlacementRefused(v, { leaseNeeded, known: true })).map((v) => v.hostKey)
  // The machine picked and not reported: nothing is placed there yet (the leader keeps the plugin), and the row says so.
  const pick = typeof chosen === 'string' && chosen.trim() && chosen.trim() !== '__local__' ? chosen.trim() : null
  const unreported = leaseNeeded && pick && leaseHonouredOn(views.find((v) => v.hostKey === pick)) === null ? [pick] : []
  return { ...(missing.length ? { leaseMissing: missing } : {}), ...(unreported.length ? { leaseUnreported: unreported } : {}) }
}

/** Whether a plugin whose handover never overlaps cannot be handed to `host`: its Walnut reports, and is too old for it (never a guess). */
export async function leaseMissingOn(pluginId: string, host: string): Promise<boolean> {
  const [loader, { registry }, { strictPlacementRefused }, hostServer] = await Promise.all([
    import('../../core/integration-loader.js'), import('../../core/integration-registry.js'),
    import('../../core/plugins/backend-placement.js'), import('../../core/host-server/index.js'),
  ])
  if (!loader.pluginBackendHandoverStrict(registry, pluginId)) return false
  const leaseNeeded = !loader.pluginBackendHandoverStrict(registry, pluginId, false)
  return strictPlacementRefused(hostServer.peekHostServerViews().find((v) => v.hostKey === host), { leaseNeeded, known: true })
}

/** Whether `host`'s replica said it does not hold installed plugin `pluginId`'s code (never a guess). */
export async function codeMissingOn(pluginId: string, host: string): Promise<boolean> {
  const [loader, { registry }, { codeHeldOn }, hostServer] = await Promise.all([
    import('../../core/integration-loader.js'), import('../../core/integration-registry.js'),
    import('../../core/plugins/backend-placement.js'), import('../../core/host-server/index.js'),
  ])
  if (!loader.pluginBackendHandoverStrict(registry, pluginId, false)) return false
  return codeHeldOn(hostServer.peekHostServerViews().find((v) => v.hostKey === host), pluginId) === false
}

/**
 * Why `host` cannot do `pluginId`'s work (it lacks what the plugin needs, or has not said it has it),
 * from the durable facts Automatic reads (backend-fit.ts), or null when it can. Read, never dialled.
 */
export async function hostMisfitOf(pluginId: string, host: string): Promise<string | null> {
  const [{ registry }, loader, { readHostCapabilities }, { hostMisfit }] = await Promise.all([
    import('../../core/integration-registry.js'), import('../../core/integration-loader.js'),
    import('../../core/hosts/capability-reader.js'), import('../../core/plugins/backend-fit.js'),
  ])
  const requires = loader.pluginRunsOnFacts(registry, pluginId)?.requires ?? []
  return hostMisfit(requires, await readHostCapabilities(host).catch(() => null))
}

/**
 * The view, within the read's deadline: the one read of a plugin's place for this route and a pick's
 * receipt (plugin-jobs-routes.ts), so both say the same. null: not found, or not read in time.
 */
export async function readRunsOnView(pluginId: string, deadlineMs = READ_DEADLINE_MS): Promise<RunsOnView | null | 'late'> {
  return withDeadline(
    runsOnInputOf(pluginId).then((input) => (input ? runsOnView(input) : null)),
    deadlineMs,
    () => 'late' as const,
  )
}

export function mountPluginRunsOnRoute(router: Router): void {
  router.get('/:pluginId/runs-on', async (req, res) => {
    let pluginId: string
    try {
      pluginId = validatePluginId(String(req.params.pluginId ?? ''))
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) })
      return
    }
    // The page asks while it is open: a normal state is a 200 that says the row does not apply.
    const none = (reason: string) => ({ pluginId, applies: false, reason })
    // A replica (the companion, a host's own server) reads its own config, not the leader's: it says
    // nothing about where a plugin runs, so its console never claims a machine is away (review, M3).
    if (isFollower()) { res.json(none('only the leader says where a plugin runs')); return }
    try {
      const answer = await readRunsOnView(pluginId)
      if (answer === 'late') { res.status(503).json({ error: 'Walnut could not read where this plugin runs in time; it tries again' }); return }
      res.json(answer ?? none('this plugin is not on this computer'))
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })
}
