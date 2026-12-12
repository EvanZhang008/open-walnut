/**
 * An acknowledged card stays in its list (experiment threads_ack_stays): his Acknowledge turns the
 * card grey where it stands, its words still readable, and nothing on the list moves. One timer per
 * list, ACK_STAY_MS long, starts again at every further Acknowledge in that list; when it runs out,
 * every greyed card of the list leaves together, in one motion (leave-motion.ts, ack-stay-release.ts).
 *
 * The server hears each Acknowledge at once, as before (useAckStay.tsx): a greyed card is only this
 * list's own picture of a card that is acknowledged already, drawn from the row as it stood at his
 * click. Leaving the list (another node, a reload) drops every picture with the list.
 *
 * A greyed card that gets news is news again, as a copy held by the close motion is (a card drawn
 * again takes its copy away at once): it leaves the set, the others keep their timer, and the card is
 * drawn as the list now holds it. News: a change he reads (changedForHimAt, his Acknowledge's own
 * close left out), his write refused, or the thread back for him after the server had filed his
 * Acknowledge (a reopen). The row gone from the list is no news for a card greyed whole: a lead's
 * list holds no closed thread of a task below (thread-view.ts listedAbove), so his press that closes
 * one takes its row out of the next read; the card is drawn from the row held at his press until the
 * timer (drawStays). A card drawn live (greyed boxes only) leaves the set with its row: nothing live
 * is left to draw.
 *
 * A box of a card (one answer, its own Acknowledge, the card staying for him) stays the same way: the
 * card is drawn from its row at his first such press, that box greyed in it, so the card keeps its
 * height; it leaves with the rest at the list's timer, one press restarting it as a card's does. A
 * press that reads the card's last box greys the card whole, one greyed card with no box greyed in it.
 * The rest of such a card stays live: news on another of its boxes is drawn as it comes, the boxes he
 * greyed stay greyed in place (the card is drawn as the list holds it, every read made since his first
 * press on it undone in the picture: asAtPress). News on a greyed box's own question ends its grey.
 *
 * His words from a box's own field (threads_box_input) are no Acknowledge of the card: the box greys
 * with "Followed up" as above, also when it was the card's last unread box (stayFollowed). Then his
 * words make it the node's turn and the server moves the card to another group; the picture keeps its
 * place (its state as at his press, `kept`) until the one timer lets it go with the rest, his new
 * question and the news on it drawn live meanwhile. It is his again (news) only once the list holds
 * something new for him on it, never because the server has not filed his words yet (a send held
 * while a host is away).
 *
 * His choice on a decision (an option clicked, words typed in the decision's own field, an answer to
 * the ask the card holds) ends the same way (stayChose): the card greys whole where it stands, saying
 * what he chose where the choices were (`word`), or, with another box on it still waiting for him
 * (othersWait: a box drawn with its Acknowledge), only the decision box greys and the card keeps its
 * place (`kept`). Either way the card is drawn as it stood at his press for the whole stay, a card of
 * the node's own or of a task below alike, whatever the server files meanwhile (his words as a new
 * message, the answers before them read, its state, its group, its row gone from the lead's list):
 * nothing leaves it and nothing new is drawn on it. His own words filed since are no news on it
 * (`said`): only something newer for him ends the stay early.
 *
 * Pure: the hook (useAckStay.tsx) holds the model and its clock. This file holds the presses; what a
 * list reads and draws from the model (news, the rows drawn, what leaves at the timer) is ack-stay-draw.ts.
 */
import { changedForHimAt, typedInBox, waitsForAnswer } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { LeaveHow } from './thread-left';
import { REPLIED_WORD, SNOOZED_WORD, choseWord } from './stay-words';
import type { StaySent } from './stay-sent';

/** How long greyed cards stay after his last Acknowledge in the list (ms). */
export const ACK_STAY_MS = 300_000;

