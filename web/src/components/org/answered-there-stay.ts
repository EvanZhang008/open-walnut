/**
 * He picks on one card, and every other card that asks the same decision ends with it (src/core/org/answered-there.ts). His pick is
 * his answer on those too, so a card he sees there keeps what a press on itself would give it (ack-stay.ts stayChose): its decision
 * stands greyed at its height with his pick marked, and nothing under it moves, till his Clear. With no stay it was drawn anew under
 * his eyes (2026-12-27: it grew by the line that says where he answered and lost its field, or left for a folded group, and what
 * was under it moved by 57 to 549 px). Drawn anew, the card says where he answered.
 *
 * With words on it he has not read, its decision box alone greys and those stay his to read. A card that asks him a second question
 * too is held the same way: what he answered is greyed where it stands, the other goes on asking there (2026-12-27: only a card
 * that asked nothing any more was held, so such a one grew by 197 px at his pick, 230 on a phone). Pure but for the clock.
 */
import type { OrgThread } from '@/api/org-threads';
import { snoozedNow } from '@open-walnut/thread-view';
import { ackedWithoutPick } from '../../../../src/core/org/thread-picked';
import { answeredByHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { ACK_STAY_MS, DECISION_BOX, answersDecision, elseWaits, placeOnly, pressKey, rowOf, stayAside, stayChose, type AckStays, type Stay } from './ack-stay';
import { asAsked, asksHim, besideBox, heldAsAsked, withQuestion, type Gave } from './kept-question';
import { ACK_WORD, REPLIED_WORD, choseWord } from './stay-words';
import { withSent, type StaySent } from './stay-sent';

const repliesOf = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => (h as { replies?: ThreadReply[] } | undefined)?.replies ?? []);
/** The questions of `t` he answered at another place. */
const endedThere = (t: OrgThread): ThreadReply[] => repliesOf(t).filter((r) => r.kind === 'ask' && !!r.acted?.there);
const same = (r: ThreadReply) => (x: ThreadReply): boolean => x.name === r.name && x.at === r.at;

const pickSent = (text: string): StaySent => ({ text, pictures: 0, pick: true, accepted: true });

/** A card (`row`: as it asked him), a question of it his answer elsewhere ended, as it is now, and, where it stood beside its decision's box (kept-question.ts besideBox), as it asked him (`beside`). */
export interface AnsweredThere { row: OrgThread; asked: ThreadReply; beside?: ThreadReply }

/** What tells one question from another on a card: its decision id, else its words. */
const nameOf = (q: Pick<OrgThread, 'askId' | 'ask'>): string | undefined => q.askId ?? q.ask;

/** The questions that waited on him in `was` and, by an answer he gave at another place, do no more in `now`: in every view and folded group, as his own press on each would hold it. A card's decision comes before what else it asked. */
export function answeredThereBetween(was: readonly OrgThread[] | null, now: readonly OrgThread[] | null, at: number = Date.now()): AnsweredThere[] {
  if (!was || !now || was === now) return [];
  return was.flatMap((row) => {
    if (row.closed || snoozedNow(row, at) || !asksHim(row)) return [];
    const t = rowOf(now, row);
    if (!t || t === row) return [];
    const before = endedThere(row), ended = endedThere(t).filter((r) => !before.some(same(r)));
    if (!ended.length) return [];
    const asks = asksHim(t), name = nameOf(asAsked(row)), own = ended.find((r) => !!name && nameOf(r) === name) ?? (asks ? undefined : ended.at(-1));
    // Asked again in the same read, it is his at once.
    const decision = own && !(asks && nameOf(asAsked(t)) === name) ? [{ row, asked: own }] : [];
    return [...decision, ...ended.flatMap((asked) => { const beside = asked === own ? undefined : besideBox(row, true).find((x) => same(asked)(x.r))?.r; return beside ? [{ row, asked, beside }] : []; })];
  });
}

