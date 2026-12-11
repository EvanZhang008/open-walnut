/**
 * GET /api/sessions/:sessionId/held-notes: what waits for this session's next message (notes sent
 * with no reply wanted, Walnut's own notices, a sender's tell), one entry per note, oldest first.
 * Read only (core/sessions/held-notes-list.ts); the chat shows it under experiment held_notes_visible.
 * Only the leader keeps the held notes: a replica (a host replica or the companion) holds none, so
 * it answers needs_leader, never an empty list that reads as "nothing waits" (src/replica/route-table.ts).
 * A store that cannot answer here (never opened, or its file could not be read) answers 503
 * held_notes_unavailable, for the same reason.
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { HeldNotesUnavailable, listHeldNotes } from '../../core/sessions/held-notes-list.js'
import { isFollower } from '../../core/server-role.js'
import { NeedsLeaderError } from '../../core/replication/needs-leader.js'

export const sessionHeldNotesRouter = Router()

/** The needs_leader why (route-table.ts row and this route's own answer on a follower). */
export const HELD_NOTES_NEED_LEADER = 'held_notes_need_leader'

sessionHeldNotesRouter.get('/:sessionId/held-notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) throw new NeedsLeaderError(HELD_NOTES_NEED_LEADER)
    const notes = await listHeldNotes(req.params.sessionId as string)
    res.json({ count: notes.length, notes })
  } catch (err) {
    // The store cannot answer: say so (the chat shows it cannot read them), never an empty list.
    if (err instanceof HeldNotesUnavailable) {
      res.status(503).json({ error: { code: err.code, why: err.why, message: err.message } })
      return
    }
    next(err)
  }
})