/**
 * One card held as it stood at his first press on it: the row then, what he had read on it then,
 * whether the list has since shown it out of his view (`filed`) and acknowledged (`done`: closed, or
 * held as known). `whole`: the card is greyed; else only `boxes` (the ack ids of the boxes he
 * acknowledged on it) are. `boxes` is kept when the card greys whole, so a refused card press puts
 * back the boxes greyed before it. `followed`: the boxes among them read by his Follow up from the
 * box's own field (threads_box_input), not by its Acknowledge: they say "Followed up". `kept`: such
 * words read its last unread box; the card keeps its place until the timer (drawStays). `seen`: the
 * time each box he pressed showed (its Acknowledge's `at`): a box filed anew since stays greyed as he
 * saw it, its new words a box of their own (thread-card-boxes.tsx stayPictures; 2026-12-07: his press
 * on an update the node rewrote meanwhile must grey that update, never the card, never the new one).
 * `pending`: his press on the card's last box is out (stayLastBox): no news ends it until the server
 * answers (boxPressAnswered), which says whether the card is read (it greys whole) or not; meanwhile
 * the card is drawn as it stood at that press (`pending.row`: the list's own row already reads his press
 * as taken, and `row` is the card at his first press on it; `pending.kept`: kept before this press;
 * `pending.box`: the box pressed). `lastBox`: the server read that press, so the card greyed whole by it:
 * the box whose Acknowledge he pressed, where the card's label is drawn (cardLabelBox).
 * `taken`: his presses on it the server filed, each its time and the boxes it named (none: the card's
 * own), oldest first: what its Undo names (undoOf). `closer`: no press of his; its node closed it as
 * finished (node-close-stay.ts), the closed row, read for the card's words and its Reopen. `snoozed`:
 * his Snooze greyed it (staySnoozed); `was`, the time it was snoozed to at his press ('' when it was
 * not), what its Undo puts back. `sent`: what he sent with his choice (stay-sent.ts), drawn where the field was.
 */
export interface Stay { row: OrgThread; base: string; filed: boolean; done: boolean; whole: boolean; boxes: ReadonlySet<string>; followed?: ReadonlySet<string>; kept?: true; seen?: ReadonlyMap<string, string>; pending?: { row: OrgThread; kept: boolean; box: string }; lastBox?: string; word?: string; said?: true; taken?: readonly FiledPress[]; snoozed?: { was: string }; place?: true; answered?: ReadonlyMap<string, string>; closer?: OrgThread; sent?: StaySent }

/**
 * One press of his as the server filed it (OrgThread.ackUndo): its time and the boxes it named.
 * `local`: a press on boxes the server took and read nothing of (what he saw there was read already,
 * by his choice, or filed anew since: thread-answer-ack.ts ackAnswersOn `own`): the page's own record
 * of it, so its box keeps an Undo as every box his press greys does; its Undo puts that box back as
 * the card drew it before the press and sends the server nothing (localPress).
 */
export interface FiledPress { at: string; boxes: readonly string[]; local?: true }

/** The page's own record of his press on `boxes` that the server took reading nothing (FiledPress `local`), at `now` (ms). Pure. */
export const localPress = (boxes: readonly string[], now: number): FiledPress => ({ at: new Date(now).toISOString(), boxes: [...boxes], local: true });

/** The decision's own box among a card's boxes (thread-decision-box.tsx `data-entry`). */
export const DECISION_BOX = 'decision';

/**
 * The greyed cards and boxes of one list, by thread id, and when they leave (Date.now() ms; null:
 * none): the end the latest press that counted set. `presses`: each press's end by its key (pressKey),
 * kept after news takes its card out (that press still counted), dropped when its write is refused.
 */
export interface AckStays { readonly stays: ReadonlyMap<string, Stay>; readonly deadline: number | null; readonly presses: ReadonlyMap<string, number> }

export const NO_STAYS: AckStays = { stays: new Map(), deadline: null, presses: new Map() };

/** It stands acknowledged: closed, or held since his Acknowledge (ack_means_known). Pure. */
export const ackedNow = (t: OrgThread): boolean => !!t.closed || !!t.ackedAt;

