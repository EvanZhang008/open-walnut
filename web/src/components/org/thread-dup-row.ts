/**
 * What one row of the duplicate-check record says (ThreadDupRecord.tsx; 2026-11-29, the user saw two
 * cards on one matter and could not see which pairs the check judged, who judged, what was done, or
 * why they stayed two). Every word is the server's one table (@open-walnut/thread-dup-words,
 * src/core/org/thread-dup-words.ts); the words the route already sends in the row (`nominated`, the
 * outcome's `why`, which already holds a second read's reason) are shown as sent, once. Pure.
 *
 *   cards     each by its title; an open or closed card is a link that shows it in its list
 *             (cardTarget); a moved, merged or gone one is plain text; a card not open says so after
 *             its title ("(merged)", "(closed)", "(moved)", "(no longer kept)"); one on a task below names that task, as a
 *             Threads card says where it came from (thread-origin.ts FROM_BELOW)
 *   judged    "Walnut's check read them as one matter: <the judge's reason>. Flagged because <...>."
 *   outcome   the state first: "Made one card, by Walnut", "Still two cards: Walnut told <node>,
 *             which decides", "Still two cards: <why>", and when
 */
import { DUP_WORDS } from '@open-walnut/thread-dup-words';
import type { DupCard, DupRecordRow } from '@/api/thread-duplicates';
import { FROM_BELOW } from './thread-origin';

/** The line at the end of the list, and its count. */
export const DUP_RECORD_LABEL = 'Duplicate checks';
export const dupRecordLine = (n: number): string => `${DUP_RECORD_LABEL} · ${n}`;

/** The window the record covers, in days (the route's default, which the read asks for). */
export const DUP_RECORD_DAYS = 7;

/** A card with no title on record (one judged before the record kept its cards). */
export const UNTITLED_CARD = 'Untitled card';

/** A table template with its `{name}` slots filled. */
const fill = (template: string, vars: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
/** A sentence ends once: a reason the judge closed with its own stop (a full-width one too) keeps it. */
const sentence = (s: string): string => (/[.!?\u3002\uff01\uff1f]$/.test(s) ? s : `${s}.`);

/** The record's first line: the window it covers. */
export const windowLine = (days = DUP_RECORD_DAYS): string => fill(DUP_WORDS.window, { days });

/** The line after the rows when the answer holds fewer pairs than the window: null when it is whole. */
export function cutLine(shown: number, total: number): string | null {
  return total > shown ? fill(DUP_WORDS.cut, { n: shown, total }) : null;
}

/** The line after the rows when the store's cap dropped pairs of the window (the route's `dropped`). */
export const droppedLine = (): string => DUP_WORDS.dropped;

/**
 * Where a click on the card opens it, or null where a click would show nothing: a link only when it
 * really shows the thread. Open and closed cards are in their node's list (closed: the week's closed
 * fold opens). A moved card is plain text with its cue: in the running UI a click opened its new
 * task's side panel ("No session yet") and never the thread (review 2026-11-29). Merged away or gone,
 * there is no card to show.
 */
export function cardTarget(c: DupCard): { taskId: string; id: string } | null {
  return c.now === 'open' || c.now === 'closed' ? { taskId: c.taskId, id: c.id } : null;
}

export const cardTitle = (c: DupCard): string => c.title.trim() || UNTITLED_CARD;

/** The cue after a card that is not open now: "(merged)", "(closed)", "(moved)", "(no longer kept)"; null while open. */
export function cardCue(c: DupCard): string | null {
  return c.now === 'open' ? null : `(${DUP_WORDS.cardNow[c.now] ?? DUP_WORDS.cardNow.gone})`;
}

/** "From <task>" for a card kept on a task below the node; null for the node's own. */
export function cardFrom(c: DupCard, node: string): string | null {
  if (c.taskId === node) return null;
  return `${FROM_BELOW} ${c.taskTitle?.trim() || 'a task below'}`;
}

/** Who judged, what it read and why, then what flagged the pair. */
export function judgedLine(row: Pick<DupRecordRow, 'verdict' | 'reason' | 'nominated'>): string {
  const read = `${DUP_WORDS.judge} ${DUP_WORDS.verdicts[row.verdict] ?? DUP_WORDS.verdicts.unsure}`;
  const reason = row.reason?.trim();
  const first = sentence(reason ? `${read}: ${reason}` : read);
  return row.nominated ? `${first} ${DUP_WORDS.flagged} ${sentence(row.nominated)}` : first;
}

/** What came of the pair, the state first, with the reason as the route words it (said once). */
export function outcomeLine(row: Pick<DupRecordRow, 'outcome'>, name: string): string {
  const o = row.outcome;
  if (o.how === 'merged') {
    const who = o.by === 'walnut' ? DUP_WORDS.walnut : o.by === 'node' ? name : '';
    // An older record that never said who: the words up to the comma.
    return who ? fill(DUP_WORDS.how.merged, { who }) : DUP_WORDS.how.merged.replace(/,.*$/, '');
  }
  const state = fill(DUP_WORDS.how[o.how] ?? DUP_WORDS.how.left, { node: name });
  if (!o.why) return state;
  return `${state}${o.how === 'told' ? '; ' : ': '}${o.why}`;
}
