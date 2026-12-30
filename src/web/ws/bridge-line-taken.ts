/**
 * `line-taken` on the companion, for a session it streams from its host's raw output (bridge-registry.ts
 * forwardJsonlLine): which message the model has from here on (core/sessions/line-taken.ts).
 *
 *   marker of a delivery (`walnut-injected`: the row's id and its words) ──▶ waits
 *   the CLI's word on a line's uuid (`command_lifecycle` queued)          ──▶ the markers that wait are that line's
 *   `started`                                                             ──▶ the frame, and they are forgotten
 *
 * The markers come from the host's delivery, in front of the CLI's word on the line they went out in, and hold no
 * uuid. A CLI that names no line says nothing here: the phone then reads whose turn it was from the transcript.
 */
import { lineTaken, type LineTaken } from '../../core/sessions/line-taken.js';

interface Marker { id: string; text: string }
interface Waiting { markers: Marker[]; lines: Map<string, Marker[]> }

/** Bounds: a host's output is long, and a line whose start never comes must not pin memory. */
const MAX_SESSIONS = 500;
const MAX_LINES = 32;
const waiting = new Map<string, Waiting>();

function of(sessionId: string): Waiting {
  const w = waiting.get(sessionId) ?? { markers: [], lines: new Map<string, Marker[]>() };
  waiting.delete(sessionId);
  waiting.set(sessionId, w);
  if (waiting.size > MAX_SESSIONS) waiting.delete(waiting.keys().next().value as string);
  return w;
}

/** Reads one parsed line of the output; the frame to send when a line of the person's or Walnut's was taken. */
export function bridgeLineTaken(sessionId: string, line: Record<string, unknown>): LineTaken | null {
  if (line.type === 'user' && line.subtype === 'walnut-injected') {
    const text = (line.message as { content?: unknown } | undefined)?.content;
    if (typeof line.walnutMessageId !== 'string' || typeof text !== 'string') return null;
    const w = of(sessionId);
    w.markers = [...w.markers, { id: line.walnutMessageId, text }].slice(-MAX_LINES);
    return null;
  }
  const uuid = line.type === 'command_lifecycle' ? line.command_uuid : undefined;
  if (typeof uuid !== 'string') return null;
  const w = of(sessionId);
  if (w.markers.length && !w.lines.has(uuid) && (line.state === 'queued' || line.state === 'started')) {
    w.lines.set(uuid, w.markers);
    w.markers = [];
    if (w.lines.size > MAX_LINES) w.lines.delete(w.lines.keys().next().value as string);
  }
  if (line.state === 'queued') return null;
  const taken = w.lines.get(uuid);
  w.lines.delete(uuid);
  return line.state === 'started' && taken ? lineTaken(taken.map((m) => m.id), taken.map((m) => m.text)) : null;
}