/** `m` with each of `cards` held as his pick on it would hold it; one a press of his holds already keeps that. `acks`: the boxes a card draws with their own Acknowledge. */
export function stayThere(m: AckStays, cards: readonly AnsweredThere[], now: number, acks: (id: string) => ReadonlyArray<{ id: string; at: string }> | undefined = () => undefined): AckStays {
  return cards.reduce((held, { row, asked, beside }) => {
    const s = held.stays.get(row.id), pick = asked.acted?.pick?.label, acked = ackedWithoutPick(asked);
    if (beside) return besideThere(held, row, beside, asked, now);
    if (s && (s.whole || s.pending || s.undoOut || s.undoing || (answersDecision(s) && !placeOnly(s)))) return held;
    const as = heldAsAsked(row), owed = elseWaits(held, row.id, acks(row.id), as, [{ id: DECISION_BOX, there: true, ...(acked ? { ack: true as const } : {}) }]);
    const next = stayChose(held, as, now, pick ? choseWord(pick) : acked ? ACK_WORD : REPLIED_WORD, owed), stay = next.stays.get(row.id)!;
    // His press is the one he made: the list's Clear all stays with that card (stay-label.tsx, ack-stay.ts lastPress), so this one's minute is
    // the first of the presses and ends no later than that one, or is a whole one when that is over (he still reads the card: stay-minute.ts).
    const key = pressKey(row.id, owed ? [DECISION_BOX] : undefined), last = held.deadline ?? 0, end = last > now ? Math.min(now + ACK_STAY_MS, last) : now + ACK_STAY_MS;
    const there = { ...next, ...(held.presses.size ? { presses: new Map([[key, end], ...[...held.presses].filter(([k]) => k !== key)]), deadline: Math.max(last, end) } : {}), stays: new Map(next.stays).set(row.id, { ...stay, there: true as const }) };
    return pick ? withSent(there, row.id, pickSent(pick)) : there;
  }, m);
}

/** `m` with the question `asked` of the card, not its decision, greyed where it stands with his pick (`ended`): the card keeps its place, live, or what a press of his holds of it. */
function besideThere(m: AckStays, row: OrgThread, asked: ThreadReply, ended: ThreadReply, now: number): AckStays {
  const held = m.stays.has(row.id) ? m : stayAside(m, row, now), s = held.stays.get(row.id)!;
  return { ...held, stays: new Map(held.stays).set(row.id, { ...s, gave: withQuestion(s.gave, { asked, ended }) }) };
}

/** `m` with each card held so saying the pick that stands: he changed it on the card he picked on, and the question here follows it (answered-twins.ts); taken back there, a question beside the decision asks him again. */
export function picksFollowed(m: AckStays, rows: readonly OrgThread[] | null): AckStays {
  let stays: Map<string, Stay> | undefined;
  for (const [id, was] of rows ? m.stays : []) {
    const t = (was.there || was.gave) && rowOf(rows!, was.row);
    if (!t) continue;
    const s = was.gave ? besideFollowed(was, t) : was;
    if (s !== was) (stays ??= new Map(m.stays)).set(id, s);
    if (!s.there || !answersDecision(s)) continue;
    const ask = asAsked(s.row).askId, pick = endedThere(t).filter((r) => !ask || r.askId === ask).at(-1)?.acted?.pick?.label;
    if (pick && pick !== s.sent?.text) (stays ??= new Map(m.stays)).set(id, { ...s, word: choseWord(pick), sent: pickSent(pick) });
  }
  return stays ? { ...m, stays } : m;
}

/** `s` with each question it holds so as `t` has it now: answered elsewhere or on this card, else it asks him again. */
function besideFollowed(s: Stay, t: OrgThread): Stay {
  const ended = repliesOf(t).filter((r) => !!r.acted?.there || answeredByHim(r)), had = Object.values(s.gave!), now = had.flatMap((g) => { const r = ended.find(same(g.asked)); return r ? [{ ...g, ended: r }] : []; });
  if (now.length === had.length && now.every((x, i) => x.ended.acted?.pick?.label === had[i]!.ended.acted?.pick?.label)) return s;
  const { gave: _g, ...rest } = s, gave = now.reduce<Gave | undefined>(withQuestion, undefined);
  return gave ? { ...rest, gave } : rest;
}

/** The cards `m` holds so and the page was not told of yet (`told`: the set it last drew from). */
const untold = (m: AckStays, told: AckStays): string[] => [...m.stays].filter(([id, s]) => (s.there && !told.stays.has(id)) || (s.gave && !told.stays.get(id)?.gave)).map(([id]) => id);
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