/**
 * What he reads on a thread, his Acknowledge's own close left out (it moves `closed.at`), and his own
 * words from a box's field while they wait for an answer (threads_box_input: the press that greyed
 * the card, never news to him). Pure.
 */
export function readBase(t: OrgThread): string {
  const { closed: _closed, ...rest } = t;
  return changedForHimAt(rest.messages.some((m) => typedInBox(m) && !m.answer) ? { ...rest, messages: rest.messages.filter((m) => !typedInBox(m) || !!m.answer) } : rest);
}

/** A press's key among `presses`: the card's id, or its id and the boxes it read. Pure. */
export const pressKey = (id: string, boxes?: readonly string[]): string => (boxes ? `${id}\n${boxes.join('\n')}` : id);

const NO_BOXES: ReadonlySet<string> = new Set();
const held = (row: OrgThread, whole: boolean, boxes: ReadonlySet<string>): Stay => ({ row, base: readBase(row), filed: false, done: false, whole, boxes });

/**
 * His Acknowledge of `row` (as the list drew it): it greys whole, as drawn now, and the timer starts
 * again at `now`. A card held by his choice (`said`) stays drawn as at his choice, saying what he
 * chose: the card's own Acknowledge greys it whole, nothing else (2026-12-09 review M1:
 * the stay was dropped, his filed words read as news, and the card moved). Pure.
 */
export function stayAcked(m: AckStays, row: OrgThread, now: number): AckStays {
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  stays.set(row.id, !was ? held(row, true, NO_BOXES) : was.whole ? was : was.said ? { ...was, whole: true } : { ...withoutWord(was), row, base: readBase(row), whole: true });
  const deadline = now + ACK_STAY_MS;
  return { stays, deadline, presses: new Map(m.presses).set(pressKey(row.id), deadline) };
}

const withoutWord = (s: Stay): Stay => { const { word: _w, said: _s, ...rest } = s; return rest; };

/**
 * His choice on the decision of `row` (as the list drew it): `word` says what he chose. The card
 * greys whole in its place; with another box on it still waiting for him (`owed`: othersWait, else
 * unreadAnswerLeft of the row at his click) only its decision box greys and the card keeps its place
 * (`kept`). Either way it is drawn as `row` until the timer (pictureOf). The timer starts again at
 * `now`; its press key is the card's, or the decision box's. Pure.
 */
export function stayChose(m: AckStays, row: OrgThread, now: number, word: string, owed: boolean): AckStays {
  const deadline = now + ACK_STAY_MS;
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  if (!owed) {
    stays.set(row.id, { ...held(row, true, was?.boxes ?? NO_BOXES), word, said: true });
    return { stays, deadline, presses: new Map(m.presses).set(pressKey(row.id), deadline) };
  }
  // Drawn as at his choice, never as at an earlier box press (2026-12-09 review M2): the boxes he
  // greyed before it, as he saw them, stay greyed; what came on the card since is in `row`.
  const base: Stay = was ? { ...was, ...held(row, false, was.boxes) } : held(row, false, NO_BOXES);
  stays.set(row.id, { ...base, boxes: new Set([...base.boxes, DECISION_BOX]), kept: true, word, said: true });
  return { stays, deadline, presses: new Map(m.presses).set(pressKey(row.id, [DECISION_BOX]), deadline) };
}

/**
 * His Snooze of `row` on a list that holds every press (useAckStay `every`: the Threads list and the
 * new Threads screen's old cards): the card greys whole in its place saying "Snoozed", drawn as it
 * stood at his press (so it is not drawn as put aside, and no list takes it away) until the timer, as
 * his choice is (stayChose). Its Undo puts back the snooze it had at his press (`was`, the time it was
 * snoozed to then; '' when it was not, then the Undo is his Unsnooze): a new time picked on a card
 * snoozed already is undone to the old time, never to no snooze (2026-12-10 review M1). Pure.
 */
