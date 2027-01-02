/**
 * The stays of a list that holds every press (useAckStay `every`) beyond the grey of an Acknowledge
 * (ack-stay.ts): his Snooze and his × greying the card in place, and the stay that holds a card's place
 * alone once its grey ended (news, a new approval on it, his Undo), drawn live till its minute is over.
 * A stay that holds its place alone keeps what his press did that its end still owes (his × folds the
 * card then: `folded`; `snoozed`), so news on the card ends its grey and nothing else (folding a card
 * greyed by × as soon as news comes would shift the list under the pointer).
 *
 * Pure: the hook (useAckStay.tsx) holds the model and its clock.
 */
import type { OrgThread } from '@/api/org-threads';
import { replyOfBox } from '../../../../src/core/org/thread-requests';
import { ACK_STAY_MS, DECISION_BOX, NO_BOXES, gaveOf, localPress, readBase, stayChose, type AckStays, type FiledPress, type Stay } from './ack-stay';
import { endOf, inOrderOf, lastEnd, ownPress } from './ack-stay-ends';
import { asksHim } from './kept-question';
import { snoozedNow } from '@open-walnut/thread-view';
import { FOLDED_WORD, SNOOZED_WORD } from './stay-words';

/**
 * His Snooze of `row` on a list that holds every press (useAckStay `every`: the Threads list and the
 * retired request view's old cards): the card greys whole in its place saying "Snoozed", drawn as it
 * stood at his press (so it is not drawn as put aside, and no list takes it away) until its minute is over, as
 * his choice is (stayChose). Its Undo puts back the snooze it had at his press (`was`, the time it was
 * snoozed to then; '' when it was not, then the Undo is his Unsnooze): a new time picked on a card
 * snoozed already is undone to the old time, never to no snooze (2026-12-10 review M1). Pure.
 */
export function staySnoozed(m: AckStays, row: OrgThread, now: number, was = ''): AckStays {
  const next = stayChose(m, row, now, SNOOZED_WORD, false);
  return { ...next, stays: new Map(next.stays).set(row.id, { ...next.stays.get(row.id)!, snoozed: { was } }) };
}

/**
 * His × on a card of a list that holds folds too (useAckStay `folds`: the retired request view's old
 * cards): the card greys whole in its place saying "Folded", as at his press, and folds to its line only
 * when the stay ends (thread-fold.tsx useThreadFold), so nothing below it moves meanwhile (QA 2026-12-10
 * r3: the card shrank by 800 px at once and the card below jumped). Its Undo opens it again. Pure.
 */
export function stayFolded(m: AckStays, row: OrgThread, now: number): AckStays {
  const next = stayChose(m, row, now, FOLDED_WORD, false);
  return { ...next, stays: new Map(next.stays).set(row.id, { ...next.stays.get(row.id)!, folded: true }) };
}

/**
 * The card `id` stands open for his × (stayFolded) till the stay ends: greyed, or its place alone held
 * after news ended the grey (placeOf keeps `folded`). Its Undo opens it again while it is greyed. Pure.
 */
export const foldHeld = (m: AckStays, id: string): boolean => { const s = m.stays.get(id); return !!s?.folded && (s.whole || placeOnly(s)); };

/**
 * What opens each card his × greyed again (useAckStay `unfolds`), kept only for the cards his fold still
 * holds in `m`: a fold stay its minute, Clear all, news or his own act ended lets its closure go (review r2
 * m3: they piled up for the life of the list). Edits `opens` itself.
 */
export function keepHeldFolds(opens: Map<string, () => void>, m: AckStays): void {
  for (const id of [...opens.keys()]) if (!foldHeld(m, id)) opens.delete(id);
}

/** The card `id` stands greyed by his Snooze (staySnoozed): its Undo puts back the snooze it had before. Pure. */
/** His Acknowledge greyed the card whole: he read it, and wrote, chose, snoozed or folded nothing. Such a card is one line once its stay is over (thread-fold.tsx). Pure. */
export const readHeld = (m: AckStays, id: string): boolean => { const s = m.stays.get(id); return !!s?.whole && !s.word && !s.sent && !s.snoozed && !s.folded && !s.gone; };
/**
 * Whether the presses held in `stay` are done with the message or decision `a` of the card. A card greyed whole by Snooze, by ×
 * or by another's write (`gone`) read none of its messages: only those pressed directly are done with, so an unread answer
 * never says "Acknowledged" on a card that another task moved away. Pure.
 */
