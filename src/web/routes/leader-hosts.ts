/**
 * /api/leader-hosts: the switchable leader in Settings > Remote Hosts (core/leader/switch/hosts-view.ts).
 *
 *   GET          the page's facts: `{ on: false }` with the experiment switchable_leader off (nothing else is read);
 *                else which machine is the main Walnut, the standby copy and how far behind it is, the witnesses as
 *                this server reads them, each host row's role, the readiness check, and `canAct`
 *   POST /check  { host }: start the readiness check of that host row (core/leader/switch/readiness.ts); changes
 *                nothing about who leads. The running one is answered as it is; another host's while one runs: 409
 *   GET  /check  the readiness check running or last run (null: none)
 *   /setup/*     a setup from this page (routes/leader-hosts-setup.ts)
 *
 * Who may act (`canAct`, POST): a caller on this machine, the person at its window or a session it runs; a paired
 * device (a phone, a browser elsewhere) reads only. Mounted on every server: a follower's route table sends it to
 * the leader (replica/route-table.ts). The switch's modules load on a call only (flag-off-imports.test.ts).
 */
import os from 'node:os'
import { Router, type Request } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { isOnThisMachine } from './expose.js'
import { leaderHostsSetupRouter } from './leader-hosts-setup.js'
import { leaderHostsSwitchRouter } from './leader-hosts-switch.js'

export const leaderHostsRouter = Router()

async function experimentOn(): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  return experimentalEnabled((await getConfig()).experimental, 'switchable_leader')
}

async function gather(req: Request): Promise<import('../../core/leader/switch/hosts-view.js').LeaderHostsFacts> {
  if (!await experimentOn()) return { on: false }
  const [view, { readHomeSwitchConfig, readHomeConfigRaw }, { currentLeaderPermit }, { standbyRunner }, { readinessCheck }, { getConfig }, { isFollower }, { permitHolderId }] = await Promise.all([
    import('../../core/leader/switch/hosts-view.js'), import('../../core/leader/switch/settings.js'), import('../../core/leader/switch/boot.js'),
    import('../../core/standby/runner.js'), import('../../core/leader/switch/readiness.js'), import('../../core/config-manager.js'),
    import('../../core/server-role.js'), import('../../core/machine-id.js'),
  ])
  const now = Date.now()
  const cfg = readHomeSwitchConfig(WALNUT_HOME)
  const config = await getConfig()
  const settings = cfg.settings
  const p = currentLeaderPermit()
  const permit = p && !p.trial ? p.runtime.status() : null
  const copy = standbyRunner()?.copyState() ?? null
  const standby = cfg.standbyDir
    ? { ...(copy ?? { host: cfg.standbyHost ?? null, dir: cfg.standbyDir }), behindS: view.behindSeconds(copy, now) }
    : null
  const witnesses = settings && p && !p.trial
    ? await view.witnessFacts(() => p.runtime.readWitnesses(), settings.witnesses.map((w) => w.id), now)
    : null
  const machine = permitHolderId()
  const canAct = isOnThisMachine(req)
  // A setup from this page starts only from nothing: either section there (typed by hand, or a setup saved) is one.
  const raw = readHomeConfigRaw(WALNUT_HOME)
  const setupFacts = await import('../../core/leader/switch/setup-facts.js')
  const setup = await setupFacts.setupView({ canAct, hasSections: raw.leader_switch != null || raw.standby != null })
  const { takeoverWindowRefusal } = await import('../../core/leader/switch/takeover-window.js')
  return {
    on: true,
    canAct,
    at: now,
    section: {
      ok: !!settings, ...(cfg.problem ? { problem: cfg.problem } : {}), relayCommit: !!settings?.relayCommit,
      takeover: settings?.takeover ? { afterS: Math.round(settings.takeover.afterMs / 1000), maxBehindS: Math.round(settings.takeover.maxBehindMs / 1000) } : null,
      takeoverRefusal: takeoverWindowRefusal({ standbyHost: cfg.standbyDir ? cfg.standbyHost ?? null : null, check: readinessCheck() }),
    },
    here: { machine, name: os.hostname().split('.')[0] ?? '', leads: !isFollower(), permit: permit ? { state: permit.state, mayAct: permit.mayAct, remainingMs: permit.remainingMs, ...(permit.lostTo ? { lostTo: permit.lostTo } : {}) } : null },
    standby,
    witnesses,
    witnessPlaces: settings ? view.witnessPlaceFacts(settings.witnesses, machine, await setupFacts.companionDoorHost()) : [],
    hosts: view.hostRoles({ aliases: Object.keys(config.hosts ?? {}), standbyHost: cfg.standbyDir ? cfg.standbyHost ?? null : null, settings }),
    check: readinessCheck(),
    setup,
    ...await switchFacts(readinessCheck(), !!permit?.mayAct, settings),
  }
}