export function staySnoozed(m: AckStays, row: OrgThread, now: number, was = ''): AckStays {
  const next = stayChose(m, row, now, SNOOZED_WORD, false);
  return { ...next, stays: new Map(next.stays).set(row.id, { ...next.stays.get(row.id)!, snoozed: { was } }) };
}

/** The box an approval drawn on a card stands in (ThreadApprovals.tsx), for a stay that greys it alone. */
export const approvalBox = (approvalId: string): string => `approval:${approvalId}`;

/**
 * His answer to the approval `approvalId` drawn on the card of `row`, on a list that holds every press
 * (useAckStay `every`): with nothing else on the card waiting for him the card greys whole, saying what
 * he answered (`word`), as his choice does (stayChose); with something else still waiting (`owed`:
 * another approval, its decision, an unread box) only that approval's box greys (approvalBox) and the
 * card stays live in the place it had (`kept`), the rest of it his to act on. Pure.
 */
export function stayApproved(m: AckStays, row: OrgThread, now: number, approvalId: string, word: string, owed: boolean): AckStays {
  if (!owed) return stayChose(m, row, now, word, false);
  const box = approvalBox(approvalId);
  const deadline = now + ACK_STAY_MS;
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  // Greyed whole already (an answer from the dialog on a card he greyed): it stays so, the timer starts again.
  const base = was ?? held(row, false, NO_BOXES);
  const answered = new Map(was?.answered ?? []).set(approvalId, word);
  stays.set(row.id, was?.whole ? was : { ...base, boxes: new Set([...base.boxes, box]), kept: true, answered });
  return { stays, deadline, presses: new Map(m.presses).set(pressKey(row.id, [box]), deadline) };
}

/**
 * A live approval came on the card of `row` (the list's row now) while it is greyed whole: news for him,
 * as news on the thread is: its grey ends, its place stays (placeOf: on the Threads list till his next
 * input, releaseAtTimer), so the approval is drawn and answered there (2026-12-10 review M-C). Pure.
 */
export function approvalNews(m: AckStays, row: OrgThread): AckStays {
  const s = m.stays.get(row.id);
  return s?.whole ? { ...m, stays: new Map(m.stays).set(row.id, placeOf(row, s)) } : m;
}

/** The approvals he answered on the card `id` in its stay (stayApproved with `owed`), by approval id, also once the card greys whole after it. Pure. */
export function approvalsAnswered(m: AckStays, id: string): string[] {
  return [...(m.stays.get(id)?.boxes ?? [])].filter((b) => b.startsWith('approval:')).map((b) => b.slice('approval:'.length));
}

/** The approvals of the card `id` greyed on their own (stayApproved with `owed`), by approval id; none on a card greyed whole. Pure. */
export function approvalsGreyed(m: AckStays, id: string): string[] {
  const s = m.stays.get(id);
  if (!s || s.whole) return [];
  return [...s.boxes].filter((b) => b.startsWith('approval:')).map((b) => b.slice('approval:'.length));
}

/**
 * A stay that holds only the card's place (`place`): on a list that holds every press, news on a card
 * he pressed ends its grey but not its place (useAckStay `every`; 2026-12-10 review L6: the asking
 * session's words after his Approve took the card out of its section mid-stay). Drawn live, in no grey,
 * it keeps its place past the list's timer, till his next input elsewhere in a Threads list
 * (ack-stay-draw.ts releaseAtTimer, letPlacesGo). Pure.
 */
export const placeOnly = (s: Stay): boolean => !!s.place && !s.whole && !s.said && !s.pending && !s.boxes.size;
export const placeOf = (row: OrgThread, s: Stay): Stay => ({ row, base: readBase(row), filed: s.filed, done: false, whole: false, boxes: NO_BOXES, kept: true, place: true });

/** The card `id` stands greyed by his Snooze (staySnoozed): its Undo puts back the snooze it had before. Pure. */
export const snoozeHeld = (m: AckStays, id: string): boolean => { const s = m.stays.get(id); return !!s?.whole && !!s.snoozed; };

