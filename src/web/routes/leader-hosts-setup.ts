/**
 * /api/leader-hosts/setup: a standby copy and the leader switch set up from Settings > Remote Hosts, with no
 * config.yaml typed (core/leader/switch/setup-run.ts; docs/reference/leader-switch-hosts.md, "Setup").
 *
 *   POST /check      { host, witnesses: [3 place keys] }: the setup's check; changes nothing
 *   POST /           { host, witnesses }: check again, then write `standby` and `leader_switch` and start the first copy
 *   POST /restart    restart this server so it loads the permission (only while a saved setup waits for it)
 *   POST /witnesses  set the witnesses up again now (once the permission is loaded)
 *   POST /copy       take a standby batch now (the first copy's Retry)
 *
 * Who may act: the save changes the machines a switch starts commands on and the witnesses that decide who may write,
 * so only the person at this computer saves (as PUT /api/config's leader_switch rule). The rest changes no setting: a
 * caller on this machine, the person or a session it runs. A paired device reads only. All 404 with the experiment off.
 */
import { Router, type Request, type Response } from 'express'
import { isOnThisMachine, isPersonAtThisMachine } from './expose.js'

export const leaderHostsSetupRouter = Router()

async function experimentOn(): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  return experimentalEnabled((await getConfig()).experimental, 'switchable_leader')
}

/** The gate of every route here: 404 with the experiment off, 403 for a caller who reads only. */
async function gate(req: Request, res: Response): Promise<boolean> {
  if (!await experimentOn()) { res.status(404).json({ error: 'not found' }); return false }
  if (!isOnThisMachine(req)) { res.status(403).json({ error: 'The leader switch is set up from a Walnut window or a session on this machine; this one reads only.', code: 'not_on_this_machine' }); return false }
  return true
}

function picks(req: Request): { host: string; witnesses: string[] } | null {
  const b = (req.body ?? {}) as { host?: unknown; witnesses?: unknown }
  if (typeof b.host !== 'string' || !b.host || !Array.isArray(b.witnesses) || !b.witnesses.every((w) => typeof w === 'string') || b.witnesses.length > 8) return null
  return { host: b.host, witnesses: b.witnesses as string[] }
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
    if (!isPersonAtThisMachine(req)) {
      res.status(403).json({ error: 'Only you, at this computer, can choose the leader switch\'s machines and witnesses (Settings, Remote Hosts).', code: 'person_at_this_machine' })
      return
    }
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
    const [{ readSetupRecord }, { currentLeaderPermit }, { hasRestartHandler, restartSoon }, { ambientTestRun }, { WALNUT_HOME }, { log }] = await Promise.all([
      import('../../core/leader/switch/setup-record.js'), import('../../core/leader/switch/boot.js'), import('../../core/self-update/live-update.js'),
      import('../../core/test-run.js'), import('../../constants.js'), import('../../logging/index.js'),
    ])
    if (!readSetupRecord(WALNUT_HOME)) { res.status(409).json({ error: 'No setup waits for a restart.', code: 'no_setup' }); return }
    if (currentLeaderPermit()) { res.status(409).json({ error: 'Walnut already loaded the permission: no restart is needed.', code: 'not_needed' }); return }
    if (ambientTestRun()) { res.status(409).json({ error: 'A test run does not restart this Walnut.', code: 'test_run' }); return }
    if (!hasRestartHandler()) { res.status(409).json({ error: 'This Walnut cannot restart itself: quit it and open it again.', code: 'no_restart' }); return }
    log.web.info('leader setup: restart asked', { caller: req.get('x-walnut-caller-sid') ?? null })
    restartSoon()
    res.status(202).json({ restarting: true })
  } catch (err) { next(err) }
})

leaderHostsSetupRouter.post('/witnesses', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    const [{ runSetupInit }, { productionInitDeps }, { log }] = await Promise.all([
      import('../../core/leader/switch/setup-run.js'), import('../../core/leader/switch/setup-facts.js'), import('../../logging/index.js'),
    ])
    const deps = await productionInitDeps((level, msg, data) => log.web[level](msg, data))
    if (!deps.permitState()) { res.status(409).json({ error: 'Walnut has not loaded the permission yet: restart it first.', code: 'restart_first' }); return }
    const record = await runSetupInit(deps)
    if (!record) { res.status(409).json({ error: 'No setup from Settings is recorded here.', code: 'no_setup' }); return }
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
