/**
 * A plugin's jobs in Settings (src/core/plugin-jobs/): where they run, how each is,
 * its log, and the "Runs on" choice. Mounted under /api/plugin-runtime/:pluginId/jobs.
 *
 *   GET  /:pluginId/jobs                     the view (5 s deadline on the daemon, else its last answer)
 *   GET  /:pluginId/jobs/:job/logs?lines&host the newest lines of one job's log (10 s deadline)
 *   PUT  /:pluginId/jobs/run-on {runOn}      "" / "__local__" (this computer) or a host key
 *   POST /:pluginId/backend/sign-in-here     a plugin held because its sign-in changed on the machine
 *                                            it ran on runs here again, with this machine's own sign-in
 *
 * Only the Mac says what runs where: a replica answers 503, except to the GET.
 * The GET is a status the plugin page reads every 10 s, so a normal state (a plugin
 * with no jobs, a replica, a test server, which places none) answers 200 with no
 * jobs and the reason, never an error status the browser logs on every read.
 */
import type { Request, Response, Router } from 'express'
import { validatePluginId } from '../../core/plugins/ids.js'
import { linkFailureAnswer } from '../middleware/link-failure-answer.js'
import type { BackendPlacementConfig } from '../../core/plugins/backend-places.js'
import type { BackendReceipt } from '../../core/plugins/backend-placement.js'

function idOf(value: string | string[] | undefined): string {
  return validatePluginId(Array.isArray(value) ? value[0] ?? '' : value ?? '')
}

function statusOf(error: unknown): number {
  const s = (error as { status?: unknown } | null)?.status
  return typeof s === 'number' && s >= 400 && s < 600 ? s : 400
}

/**
 * A caught error as the answer, in its own words (the page shows them, and they name the machine):
 * the job's machine away first, with the status and code of every host link failure (503
 * host_reconnecting; 504 host_no_answer for a write that went out), else its own status, else 400.
 */
function answerError(req: Request, res: Response, error: unknown): void {
  const words = error instanceof Error ? error.message : String(error)
  const link = (error as { status?: unknown } | null)?.status === undefined ? linkFailureAnswer(error, req.method) : null
  if (link) { res.status(link.status).json({ error: words, code: link.code }); return }
  res.status(statusOf(error)).json({ error: words })
}

/**
 * What a "Runs on" choice means for a plugin's backend while the experiment plugin_backend_on_host
 * is on: null when it places no backend (the experiment off, `local`, a plugin the person installed
 * that declares jobs, whose choice moves only its jobs), else taken (with the words for a placement
 * on another machine), or refused with why (a machine without what the plugin needs; a plugin that
 * cannot run there; back here after it wrote a newer credential on the machine that led before).
 * Any machine of Walnut's that has what the plugin needs can be picked. The machine that led before
 * keeps its handed-over sign-in; any other starts with none, and the person signs in there. Nothing
 * is copied either way. `group`: the plugins that move with it (a plugin and what it depends on).
 */