/** What the Undo of his Snooze greying the card `id` sends as its `snooze`: the time it had at his press, '' for none; undefined when no Snooze greys it. Pure. */
export const snoozeUndoOf = (m: AckStays, id: string): string | undefined => (snoozeHeld(m, id) ? m.stays.get(id)!.snoozed!.was : undefined);

/**
 * News on the card `id` lights its folded group's dot unless the card stands greyed whole (his press,
 * filed on the server already): a stay that only holds its place (news ended its grey: placeOf) or
 * greys only boxes is drawn live, so its news shows at once (2026-12-10 review M2). Pure.
 */
export const newsShows = (m: AckStays, id: string): boolean => !cardGreyed(m, id);

/**
 * Something on the card `id`, besides its decision, still waits for him: a box drawn with its own
 * Acknowledge (`acks`, as the card draws them: thread-card-boxes.tsx notes them) that he has not
 * greyed. Undefined when the card draws no boxes (the caller reads its row then). Pure.
 */
export function othersWait(m: AckStays, id: string, acks: readonly { id: string; at: string }[] | undefined): boolean | undefined {
  if (!acks) return undefined;
  return acks.some((a) => !boxGreyed(m, id, a.id, a.at));
}

/**
 * What a card greyed by his choice says: "Chose <label>" for an option he clicked (an answer whose
 * words are one of the card's options too), else "Replied" for words he typed. Pure.
 */
export function choiceWord(row: OrgThread, how: LeaveHow, words?: string): string {
  const said = words?.trim() ?? '';
  if (how === 'choice') return choseWord(said);
  const labels = [...(row.options ?? []).map((o) => o.label), ...(row.choice?.options ?? []).map((o) => o.label)];
  return how === 'answer' && said && labels.includes(said) ? choseWord(said) : REPLIED_WORD;
}

/** The word a greyed card or box of it says for his choice, if it was his choice that greyed it. Pure. */
export function choseWordOf(m: AckStays, id: string, ackId?: string): string | undefined {
  const s = m.stays.get(id);
  if (!s?.word) return undefined;
  if (ackId === undefined) return s.whole ? s.word : undefined;
  return !s.whole && ackId === DECISION_BOX && s.boxes.has(DECISION_BOX) ? s.word : undefined;
}

/**
 * The word the card's header says for his choice (ThreadState.tsx) once nothing on the card waits for
 * him: the card greyed whole by it, or only its decision box greyed and no box the card draws with its
 * own Acknowledge (`acks`, as for othersWait) left live, from the press that greyed its last other box;
 * an Undo of one makes it wait again. Undefined while one waits, or when the card draws no boxes: the
 * group's word as at his press ("Needs you") then. Pure.
 */
export function headWordOf(m: AckStays, id: string, acks: readonly { id: string; at: string }[] | undefined): string | undefined {
  const whole = choseWordOf(m, id);
  if (whole !== undefined) return whole;
  const word = choseWordOf(m, id, DECISION_BOX);
  return word !== undefined && othersWait(m, id, acks) === false ? word : undefined;
}

/**
 * Something newer for him on `now` than on `was` (his row at his choice): his own words filed since,
 * waiting for an answer, left out. Pure.
 */
export function newerForHim(now: OrgThread, was: OrgThread, base: string): boolean {
  const had = new Set(was.messages.map((x) => x.id));
  const own = now.messages.some((x) => !had.has(x.id) && !x.answer);
  return readBase(own ? { ...now, messages: now.messages.filter((x) => had.has(x.id) || !!x.answer) } : now) > base;
}

/**
 * His Acknowledge of `ackIds`, boxes of `row` that leave it while the card stays for him: they grey
 * in the card, drawn as it stood at his first press on it, and the timer starts again at `now`. The
 * same for boxes his Follow up from their own field read (`followed`, threads_box_input). Pure.
 */
