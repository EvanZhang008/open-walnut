/**
 * Who asks, and their words, as a request crosses the bridge to the machine that delivers them: the
 * user's words as he typed them, anyone else's in an envelope that names the sender. Nothing else about
 * the caller is needed on the far side to tell the two apart, and an older daemon or leader carries it
 * unchanged (core/sessions/relayed-asker.ts).
 */
import type { Request } from 'express'
import { routeIsPerson, startRouteSource } from '../../core/sessions/send-sent-by.js'
import { standInWire, type RelayedStandIn } from '../../core/sessions/relayed-asker.js'

/** What a relay says of who asked. */
export interface RelayAsker { person: boolean; source: string; callerSid?: string; wire: { standIn?: RelayedStandIn } }

/**
 * Read once, before the route waits for anything: a stand-in's mark ends with its connection
 * (core/test-run.ts), so a check that hung up while its picture was shrunk would read as the user.
 */
export function relayAskerOf(req: Request, personSource: string): RelayAsker {
  return {
    person: routeIsPerson(req), source: startRouteSource(personSource, req),
    callerSid: req.get('x-walnut-caller-sid')?.trim() || undefined, wire: standInWire(),
  }
}

export async function frameForRelay(text: string, asker: RelayAsker): Promise<string> {
  if (asker.person) return text
  const { frameStartText, framingCallerOf } = await import('../../core/sessions/send-frame.js')
  const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
  const { source, callerSid } = asker
  const caller = callerSid ? await getSessionByClaudeId(callerSid).catch(() => null) : null
  return frameStartText(text, { source, callerSid, ...(caller ? { caller: await framingCallerOf(caller) } : {}) })
}