async function backendPlacement(pluginId: string, runOn: string, config: { hosts?: Record<string, { label?: string }> } & BackendPlacementConfig): Promise<{ ok: true; receipt?: BackendReceipt; group?: string[] } | { ok: false; why: string } | null> {
  const { backendExperimentOn } = await import('../../core/plugins/backend-places.js')
  if (!backendExperimentOn(config) || pluginId === 'local') return null
  const [{ registry }, loader, { checkBackendPlacement, moveBackRefusal, placementModeOn }, { readFormerLeaderHosts }, { pluginBackendWroteSecretOn }] = await Promise.all([
    import('../../core/integration-registry.js'), import('../../core/integration-loader.js'),
    import('../../core/plugins/backend-placement.js'), import('../../core/plugins/plugins-on-hosts.js'), import('../../core/plugins/backend-elsewhere.js'),
  ])
  const { pluginBackendPlacementRefusal, getPluginLifecycleRecords } = loader
  const keepers = await readFormerLeaderHosts()
  const former = keepers[0] ?? null
  const toLeader = !runOn || runOn === '__local__'
  const mode = toLeader ? 'home' : placementModeOn(runOn, former)
  // A plugin whose choice is about its backend but that cannot run there yet (a credential place
  // Walnut does not know, a write to an account the leader does not count): refused with why.
  // A plugin the person installed is refused on every machine that kept a handed-over home (any former leader), not only the newest.
  const refusalFor = (id: string): string | null => pluginBackendPlacementRefusal(registry, id, mode)
    ?? (!toLeader && mode === 'own' && keepers.includes(runOn) && loader.pluginBackendHandoverStrict(registry, id, false) ? pluginBackendPlacementRefusal(registry, id, 'home') : null)
  const refusal = refusalFor(pluginId)
  if (!refusal && !loader.pluginBackendPlaceable(registry, pluginId, mode)) return null
  const strict = loader.pluginBackendHandoverStrict(registry, pluginId)
  const record = getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)
  const name = record?.name ?? pluginId
  // Whether it does its work here until that machine does, read as the row reads it (the view's
  // facts, plugin-runs-on-route.ts): the leader keeps running a placed plugin until its host reports
  // it live (backend-runner.ts), but that does the work only where this machine has what it needs.
  // Not read in time: not known, and the receipt says only that the pick is saved (never that the
  // plugin works here because its process runs: 2026-11-30 review, blocker 3).
  const read = await (readReceiptFacts ?? (async (id: string) => (await import('./plugin-runs-on-route.js')).readRunsOnView(id, 2_000)))(pluginId).catch(() => null)
  const facts = read && read !== 'late' ? read.facts : null
  const runsHere = facts ? facts.runsNow === '__local__' && facts.readable : null
  const label = runOn ? config.hosts?.[runOn]?.label : undefined
  const misfit = toLeader ? null : await (await import('./plugin-runs-on-route.js')).hostMisfitOf(pluginId, runOn)
  // An installed plugin whose code its replica said it does not hold: refused with that, nothing stops
  // (backend-placement.ts codeHeldOn; an older replica that does not say reads as unknown and is accepted).
  if (!toLeader && await (await import('./plugin-runs-on-route.js')).codeMissingOn(pluginId, runOn)) {
    return { ok: false, why: (await import('../../core/plugins/backend-placement.js')).codeMissingRefusal(name, label?.trim() || runOn) }
  }
  // A plugin whose handover never overlaps needs the machine's Walnut to hand it over (stop a built-in one at its lease on a leader with
  // no leader switch; ask before it starts one again): an older build is refused with that (backend-placement.ts strictPlacementRefused;
  // a machine that did not report is accepted).
  if (!toLeader && await (await import('./plugin-runs-on-route.js')).leaseMissingOn(pluginId, runOn)) {
    return { ok: false, why: (await import('../../core/plugins/backend-placement.js')).leaseMissingRefusal(name, label?.trim() || runOn) }
  }
  const check = checkBackendPlacement({ pluginName: name, host: runOn, ...(label ? { hostLabel: label } : {}), formerLeader: former, ...(misfit ? { misfit } : {}) })
  if (!check.ok) return check
  // Automatic (no pick, or a pick of this machine, which counts as one) for a plugin that belongs on
  // the machine that led before by what it needs: it goes there, as a pick of it would
  // (backend-placement.ts backendPlaceOf), and the words say so.
  if (check.where === 'leader' && !refusal) {
    const { automaticBackendHosts } = await import('../../core/plugins/backend-places.js')
    const auto = (await automaticBackendHosts(config, former)).get(pluginId)
    if (auto) return { ok: true, receipt: await receiptOf(name, pluginId, auto, config, { runsHere, automatic: runOn === '__local__' ? 'this-machine' : 'none' }) }
  }
  if (check.where !== 'leader' && refusal) {
    return { ok: false, why: `${name} cannot run on ${label?.trim() || check.host}: ${refusal.replace(/\.$/, '')}. Nothing was copied.` }
  }
  // The plugins it depends on, or that depend on it, move with it: each must be placeable there too.
  const group = loader.pluginPlacementGroup(registry, pluginId)
  if (check.where !== 'leader') {
    for (const other of group) {
      if (other === pluginId) continue
      const why = refusalFor(other)
      const otherName = getPluginLifecycleRecords(registry).find((r) => r.id === other)?.name ?? other
      if (why) return { ok: false, why: `${name} cannot run on ${label?.trim() || check.host}: it runs with ${otherName}, and ${otherName} cannot run there: ${why.replace(/\.$/, '')}. Nothing was copied.` }
    }
  }
  // A placement counts its sends through this leader's write permission (backend-leader-sends.ts): while the gate a send passes
  // is shut, a NEW choice of another machine is refused, with the reason and what to do (review round 4, M1). A plugin already
  // pinned on that machine (the same pick again: a retry) is no new choice: it keeps running there and its sends wait for the gate (N5).
  const pinned = (config as { plugin_jobs?: Record<string, { run_on?: unknown } | undefined> }).plugin_jobs?.[pluginId]?.run_on === runOn
  if (check.where !== 'leader' && !pinned) {
    const gate = await (await import('../../core/plugins/backend-leader-sends.js')).placementSendGate(group.includes(pluginId) ? group : [pluginId, ...group])
    if (gate) return { ok: false, why: (await import('../../core/plugins/send-gate-words.js')).sendGateRefusal(gate, name, label?.trim() || check.host) }
  }
  // A try again of a pick that fell back, while that machine is not connected, cannot work: say when to try (the row's key says the same).
  if (check.where !== 'leader' && pinned) {
    const [{ pluginBackendFellBack }, { runsOnHosts }] = await Promise.all([import('../../core/plugins/backend-elsewhere.js'), import('./plugin-runs-on-route.js')])
    if (pluginBackendFellBack(pluginId)?.host === check.host && (await runsOnHosts()).find((h) => h.key === check.host)?.connected === false) {
      return { ok: false, why: `${label?.trim() || check.host} is offline. Try again when it's back.` }
    }
  }
  // Back to the leader, after it wrote a credential of its own there: refused, nothing copied.
  // The whole group moves back with it, so a plugin of the group that wrote a credential there holds the move too.
  if (check.where === 'leader') {
    for (const id of new Set([pluginId, ...group])) {
      const wroteOn = pluginBackendWroteSecretOn(id)
      if (!wroteOn) continue
      const who = getPluginLifecycleRecords(registry).find((r) => r.id === id)?.name ?? id
      return { ok: false, why: moveBackRefusal(who, config.hosts?.[wroteOn]?.label?.trim() || wroteOn) }
    }
  }
  if (check.where === 'leader') return { ok: true, ...(group.length > 1 ? { group } : {}) }
  const together = group.length > 1 ? group.filter((id) => id !== pluginId).map((id) => getPluginLifecycleRecords(registry).find((r) => r.id === id)?.name ?? id) : []
  const again = pinned
  return { ok: true, group, receipt: await receiptOf(name, pluginId, check.host, config, { runsHere, ...(mode === 'own' ? { own: true } : {}), ...(strict ? { strict: true as const } : {}), ...(again ? { again: true as const } : {}), ...(together.length ? { together } : {}) }) }
}