export function stayBoxes(m: AckStays, row: OrgThread, ackIds: readonly string[], now: number, followed = false, at?: Readonly<Record<string, string>>): AckStays {
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  const boxes = new Set([...(was?.boxes ?? []), ...ackIds]);
  const said = followed ? new Set([...(was?.followed ?? []), ...ackIds]) : was?.followed;
  const seen = at ? new Map([...(was?.seen ?? []), ...ackIds.filter((id) => at[id] !== undefined).map((id) => [id, at[id]!] as const)]) : was?.seen;
  const next: Stay = was ? { ...was, boxes } : held(row, false, boxes);
  stays.set(row.id, { ...next, ...(said?.size ? { followed: said } : {}), ...(seen?.size ? { seen } : {}) });
  const deadline = now + ACK_STAY_MS;
  return { stays, deadline, presses: new Map(m.presses).set(pressKey(row.id, ackIds), deadline) };
}

/**
 * His press on `ackId`, the box the list draws as the card's last unread one: that box greys and the
 * card keeps its place (`kept`) while the write is out (`pending`), never the card greyed whole on a
 * guess from the list as drawn: the server may read nothing of it, its entry filed anew since he saw it
 * (2026-12-08 review R1: a one-box card greyed whole, then put back live with no word). Pure.
 */
export function stayLastBox(m: AckStays, row: OrgThread, ackId: string, now: number, at?: Readonly<Record<string, string>>): AckStays {
  const next = stayBoxes(m, row, [ackId], now, false, at);
  const s = next.stays.get(row.id)!;
  return { ...next, stays: new Map(next.stays).set(row.id, { ...s, kept: true, pending: { row, kept: !!m.stays.get(row.id)?.kept, box: ackId } }) };
}

/**
 * The server answered his press on the card's last box (stayLastBox): `read`, it read it, so the card is
 * his Acknowledge and greys whole, as it stood at his press (the timer starts again at `now`); else
 * (nothing read: its entry filed anew since he saw it) only that box stays greyed as he saw it, and the
 * card is drawn as the list holds it, the new words a live box of their own. Pure.
 */
export function boxPressAnswered(m: AckStays, id: string, read: boolean, now: number): AckStays {
  const s = m.stays.get(id);
  if (!s?.pending) return m;
  const rest = unpend(s);
  // On a card held by his choice that box stays greyed on its own, the card as at his choice: its
  // Undo then takes back that box only, never the choice (2026-12-09, the Undo meets the choice stay).
  if (!read || rest.said) return { ...m, stays: new Map(m.stays).set(id, rest) };
  const next = stayAcked({ ...m, stays: new Map(m.stays).set(id, rest) }, s.pending.row, now);
  return { ...next, stays: new Map(next.stays).set(id, { ...next.stays.get(id)!, lastBox: s.pending.box }) };
}

/**
 * The box of the card `id` that holds the card's "Acknowledged": the box whose Acknowledge greyed the
 * card whole (boxPressAnswered) when it was the only box he greyed on it, so the label stands where the
 * key he pressed was and the row of the card's field and Snooze is drawn greyed, not hidden (2026-12-11:
 * a 36 px blank where they were). None for a card greyed whole any other way (its own key, his choice,
 * his Snooze, its node), nor for one whose boxes he greyed one by one: that card has its "Acknowledge n
 * replies" key, and its "Acknowledged" stands over that key in its row, as after that key's own press
 * (2026-12-12: the box's label put Clear all in the tools row too, which wrapped the side rail's row
 * onto a second line, 36 px, at his last press; tests/e2e/browser/thread-card-ack-all.spec.ts). Pure.
 */
export function cardLabelBox(m: AckStays, id: string): string | undefined {
  const s = m.stays.get(id);
  return s?.whole && !s.word && !s.snoozed && !s.closer && s.boxes.size <= 1 ? s.lastBox : undefined;
}

/**
 * His press on a box that the page read as one box of a card staying for him (stayBoxes), and the
 * server's row then takes the card from its group (2026-12-08: a card in Waiting, its box read, filed
 * as a new Acknowledge, read Known and vanished at once): `row`, the card as the list drew it at the
 * press, greys whole, as for a press on its last box; with an answer still unread on it (`owed`,
 * unreadAnswerLeft) the card stays live in the place it had (`kept`), the box he read greyed. Pure.
 */