/**
 * The switch from this home as the window shows it (window-switch.ts); whether the window offers a start to the host
 * its last readiness check was of (null, or the start's refusal: its code and words); and before a switch's commit,
 * whether it offers a resume (the start's gate, of the host row the switch goes to).
 */
async function switchFacts(check: import('../../core/leader/switch/readiness.js').ReadinessCheckState | null, mayAct: boolean, settings: import('../../core/leader/switch/settings.js').LeaderSwitchSettings | null) {
  const [w, { readSwitchState }, { lockHolder, switchLockFile }] = await Promise.all([
    import('../../core/leader/switch/window-switch.js'), import('../../core/leader/switch/flow.js'), import('../../core/leader/switch/records.js'),
  ])
  const sw = await w.windowSwitchFacts(WALNUT_HOME)
  const offer = check ? { host: check.host, refusal: w.startRefusal({ host: check.host, machine: check.machine, check, mayAct, open: readSwitchState(WALNUT_HOME), lockHeld: !!lockHolder(switchLockFile(WALNUT_HOME)) }) } : null
  const host = sw ? w.hostOfMachine(settings, sw.to) : null
  const resume = sw && host && !sw.committed ? { host, refusal: w.resumeRefusal({ facts: sw, host, check }) } : null
  return { switch: sw ? { ...sw, host } : null, switchOffer: offer, switchResume: resume }
}

leaderHostsRouter.get('/', async (req, res, next) => {
  try { res.json(await gather(req)) } catch (err) { next(err) }
})

leaderHostsRouter.use('/setup', leaderHostsSetupRouter)
leaderHostsRouter.use('/switch', leaderHostsSwitchRouter)

leaderHostsRouter.get('/check', async (_req, res, next) => {
  try {
    if (!await experimentOn()) { res.status(404).json({ error: 'not found' }); return }
    res.json({ check: (await import('../../core/leader/switch/readiness.js')).readinessCheck() })
  } catch (err) { next(err) }
})

leaderHostsRouter.post('/check', async (req, res, next) => {
  try {
    if (!await experimentOn()) { res.status(404).json({ error: 'not found' }); return }
    if (!isOnThisMachine(req)) { res.status(403).json({ error: 'A readiness check starts from a Walnut window or a session on this machine; this one reads only.', code: 'not_on_this_machine' }); return }
    const host = typeof req.body?.host === 'string' ? req.body.host : ''
    const [{ readHomeSwitchConfig }, { machineOfHost }, { startReadinessCheck }, { productionReadinessDeps }] = await Promise.all([
      import('../../core/leader/switch/settings.js'), import('../../core/leader/switch/hosts-view.js'), import('../../core/leader/switch/readiness.js'),
      import('../../core/leader/switch/readiness-deps.js'),
    ])
    const cfg = readHomeSwitchConfig(WALNUT_HOME)
    if (!cfg.settings) { res.status(409).json({ error: `The leader switch is not set up: ${cfg.problem ?? 'config.yaml has no leader_switch section'}.`, code: 'not_set_up' }); return }
    if (!cfg.standbyDir || cfg.standbyHost !== host) { res.status(409).json({ error: `${host || 'That host'} keeps no standby copy: a switch goes to the host that keeps it.`, code: 'not_standby' }); return }
    const machine = machineOfHost(cfg.settings, host)
    if (!machine) { res.status(409).json({ error: `${host} is not one of the machines in leader_switch.machines (by its id or host_key).`, code: 'not_a_machine' }); return }
    const r = startReadinessCheck(host, machine, productionReadinessDeps())
    if (!r.ok) { res.status(409).json({ error: r.why, code: 'check_running' }); return }
    res.json({ check: r.check })
  } catch (err) { next(err) }
})