/** Tests: how a receipt reads the facts (null: the row's own read, within 2 s). */
let readReceiptFacts: ((pluginId: string) => Promise<Awaited<ReturnType<typeof import('./plugin-runs-on-route.js')['readRunsOnView']>>>) | null = null
export function _setReceiptFactsReaderForTest(fn: typeof readReceiptFacts): void {
  readReceiptFacts = fn
}

/** The receipt of a placement on `host`, by where the plugin stands there now (backend-placement.ts placementReceipt). */
async function receiptOf(name: string, pluginId: string, host: string, config: { hosts?: Record<string, { label?: string }> }, o: { runsHere: boolean | null; automatic?: 'none' | 'this-machine'; own?: true; strict?: true; again?: true; together?: string[] }): Promise<BackendReceipt> {
  const [{ placementReceipt, placedNowOf }, { peekHostServerViews }] = await Promise.all([
    import('../../core/plugins/backend-placement.js'), import('../../core/host-server/index.js'),
  ])
  const view = peekHostServerViews().find((v) => v.hostKey === host)
  const label = config.hosts?.[host]?.label?.trim() || host
  // What it says in Details: the plugin's own step on that machine (its system as the fleet read it) and what stops meanwhile.
  const [{ ownSignInStep, placedLimits }, { runsOnHosts }] = await Promise.all([import('../../core/plugins/own-sign-in.js'), import('./plugin-runs-on-route.js')])
  const os = o.own ? (await runsOnHosts().catch(() => [])).find((h) => h.key === host)?.os ?? null : null
  const step = o.own ? ownSignInStep(pluginId, { label, os }) : null
  return placementReceipt(name, label, { now: placedNowOf(view, pluginId), ...o, signIn: step?.words ?? null, limits: placedLimits(pluginId, label) })
}

