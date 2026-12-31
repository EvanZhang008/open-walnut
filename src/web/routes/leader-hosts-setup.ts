/**
 * /api/leader-hosts/setup: a standby copy and the leader switch set up from Settings > Remote Hosts, with no
 * config.yaml typed (core/leader/switch/setup-run.ts; docs/reference/leader-switch-hosts.md, "Setup").
 *
 *   POST /check      { host, witnesses: [3 place keys] }: the setup's check; changes nothing
 *   POST /           { host, witnesses }: check again, then write `standby` and `leader_switch` and start the first copy
 *   POST /restart    restart this server so it loads the permission (while a saved setup waits for it), or drops it
 *                    (after an undo)
 *   POST /witnesses  set the witnesses up again now (once the permission is loaded)
 *   POST /copy       take a standby batch now (the first copy's Retry)
 *   POST /undo       remove both sections and the record while no witness was set up (core/leader/switch/setup-follow.ts)
 *   POST /stop       stop the standby copy: the takeover off, a read back of the standby's watch, then `standby` removed
 *                    (core/leader/switch/standby-stop.ts); 409 standby_unconfirmed when the read back cannot show it safe
 *   POST /takeover-off the automatic takeover off, then the same read back; the copies run on. 409 takeover_unconfirmed
 *                    while the read back cannot show the standby will not start one; { check: true } reads back only
 *                    (409 takeover_on when it is on again)
 *   POST /takeover-limits { afterS?, maxBehindS? }: the takeover's wait and copy limit, each one of the page's choices,
 *                    only while it is on (409 takeover_off; core/leader/switch/takeover-limits.ts)
 *
 * Who may act: the save, the undo and the stop change the machines a switch starts commands on and the witnesses that decide who
 * may write, so only the person at this computer does them (as PUT /api/config's leader_switch rule). The rest changes
 * no setting: a caller on this machine, the person or a session it runs. After a switch the person at the old leader's
 * window (its console) turns the takeover off, changes its wait and limit, and stops the standby copy too, as the
 * approved design names (option 1: the takeover's settings; never on); every other route stays this machine's. Any other paired device reads only. All 404 with the experiment off.
 */
import { Router, type Request, type Response } from 'express'
import { isOnLeaderMachine, isOnThisMachine, isPersonAtLeaderMachine, isPersonAtThisMachine } from '../middleware/this-machine.js'

export const leaderHostsSetupRouter = Router()

async function experimentOn(): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  return experimentalEnabled((await getConfig({ view: true })).experimental, 'switchable_leader')
}

/** What the old leader's window may do here after a switch (its console): only what the design names, the takeover's settings (off, its wait and limit) and the stop. */
interface ConsoleOk { console?: boolean }

/** The gate of every route here: 404 with the experiment off, 403 for a caller who reads only. */
async function gate(req: Request, res: Response, o: ConsoleOk = {}): Promise<boolean> {
  if (!await experimentOn()) { res.status(404).json({ error: 'not found' }); return false }
  // `console`: the person at the old leader's window counts too (middleware/this-machine.ts isPersonAtLeaderConsole).
  if (!(o.console ? await isOnLeaderMachine(req) : isOnThisMachine(req))) { res.status(403).json({ error: 'The leader switch is set up from a Walnut window or a session on this machine; this one reads only.', code: 'not_on_this_machine' }); return false }
  return true
}

function picks(req: Request): { host: string; witnesses: string[] } | null {
  const b = (req.body ?? {}) as { host?: unknown; witnesses?: unknown }
  if (typeof b.host !== 'string' || !b.host || !Array.isArray(b.witnesses) || !b.witnesses.every((w) => typeof w === 'string') || b.witnesses.length > 8) return null
  return { host: b.host, witnesses: b.witnesses as string[] }
}

async function personAtThisMachine(req: Request, res: Response, o: ConsoleOk = {}): Promise<boolean> {
  if (o.console ? await isPersonAtLeaderMachine(req) : isPersonAtThisMachine(req)) return true
  res.status(403).json({ error: 'Only you, at this computer, can choose the leader switch\'s machines and witnesses (Settings, Remote Hosts).', code: 'person_at_this_machine' })
  return false
}

async function answerRefusal(res: Response, err: unknown): Promise<boolean> {
  const { SetupRefused } = await import('../../core/leader/switch/setup-run.js')
  if (!(err instanceof SetupRefused)) return false
  res.status(err.status).json({ error: err.message, code: err.code, ...(err.check ? { check: err.check } : {}) })
  return true
}

leaderHostsSetupRouter.post('/check', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    const p = picks(req)
    if (!p) { res.status(400).json({ error: 'host and witnesses (place keys) are needed' }); return }
    const [{ setupCheck }, { productionSetupDeps }] = await Promise.all([import('../../core/leader/switch/setup-run.js'), import('../../core/leader/switch/setup-facts.js')])
    res.json({ check: await setupCheck(p.host, p.witnesses, await productionSetupDeps()) })
  } catch (err) { if (!await answerRefusal(res, err)) next(err) }
})

