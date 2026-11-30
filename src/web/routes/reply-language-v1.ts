/**
 * GET /api/v1/me/reply-language: what the send gate holds a session's words for the user to
 * (ops/reply-language-gate.ts). `rule` is the user's Reply language setting, `script` the script
 * it asks for, null while the setting names none or the `reply_language_gate` experiment is off.
 * `name` is the user's first name from his profile (memory/USER.md, owed-to-user.ts userNameOf), so
 * the gate reads a task note's "<name>: ..." Progress line as his, as a close does.
 * Reads config and the profile only; a replica answers from its copy.
 */
import { Router, type Request, type Response } from 'express'
import { readReplyLanguageGate } from '../../core/reply-language-gate-setting.js'

export const replyLanguageV1Router = Router()

replyLanguageV1Router.get('/me/reply-language', async (_req: Request, res: Response) => {
  const gate = await readReplyLanguageGate()
  const { refreshUserProfile } = await import('../../core/sessions/user-profile-context.js')
  const { userNameOf } = await import('../../core/sessions/owed-to-user.js')
  const name = userNameOf((await refreshUserProfile().catch(() => null))?.text ?? '')
  res.json({ ...gate, ...(name ? { name } : {}) })
})
