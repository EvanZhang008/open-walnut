/**
 * The pure half of ChatEarlierBlock: the row shape GET /api/v1/sessions/:id/chat-earlier
 * serves (the phone's message rows), and how the block folds them.
 */
import { parseSessionEnvelopes, type EnvelopeSegment } from '@open-walnut/history-session-envelope';
import { typedUserText } from '@open-walnut/history-injected-banner';
import { splitRiders } from '@open-walnut/history-walnut-riders';

export interface ChatEarlierMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: string;
  kind?: 'tool' | 'thinking' | 'notification';
  /** Who put a user row into the session, when the server says (transcript-sent-by.ts). */
  sentBy?: 'person' | 'agent' | 'cli';
}

export type EarlierPart =
  | { kind: 'text'; row: ChatEarlierMessage }
  /** What came from Walnut or another task, and the person's words when one line holds both (`own`). */
  | { kind: 'notes'; key: string; segments: EnvelopeSegment[]; own?: true }
  /** The CLI's line for a turn that was stopped. */
  | { kind: 'cut'; key: string }
  | { kind: 'steps'; key: string; count: number };

const INTERRUPTED = /^\[Request interrupted by user( for tool use)?\]$/;
const cards = (riders: readonly (EnvelopeSegment & { kind: 'envelope' })['envelope'][]): EnvelopeSegment[] =>
  riders.map((envelope) => ({ kind: 'envelope', envelope }));

/** A user row read as the chat reads it (SessionMessage.tsx): Walnut's notes and another task's message stand on
 *  their own, never in the person's bubble. Null for a row that holds no message (a skill's text, context alone). */
function userParts(row: ChatEarlierMessage): EarlierPart[] | null {
  if (INTERRUPTED.test(row.text.trim())) return [{ kind: 'cut', key: row.id }];
  if (row.sentBy === 'cli') return null;
  const split = splitRiders(row.text);
  const words = typedUserText(split ? split.body : row.text).trim();
  const segments = words ? parseSessionEnvelopes(words) : null;
  const out: EarlierPart[] = [];
  if (split?.riders.length) out.push({ kind: 'notes', key: `${row.id}:before`, segments: cards(split.riders) });
  if (segments) out.push({ kind: 'notes', key: row.id, segments, ...(row.sentBy !== 'agent' ? { own: true as const } : {}) });
  else if (words) out.push({ kind: 'text', row: words === row.text.trim() ? row : { ...row, text: words } });
  if (split?.trailing.length) out.push({ kind: 'notes', key: `${row.id}:after`, segments: cards(split.trailing) });
  return out.length ? out : null;
}

/** Text rows as the chat shows them; the tool and thinking rows between them fold into one
 *  muted "N steps" line (their detail stays on the phone and in the old session). */
export function earlierParts(rows: readonly ChatEarlierMessage[]): EarlierPart[] {
  const out: EarlierPart[] = [];
  for (const row of rows) {
    const said = row.role === 'user' && !row.kind && row.text.trim() ? userParts(row) : undefined;
    if (said) { out.push(...said); continue; }
    if (said === null || row.kind === 'tool' || row.kind === 'thinking') {
      const last = out[out.length - 1];
      if (last?.kind === 'steps') last.count += 1;
      else out.push({ kind: 'steps', key: row.id, count: 1 });
      continue;
    }
    if (row.text.trim()) out.push({ kind: 'text', row });
  }
  return out;
}