leaderHostsSetupRouter.post('/', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    // The witnesses decide who may write, and the machines name where a switch starts a server: the person's.
    if (!await personAtThisMachine(req, res)) return
    const p = picks(req)
    if (!p) { res.status(400).json({ error: 'host and witnesses (place keys) are needed' }); return }
    const [{ saveSetup }, { productionSetupDeps }, { log }] = await Promise.all([
      import('../../core/leader/switch/setup-run.js'), import('../../core/leader/switch/setup-facts.js'), import('../../logging/index.js'),
    ])
    const record = await saveSetup(p.host, p.witnesses, await productionSetupDeps())
    log.web.info('leader setup: saved from Settings', { host: p.host, witnesses: record.witnesses.map((w) => `${w.id}@${w.at}`) })
    res.json({ record })
  } catch (err) { if (!await answerRefusal(res, err)) next(err) }
})

leaderHostsSetupRouter.post('/restart', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    const [{ readSetupRecord }, { currentLeaderPermit }, { readHomeConfigRaw }, { WALNUT_HOME }] = await Promise.all([
      import('../../core/leader/switch/setup-record.js'), import('../../core/leader/switch/boot.js'), import('../../core/leader/switch/settings.js'), import('../../constants.js'),
    ])
    const loaded = !!currentLeaderPermit()
    // A saved setup waits for the permission, or an undo left it loaded with nothing to run on.
    const waits = !loaded && !!readSetupRecord(WALNUT_HOME)
    const undone = loaded && readHomeConfigRaw(WALNUT_HOME).leader_switch == null
    if (!waits && !undone) { res.status(409).json({ error: loaded ? 'Walnut already loaded the permission: no restart is needed.' : 'No setup waits for a restart.', code: loaded ? 'not_needed' : 'no_setup' }); return }
    const r = await restartNow(req, waits ? 'to load the permission' : 'to drop the permission after an undo')
    if (r) { res.status(409).json(r); return }
    res.status(202).json({ restarting: true })
  } catch (err) { next(err) }
})

/** Restart this server now, or why not (refused in a test run, and where nothing would start it again). */
async function restartNow(req: Request, why: string): Promise<{ error: string; code: string } | null> {
  const [{ hasRestartHandler, restartSoon }, { ambientTestRun }, { log }] = await Promise.all([
    import('../../core/self-update/live-update.js'), import('../../core/test-run.js'), import('../../logging/index.js'),
  ])
  if (ambientTestRun()) return { error: 'A test run does not restart this Walnut.', code: 'test_run' }
  if (!hasRestartHandler()) return { error: 'This Walnut cannot restart itself: quit it and open it again.', code: 'no_restart' }
  log.web.info(`leader setup: restart asked ${why}`, { caller: req.get('x-walnut-caller-sid') ?? null })
  restartSoon()
  return null
}

leaderHostsSetupRouter.post('/witnesses', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    const [{ runSetupInit, resumeSetupFollow }, { productionInitDeps }, { log }] = await Promise.all([
      import('../../core/leader/switch/setup-follow.js'), import('../../core/leader/switch/setup-facts.js'), import('../../logging/index.js'),
    ])
    const deps = await productionInitDeps((level, msg, data) => log.web[level](msg, data))
    if (!deps.permitState()) { res.status(409).json({ error: 'Walnut has not loaded the permission yet: restart it first.', code: 'restart_first' }); return }
    const record = await runSetupInit(deps)
    if (!record) { res.status(409).json({ error: 'No setup from Settings is recorded here.', code: 'no_setup' }); return }
    // A follow that stopped trying starts again from this Retry.
    if (!record.init?.ok) resumeSetupFollow(deps)
    res.json({ record })
  } catch (err) { next(err) }
})

leaderHostsSetupRouter.post('/copy', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    const runner = (await import('../../core/standby/runner.js')).standbyRunner()
    if (!runner) { res.status(409).json({ error: 'No standby copy runs here.', code: 'no_copy' }); return }
    // The batch runs beside the answer: the page follows it in the copy's facts.
    void runner.runOnce().catch(() => null)
    res.status(202).json({ started: true })
  } catch (err) { next(err) }
})

leaderHostsSetupRouter.post('/undo', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    if (!await personAtThisMachine(req, res)) return
    const [{ undoSetup, UndoRefused }, { productionUndoDeps }, { currentLeaderPermit }, { log }] = await Promise.all([
      import('../../core/leader/switch/setup-follow.js'), import('../../core/leader/switch/setup-facts.js'), import('../../core/leader/switch/boot.js'), import('../../logging/index.js'),
    ])
    try {
      const record = await undoSetup(await productionUndoDeps())
      log.web.info('leader setup: undone from Settings', { host: record.host })
      // A permission loaded at the restart runs until the next one: restart now where Walnut can.
      const refused = currentLeaderPermit() ? await restartNow(req, 'to drop the permission after an undo') : null
      res.json({ undone: true, restart: !currentLeaderPermit() ? 'none' : refused ? 'needed' : 'now', ...(refused ? { why: refused.error } : {}) })
    } catch (err) {
      if (!(err instanceof UndoRefused)) throw err
      res.status(err.status).json({ error: err.message, code: err.code })
    }
  } catch (err) { next(err) }
})

