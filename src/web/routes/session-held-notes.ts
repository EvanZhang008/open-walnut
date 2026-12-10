/**
 * GET /api/sessions/:sessionId/held-notes: what waits for this session's next message (notes sent
 * with no reply wanted, Walnut's own notices, a sender's tell), one entry per note, oldest first.
 * Read only (core/sessions/held-notes-list.ts); the chat shows it under experiment held_notes_visible.
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { listHeldNotes } from '../../core/sessions/held-notes-list.js'

export const sessionHeldNotesRouter = Router()

sessionHeldNotesRouter.get('/:sessionId/held-notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notes = await listHeldNotes(req.params.sessionId as string)
    res.json({ count: notes.length, notes })
  } catch (err) {
    next(err)
  }
})
