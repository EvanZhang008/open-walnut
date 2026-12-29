/**
 * Does a session:error tell a person that their session failed? Every listener that shows or sends
 * one to a person (a card, a move to Needs you, a turn-error hook, a push, an error row or frame)
 * asks this; one that only ends the turn does not. No for the exit of a process a person's Stop, or any other stop asked for, ended
 * (SessionErrorEvent.endedByPerson, judged by providers/claude-code-session.ts personEndOutlives):
 * the event is still that turn's end. Every listener of the event and its stance on that one:
 * tests/core/session-error-listeners-ratchet.test.ts.
 *
 * Import-free, so the browser imports the same rule (web/src/cache/session-cache.ts, web/src/hooks/useSessionStream.ts).
 */
export function sessionErrorTellsPerson(data: unknown): boolean {
  return !(data !== null && typeof data === 'object' && (data as { endedByPerson?: unknown }).endedByPerson === true)
}
