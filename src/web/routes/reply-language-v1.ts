/**
 * GET /api/v1/me/reply-language: what the send gate holds a session's words for the user to
 * (ops/reply-language-gate.ts). `rule` is the user's Reply language setting, `script` the script
 * it asks for, null while the setting names none or the `reply_language_gate` experiment is off.
 * Reads config only; a replica answers from its copy. With `?note_of=<task id>`, `noteRule` is the
 * content rule the service of that task's note states (null: none), which the gate lets a note meet.
 */
import { Router, type Request, type Response } from 'express'
import { readReplyLanguageGate } from '../../core/reply-language-gate-setting.js'

export const replyLanguageV1Router = Router()

replyLanguageV1Router.get('/me/reply-language', async (req: Request, res: Response) => {
  const { fromOwnMachine } = await import('../../replica/companion-own-reads.js')
  // A session on the companion's machine is held to the user's setting, in the companion's copy: its own names none.
  const gate = await readReplyLanguageGate(await fromOwnMachine(req) ? await (await import('../../core/config-manager.js')).replicaConfig() : undefined)
  // `holdLive`: the script live views hold a streaming reply to (lib/reply-language-live.ts); null
  // while the turn-end check is off by WALNUT_REPLY_LANGUAGE_GATE=0, as it then sends none back.
  const holdLive = process.env.WALNUT_REPLY_LANGUAGE_GATE === '0' ? null : gate.script
  const noteOf = typeof req.query.note_of === 'string' ? req.query.note_of : ''
  if (!noteOf) { res.json({ ...gate, holdLive }); return }
  const { getTask, noteContentRule } = await import('../../core/task-manager.js')
  const task = await getTask(noteOf).catch(() => null)
  res.json({ ...gate, holdLive, noteRule: task ? noteContentRule(task) : null })
})

/** Lines one read may ask for, and how long it waits for their translations. */
const TRANSLATE_MAX_LINES = 60
const TRANSLATE_WAIT_MS = 6_000

/**
 * POST /api/v1/progress-lines/translate {texts}: the translations of progress lines in another
 * language than the user's Reply language (core/sessions/step-translate.ts), for a view that shows
 * them to him (the web chat, a subagent's lane). Answers within TRANSLATE_WAIT_MS with what is
 * translated by then, `{ translations: { <line>: <translation> } }`; a line not in it stays out.
 */
replyLanguageV1Router.post('/progress-lines/translate', async (req: Request, res: Response) => {
  const raw = (req.body as { texts?: unknown } | undefined)?.texts
  if (!Array.isArray(raw) || raw.length > TRANSLATE_MAX_LINES || !raw.every((t) => typeof t === 'string')) {
    res.status(400).json({ error: { code: 'invalid_texts', message: `texts is an array of at most ${TRANSLATE_MAX_LINES} strings` } })
    return
  }
  const { translateSteps } = await import('../../core/sessions/step-translate.js')
  // A line too long to translate whole is left untranslated (out of view), the others are not.
  const got = await translateSteps(raw as string[], TRANSLATE_WAIT_MS).catch(() => new Map<string, string>())
  res.json({ translations: Object.fromEntries(got) })
})
