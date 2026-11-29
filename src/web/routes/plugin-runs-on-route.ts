/**
 * GET /api/plugin-runtime/:pluginId/runs-on: what the plugin's one "Runs on" row says (its page in
 * Apps, the experiment `plugin_backend_on_host`), from plugins/runs-on-view.ts. The pick itself is
 * the existing write, PUT /:pluginId/jobs/run-on (plugin-jobs-routes.ts), and the hold's way out
 * POST /:pluginId/backend/sign-in-here.
 *
 * Read only from what this server holds (the config, the plugins it found, each host's link and
 * durable facts, the host-server views): no host is dialled, and the whole read has a deadline, so a
 * slow file never pins the page's request. Where the backend is placed and runs is the runner's own
 * answer (backend-runner.ts whereBackendRuns), and each machine's capabilities are the ones Automatic
 * reads (hosts/capability-reader.ts), so the row never says another thing than what runs. A replica
 * answers that the row does not apply: only the leader says what runs where.
 */
import os from 'node:os'
import type { Router } from 'express'
import { validatePluginId } from '../../core/plugins/ids.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { RUNS_ON_LOCAL, runsOnView, type RunsOnHost, type RunsOnInput } from '../../core/plugins/runs-on-view.js'
import type { BackendPlacementConfig } from '../../core/plugins/backend-runner.js'
import { isFollower } from '../../core/server-role.js'

const READ_DEADLINE_MS = 4_000

/** Walnut's own machine, as the standard names it: This Mac, else its host name. */
export function localMachineName(): string {
  if (os.platform() === 'darwin') return 'This Mac'
  return os.hostname().split('.')[0] || 'This computer'
}

/** Every machine a plugin may run on, as this server knows it now: never the cloud box, no host asked. */
async function runsOnHosts(): Promise<RunsOnHost[]> {
  const [fleet, { getConfig }, { readHostCapabilities }, { ownCapabilityWords }] = await Promise.all([
    import('../../core/hosts/fleet.js'), import('../../core/config-manager.js'), import('../../core/hosts/capability-reader.js'), import('../../core/plugins/backend-runner.js'),
  ])
  const config = await getConfig()
  const conns = await fleet.fleetConnections()
  const entries = fleet.fleetEntries(config).filter((e) => e.kind !== 'bridge')
  return Promise.all(entries.map(async (e) => {
    const caps = await readHostCapabilities(e.local ? RUNS_ON_LOCAL : e.host).catch(() => null)
    // This machine's system is its process's, as Automatic reads it (backend-runner.ts ownCapabilityWords).
    const own = e.local ? ownCapabilityWords(caps) : null
    const tags = own ? own.tags : caps?.tags ?? []
    return {
      key: e.local ? RUNS_ON_LOCAL : e.host,
      label: e.local ? localMachineName() : e.label,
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
  const [{ registry }, loader, { getConfig }, runner, { placedNowOf }, { readFormerLeaderHost }, { pluginBackendWroteSecretOn }, hostServer] = await Promise.all([
    import('../../core/integration-registry.js'), import('../../core/integration-loader.js'), import('../../core/config-manager.js'),
    import('../../core/plugins/backend-runner.js'), import('../../core/plugins/backend-placement.js'), import('../../core/plugins/plugins-on-hosts.js'),
    import('../../core/plugins/backend-elsewhere.js'), import('../../core/host-server/index.js'),
  ])
  const facts = loader.pluginRunsOnFacts(registry, pluginId)
  const record = loader.getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)
  if (!facts || !record || pluginId === 'local') return null
  const config = await getConfig()
  // Read once, without blocking, and handed to the runner's own read (L6 of the review).
  const former = await readFormerLeaderHost()
  const [hosts, where, automatic] = await Promise.all([
    runsOnHosts(), runner.whereBackendRuns(pluginId, { formerLeader: former }), runner.automaticBackendHosts(config as BackendPlacementConfig, former),
  ])
  const placedOn = where.placedOn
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
    refusal: loader.pluginBackendPlacementRefusal(registry, pluginId),
    placedOn,
    automaticOn: automatic.get(pluginId) ?? null,
    liveThere: !!placedOn && where.runsOn === placedOn,
    reportStands: now !== null && now !== 'away',
    notLiveWhy: report && report.state !== 'live' ? report.why ?? null : null,
    heldBy: pluginBackendWroteSecretOn(pluginId),
    // Whether this server runs it now (its lifecycle), so "away" says whether anything runs it meanwhile.
    runsHereNow: record.state === 'active',
  }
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
      const answer = await withDeadline(
        runsOnInputOf(pluginId).then((input) => (input ? runsOnView(input) : none('this plugin is not on this computer'))),
        READ_DEADLINE_MS,
        () => null,
      )
      if (!answer) { res.status(503).json({ error: 'Walnut could not read where this plugin runs in time; it tries again' }); return }
      res.json(answer)
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })
}
