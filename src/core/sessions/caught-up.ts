/**
 * The one answer to "is this session event a line drawn before, not this moment's": every reader
 * that draws a session's stream, or adds its words to an answer, asks drawnBefore.
 *
 * Two ways a line is read again: at or below the runner's consumed watermark (a daemon replay;
 * the event's data says `replayed: true`), and a leader's read-on after this server restarted
 * (providers/claude-code-session.ts, experiment sessions_attach_read_on), whose events are marked
 * `caughtUp` (event-bus.ts BusEvent.caughtUp). Some of a read-on's lines the process before the
 * restart already streamed to every chat, and the rest are in the transcript a chat reads after its
 * reconnect, so none of the kinds below is drawn again. State and turn ends are not in the list: a
 * background panel, a status and a turn's end are the session's now.
 */
import type { BusEvent } from '../event-bus.js';

/** The kinds a line read on after a restart emits that a chat draws (each one the runner emits for such a line). */
export const CAUGHT_UP_UNDRAWN: ReadonlySet<string> = new Set([
  'session:text-delta', 'session:thinking-delta', 'session:tool-use', 'session:tool-result',
  'session:system-event', 'session:unknown-event',
]);

/**
 * Was this event's line drawn before (read again)? `keepsReplays`: a stream fan-out that takes a
 * watermark replay on purpose (the console's and the phone's stream buffers, which place it by its
 * message id, and raise the streaming phase from it: web/server.ts enforceStreamingPhase): only a
 * read-on's line is drawn before for it.
 */
export function drawnBefore(event: Pick<BusEvent, 'name' | 'caughtUp' | 'data'>, opts: { keepsReplays?: true } = {}): boolean {
  if (event.caughtUp === true && CAUGHT_UP_UNDRAWN.has(event.name)) return true;
  return !opts.keepsReplays && (event.data as { replayed?: unknown } | null | undefined)?.replayed === true;
}