export function boxPressMoved(m: AckStays, row: OrgThread, owed: boolean, now: number): AckStays {
  const s = m.stays.get(row.id);
  if (!s || s.whole) return m;
  // Held by his choice, the box he read stays greyed on its own, as on its last box (boxPressAnswered).
  if (owed || s.said) return s.kept ? m : { ...m, stays: new Map(m.stays).set(row.id, { ...s, kept: true }) };
  return stayAcked(m, row, now);
}

/**
 * An answer of the node's that he has not read is left on `t` (the server's row after his press).
 * Closed by his press, nothing is left: a read that closes the card is filed as his Acknowledge's
 * close, with no read mark on its answers. Holding words alone are no answer (waitsForAnswer: the
 * record's reading, never the told one (still-waits.ts), as every reader of what is unread). Pure.
 */
export function unreadAnswerLeft(t: OrgThread): boolean {
  if (t.closed) return false;
  return t.messages.some((m) => !waitsForAnswer(t, m) && !m.readAt && !(m.answer as { readAt?: string } | undefined)?.readAt);
}

/** The stay as it was before his press on the last box (stayLastBox): its `kept` only if it had it. Pure. */
function unpend(s: Stay): Stay {
  const { kept: _k, pending, ...rest } = s;
  return pending?.kept ? { ...rest, kept: true } : rest;
}

/**
 * His Follow up from the box `ackId`'s own field (threads_box_input) read that box: it greys in the
 * card with "Followed up" (stayBoxes), never the card whole, his words being no Acknowledge of it.
 * `last`: it was the card's last unread box, so the card is the node's turn now: it keeps its place
 * (`kept`) until the timer. Pure.
 */
export function stayFollowed(m: AckStays, row: OrgThread, ackId: string, now: number, last: boolean): AckStays {
  const next = stayBoxes(m, row, [ackId], now, true);
  const s = next.stays.get(row.id)!;
  return !last || s.kept ? next : { ...next, stays: new Map(next.stays).set(row.id, { ...s, kept: true }) };
}

/** The card stands greyed whole. Pure. */
export const cardGreyed = (m: AckStays, id: string): boolean => !!m.stays.get(id)?.whole;

/** That box stands greyed because his Follow up from its own field read it (it says "Followed up"). Pure. */
export function boxFollowed(m: AckStays, id: string, ackId: string | undefined): boolean {
  return boxGreyed(m, id, ackId) && !!m.stays.get(id)?.followed?.has(ackId!);
}

/**
 * That box of the card stands greyed in it (never in a card greyed whole: one grey, not two); with
 * `at` (the time the box shows), only as he saw it: the same entry filed anew since is live. Pure.
 */
export function boxGreyed(m: AckStays, id: string, ackId: string | undefined, at?: string): boolean {
  const s = m.stays.get(id);
  if (!s || s.whole || !ackId || !s.boxes.has(ackId)) return false;
  const was = s.seen?.get(ackId);
  return at === undefined || was === undefined || was === at;
}

/**
 * His press on `ackIds` of `id` (none: the card's own) was refused or timed out: those boxes are live
 * again (a card press: the card is, with the boxes greyed before it), the hold of a press on its last
 * box goes (stayLastBox), and the time that press added is taken back.
 * The card leaves the set with nothing greyed left on it. Pure.
 */
export function refusePress(m: AckStays, id: string, ackIds?: readonly string[]): AckStays {
  const at = m.stays.get(id);
  if (!at) return m;
  // His press on the last box failed: nothing of it stays, its hold of the card's look included
  // (2026-12-08 review M1: the card was drawn at that press for five minutes, the node's news hidden).
  const s = at.pending ? unpend(at) : at;
  const stays = new Map(m.stays);
  const { lastBox: _l, ...live } = s;
  const next: Stay = ackIds ? { ...s, boxes: new Set([...s.boxes].filter((b) => !ackIds.includes(b))) } : { ...live, whole: false };
  if (next.whole || next.boxes.size) stays.set(id, next); else stays.delete(id);
  if (!stays.size) return NO_STAYS;
  const presses = new Map(m.presses);
  presses.delete(pressKey(id, ackIds));
  return { stays, presses, deadline: presses.size ? Math.max(...presses.values()) : m.deadline };
}

