/**
 * GET /api/plugin-runtime/:pluginId/runs-on: what the plugin's one "Runs on" row says (its page in
 * Apps, the experiment `plugin_backend_on_host`), from plugins/runs-on-view.ts. The pick itself is
 * the existing write, PUT /:pluginId/jobs/run-on (plugin-jobs-routes.ts), and the hold's way out
 * POST /:pluginId/backend/sign-in-here.
 *
 * Read only from what this server holds (the config, the plugins it found, each host's link and
 * last probe, the host-server views): no host is dialled, and the whole read has a deadline, so a
 * slow file never pins the page's request. A replica answers that the row does not apply: only the
 * leader says what runs where.
 */
import os from 'node:os'
import type { Router } from 'express'
import { validatePluginId } from '../../core/plugins/ids.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { RUNS_ON_LOCAL, runsOnView, type RunsOnHost, type RunsOnInput } from '../../core/plugins/runs-on-view.js'

const READ_DEADLINE_MS = 4_000

/** Walnut's own machine, as the standard names it: This Mac, else its host name. */
export function localMachineName(): string {
  if (os.platform() === 'darwin') return 'This Mac'
  return os.hostname().split('.')[0] || 'This computer'
}

/** Every machine a plugin may run on, as this server knows it now: never the cloud box, no host asked. */
async function runsOnHosts(): Promise<RunsOnHost[]> {
  const [fleet, { getConfig }] = await Promise.all([import('../../core/hosts/fleet.js'), import('../../core/config-manager.js')])
  const config = await getConfig()
  const conns = await fleet.fleetConnections()
  const now = Date.now()
  const entries = fleet.fleetEntries(config).filter((e) => e.kind !== 'bridge')
  return Promise.all(entries.map(async (e) => {
    const conn = (conns.get(e.host) ?? [])[0]
    const parts = await fleet.localParts(e, conn)
    const card = fleet.assembleCard(e, conn, parts, { vitals: null, load: null, spend: null, now })
    return {
      key: e.local ? RUNS_ON_LOCAL : e.host,
      label: e.local ? localMachineName() : e.label,
      local: e.local,
      os: card.capabilities.os,
      tags: card.capabilities.tags,
      unknown: card.capabilities.unknown,
      connected: card.connection.connected,
    }
  }))
}

/** What the view is built from, for one plugin; null for a plugin this server did not find. */
export async function runsOnInputOf(pluginId: string): Promise<RunsOnInput | null> {
  const [{ registry }, loader, { getConfig }, runner, placement, { formerLeaderHost }, { pluginBackendWroteSecretOn }, hostServer] = await Promise.all([
    import('../../core/integration-registry.js'), import('../../core/integration-loader.js'), import('../../core/config-manager.js'),
    import('../../core/plugins/backend-runner.js'), import('../../core/plugins/backend-placement.js'), import('../../core/plugins/plugins-on-hosts.js'),
    import('../../core/plugins/backend-elsewhere.js'), import('../../core/host-server/index.js'),
  ])
  const facts = loader.pluginRunsOnFacts(registry, pluginId)
  const record = loader.getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)
  if (!facts || !record || pluginId === 'local') return null
  const config = await getConfig()
  const hosts = await runsOnHosts()
  const placedOn = runner.placedBackends(config, { placeable: (id) => loader.pluginBackendPlaceable(registry, id) }).get(pluginId) ?? null
  const view = placedOn ? hostServer.peekHostServerViews().find((v) => v.hostKey === placedOn) : undefined
  const decision = placedOn ? placement.leaderRunsBackend(pluginId, placedOn, view) : null
  const report = view?.server?.pluginBackends?.[pluginId]
  return {
    plugin: { id: pluginId, name: record.name, requires: facts.requires, hasBackend: facts.hasBackend, hasJobs: facts.hasJobs },
    chosen: config.plugin_jobs?.[pluginId]?.run_on ?? null,
    hosts,
    formerLeader: formerLeaderHost(),
    experimentOn: runner.backendExperimentOn(config),
    movesBackend: facts.movesBackend,
    refusal: loader.pluginBackendPlacementRefusal(registry, pluginId),
    placedOn,
    liveThere: decision ? !decision.runs : false,
    reportStands: !!view && placement.backendReportStands(view) && view.program === 'replica',
    notLiveWhy: report && report.state !== 'live' ? report.why ?? null : null,
    heldBy: pluginBackendWroteSecretOn(pluginId),
  }
}

export function mountPluginRunsOnRoute(router: Router, opts: { cloudMode: boolean }): void {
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
    if (opts.cloudMode) { res.json(none('only the Mac says where a plugin runs')); return }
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
