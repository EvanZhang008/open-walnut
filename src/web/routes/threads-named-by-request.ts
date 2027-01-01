/**
 * A request of the Threads routes names a card where the card's id is a value of its own, in the path,
 * the query or the body: never one that stands inside a text. Such a card is there for the request
 * also past its week (core/org/threads-named.ts).
 */
import type { NextFunction, Request, Response } from 'express'
import { THREAD_ID_RE } from '../../core/org/threads-model.js'
import { namingScope } from '../../core/org/threads-named.js'

const DEEP = 4
function idsOf(v: unknown, out: Set<string>, deep = 0): void {
  if (typeof v === 'string') { if (v.length <= 80 && THREAD_ID_RE.test(v)) out.add(v); return }
  if (v && typeof v === 'object' && deep < DEEP) for (const x of Array.isArray(v) ? v : Object.values(v)) idsOf(x, out, deep + 1)
}

export function threadsNamedByRequest(req: Request, res: Response, next: NextFunction): void {
  const ids = new Set<string>()
  for (const part of req.path.split('/')) idsOf(part, ids)
  for (const v of Object.values(req.query)) for (const one of String(v).split(',')) idsOf(one.trim(), ids)
  idsOf(req.body, ids)
  const scope = ids.size ? namingScope(ids) : null
  if (!scope) { next(); return }
  // Not at 'close': a caller that hung up leaves its work running, and a move cut between its two writes would leave the card on both tasks.
  res.once('finish', scope.end)
  scope.run(next)
}