export function mountPluginJobsRoutes(router: Router, opts: { cloudMode: boolean }): void {
  const onMacOnly = (res: { status(n: number): { json(b: unknown): void } }): boolean => {
    if (!opts.cloudMode) return false
    res.status(503).json({ error: 'plugin jobs are shown and placed on the Mac' })
    return true
  }

  router.get('/:pluginId/jobs', async (req, res) => {
    try {
      const pluginId = idOf(req.params.pluginId)
      const none = (reason: string) => ({ pluginId, declared: [], jobs: [], reason })
      if (opts.cloudMode) { res.json(none('plugin jobs are shown and placed on the Mac')); return }
      const { getPluginJobsManager, pluginJobsOffReason } = await import('../../core/plugin-jobs/index.js')
      const m = getPluginJobsManager()
      if (!m) { res.json(none(pluginJobsOffReason() ?? 'plugin jobs are not available here')); return }
      res.json(await m.status(pluginId) ?? none('this plugin has no jobs'))
    } catch (error) {
      answerError(req, res, error)
    }
  })

  router.get('/:pluginId/jobs/:job/logs', async (req, res) => {
    if (onMacOnly(res)) return
    try {
      const pluginId = idOf(req.params.pluginId)
      const job = Array.isArray(req.params.job) ? req.params.job[0] ?? '' : req.params.job
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(job)) throw new Error('Invalid job name')
      const lines = Math.max(1, Math.min(2000, Number(req.query.lines) || 200))
      const host = typeof req.query.host === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(req.query.host) ? req.query.host : undefined
      const { getPluginJobsManager, pluginJobsOffReason } = await import('../../core/plugin-jobs/index.js')
      const m = getPluginJobsManager()
      if (!m) { res.status(503).json({ error: pluginJobsOffReason() ?? 'plugin jobs are not available here' }); return }
      res.json(await m.logs(pluginId, job, lines, host))
    } catch (error) {
      answerError(req, res, error)
    }
  })

  router.put('/:pluginId/jobs/run-on', async (req, res) => {
    if (onMacOnly(res)) return
    try {
      const pluginId = idOf(req.params.pluginId)
      const raw = (req.body as { runOn?: unknown } | undefined)?.runOn
      const runOn = typeof raw === 'string' ? raw.trim() : ''
      const { getConfig, setPluginJobsRunOn } = await import('../../core/config-manager.js')
      const config = await getConfig()
      if (runOn && runOn !== '__local__') {
        const hosts = config.hosts ?? {}
        if (!Object.prototype.hasOwnProperty.call(hosts, runOn)) {
          res.status(400).json({ error: `${runOn} is not a host in Settings, Hosts` })
          return
        }
      }
      // With the experiment plugin_backend_on_host, a plugin's "Runs on" places its backend: on any
      // machine of Walnut's that has what it needs (plugins/backend-placement.ts).
      const backend = await backendPlacement(pluginId, runOn, config)
      if (backend && !backend.ok) {
        res.status(400).json({ error: backend.why, code: 'backend_placement_refused' })
        return
      }
      // A plugin and what it depends on move together (a dependency left on another machine would not start).
      for (const id of new Set([pluginId, ...(backend?.ok ? backend.group ?? [] : [])])) await setPluginJobsRunOn(id, runOn)
      // A pick again after a fallback to this machine tries that machine once more (backend-runner.ts).
      if (backend?.ok) { const { retryBackendPlacement } = await import('../../core/plugins/backend-runner.js'); retryBackendPlacement(pluginId) }
      const { emitConfigChanged } = await import('../../core/config-broadcast.js')
      // The whole config, as every writer sends it: a client takes the payload as its config.
      emitConfigChanged(await getConfig(), ['web-ui'], { source: 'api' })
      // `backend`: one short line by where it stands now; `backendMore`: the detail the page opens on request.
      res.json({ pluginId, runOn: runOn || '__local__', ...(backend?.ok && backend.receipt ? { backend: backend.receipt.words, backendMore: backend.receipt.more } : {}) })
    } catch (error) {
      answerError(req, res, error)
    }
  })

  // "I checked, start again" for a damaged solo send ledger (core/leader/switch/local-sends.ts): the button of its Walnut Health
  // item is the person's own request; an agent must bring his own words, checked in Walnut's record (send-ledger-reset.ts).
  router.post('/send-ledger/reset', async (req, res) => {
    if (onMacOnly(res)) return
    try {
      const answer = await (await import('./send-ledger-reset.js')).answerSendLedgerReset(req)
      res.status(answer.status).json(answer.json)
    } catch (error) {
      answerError(req, res, error)
    }
  })

  // The person signs a plugin in here again (review round 2, N1): one the leader holds because its
  // sign-in changed on the machine it ran on (plugins/backend-record.ts) runs here again with this
  // machine's own sign-in, which the plugin renews or asks for as it always does. The hold outlives
  // the experiment, so this works with it off too. Nothing is copied.
  router.post('/:pluginId/backend/sign-in-here', async (req, res) => {
    if (onMacOnly(res)) return
    try {
      const pluginId = idOf(req.params.pluginId)
      const record = await import('../../core/plugins/backend-record.js')
      const host = record.backendWroteSecretOn(pluginId)
      if (!host) {
        res.status(409).json({ error: `${pluginId} is not held for a sign-in on another machine: nothing to do`, code: 'no_sign_in_hold' })
        return
      }
      const [{ getConfig, setPluginJobsRunOn }, { registry }, { getPluginLifecycleRecords }, { signedInHereWords }, { settleBackendHere }, { emitConfigChanged }, { changedBy }, { log }] = await Promise.all([
        import('../../core/config-manager.js'), import('../../core/integration-registry.js'), import('../../core/integration-loader.js'),
        import('../../core/plugins/backend-placement.js'), import('../../core/plugins/backend-runner.js'), import('../../core/config-broadcast.js'),
        import('./changed-by.js'), import('../../logging/index.js'),
      ])
      const config = await getConfig()
      const name = getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)?.name ?? pluginId
      const label = config.hosts?.[host]?.label?.trim() || host
      // Who lifted the hold is kept with it (the record) and logged: a person, a task's session, an agent.
      const by = await changedBy(req)
      record.noteBackendSignedInHere(pluginId, by)
      log.web.info('plugin backend hold lifted: signed in here again', { pluginId, host, by })
      // Still placed on that machine: it comes back here (the runner, when it runs, moves it).
      const placed = (config as { plugin_jobs?: Record<string, { run_on?: unknown } | undefined> }).plugin_jobs?.[pluginId]?.run_on
      if (placed === host) await setPluginJobsRunOn(pluginId, '')
      emitConfigChanged(await getConfig(), ['web-ui'], { source: 'api' })
      await settleBackendHere(pluginId)
      // Automatic may still place it there (it needs what this machine lacks): then it says so.
      const { whereBackendRuns } = await import('../../core/plugins/backend-places.js')
      const where = await whereBackendRuns(pluginId)
      const receipt = signedInHereWords(name, label, { stays: where.placedOn === host })
      res.json({ pluginId, runOn: '__local__', backend: receipt.words, backendMore: receipt.more })
    } catch (error) {
      answerError(req, res, error)
    }
  })
}