export const pressTook = (stay: Stay) => (a: { id: string; at: string }): boolean => {
  const all = stay.whole && !stay.gone && !stay.snoozed && !stay.folded;
  if (a.id === DECISION_BOX) return !!stay.said && (all || stay.boxes.has(DECISION_BOX));
  return all || (stay.boxes.has(a.id) && (stay.seen?.get(a.id) ?? a.at) === a.at);
};
export const snoozeHeld = (m: AckStays, id: string): boolean => { const s = m.stays.get(id); return !!s?.whole && !!s.snoozed; };

/** How a card stands aside from him as a whole, which the card itself says: put aside till a time (`later`), or taken out of this list by another's write (`gone`). */
export type Aside = 'later' | 'gone';
/**
 * The one rule of it, for its answers and its questions, in both looks of the card: nothing in such a card asks him. One put aside keeps
 * its keys. One that is gone has none: what is unread in it stays unread where it lives now. From his press or that write on; once news or
 * the time ended the grey, only the thread says it (the press alone left "Snoozed" on each message of a card that needs him again). Pure.
 */
export const asideOf = (s: Stay | undefined, t: OrgThread, now: number): Aside | null =>
  (s?.whole && s.gone ? 'gone' : snoozedNow(t, now) || (s?.whole && s.snoozed) ? 'later' : null);
/** The head of the lighter card says what happened to it, with its key: no row of an answer does. Pure. */
export const headSaysStay = (m: AckStays, id: string): boolean => snoozeHeld(m, id) || !!m.stays.get(id)?.gone;

/**
 * The press that greys the card `id` (`ackId` none) or its box `ackId` is one no Undo takes back, by
 * design: his choice or words on a decision (stayChose: "Chose ...", "Replied"), his Follow up (a box's
 * own field: stayFollowed; the card's: its word), his answer to an approval (stayApproved), each sent
 * on to the node at once. His Snooze, his × and his Acknowledge have their Undo (undoOf, snoozeHeld,
 * foldHeld); a press the server refused greys nothing. The retired request view's old cards say so in
 * words where the Undo would be (stay-label.tsx StayLabel `final`). Pure.
 */
export function pressFinal(m: AckStays, id: string, ackId?: string): boolean {
  const s = m.stays.get(id);
  if (!s) return false;
  if (ackId === undefined) return s.whole && !!s.word && !s.snoozed && !s.folded;
  if (s.whole || !s.boxes.has(ackId)) return false;
  return (ackId === DECISION_BOX && !!s.word) || !!s.followed?.has(ackId) || (ackId.startsWith('approval:') && !!s.answered?.has(ackId.slice('approval:'.length)));
}

/** What the Undo of his Snooze greying the card `id` sends as its `snooze`: the time it had at his press, '' for none; undefined when no Snooze greys it. Pure. */
export const snoozeUndoOf = (m: AckStays, id: string): string | undefined => (snoozeHeld(m, id) ? m.stays.get(id)!.snoozed!.was : undefined);

/**
 * A live approval came on the card of `row` (the list's row now) while it is greyed whole: news for him,
 * as news on the thread is: its grey ends, its place stays (placeOf: on the Threads list till his next
 * input), so the approval is drawn and answered there (2026-12-10 review M-C). Pure.
 */
export function approvalNews(m: AckStays, row: OrgThread, own = false): AckStays {
  const s = m.stays.get(row.id);
  // `own`: the list reads the thread closed by his press (or lacks it), so `row` is the stay's own (ownClose).
  return s?.whole ? { ...m, stays: new Map(m.stays).set(row.id, { ...placeOf(row, s), ...(own ? { ownClose: true as const } : {}) }) } : m;
}

/**
 * The row an approval that came on the greyed card of `live` (the list's row now, none when the list
 * dropped it) is drawn with, and whether it is the stay's own (approvalNews `own`): the live row, or the
 * row as at his press when his own press took it off (the stay says so: `filed`, `ownClose`, or his
 * Acknowledge greying it whole). One its node
 * closed or dropped is drawn as it is, never open from the stay (review r2 m2). Pure.
 */