/** The server filed his press on `id` (`press`, its own record of it): its Undo can name it now. Pure. */
export function pressFiled(m: AckStays, id: string, press: FiledPress): AckStays {
  const s = m.stays.get(id);
  if (!s || s.taken?.some((p) => p.at === press.at)) return m;
  return { ...m, stays: new Map(m.stays).set(id, { ...s, taken: [...(s.taken ?? []), press] }) };
}

/**
 * The press the Undo on the card `id` (`ackId` none) or on its box `ackId` takes back: the last filed
 * press that greyed it, a press the server took reading nothing included (localPress). The one
 * reading of "this greyed box can be undone": its key (stay-label.tsx useBoxStay), its press and the
 * header after it (headWordOf, over the boxes undoStay leaves greyed) all go by it. None for his choice
 * on a decision (stayChose), his words from a box's field (stayFollowed), a press still out
 * (stayLastBox) or one the server refused. Pure.
 */
export function undoOf(m: AckStays, id: string, ackId?: string): FiledPress | undefined {
  const s = m.stays.get(id);
  if (!s?.taken?.length || s.pending) return undefined;
  if (ackId === undefined) return s.whole && !s.word ? s.taken.at(-1) : undefined;
  if (s.whole || !s.boxes.has(ackId) || ackId === DECISION_BOX || s.followed?.has(ackId)) return undefined;
  return [...s.taken].reverse().find((p) => p.boxes.includes(ackId));
}

/**
 * His Undo of `press` on `id` went: what that press greyed is live again (refusePress, as for a press
 * that did not go), the card's whole grey if it greyed the card, then the boxes it named; boxes greyed
 * by his earlier presses stay greyed. Pure.
 */
export function undoStay(m: AckStays, id: string, press: FiledPress): AckStays {
  const s = m.stays.get(id);
  if (!s) return m;
  const rest = pressGone(m, id, press);
  const card = s.whole ? refusePress(rest, id) : rest;
  return press.boxes.length && card.stays.has(id) ? refusePress(card, id, press.boxes) : card;
}

/**
 * The server holds no record of `press` on `id` any more (its Undo refused as too late, or taken back):
 * what it greyed stays greyed, with no Undo key for it. Pure.
 */
export function pressGone(m: AckStays, id: string, press: FiledPress): AckStays {
  const s = m.stays.get(id);
  if (!s?.taken?.some((p) => p.at === press.at)) return m;
  return { ...m, stays: new Map(m.stays).set(id, { ...s, taken: s.taken.filter((p) => p.at !== press.at) }) };
}

/**
 * His choice on `id` (stayChose; `owed`: it greyed the decision box only) was refused: the stay is put
 * back as it was before it (`was`; none: the card is live again), the boxes greyed since kept, and the
 * time the choice added is taken back (2026-12-09 review M3: with a box greyed before it, the card
 * stayed frozen as "Chose" for the rest of the stay). Pure.
 */
export function refuseChoice(m: AckStays, id: string, was: Stay | undefined, owed: boolean): AckStays {
  const s = m.stays.get(id);
  if (!was || !s?.said) return refusePress(m, id, owed ? [DECISION_BOX] : undefined);
  const boxes = new Set([...was.boxes, ...[...s.boxes].filter((b) => b !== DECISION_BOX)]);
  const presses = new Map(m.presses);
  presses.delete(pressKey(id, owed ? [DECISION_BOX] : undefined));
  const stays = new Map(m.stays).set(id, { ...was, boxes, ...(s.seen ? { seen: s.seen } : {}), ...(s.followed ? { followed: s.followed } : {}) });
  return { stays, presses, deadline: presses.size ? Math.max(...presses.values()) : m.deadline };
}
