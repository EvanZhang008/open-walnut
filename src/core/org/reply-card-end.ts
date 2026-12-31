/**
 * The end of a turn end's card write (reply-card.ts writeCards), run whether or not the write
 * threw part way: the threads its lines spoke for are noted for the status question (when the write
 * finished), and every line it accepted is listed on the turn's reply (reply_turn_threads,
 * turn-wrote.ts markTurnLines). A line is accepted unless a refusal or an unwritten outcome of it
 * says it wrote nothing it stands for (acceptedLines).
 */
import { noteCarded } from '../sessions/status-thread-carded.js';
import { linesThatAsked } from '../sessions/status-thread-asked.js';
import type { CardTag } from '../../lib/card-tag.js';
import { LINE_STANDS, type LineOutcome, type LineUnwritten } from '../sessions/status-thread-line.js';
import type { LineRefusal, RefusalKind } from './reply-card-told.js';
import { replyPartText } from './reply-part.js';
import { markTurnLines } from './turn-wrote.js';

/**
 * Each refusal kind (reply-card-told.ts) and whether its line is still listed on the turn's reply:
 * `false`, the line wrote nothing it stands for; `true`, it was written (a part left out, a cut, a wait's time not as written, a seen mark left off, a decision that stays up,
 * a place the store refused for its words) or the refusal names no line of a thread;
 * `unwritten` goes by its reason (lineStands).
 */
export const LISTED_AFTER: Readonly<Record<RefusalKind, boolean | 'by_reason'>> = {
  gone: false, newer: false, yielded: false, needs: false, merge: false, close: false,
  unwritten: 'by_reason',
  asksOn: true, leftUnread: true, part: true, stands: true, seen: true, until: true, unread: true, opening: true, unnamed: true, under: true, cut: true, turnunread: true, said: true, notapplied: true,
};

/**
 * A line whose words were not written still stands when its thread says what it said
 * (status-thread-line.ts LINE_STANDS: `same`, `kept_result`). Pure.
 */
export const lineStands = (u: { why?: string | undefined }): boolean => !!u.why && LINE_STANDS.has(u.why as never);

/** The threads of `ids` whose line was accepted: no refusal of `told` and no entry of `unwritten` says it wrote nothing. Pure. */
export function acceptedLines(ids: readonly string[], told: ReadonlyArray<Pick<LineRefusal, 'kind' | 'thread' | 'why' | 'store'>>, unwritten: readonly LineUnwritten[] = []): string[] {
  const refused = new Set<string>();
  for (const r of told) {
    const listed = LISTED_AFTER[r.kind];
    if (r.thread && (listed === false || (listed === 'by_reason' && !lineStands(r)))) refused.add(r.thread);
  }
  for (const u of unwritten) if (!lineStands(u)) refused.add(u.thread);
  return [...new Set(ids)].filter((id) => !refused.has(id));
}

/** The threads whose card said a line's words already, so the line names that message as its own. A line with no words says none again: named, an older answer would be read by a card that never showed it. Pure. */
export const saidAgain = (outcomes: readonly LineOutcome[], cards: ReadonlyArray<Pick<CardTag, 'thread'> & { part?: string | undefined }>): string[] =>
  outcomes.filter((o) => o.why === 'same' && !o.news && cards.some((c) => c.thread === o.id && replyPartText(c.part))).map((o) => o.id);

/**
 * The tail of writeCards. `carded`: the write finished, and it was not an end a newer one outran
 * (that one's record stands): a thread its lines spoke for is not asked about by the turn's status
 * question, unless a line of it asked him to decide or it still has no title of its own. The marks
 * go on in any case (`refused`: a copy of the turn's refusals, taken when the write ended; `closing`:
 * the threads its merge and close lines closed; `repeats`: those whose card said its line's words already), and never throw.
 */
export async function endCardWrite(x: { taskId: string; applied: readonly string[]; spoke: ReadonlyArray<{ id: string; upTo: string }>; refused: readonly LineRefusal[]; unwritten: readonly LineUnwritten[]; closing: ReadonlySet<string>; repeats: ReadonlySet<string>; carded: boolean }): Promise<void> {
  try {
    if (x.carded) {
      const asked = linesThatAsked(x.taskId);
      const after = x.spoke.length ? (await (await import('./threads-store.js')).readThreads(x.taskId)).threads : [];
      const named = (id: string) => { const t = after.find((y) => y.id === id); return !!t && !!t.titled; };
      noteCarded(x.taskId, x.spoke.filter((s) => !asked.has(s.id) && named(s.id)));
    }
  } finally {
    await markTurnLines(x.taskId, acceptedLines([...x.applied, ...x.spoke.map((s) => s.id)], x.refused, x.unwritten), { closing: x.closing, repeats: x.repeats });
  }
}