/** The standby host the person saw (null: a folder on this machine); undefined from an older page, not checked. */
function expectedHost(req: Request): { host: string | null } | undefined {
  const host = (req.body as { host?: unknown } | undefined)?.host
  return typeof host === 'string' || host === null ? { host } : undefined
}

leaderHostsSetupRouter.post('/takeover-off', async (req, res, next) => {
  try {
    if (!await gate(req, res, { console: true })) return
    // A leader_switch change: the person's, as PUT /api/config's rule for that section.
    if (!await personAtThisMachine(req, res, { console: true })) return
    const [{ turnTakeoverOff, productionStandbyStopDeps, StandbyStopRefused }, { WALNUT_HOME }, { log }, { clause }] = await Promise.all([
      import('../../core/leader/switch/standby-stop.js'), import('../../constants.js'), import('../../logging/index.js'), import('../../utils/format.js'),
    ])
    try {
      // `check` (Check again): read back only; it never turns off a takeover turned on again meanwhile.
      const check = (req.body as { check?: unknown } | undefined)?.check === true
      const r = await turnTakeoverOff(await productionStandbyStopDeps(WALNUT_HOME, process.env), expectedHost(req), { check })
      log.web.info('leader takeover: turned off from Settings', r.confirmed ? { host: r.host, turnedOff: r.turnedOff, readBack: r.readBack } : { host: r.host, turnedOff: r.turnedOff, code: r.code, why: r.why })
      if (r.confirmed) { res.json(r); return }
      res.status(409).json({ ...r, error: `Turned off here, not confirmed by ${r.host ?? 'the standby'} yet (${clause(r.why)}): until it reads the change it may still take over.`, code: 'takeover_unconfirmed', readBack: r.code })
    } catch (err) {
      if (!(err instanceof StandbyStopRefused)) throw err
      res.status(err.status).json({ error: err.message, code: err.code })
    }
  } catch (err) { next(err) }
})

leaderHostsSetupRouter.post('/takeover-limits', async (req, res, next) => {
  try {
    if (!await gate(req, res, { console: true })) return
    // A leader_switch change: the person's, as PUT /api/config's rule for that section.
    if (!await personAtThisMachine(req, res, { console: true })) return
    const [{ saveTakeoverLimits, productionTakeoverLimitsDeps, TakeoverLimitsRefused }, { WALNUT_HOME }, { log }] = await Promise.all([
      import('../../core/leader/switch/takeover-limits.js'), import('../../constants.js'), import('../../logging/index.js'),
    ])
    try {
      const b = (req.body ?? {}) as { afterS?: unknown; maxBehindS?: unknown }
      const r = await saveTakeoverLimits(await productionTakeoverLimitsDeps(WALNUT_HOME), { afterS: b.afterS, maxBehindS: b.maxBehindS })
      log.web.info('leader takeover: wait and limit saved from Settings', { afterS: r.saved.afterS, maxBehindS: r.saved.maxBehindS, changed: r.changed })
      res.json(r)
    } catch (err) {
      if (!(err instanceof TakeoverLimitsRefused)) throw err
      res.status(err.status).json({ error: err.message, code: err.code })
    }
  } catch (err) { next(err) }
})

leaderHostsSetupRouter.post('/stop', async (req, res, next) => {
  try {
    if (!await gate(req, res, { console: true })) return
    // It ends what lets another machine take over: the person's, as the undo.
    if (!await personAtThisMachine(req, res, { console: true })) return
    const [{ stopStandbyCopy, productionStandbyStopDeps, StandbyStopRefused }, { WALNUT_HOME }, { log }, { clause }] = await Promise.all([
      import('../../core/leader/switch/standby-stop.js'), import('../../constants.js'), import('../../logging/index.js'), import('../../utils/format.js'),
    ])
    try {
      // The host the person confirmed the stop for.
      const r = await stopStandbyCopy(await productionStandbyStopDeps(WALNUT_HOME, process.env), expectedHost(req))
      log.web.info('standby copy: stop from Settings', r.stopped ? { host: r.host, stopped: true, readBack: r.readBack } : { host: r.host, stopped: false, code: r.code, why: r.why })
      if (r.stopped) { res.json(r); return }
      res.status(409).json({ ...r, error: `Not stopped: ${r.host ?? 'the standby'} has not confirmed it won't take over (${clause(r.why)}).${r.takeoverTurnedOff ? ' Your main Walnut turned the automatic takeover off for it.' : ''} The copy still runs.`, code: 'standby_unconfirmed', readBack: r.code })
    } catch (err) {
      if (!(err instanceof StandbyStopRefused)) throw err
      res.status(err.status).json({ error: err.message, code: err.code })
    }
  } catch (err) { next(err) }
})