export function approvalRow(live: OrgThread | undefined, s: Stay | undefined): { row: OrgThread; own: boolean } | null {
  // A card his Acknowledge greys whole, no news since: that press is the close (its patch closes the
  // thread), so a list that reads it closed or drops it reads his press (QA 2026-12-10 r3).
  const his = !!s && ((s.whole && !s.word) || s.filed || !!s.ownClose);
  if (live && (!live.closed || !his)) return { row: live, own: false };
  return his ? { row: s!.row, own: true } : null;
}

/**
 * A stay that holds only the card's place (`place`): on a list that holds every press, news on a card
 * he pressed ends its grey but not its place (useAckStay `every`; 2026-12-10 review L6: the asking
 * session's words after his Approve took the card out of its section mid-stay). Drawn live, in no grey,
 * it keeps its place past its minute, till his next input elsewhere in a Threads list
 * (stay-minute.ts, ack-stay-draw.ts letPlacesGo). Pure.
 */
export const placeOnly = (s: Stay): boolean => !!s.place && !s.whole && !s.said && !s.pending && !s.boxes.size;

/** The stay is his answer to the card's decision: his Snooze and his × hold a card the same way, and answer nothing. Pure. */
export const answersDecision = (s: Stay | undefined): boolean => !!s?.said && asksHim(s.row) && !s.snoozed && !s.folded && !s.gone;
/**
 * The agent's whole answer to his message `m` is a mark on it: an emoji, or its word that it asks for nothing more (message-reactions.ts). THE one reading of
 * it here: such words are drawn with the emoji on them, whatever grey the card stands in, and leave nothing to read or press. `true` is no word of the agent's. Pure.
 */
export const answeredWithMark = (m: OrgThread['messages'][number]): boolean => !m.answer && (!!m.reactions?.length || typeof m.asksNothing === 'object');
/**
 * So were the words of his that hold the card: no news says it, and the card is what the thread says from then on. Not for his answer to a decision, whose box stands. Pure.
 */
export function answeredByMark(s: Stay, now: OrgThread): boolean {
  if (!s.said || s.snoozed || s.folded || answersDecision(s)) return false;
  const had = new Set(s.row.messages.map((m) => m.id));
  return now.messages.some((m) => !had.has(m.id) && answeredWithMark(m));
}
/** Something of what the stay holds is drawn greyed: his press on the card, or, with news on it, the decision he answered (thread-decided.ts), or a question he answered on another card. Pure. */
export const greysSome = (s: Stay): boolean => !placeOnly(s) || !!s.decided || !!s.gave;
/** The decision he answered under `s` stays greyed whatever the stay turns into. Pure. */
const decidedOn = (s: Stay): { decided?: true } => (s.decided || answersDecision(s) ? { decided: true } : {});

/**
 * The stay of `s` holding its card's place alone from `row` on, what his press still owes kept (`folded`, `snoozed`,
 * the `word` of his last act for when it greys again: greyedAgain, and the `pressWords` that `row` does not hold yet:
 * words it holds are that press no more, and kept they hid his next message from hisActSince). Pure.
 */
export function placeOf(row: OrgThread, s: Stay): Stay {
  // His press filed it off his view (`filed`): a drop of its row from the list is that press's (ownClose).
  return { row, base: readBase(row), filed: s.filed, done: false, whole: false, boxes: NO_BOXES, kept: true, place: true, ...decidedOn(s), ...gaveOf(s, row), ...(s.folded ? { folded: true } : {}), ...(s.snoozed ? { snoozed: s.snoozed } : {}), ...(s.word ? { word: s.word } : {}), ...wordsOwed(row, s), ...(s.filed || s.ownClose ? { ownClose: true as const } : {}) };
}

/**
 * The stay of `s` as news comes on its card (`row`): its place alone (placeOf), and each answer the presses named by its own
 * name (thread-requests.ts replyBox) still greyed with that press's Undo. What came is another answer, which has a name of its
 * own, so an acknowledged answer keeps its Undo when the next one to the same question comes; a box named by the question's
 * message or by the thread holds what came, so its grey ends. Pure.
 */
export function placeWithReads(row: OrgThread, s: Stay): Stay {
  const names = new Set([...s.boxes].filter((b) => !!replyOfBox(b)));
  const place = placeOf(row, s), taken = s.taken?.filter((p) => p.boxes.some((b) => names.has(b)));
  if (!names.size) return place;
  const of = <T,>(all: Iterable<T>, name: (x: T) => string): T[] => [...all].filter((x) => names.has(name(x)));
  const seen = of(s.seen ?? [], ([b]) => b), followed = of(s.followed ?? [], (b) => b);
  return { ...place, boxes: names, ...(seen.length ? { seen: new Map(seen) } : {}), ...(followed.length ? { followed: new Set(followed) } : {}), ...(taken?.length ? { taken } : {}) };
}

