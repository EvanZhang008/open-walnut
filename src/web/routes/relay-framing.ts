/**
 * The words of a request as they cross the bridge to the machine that delivers them: the user's as he
 * typed them, anyone else's in an envelope that names the sender. Nothing else about the caller is
 * needed on the far side to tell the two apart, and an older daemon or leader carries it unchanged
 * (core/sessions/relayed-asker.ts).
 */
import type { Request } from 'express'

export async function frameForRelay(text: string, personSource: string, req: Request): Promise<string> {
  const { frameStartText, framingCallerOf } = await import('../../core/sessions/send-frame.js')
  const { startRouteSource } = await import('../../core/sessions/send-sent-by.js')
  const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
  const callerSid = req.get('x-walnut-caller-sid')?.trim() || undefined
  const caller = callerSid ? await getSessionByClaudeId(callerSid).catch(() => null) : null
  return frameStartText(text, {
    source: startRouteSource(personSource, req), callerSid, ...(caller ? { caller: await framingCallerOf(caller) } : {}),
  })
}
