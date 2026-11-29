/**
 * GET /api/leader/agents-follow: how the org nodes stand in following this leader after a switch
 * (core/org/agents-follow.ts). Read-only; mounted only while the switchable leader's permit runs.
 */
import { Router } from 'express'
import { WALNUT_HOME } from '../../constants.js'
import { readFollow } from '../../core/org/agents-follow.js'

export const agentsFollowRouter = Router()

agentsFollowRouter.get('/agents-follow', (_req, res) => {
  res.json({ follow: readFollow(WALNUT_HOME) })
})
