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
 * Who may act (`canAct`, POST): a caller on this machine, the person at its window or a session it runs, and the person
 * at the old leader's window after a switch (its console's device, middleware/this-machine.ts); any other paired device
 * (a phone, a browser elsewhere) reads only. Mounted on every server: a follower's route table sends it to
 * the leader (replica/route-table.ts). The switch's modules load on a call only (flag-off-imports.test.ts).
 *
 * On a follower the GET is the leader's own while it answers (a host replica's dispatcher sends it there, its route-table
 * row an away read; the companion carries it by its console forward), else, with the experiment on as the leader set
 * it, the standby watch's newest note at this server's witness (watch-view.ts), read only, `canAct` false; off, the
 * row's needs_leader, as the dispatcher answers it.
 */
import os from 'node:os'
import path from 'node:path'
import { Router, type Request } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { isOnLeaderMachine, isOnThisMachine } from '../middleware/this-machine.js'
import { leaderHostsSetupRouter } from './leader-hosts-setup.js'
import { leaderHostsSwitchRouter } from './leader-hosts-switch.js'

export const leaderHostsRouter = Router()

async function experimentOn(): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  return experimentalEnabled((await getConfig()).experimental, 'switchable_leader')
}

async function gather(req: Request): Promise<import('../../core/leader/switch/hosts-view.js').LeaderHostsFacts> {
  if (!await experimentOn()) return { on: false }
  const [view, { readHomeSwitchConfig, readHomeConfigRaw }, { currentLeaderPermit }, { standbyRunner }, { readinessCheck }, { getConfig }, { isFollower }, { permitHolderId }, { ownHostRow, ownMachineLabelOf }] = await Promise.all([
    import('../../core/leader/switch/hosts-view.js'), import('../../core/leader/switch/settings.js'), import('../../core/leader/switch/boot.js'),
    import('../../core/standby/runner.js'), import('../../core/leader/switch/readiness.js'), import('../../core/config-manager.js'),
    import('../../core/server-role.js'), import('../../core/machine-id.js'), import('../../core/leader/switch/own-host-row.js'),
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
  // The person at the old leader's window acts too (its console, middleware/this-machine.ts isPersonAtLeaderConsole).
  const canAct = await isOnLeaderMachine(req)
  // A setup from this page starts only from nothing: either section there (typed by hand, or a setup saved) is one.
  const raw = readHomeConfigRaw(WALNUT_HOME)
  const setupFacts = await import('../../core/leader/switch/setup-facts.js')
  const setup = await setupFacts.setupView({ canAct, hasSections: raw.leader_switch != null || raw.standby != null })
  const [{ takeoverWindowRefusal }, limits] = await Promise.all([import('../../core/leader/switch/takeover-window.js'), import('../../core/leader/switch/takeover-limits.js')])
  const saved = limits.limitsOf(settings?.takeover ?? null)
  // What the standby's copy has of the takeover's wait and limit: what is saved once it took a batch after the change.
  const takeoverInUse = saved ? limits.takeoverInUse({
    saved, record: await limits.takeoverLimitsStore(WALNUT_HOME).read().catch(() => null), copyTakenAt: limits.takenAtOf(copy),
    configChangedAt: await (await import('node:fs/promises')).stat(path.join(WALNUT_HOME, 'config.yaml')).then((st) => st.mtimeMs, () => null),
  }) : null
  return {
    on: true,
    canAct,
    at: now,
    section: {
      ok: !!settings, ...(cfg.problem ? { problem: cfg.problem } : {}), relayCommit: !!settings?.relayCommit,
      takeover: saved,
      takeoverRefusal: takeoverWindowRefusal({ standbyHost: cfg.standbyDir ? cfg.standbyHost ?? null : null, check: readinessCheck() }),
      takeoverInUse,
    },
    here: { machine, name: os.hostname().split('.')[0] ?? '', host: ownHostRow(settings, machine, config.hosts as Record<string, unknown> | undefined), label: ownMachineLabelOf(config as never, { machine }), atCaller: isOnThisMachine(req), leads: !isFollower(), permit: permit ? { state: permit.state, mayAct: permit.mayAct, remainingMs: permit.remainingMs, ...(permit.lostTo ? { lostTo: permit.lostTo } : {}) } : null },
    standby,
    witnesses,
    witnessPlaces: settings ? view.witnessPlaceFacts(settings.witnesses, machine, await setupFacts.companionDoorHost(), view.rowOfMachine(settings, config.hosts as Record<string, unknown> | undefined)) : [],
    hosts: view.hostRoles({ aliases: Object.keys(config.hosts ?? {}), standbyHost: cfg.standbyDir ? cfg.standbyHost ?? null : null, settings }),
    check: readinessCheck(),
    setup,
    ...await switchFacts(readinessCheck(), !!permit?.mayAct, settings),
    takenOver: await takenOver(machine, now),
    switchNeeds: (await (await import('../../core/leader/switch/switch-host-needs.js')).switchHostNeedsNow(WALNUT_HOME, config.hosts ?? {}, config.experimental))?.needs ?? null,
    standbyStop: (await import('../../core/leader/switch/standby-stop.js')).lastStandbyStop(),
    // The confirm's lists (only for a caller who may start one) and, on the new leader, the switch that made it lead.
    ...await planFacts({ canAct, machine, settings, copy: standby ? { host: standby.host ?? null, held: copy?.held, underWay: copy?.underWay, unreachable: copy?.unreachable } : null, ownRow: ownHostRow(settings, machine, config.hosts as Record<string, unknown> | undefined), experimental: config.experimental }),
    takeoverOff: await (async () => {
      const m = await import('../../core/leader/switch/standby-stop.js')
      return m.lastTakeoverOff({ record: m.takeoverOffStore(WALNUT_HOME), takeoverOn: !!settings?.takeover, readAt: now })
    })(),
  }
}

/** switch-plan-read.ts's two reads, each within its deadline: a read that fails or is slow leaves its part out. */
async function planFacts(o: { canAct: boolean; machine: string | null; settings: import('../../core/leader/switch/settings.js').LeaderSwitchSettings | null; copy: Parameters<typeof import('../../core/leader/switch/switch-plan-read.js').switchedOf>[0]['copy']; ownRow: string | null; experimental: unknown }) {
  const [read, { readinessCheck }, { experimentalEnabled }, { withDeadline }, { log }] = await Promise.all([
    import('../../core/leader/switch/switch-plan-read.js'), import('../../core/leader/switch/readiness.js'), import('../../core/experimental.js'),
    import('../../lib/with-deadline.js'), import('../../logging/index.js'),
  ])
  const guard = <T>(what: string, p: Promise<T | null>) => withDeadline(p.catch((err: unknown) => { log.web.warn(`leader hosts: the ${what} was not read`, { error: err instanceof Error ? err.message : String(err) }); return null }), PLAN_DEADLINE_MS, () => null)
  const [switchPlan, switched] = await Promise.all([
    o.canAct ? guard('switch plan', read.switchPlanOf({ home: WALNUT_HOME, check: readinessCheck(), experiment: (n) => experimentalEnabled(o.experimental as never, n) })) : Promise.resolve(null),
    guard('switched facts', read.switchedOf({ home: WALNUT_HOME, machine: o.machine, settings: o.settings, copy: o.copy, ownRow: o.ownRow })),
  ])
  return { switchPlan, switched }
}
const PLAN_DEADLINE_MS = 3_000

/**
 * The automatic takeover that made this home the leader, as the page says it (hosts-view.ts takenOverOf): only the last
 * change of leader's record is read, and only when it made this machine lead.
 */
async function takenOver(machine: string | null, now: number): Promise<import('../../core/leader/switch/hosts-view.js').TakenOverFacts | null> {
  const [{ takenOverOf }, { readHistory }, { takeoverDir }, fsp, path] = await Promise.all([
    import('../../core/leader/switch/hosts-view.js'), import('../../core/leader/switch/records.js'), import('../../core/leader/switch/takeover-job.js'),
    import('node:fs/promises'), import('node:path'),
  ])
  const history = readHistory(WALNUT_HOME)
  const last = history.at(-1)
  if (!last || !machine || last.to !== machine) return null
  const record = await fsp.readFile(path.join(takeoverDir(WALNUT_HOME, last.switchId), 'takeover.json'), 'utf8')
    .then((t) => JSON.parse(t) as import('../../core/leader/switch/takeover-job.js').TakeoverRecord, () => null)
  return takenOverOf({ history, takeovers: record?.v === 1 && record.id === last.switchId ? [record] : [], machine, now })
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
  try {
    const [{ isFollower }, { bootPolicy }] = await Promise.all([import('../../core/server-role.js'), import('../../core/boot-policy.js')])
    if (isFollower() && bootPolicy('v1-forward')) {
      // A follower that serves the console itself, its console forward in this process (the companion today). With the
      // leader's experiment off, as before it (its own config's facts, `{ on: false }`). On: the leader's own page while
      // it answers, carried by the forward the console's reads of what this box keeps no copy of take (policy.ts
      // CONSOLE_COPY_READS; the leader runs it as a caller off its machine, so it reads only), else the watch's reading.
      const { leaderExperimentOn } = await import('../../core/replica-takeover.js')
      if (!await leaderExperimentOn('switchable_leader')) { res.json(await gather(req)); return }
      const { forwardUnkept } = await import('../../core/companion-forward.js')
      forwardUnkept(req, res, () => { whileLeaderAway(res).catch(next) })
      return
    }
    // A follower whose front forwards (a host replica's dispatcher) sends this read to the leader while it answers: here, it is away.
    if (isFollower()) { await whileLeaderAway(res); return }
    res.json(await gather(req))
  } catch (err) { next(err) }
})

/** A follower's answer while the leader is away: the watch's notes here with the leader's experiment on, else needs_leader. */
async function whileLeaderAway(res: import('express').Response): Promise<void> {
  // The switch as the user set it on the leader (its config copy here): a follower's own config.yaml is not the user's.
  const { leaderExperimentOn } = await import('../../core/replica-takeover.js')
  if (!await leaderExperimentOn('switchable_leader')) { (await import('../../replica/dispatch.js')).sendNeedsLeader(res, 'fleet_needs_mac'); return }
  const [{ awayFacts }, { witnessRoot }] = await Promise.all([import('../../core/leader/switch/watch-view.js'), import('../../core/machine-id.js')])
  // The Walnut a host replica serves (its env, as server.ts reads it). The companion names none (its own data dir's id
  // is not the leader's): it reads the one Walnut whose witnesses it keeps, and none when it keeps several's.
  const walnutId = (process.env.WALNUT_WALNUT_ID ?? '').trim() || null
  const facts: import('../../core/leader/switch/hosts-view.js').LeaderHostsFacts = { on: true, canAct: false, at: Date.now(), away: await awayFacts({ root: witnessRoot(), walnutId }) }
  res.json(facts)
}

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
    if (!await isOnLeaderMachine(req)) { res.status(403).json({ error: 'A readiness check starts from a Walnut window or a session on this machine; this one reads only.', code: 'not_on_this_machine' }); return }
    const host = typeof req.body?.host === 'string' ? req.body.host : ''
    const [{ readHomeSwitchConfig }, { machineOfHost }, { startReadinessCheck }, { productionReadinessDeps }] = await Promise.all([
      import('../../core/leader/switch/settings.js'), import('../../core/leader/switch/own-host-row.js'), import('../../core/leader/switch/readiness.js'),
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