/**
 * He put one message of the card aside for a while, or brought it back (thread-card-boxes.tsx snoozeOf): with the last one
 * aside its thread waits, and the card went to that group from under his hand (2026-12-25, a card of two messages). It
 * keeps its place, drawn live, as after news; one a press of his holds already is held. One live again for news on it
 * (`news`) is held for its place alone from here: the news he put aside is no press on the card, which would grey whole as
 * it asks him nothing now and say Done past the end of the snooze (2026-12-25). Pure.
 */
export function stayAside(m: AckStays, row: OrgThread, now: number): AckStays {
  const held = m.stays.get(row.id);
  if (held) {
    if (!placeOnly(held) || !held.news) return m;
    const { news: _n, ...rest } = held;
    return { ...m, stays: new Map(m.stays).set(row.id, { ...rest, row }) };
  }
  const place = placeOf(row, { row, base: readBase(row), filed: false, done: false, whole: false, boxes: NO_BOXES });
  const end = now + ACK_STAY_MS;
  return { stays: new Map(m.stays).set(row.id, place), deadline: Math.max(m.deadline ?? 0, end), presses: new Map(m.presses).set(row.id, end) };
}

/**
 * He marked the replies `boxes` of the card unread: it keeps its place, drawn live, whatever group that puts its thread in, and
 * those are greyed no more. What else his presses hold on it stays: each other answer greyed with its Undo, the decision he
 * answered too. `row`: as the server took it, or before that a card no press of his holds. Pure.
 */
export function stayUnread(m: AckStays, row: OrgThread, boxes: readonly string[], now: number): AckStays {
  const s = m.stays.get(row.id);
  if (!s || placeOnly(s)) return stayAside(m, row, now);
  const place = placeWithReads(row, s);
  return { ...m, stays: new Map(m.stays).set(row.id, { ...place, boxes: new Set([...place.boxes].filter((b) => !boxes.includes(b))), news: true }) };
}

/** The `pressWords` of `s` that no message of `row` holds yet. Pure. */
function wordsOwed(row: OrgThread, s: Stay): { pressWords?: readonly string[] } {
  const filed = new Set(row.messages.map((x) => x.text.trim()));
  const pressWords = (s.pressWords ?? []).filter((w) => !filed.has(w));
  return pressWords.length ? { pressWords } : {};
}

/**
 * A card his press holds that does not need him: greyed whole where it stands, drawn from `row` (so the words that
 * came on it are readable), saying his latest act (`word`; none: "Acknowledged"). One stay from his first press to
 * his Clear all: news and his own later acts change what it says, never where it is: a card he has acted on stays
 * greyed. Pure.
 */
export function greyedAgain(row: OrgThread, s: Stay, word: string | undefined = s.word): Stay {
  return { row, base: readBase(row), filed: s.filed, done: false, whole: true, boxes: NO_BOXES, kept: true, ...decidedOn(s), ...gaveOf(s, row), ...(word ? { word } : {}), ...(s.folded ? { folded: true } : {}), ...(s.snoozed ? { snoozed: s.snoozed } : {}), ...wordsOwed(row, s), ...(s.ownClose ? { ownClose: true as const } : {}) };
}

/**
 * A card whose decision alone his answer greyed, once he picked another answer to it in another window: that box stays greyed, what else is his on the
 * card stays live, and the card is drawn from `row`, no longer as at his press, or what he had typed would be nowhere on it: the greyed box
 * says his pick from then on (thread-decided.ts). Pure.
 */
export function choseSince(row: OrgThread, s: Stay, word: string | undefined): Stay {
  const { said: _said, sent: _sent, pressWords: _words, ...rest } = s;
  return { ...rest, row, base: readBase(row), kept: true, ...decidedOn(s), ...(word ? { word } : {}), ...wordsOwed(row, s) };
}

