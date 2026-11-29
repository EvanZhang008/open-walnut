/**
 * Every JSON answer a host replica makes itself (its away reads and writes, its refusals, the
 * error handler's) in the words for its leader (replication/leader-words.ts): "your Mac" says
 * "Walnut's leader" where the leader is not a Mac. A forwarded answer is the leader's own bytes
 * and never passes here; the dispatcher's own answers (dispatch.ts sendJson) take the same rewrite.
 */
import type { NextFunction, Request, Response } from 'express'
import { leaderOnMac, leaderWordsIn } from '../core/replication/needs-leader.js'

export function leaderWordsAnswers(_req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res)
  res.json = ((body?: unknown) => json(leaderOnMac() ? body : leaderWordsIn(res.statusCode, body))) as Response['json']
  next()
}
