/**
 * `line-taken` on the companion, for a session it streams from its host's raw output (bridge-registry.ts
 * forwardJsonlLine): which message the model has from here on (core/sessions/line-taken.ts).
 *
 *   marker of a delivery (`walnut-injected`: one message, its id) ──▶ waits, as its id and one flag
 *   the CLI's word on a line's uuid (`command_lifecycle`)         ──▶ the markers in a row whose ids make that uuid
 *   `started`                                                     ──▶ the frame, and they are forgotten
 *
 * A marker holds no uuid, and one can wait for a line the CLI never names. But a line's uuid is made from the ids
 * of the messages in it (providers/batch-uuid.ts lineUuidFor), so which markers are whose is computed, never told
 * from their order. A line that matches none (a question's own uuid, a line of the CLI's own, a message sent again
 * in another batch) says nothing here: the phone then goes by the transcript's rows.
 */
import { bringsReport, lineTaken, type LineTaken } from '../../core/sessions/line-taken.js';
import { lineUuidFor } from '../../providers/batch-uuid.js';

interface Marker { id: string; report: boolean }

/** Bounds: a host's output is long, and a marker whose line never comes must not pin memory. */
const MAX_SESSIONS = 500;
const MAX_MARKERS = 16;
const waiting = new Map<string, Marker[]>();

function keep(sessionId: string, markers: Marker[]): void {
  waiting.delete(sessionId);
  if (markers.length) waiting.set(sessionId, markers.slice(-MAX_MARKERS));
  if (waiting.size > MAX_SESSIONS) waiting.delete(waiting.keys().next().value as string);
}

/** Reads one parsed line of the output; the frame to send when a line of the person's or Walnut's was taken. */
export function bridgeLineTaken(sessionId: string, line: Record<string, unknown>): LineTaken | null {
  if (line.type === 'user' && line.subtype === 'walnut-injected') {
    const id = line.walnutMessageId;
    const message = (line.message as { content?: unknown } | undefined)?.content;
    if (typeof id !== 'string' || typeof message !== 'string') return null;
    // Delivered again: its last marker is the one that ran.
    const before = (waiting.get(sessionId) ?? []).filter((m) => m.id !== id);
    keep(sessionId, [...before, { id, report: bringsReport({ message }) }]);
    return null;
  }
  if (line.type !== 'command_lifecycle' || line.state !== 'started' || typeof line.command_uuid !== 'string') return null;
  const markers = waiting.get(sessionId) ?? [];
  for (let from = 0; from < markers.length; from++) {
    for (let to = from + 1; to <= markers.length; to++) {
      const its = markers.slice(from, to);
      if (lineUuidFor(its) !== line.command_uuid) continue;
      keep(sessionId, [...markers.slice(0, from), ...markers.slice(to)]);
      return lineTaken(its);
    }
  }
  return null;
}

/** Tests: what is held for a session, so its size and content can be read. */
export function waitingMarkersForTesting(sessionId: string): readonly Marker[] {
  return waiting.get(sessionId) ?? [];
}
