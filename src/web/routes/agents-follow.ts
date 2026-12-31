/**
 * /api/leader/agents-follow: how the org nodes stand in following this leader after a switch
 * (core/org/agents-follow.ts), read by Settings > Phones & Cloud's "Agent move progress" card. File reads only.
 * It answers while the switchable leader's permit runs, and whenever the experiment switchable_leader is on
 * (a server that leads with no permit: a test server shows the card); otherwise 404, which the card reads as no card.
 *
 *   GET                 `follow` is null with no record yet; `error` says a record is there that could not be read;
 *                       `current` is the switch this machine was promoted by (promoted.json: its id, the machines
 *                       and when), so a reader tells an old round from this one; `here` names this machine.
 *   POST /unread        the card read nothing for five minutes: said once in this server's log as an error, so it
 *                       shows in Walnut Health (core/notifications/audience.ts: no popup).
 */
import os from 'node:os'
import { Router } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'

/** `permitRuns`: the switchable leader's permit runs in this server (it answers then whatever the experiment says). */
export function agentsFollowRouter(permitRuns: () => boolean): Router {
  const router = Router()
  const answers = async (): Promise<boolean> => {
    if (permitRuns()) return true
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'switchable_leader')
  }

  router.get('/agents-follow', async (_req, res, next) => {
    try {
      if (!await answers()) { res.status(404).json({ error: 'not found' }); return }
      // The switch's records load on a call only (flag-off-imports.test.ts: nothing imports the switch statically).
      const [{ readFollowState }, promoted] = await Promise.all([
        import('../../core/org/agents-follow.js'),
        import('../../core/leader/switch/records.js').then(({ readPromoted }) => readPromoted(WALNUT_HOME)).catch(() => null),
      ])
      const state = await readFollowState(WALNUT_HOME)
      const current = promoted ? {
        switchId: promoted.switchId,
        ...(promoted.state ? { state: promoted.state } : {}),
        ...(promoted.from ? { from: promoted.from } : {}),
        ...(promoted.to ? { to: promoted.to } : {}),
        ...(promoted.oldMachineHost ? { oldMachineHost: promoted.oldMachineHost } : {}),
        ...(promoted.at ? { at: promoted.at } : {}),
      } : null
      res.json({ ...state, current, here: { mac: process.platform === 'darwin', name: os.hostname().split('.')[0] ?? '' } })
    } catch (err) { next(err) }
  })

  router.post('/agents-follow/unread', async (req, res, next) => {
    try {
      if (!await answers()) { res.status(404).json({ error: 'not found' }); return }
      const body = (req.body ?? {}) as { switchId?: unknown; since?: unknown; why?: unknown }
      const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined)
      log.session.error('leader switch: the agent move progress could not be read for five minutes', {
        switchId: text(body.switchId, 200), since: text(body.since, 40), why: text(body.why, 300),
      })
      res.json({ ok: true })
    } catch (err) { next(err) }
  })
  return router
}
