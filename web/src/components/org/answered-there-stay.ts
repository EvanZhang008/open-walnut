/**
 * He picks on one card, and every other card that asks the same decision ends with it (src/core/org/answered-there.ts). His pick is
 * his answer on those too, so a card he sees there keeps what a press on itself would give it (ack-stay.ts stayChose): its decision
 * stands greyed at its height with his pick marked, and nothing under it moves, till his Clear. With no stay it was drawn anew under
 * his eyes (2026-12-27: it grew by the line that says where he answered and lost its field, or left for a folded group, and what
 * was under it moved by 57 to 549 px). Drawn anew, the card says where he answered.
 *
 * With words on it he has not read, its decision box alone greys and those stay his to read. Pure but for the clock.
 */
import type { OrgThread } from '@/api/org-threads';
import { snoozedNow } from '@open-walnut/thread-view';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { DECISION_BOX, answersDecision, elseWaits, placeOnly, rowOf, stayChose, type AckStays, type Stay } from './ack-stay';
import { asAsked, asksHim, heldAsAsked } from './kept-question';
import { REPLIED_WORD, choseWord } from './stay-words';
import { withSent, type StaySent } from './stay-sent';

/** The questions of `t` he answered at another place. */
const endedThere = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => (h as { replies?: ThreadReply[] } | undefined)?.replies?.filter((r) => r.kind === 'ask' && !!r.acted?.there) ?? []);

const pickSent = (text: string): StaySent => ({ text, pictures: 0, pick: true, accepted: true });

/** A card (`row`: as it asked him) whose question his answer elsewhere ended, and that question as it is now. */
export interface AnsweredThere { row: OrgThread; asked: ThreadReply }

/** The cards that asked him in `was` and, by an answer he gave at another place, ask him no more in `now`: in every view and folded group, as his own press on each would hold it. */
export function answeredThereBetween(was: readonly OrgThread[] | null, now: readonly OrgThread[] | null, at: number = Date.now()): AnsweredThere[] {
  if (!was || !now || was === now) return [];
  return was.flatMap((row) => {
    if (row.closed || snoozedNow(row, at) || !asksHim(row)) return [];
    const t = rowOf(now, row);
    if (!t || t === row || asksHim(t)) return [];
    const before = endedThere(row), ended = endedThere(t).filter((r) => !before.some((b) => b.name === r.name && b.at === r.at)), id = asAsked(row).askId;
    const asked = ended.find((r) => !!id && r.askId === id) ?? ended.at(-1);
    return asked ? [{ row, asked }] : [];
  });
}

/** `m` with each of `cards` held as his pick on it would hold it; one a press of his holds already keeps that. `acks`: the boxes a card draws with their own Acknowledge. */
export function stayThere(m: AckStays, cards: readonly AnsweredThere[], now: number, acks: (id: string) => ReadonlyArray<{ id: string; at: string }> | undefined = () => undefined): AckStays {
  return cards.reduce((held, { row, asked }) => {
    const s = held.stays.get(row.id), pick = asked.acted?.pick?.label;
    if (s && (s.whole || s.pending || s.undoOut || s.undoing || (answersDecision(s) && !placeOnly(s)))) return held;
    const as = heldAsAsked(row), owed = elseWaits(held, row.id, acks(row.id), as, [{ id: DECISION_BOX }]);
    const next = stayChose(held, as, now, pick ? choseWord(pick) : REPLIED_WORD, owed), stay = next.stays.get(row.id)!;
    // His press is the one he made: the list's clock and its Clear all stay with that card (stay-label.tsx).
    const there = { ...next, ...(held.presses.size ? { presses: held.presses, deadline: held.deadline } : {}), stays: new Map(next.stays).set(row.id, { ...stay, there: true as const }) };
    return pick ? withSent(there, row.id, pickSent(pick)) : there;
  }, m);
}

/** `m` with each card held so saying the pick that stands: he changed it on the card he picked on, and the question here follows it (answered-twins.ts). */
export function picksFollowed(m: AckStays, rows: readonly OrgThread[] | null): AckStays {
  let stays: Map<string, Stay> | undefined;
  for (const [id, s] of rows ? m.stays : []) {
    if (!s.there || !answersDecision(s)) continue;
    const t = rowOf(rows!, s.row), ask = asAsked(s.row).askId, pick = t && endedThere(t).filter((r) => !ask || r.askId === ask).at(-1)?.acted?.pick?.label;
    if (pick && pick !== s.sent?.text) (stays ??= new Map(m.stays)).set(id, { ...s, word: choseWord(pick), sent: pickSent(pick) });
  }
  return stays ? { ...m, stays } : m;
}

/** The cards `m` holds so and the page was not told of yet (`told`: the set it last drew from). */
const untold = (m: AckStays, told: AckStays): string[] => [...m.stays].filter(([id, s]) => s.there && !told.stays.has(id)).map(([id]) => id);
export const anyUntold = (m: AckStays, told: AckStays): boolean => m !== told && untold(m, told).length > 0;

/**
 * `rows` as the list draws them, such a card still as he saw it (`was`: the read before) in the one draw before its parts hear of
 * its stay (ack-stay-store.tsx `settled`). A card keeps the picture of a decision from what it drew last (thread-decided.ts): drawn
 * once with its question ended, that was the picture, and the question stood on it twice.
 */
export function asSeenTill(rows: OrgThread[] | null, m: AckStays, told: AckStays, was: readonly OrgThread[] | null): OrgThread[] | null {
  if (!rows || !was || !anyUntold(m, told)) return rows;
  const ids = new Set(untold(m, told));
  return rows.map((t) => (ids.has(t.id) ? rowOf(was, t) ?? t : t));
}
