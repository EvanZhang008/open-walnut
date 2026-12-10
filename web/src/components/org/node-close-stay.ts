/**
 * A card its node closed as finished stays in its place under his eyes (threads_ack_stays with
 * threads_node_closes_finished; 2026-12-10, QA on the deployed build: the card stayed saying only
 * "Closed", with no reason, no Reopen and no destination, and left no "Moved to Done" line). It is one
 * more stay of the list's greyed set (ack-stay.ts), so it runs on the same clock as his own
 * Acknowledge: one timer per list, and every greyed card of the list leaves together when it runs out.
 * A close joins a clock already running, never starts it again (review 1 of 2026-12-10: a sweep or tasks
 * completing every few minutes kept his acknowledged cards greyed for ever); with none running it starts
 * one of ACK_STAY_MS. Only a card he could see stays: drawn open for him in the last read, not snoozed,
 * not in a folded group; any other just moves, with its "Moved to Done" line. The card is drawn as it stood before the close, in the
 * group it left, greyed, saying who closed it and why and where it went ("Closed by <node>: <reason>",
 * the words its card in Done says, then "Moved to Done"), with Reopen the one key that works.
 *
 * When the stay ends the cards leave in one read, so each leaves its "Moved to Done" line and more
 * than MOVES_FOLD_OVER of them fold to one (thread-moves.ts). Reopen takes the stay away: the row back
 * open is news on it (settleStays), and the card is drawn live where its state puts it. Pure.
 */
import { closedAsFinished, doneGroupShown, groupLabel } from '@open-walnut/thread-groups';
import { snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { ACK_STAY_MS, pressKey, readBase, type AckStays } from './ack-stay';
import { closedReason, type Writers } from './closed-reason';
import { MOVED_WORD } from './stay-words';

/**
 * The cards its node closed as finished between two reads of the list (`was`, `now`): open in the
 * first, closed with its reason by a node in the second. The first read of a list (`was` null) brings
 * none: he never saw them open. Only one he could see then: not snoozed, and `seen` by the list (drawn
 * open for him, never in a folded group: OrgThreads.tsx). Each as [the row before, the closed row]. Pure.
 */
export function nodeClosesBetween(was: readonly OrgThread[] | null, now: readonly OrgThread[] | null, seen: (t: OrgThread) => boolean = () => true, at: number = Date.now()): Array<readonly [OrgThread, OrgThread]> {
  if (!was || !now) return [];
  const before = new Map(was.map((t) => [t.id, t]));
  const out: Array<readonly [OrgThread, OrgThread]> = [];
  for (const t of now) {
    const prev = before.get(t.id);
    if (prev && !prev.closed && closedAsFinished(t) && !snoozedNow(prev, at) && seen(prev)) out.push([prev, t]);
  }
  return out;
}

/**
 * Each card of `closes` greyed whole in its place, drawn as it stood before (`row`), its closed row
 * kept (`closer`), on the list's timer: the one running, or one started at `now` when none runs. A
 * card already greyed by his own press keeps that stay. `m` itself with none to add. Pure.
 */
export function stayNodeClosed(m: AckStays, closes: ReadonlyArray<readonly [OrgThread, OrgThread]>, now: number): AckStays {
  const add = closes.filter(([, t]) => !m.stays.has(t.id));
  if (!add.length) return m;
  const stays = new Map(m.stays);
  const presses = new Map(m.presses);
  const deadline = m.deadline ?? now + ACK_STAY_MS;
  for (const [row, closed] of add) {
    stays.set(closed.id, { row, base: readBase(closed), filed: false, done: true, whole: true, boxes: new Set(), closer: closed });
    presses.set(pressKey(closed.id), deadline);
  }
  return { stays, deadline, presses };
}

/** The group a card its node closed as finished is drawn in: Done, or Closed while Done is not drawn (thread-groups.ts groupOf). */
export const nodeCloseGroup = (): 'finished' | 'done' => (doneGroupShown() ? 'finished' : 'done');

/** What a greyed card its node closed says: "Closed by Garden lead: <reason>. Moved to Done". Pure but for the Done switch. */
export function nodeCloseWords(closed: OrgThread, w: Writers): string {
  const why = closedReason(closed, w);
  return `${why}${/[.!?…]$/.test(why) ? '' : '.'} ${MOVED_WORD} ${groupLabel(nodeCloseGroup())}`;
}