/** His words sent from the card `id` while a stay holds it, with no grey of their own (something else on it still waits for him): they are that stay's press, no act that ends it. Pure. */
export function pressWordsOn(m: AckStays, id: string, words?: string): AckStays {
  const s = m.stays.get(id);
  if (!s || words === undefined) return m;
  return { ...m, stays: new Map(m.stays).set(id, { ...s, pressWords: [...(s.pressWords ?? []), words.trim()] }) };
}

/**
 * His Undo on a list that holds every press took the stay of `id` away (`after`, from `m`): its place is
 * held till its minute is over, drawn live, so the card is back usable where it was and nothing moves, whatever
 * the server's next read says of it meanwhile (QA 2026-12-10 r3: after an Undo the card left the
 * section, or came back taller), a close his Undo took back included (`ownClose`). Nothing of the press
 * he took back stays (no fold, no snooze, no words).
 * `after` itself when a stay of it is left. Pure.
 */
export function placeAfterUndo(m: AckStays, after: AckStays, id: string): AckStays {
  const s = m.stays.get(id);
  if (!s || after.stays.has(id)) return after;
  const { folded: _f, snoozed: _s, pressWords: _w, ...place } = placeOf(s.row, s);
  // Its place ends when the press he took back would have.
  const presses = new Map([...[...m.presses].filter(([key]) => ownPress(key, id)), ...after.presses]);
  return { stays: new Map(after.stays).set(id, { ...place, ownClose: true, undone: true }), deadline: lastEnd(presses) ?? m.deadline, presses };
}

/**
 * His Undo of a press greying the card whole, on the old cards (useAckStay `liveUndo`): the grey ends at once,
 * never waiting for the server (QA 2026-12-14: still grey 2.5 s after it on a busy host). Its place is
 * held (placeAfterUndo), drawn as before his press while the write is out (`undoOut`): the list's row
 * still reads his press then (closed, snoozed, its owner gone). `after`: the model with the press taken
 * back. Pure.
 */
export function undoAtOnce(m: AckStays, after: AckStays, id: string): AckStays {
  const placed = placeAfterUndo(m, after, id);
  const s = placed.stays.get(id);
  return s && placeOnly(s) ? { ...placed, stays: new Map(placed.stays).set(id, { ...s, undoOut: true }) } : placed;
}

/**
 * The server took his Undo of `id`: the card is drawn from the list's row again, its own from then on.
 * Its minute ran out while it was out (the clock keeps such a card: stay-minute.ts): it lets go
 * now (`now`). Pure.
 */
export function undoAnswered(m: AckStays, id: string, now: number): AckStays {
  const s = m.stays.get(id);
  if (!s?.undoOut) return m;
  const { undoOut: _o, ...rest } = s;
  return { ...m, stays: new Map(m.stays).set(id, rest), deadline: m.deadline ?? now };
}

/**
 * The server refused his Undo of `id` (undoAtOnce ended the grey): the stay is put back as it stood
 * before the Undo (`was`), its press still taken, so the card greys again in its place and the refusal
 * is said there. Only while that card still waits on that Undo (`undoOut`): a press of his since (the
 * card was live) or another node shown keeps what it has (review ov6 r1 M1). Its time is kept, or, run
 * out meanwhile, given again (`now`): he sees the refusal. Pure.
 */
export function undoRefused(m: AckStays, was: AckStays, id: string, now: number): AckStays {
  const s = was.stays.get(id);
  if (!s || !m.stays.get(id)?.undoOut) return m;
  const over = (endOf(was, id) ?? 0) <= now, own = [...was.presses].filter(([k]) => ownPress(k, id));
  const presses = inOrderOf(was.presses, new Map([...m.presses, ...own]));
  if (over) for (const [k] of own) presses.set(k, now + ACK_STAY_MS);
  return { stays: new Map(m.stays).set(id, s), presses, deadline: lastEnd(presses) ?? now + ACK_STAY_MS };
}

/**
 * What the Undo of his press takes back, from the server's answer to it: its record of the press
 * (`filed`, filedPress), or, for a press on `boxes` it took reading nothing of (`none`: what he saw
 * there was read already, by his choice, or filed anew since), the page's own (ack-stay.ts localPress),
 * never another press's record. So every box his press greys has its Undo. Pure.
 */
export function pressRecordOf(filed: FiledPress | undefined, boxes: readonly string[] | undefined, none: boolean, now: number): FiledPress | undefined {
  return boxes?.length && none ? localPress(boxes, now) : filed;
}
