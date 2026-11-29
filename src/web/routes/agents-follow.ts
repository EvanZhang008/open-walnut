/**
 * GET /api/leader/agents-follow: how the org nodes stand in following this leader after a switch
 * (core/org/agents-follow.ts). Read-only; mounted only while the switchable leader's permit runs.
 * `follow` is null with no record yet; `error` says a record is there that could not be read; `current`
 * is the switch this machine was promoted by (promoted.json), so a reader tells an old round from this one.
 */
import { Router } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { readFollowState } from '../../core/org/agents-follow.js'

export const agentsFollowRouter = Router()

agentsFollowRouter.get('/agents-follow', async (_req, res) => {
  // The switch's records load on a call only (flag-off-imports.test.ts: nothing imports the switch statically).
  const [state, promoted] = await Promise.all([
    readFollowState(WALNUT_HOME),
    import('../../core/leader/switch/records.js').then(({ readPromoted }) => readPromoted(WALNUT_HOME)).catch(() => null),
  ])
  res.json({ ...state, current: promoted ? { switchId: promoted.switchId, ...(promoted.state ? { state: promoted.state } : {}) } : null })
})
