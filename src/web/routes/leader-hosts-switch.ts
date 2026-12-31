/**
 * /api/leader-hosts/switch: a leader switch from Settings > Remote Hosts, with the switch command's own job
 * (core/leader/switch/window-switch.ts). Each route: 404 with the experiment off, 403 for a caller off this machine,
 * and only the person at this computer: a switch moves who writes (the same rule as the setup's save).
 *
 *   POST /         { host }: start the switch to that host row's machine. Only after a readiness check of it,
 *                  finished in the last 10 minutes, found the way back (verdict ready); else 409 with its code
 *   POST /cancel   the command's --cancel: offered while the job reads the switch as cancellable
 *   POST /resume   the command's --resume: a switch committed only goes forward (always allowed); one not
 *                  committed is the same one-way move as a start: only where the last readiness check found the
 *                  way back (window-switch.ts resumeRefusal)
 *
 * A job's own refusal (its lock held by a switch the command started, its preflight) is in its record and log, as
 * the job wrote it: the window reads it in GET /api/leader-hosts (`switch`) and never starts it again by itself.
 */
import { Router, type Request, type Response } from 'express'
import { isOnLeaderMachine, isPersonAtLeaderMachine } from '../middleware/this-machine.js'

export const leaderHostsSwitchRouter = Router()

async function gate(req: Request, res: Response): Promise<boolean> {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  if (!experimentalEnabled((await getConfig({ view: true })).experimental, 'switchable_leader')) { res.status(404).json({ error: 'not found' }); return false }
  // The person at the old leader's window counts too (its console, middleware/this-machine.ts isPersonAtLeaderConsole).
  if (!await isOnLeaderMachine(req)) { res.status(403).json({ error: 'A switch is started from a Walnut window on this machine; this one reads only.', code: 'not_on_this_machine' }); return false }
  if (!await isPersonAtLeaderMachine(req)) { res.status(403).json({ error: 'Only you, at this computer, can move your main Walnut (Settings, Remote Hosts).', code: 'person_at_this_machine' }); return false }
  return true
}

/** This server's permission and the machine a host row is, as the start's gate reads them. */
async function context(host: string | null) {
  const [{ WALNUT_HOME }, { currentLeaderPermit }, { readHomeSwitchConfig }, { machineOfHost }, { readinessCheck }] = await Promise.all([
    import('../../constants.js'), import('../../core/leader/switch/boot.js'), import('../../core/leader/switch/settings.js'),
    import('../../core/hosts/own-host-row.js'), import('../../core/leader/switch/readiness.js'),
  ])
  const p = currentLeaderPermit()
  const st = p && !p.trial ? p.runtime.status() : null
  const settings = readHomeSwitchConfig(WALNUT_HOME).settings
  return {
    home: WALNUT_HOME, me: p?.machine ?? '', mayAct: !!st?.mayAct, check: readinessCheck(), settings,
    machine: host ? machineOfHost(settings, host) ?? null : null,
  }
}

async function refused(res: Response, err: unknown): Promise<boolean> {
  const { WindowSwitchRefused } = await import('../../core/leader/switch/window-switch.js')
  if (!(err instanceof WindowSwitchRefused)) return false
  res.status(err.status).json({ error: err.message, code: err.code })
  return true
}

leaderHostsSwitchRouter.post('/', async (req, res, next) => {
  try {
    if (!await gate(req, res)) return
    const host = typeof req.body?.host === 'string' ? req.body.host : ''
    if (!host) { res.status(400).json({ error: 'host is needed' }); return }
    const c = await context(host)
    if (!c.machine) { res.status(409).json({ error: `${host} is not one of the machines in leader_switch.machines (by its id or host_key).`, code: 'not_a_machine' }); return }
    const { startFromWindow } = await import('../../core/leader/switch/window-switch.js')
    const r = await startFromWindow({ home: c.home, host, machine: c.machine, me: c.me, check: c.check, mayAct: c.mayAct })
    ;(await import('../../logging/index.js')).log.web.info('leader switch: started from Settings', { host, machine: c.machine, switchId: r.switchId, pid: r.pid })
    res.status(202).json({ switchId: r.switchId })
  } catch (err) { if (!await refused(res, err)) next(err) }
})

for (const [path, cancel] of [['/cancel', true], ['/resume', false]] as const) {
  leaderHostsSwitchRouter.post(path, async (req, res, next) => {
    try {
      if (!await gate(req, res)) return
      const [c, w] = await Promise.all([context(null), import('../../core/leader/switch/window-switch.js')])
      const facts = await w.windowSwitchFacts(c.home)
      // A pre-commit resume is a start again: the gate of the host row it goes to.
      const resumeAllowed = () => w.resumeRefusal({ facts, host: facts ? w.hostOfMachine(c.settings, facts.to) : '', check: c.check })?.why ?? null
      const r = await w.restartFromWindow({ home: c.home, cancel, resumeAllowed })
      ;(await import('../../logging/index.js')).log.web.info(`leader switch: ${cancel ? 'cancel' : 'resume'} asked from Settings`, { switchId: facts?.id ?? null, restarted: r.restarted })
      res.status(202).json({ restarted: r.restarted })
    } catch (err) { if (!await refused(res, err)) next(err) }
  })
}
