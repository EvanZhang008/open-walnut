/**
 * What one row of the duplicate-check record says (ThreadDupRecord.tsx; 2026-11-29, the user saw two
 * cards on one matter and could not see which pairs the check judged, who judged, what was done, or
 * why they stayed two). Every word for a code is the server's one table (@open-walnut/thread-dup-words,
 * src/core/org/thread-dup-words.ts); the words the route already sends in the row (`nominated`, the
 * outcome's `why`) are shown as sent. Pure.
 *
 *   cards     each by its title; a click opens it where it is kept now (cardTarget); one that no
 *             longer exists (merged away, gone) is plain text; one on a task below names that task,
 *             as a Threads card says where it came from (thread-origin.ts FROM_BELOW)
 *   judged    "Walnut's check read them as one matter: <the judge's reason>. Nominated because <...>."
 *   outcome   "Made one card by Walnut", "Told to the agent that keeps them, which decides: <why>",
 *             "Left as two cards: <why>", and when
 */
import { DUP_WORDS } from '@open-walnut/thread-dup-words';
import type { DupCard, DupRecordRow } from '@/api/thread-duplicates';
import { FROM_BELOW } from './thread-origin';

/** The line at the end of the list, and its count. */
export const DUP_RECORD_LABEL = 'Duplicate checks';
export const dupRecordLine = (n: number): string => `${DUP_RECORD_LABEL} · ${n}`;

/** A card with no title on record (one judged before the record kept its cards). */
export const UNTITLED_CARD = 'Untitled card';

const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
/** A sentence ends once: a reason the judge closed with its own stop keeps it. */
const sentence = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);

/** Where a click on the card opens it, or null when it no longer exists as a card of its own. */
export function cardTarget(c: DupCard): { taskId: string; id: string } | null {
  if (c.now === 'open' || c.now === 'closed') return { taskId: c.taskId, id: c.id };
  if (c.now === 'moved' && c.into) return { taskId: c.into.taskId, id: c.into.id };
  return null;
}

export const cardTitle = (c: DupCard): string => c.title.trim() || UNTITLED_CARD;

/** "From <task>" for a card kept on a task below the node; null for the node's own. */
export function cardFrom(c: DupCard, node: string): string | null {
  if (c.taskId === node) return null;
  return `${FROM_BELOW} ${c.taskTitle?.trim() || 'a task below'}`;
}

/** Who judged, what it read and why, then what nominated the pair. */
export function judgedLine(row: Pick<DupRecordRow, 'verdict' | 'reason' | 'nominated'>): string {
  const read = `${DUP_WORDS.judge} ${DUP_WORDS.verdicts[row.verdict] ?? DUP_WORDS.verdicts.unsure}`;
  const reason = row.reason?.trim();
  const first = sentence(reason ? `${read}: ${reason}` : read);
  return row.nominated ? `${first} Nominated because ${sentence(row.nominated)}` : first;
}

/** What came of the pair: one card (and by whom), told to the node, or left as two, with the reason. */
export function outcomeLine(row: Pick<DupRecordRow, 'outcome' | 'second'>, name: string): string {
  const o = row.outcome;
  let s = DUP_WORDS.how[o.how] ?? '';
  if (o.how === 'merged' && o.by) s += o.by === 'walnut' ? ' by Walnut' : ` by ${name}`;
  if (o.why) {
    // The second read's own reason says what would be lost as one card.
    const second = o.code === 'second_keep' && row.second?.reason?.trim() ? ` (${row.second.reason.trim()})` : '';
    s += `: ${o.why}${second}`;
  }
  return cap(s);
}
