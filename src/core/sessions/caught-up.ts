/**
 * The lines a session reads again after this server restarted (a leader's read-on from its last
 * judged turn end: providers/claude-code-session.ts, experiment sessions_attach_read_on) mark what
 * their handling emits `caughtUp` (event-bus.ts BusEvent.caughtUp). Some of them the process before
 * the restart already streamed to every chat, and the rest are in the transcript a chat reads after
 * its reconnect, so none of the events that draw a chat is drawn again: each reader that streams a
 * session to a chat (the console's stream fan-out, the phone's session stream, a lane turn's relay)
 * skips these. State and turn ends are not in the list: a background panel, a status and a turn's
 * end are the session's now.
 */
import type { BusEvent } from '../event-bus.js';

export const CAUGHT_UP_UNDRAWN: ReadonlySet<string> = new Set([
  'session:text-delta', 'session:thinking-delta', 'session:tool-use', 'session:tool-result',
  'session:system-event', 'session:user-line', 'session:unknown-event', 'session:live-activity',
  'session:team-agent-delta',
]);

/** A chat never draws this event again (a caught-up line's, of a kind that draws). */
export function caughtUpUndrawn(event: Pick<BusEvent, 'name' | 'caughtUp'>): boolean {
  return event.caughtUp === true && CAUGHT_UP_UNDRAWN.has(event.name);
}
