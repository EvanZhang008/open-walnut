/**
 * An acknowledged card stays in its list (experiment threads_ack_stays): his Acknowledge turns the
 * card grey where it stands, its words still readable, and nothing on the list moves. It leaves by itself
 * ACK_STAY_MS after the last press on that very card (ack-stay-ends.ts), a press on another card moving nothing
 * of it, and never while he reads or writes in it: the list's one clock (stay-minute.ts) lets it go.
 *
 * The server hears each Acknowledge at once, as before (useAckStay.tsx): a greyed card is only this
 * list's own picture of a card that is acknowledged already, drawn from the row as it stood at his
 * click. Leaving the list (another node, a reload) drops every picture with the list.
 *
 * A greyed card that gets news is news again, as a copy held by the close motion is (a card drawn
 * again takes its copy away at once): it leaves the set, the others keep their minutes, and the card is
 * drawn as the list now holds it. News: a change he reads (changedForHimAt, his Acknowledge's own
 * close left out), his write refused, or the thread back for him after the server had filed his
 * Acknowledge (a reopen). The row gone from the list is no news for a card greyed whole: a lead's
 * list holds no closed thread of a task below (thread-view.ts listedAbove), so his press that closes
 * one takes its row out of the next read; the card is drawn from the row held at his press until its
 * minute is over (drawStays). A card drawn live (greyed boxes only) leaves the set with its row: nothing live
 * is left to draw.
 *
 * A box of a card (one answer, its own Acknowledge, the card staying for him) stays the same way: the
 * card is drawn from its row at his first such press, that box greyed in it, so the card keeps its
 * height; it goes at the card's end, a later press on the card restarting that as any does. A
 * press that reads the card's last box greys the card whole, one greyed card with no box greyed in it.
 * The rest of such a card stays live: news on another of its boxes is drawn as it comes, the boxes he
 * greyed stay greyed in place (the card is drawn as the list holds it, every read made since his first
 * press on it undone in the picture: asAtPress). News on a greyed box's own question ends its grey.
 *
 * His words from a box's own field (threads_box_input) are no Acknowledge of the card: the box greys
 * with "Followed up" as above, also when it was the card's last unread box (stayFollowed). Then his
 * words make it the node's turn and the server moves the card to another group; the picture keeps its
 * place (its state as at his press, `kept`) until its minute is over, his new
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
 * list reads and draws from the model (news, the rows drawn, what leaves) is ack-stay-draw.ts.
 */
import { changedForHimAt, typedInBox, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { AckSeen, LeaveHow } from './thread-left';
import { ACK_WORD, REPLIED_WORD, choseWord } from './stay-words';
import type { StaySent } from './stay-sent';
import { pressSaid } from './option-words';
import { cameForHim, leftOnPress, type Press } from './thread-pressed';
import { asksHim, boxAskOf, gaveSince, type Gave } from './kept-question';
import { boxesOver } from './stay-reply-names';
import { replyOfBox } from '../../../../src/core/org/thread-requests';
import { lastEnd, withPress } from './ack-stay-ends';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';

// The stays that hold a press without a grey of their own, or the card's place alone: ack-stay-place.ts.
export { answeredByMark, answeredWithMark, answersDecision, approvalNews, approvalRow, choseSince, foldHeld, greyedAgain, greysSome, pressWordsOn, keepHeldFolds, placeAfterUndo, placeOf, placeOnly, placeWithReads, stayUnread, pressFinal, pressTook, readHeld, snoozeHeld, asideOf, headSaysStay, type Aside, snoozeUndoOf, stayAside, stayFolded, staySnoozed, undoAnswered, undoAtOnce, undoRefused } from './ack-stay-place';

/** How long a greyed card stays after the last press on it (ms). */
export const ACK_STAY_MS = 60_000;

/**
 * One card held as it stood at his first press on it: the row then, what he had read on it then,
 * whether the list has since shown it out of his view (`filed`) and acknowledged (`done`: closed, or
 * held as known). `whole`: the card is greyed; else only `boxes` (the ack ids of the boxes he
 * acknowledged on it) are. `boxes` is kept when the card greys whole, so a refused card press puts
 * back the boxes greyed before it. `followed`: the boxes among them read by his Follow up from the
 * box's own field (threads_box_input), not by its Acknowledge: they say "Followed up". `kept`: such
 * words read its last unread box; the card keeps its place until its minute is over (drawStays). `seen`: the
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
 * own), oldest first: what its Undo names (undoOf). `gone`: no press of his; another's write took it
 * out of the list (gone-stay.ts), its row as last read, for the card's words, its state and its one key. `snoozed`:
 * his Snooze greyed it (staySnoozed); `was`, the time it was snoozed to at his press ('' when it was
 * not), what its Undo puts back. `sent`: what he sent with his choice (stay-sent.ts), drawn where the field was.
 * `choseReads`: the boxes his choice greyed beside the decision's, for what they say it read (stayChose `reads`).
 * `pressWords`: the words his presses on it filed as messages (his choice, his reply, his Follow up from
 * the card or a box): those messages are the press itself, any other message of his since is his act
 * (ack-stay-draw.ts hisActSince). `ownClose`: a stay holding the card's place
 * alone whose thread the list reads closed (or lacks) by his own press (his Undo of it is out, or an
 * approval came on a card his Acknowledge closed): it draws its own row then (ack-stay-draw.ts drawStays).
 * Any other place-only stay draws the thread as it is now, closed by its node included (2026-12-10 review M4).
 * `undone`: that place is held after his Undo (placeAfterUndo): a screen reader hears "Undone" (stay-label.tsx).
 * `undoOut`: that Undo's write is still out (the grey ended at once, useAckStay undo): the card is drawn
 * as before his press (`row`), whatever the list reads meanwhile, till the server answers (undoAnswered).
 * `undoing`: his Undo of one box of a card greyed whole is out (undoWaits): the list may read the thread open
 * again before the answer comes, and that is his Undo, no news.
 * `news`: that place is held because news came on a card he pressed and it needs him again (ack-stay-draw.ts
 * settleStays): once it needs him no more it greys again where it stands (ack-stay-place.ts greyedAgain).
 * `drawn`: the words that greyed it whole went from a box's own field (stayFollowedCard): no field of the card
 * shows them, so they are drawn as the thread files them, a new box at the card's end (ack-stay-draw.ts greyedLive).
 * `decided`: a decision he answered is drawn greyed on the card for as long as any stay holds it (thread-decided.ts), news or not.
 * `there`: he answered its decision on another card that asks the same (answered-there-stay.ts): asked again, it is his at once.
 * `gave`: the questions of it, not its decision, he answered on another card, or here (gaveOf): drawn greyed where they asked him, whatever else the stay holds (kept-question.ts withGave).
 * `back`: his Undo of a Clear all brought it back, so it stands where it stood before (turn-groups.ts placesLeft).
 */
export interface Stay { row: OrgThread; base: string; filed: boolean; done: boolean; whole: boolean; boxes: ReadonlySet<string>; followed?: ReadonlySet<string>; kept?: true; seen?: ReadonlyMap<string, string>; pending?: { row: OrgThread; kept: boolean; box: string }; lastBox?: string; choseReads?: readonly string[]; word?: string; said?: true; taken?: readonly FiledPress[]; snoozed?: { was: string }; folded?: true; place?: true; answered?: ReadonlyMap<string, string>; gone?: OrgThread; sent?: StaySent; /** How far the card went for him at his answer to its decision (box-ref.ts BoxRef.drewTo). */ drewTo?: string; /** The question his answer to its decision names (kept-question.ts boxAskOf). */ asks?: string; pressWords?: readonly string[]; ownClose?: true; undone?: true; undoOut?: true; undoing?: true; news?: true; drawn?: true; decided?: true; there?: true; gave?: Gave; back?: true }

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
 * The greyed cards and boxes of one list, by thread id. `presses`: each press's end by its key (pressKey; Date.now() ms), which
 * says when its card leaves (ack-stay-ends.ts endOf), dropped when its write is refused; in the order he made them, the last one last (withPress there). `deadline`: the last of them (null: none; no clock runs to it), in a card's own part (ack-stay-store.tsx cardPartOf) that card's.
 */
export interface AckStays { readonly stays: ReadonlyMap<string, Stay>; readonly deadline: number | null; readonly presses: ReadonlyMap<string, number> }

export const NO_STAYS: AckStays = { stays: new Map(), deadline: null, presses: new Map() };

/**
 * The row `rows` holds of the card `of`: a moved or merged thread leaves a pointer under the same id on the
 * task it left, so a row is the card's own by its id and the task that keeps it (`owner`; none: the list's
 * own node). The open one first, wherever it is kept now (a card moved since is that card); a closed row of
 * another task is an older record, never this card's. Pure.
 */
export function rowOf(rows: readonly OrgThread[], of: Pick<OrgThread, 'id' | 'owner'>): OrgThread | undefined {
  const same = rows.filter((t) => t.id === of.id);
  const kept = same.filter((t) => t.owner?.task_id === of.owner?.task_id);
  return kept.find((t) => !t.closed) ?? same.find((t) => !t.closed) ?? kept[0];
}

/** He answered what the card `id` decides, or is through with all of it, by a press the list holds greyed. Pure. */
export const gaveIn = (m: AckStays, id: string): boolean => { const s = m.stays.get(id); return !!s && (s.whole || s.boxes.has(DECISION_BOX)); };

/** Who took `t` out of the list: the writer of its merge, move, close or snooze; undefined while nothing on it says so. Pure. */
export function takenBy(t: OrgThread, at: number): string | undefined {
  if (t.closed) return t.mergedInto?.by ?? t.movedTo?.by ?? t.closed.by;
  return snoozedNow(t, at) ? t.snoozed!.by : undefined;
}

/** The row a gone card's own read brought (stay-row-read.ts) says it was him, on another device: his own act, no news of a task's. `bare`: nothing said why it left till now, so its last writer answers too. Pure but for the clock. */
export const hisDoing = (bare: boolean, t: OrgThread, at: number = Date.now()): boolean => (takenBy(t, at) ?? (bare ? t.by : undefined)) === 'human';
/** What a gone card's row says, to tell a newer read of it from the same one (a close leaves `updatedAt` as it was). Pure. */
export const readOf = (t: OrgThread): string => [t.updatedAt, t.by, t.closed?.at, t.snoozed?.until].join(' ');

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

/**
 * The press of his that came last, of those whose grey still stands: its card, and the boxes it named (none: the card's
 * own). One group of keys stands on a screen, his last press's (stay-label.tsx useLastHere; 2026-12-25: four messages
 * acknowledged one after another drew twelve keys). Pure.
 */
export function lastPress(m: Pick<AckStays, 'stays' | 'presses'>): { id: string; boxes: readonly string[] } | null {
  let last: { id: string; boxes: readonly string[] } | null = null;
  for (const key of m.presses.keys()) {
    const [id, ...boxes] = key.split('\n') as [string, ...string[]];
    const s = m.stays.get(id);
    if (s && (s.whole || boxes.some((b) => s.boxes.has(b)))) last = { id, boxes };
  }
  return last;
}

/** The answers among what a press named: a Request's key names the box around its answers too, which is no answer more. Pure. */
export const answersOf = (boxes: readonly string[]): string[] => boxes.filter((b) => !!replyOfBox(b));
/** How many messages a press of `boxes` read, as its keys count them. Pure. */
export const readBy = (boxes: readonly string[]): number => answersOf(boxes).length || boxes.length;

/** What the last press of his that named the box `ackId` of `id` named; none where none did (the card's own press). Pure. */
export function pressNaming(m: Pick<AckStays, 'presses'>, id: string, ackId: string): readonly string[] {
  let named: readonly string[] = [];
  for (const key of m.presses.keys()) {
    const [of, ...boxes] = key.split('\n');
    if (of === id && boxes.includes(ackId)) named = boxes;
  }
  return named;
}
/** The last answer that press named: where its keys stand once the card has something new under it. Pure. */
export const endsAt = (m: Pick<AckStays, 'presses'>, id: string, ackId: string): string | undefined => answersOf(pressNaming(m, id, ackId)).at(-1);

export const NO_BOXES: ReadonlySet<string> = new Set();
const held = (row: OrgThread, whole: boolean, boxes: ReadonlySet<string>): Stay => ({ row, base: readBase(row), filed: false, done: false, whole, boxes });

/**
 * The one place a press of his is recorded (every stay* press writer ends here): its end under its key
 * (pressKey), and his card no longer waiting on an Undo's answer
 * (`undoOut`), so a refusal of that Undo leaves this press as it is (undoRefused; review ov6 r1 M1, r2 M1:
 * his Approve after an Undo was put back to the grey from before it). Guard:
 * tests/web/stay-undo-refused.test.ts runs every exported stay* writer. Edits `stays`. Pure otherwise.
 */
function recordPress(m: AckStays, stays: Map<string, Stay>, id: string, key: string, deadline: number): AckStays {
  const s = stays.get(id);
  if (s?.undoOut) { const { undoOut: _o, ...rest } = s; stays.set(id, rest); }
  return { stays, deadline: Math.max(deadline, m.deadline ?? 0), presses: withPress(m.presses, key, deadline) };
}

/**
 * His Acknowledge of `row` (as the list drew it): it greys whole, as drawn now, and its minute starts
 * at `now`. A card held by his choice (`said`) stays drawn as at his choice, saying what he
 * chose: the card's own Acknowledge greys it whole, nothing else (2026-12-09 review M1:
 * the stay was dropped, his filed words read as news, and the card moved). Pure.
 */
export function stayAcked(m: AckStays, row: OrgThread, now: number): AckStays {
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  stays.set(row.id, !was ? held(row, true, NO_BOXES) : was.whole ? was : was.said ? { ...withoutChoseWord(was), whole: true } : { ...withoutWord(was), row, base: readBase(row), whole: true });
  return recordPress(m, stays, row.id, pressKey(row.id), now + ACK_STAY_MS);
}

/** The `pressWords` of a stay after a press filing `words` (none: a press that files none, an Approve, a Snooze), on the stay `was` had. Pure. */
export function pressWordsWith(was: Stay | undefined, words?: string): { pressWords?: readonly string[] } {
  // Words not known to the page ('' : a press that files words the caller did not name) still count one message.
  const pressWords = [...(was?.pressWords ?? []), ...(words === undefined ? [] : [words.trim()])];
  return pressWords.length ? { pressWords } : {};
}

/** What he answered beside its decision, on another card or, as `now` has it, on this one since the press `s` holds, stays greyed here through whatever its stay turns into. Pure. */
export function gaveOf(s: Stay | undefined, now?: OrgThread): { gave?: Gave } {
  const here = s && now ? gaveSince(s.row, now) : undefined;
  return here || s?.gave ? { gave: { ...here, ...s?.gave } } : {};
}

const withoutWord = (s: Stay): Stay => { const { word: _w, said: _s, ...rest } = s; return rest; };
/** `s` after his Acknowledge on a card his choice greyed: his last press says the card ("Acknowledged", counted so: ThreadGroupHead), his filed choice still no news (`said`; 2026-12-10 review m5). An acknowledged decision says that word already. */
const withoutChoseWord = (s: Stay): Stay => { if (ackedStay(s)) return s; const { word: _w, ...rest } = s; return rest; };

/**
 * His choice on the decision of `row` (as the list drew it): `word` says what he chose. The card
 * greys whole in its place; with something else on it still his (`owed`: elseWaits) only its decision box greys and the card keeps its place
 * (`kept`). Either way it is drawn as `row` until its minute is over (pictureOf). That starts again at
 * `now`; its press key is the card's, or the decision box's. `reads`: the boxes the card draws a key on that his answer
 * reads too (words that only say the decision again): the server files them with it, so they grey with it and never go
 * on saying "Needs you" (2026-12-25). Pure.
 */
export function stayChose(m: AckStays, row: OrgThread, now: number, word: string, owed: boolean, words?: string, reads: readonly AckSeen[] = [], drewTo: string | undefined = row.drawn_to): AckStays {
  const deadline = now + ACK_STAY_MS;
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  const asks = boxAskOf(row), pressed = { ...pressWordsWith(was, words), ...(asks === null ? {} : { asks }) };
  if (!owed) {
    stays.set(row.id, { ...held(row, true, was?.boxes ?? NO_BOXES), word, said: true, ...(drewTo !== undefined ? { drewTo } : {}), ...pressed, ...gaveOf(was) });
    return recordPress(m, stays, row.id, pressKey(row.id), deadline);
  }
  // Drawn as at his choice, never as at an earlier box press (2026-12-09 review M2): the boxes he
  // greyed before it, as he saw them, stay greyed; what came on the card since is in `row`.
  const base: Stay = was ? { ...was, ...held(row, false, was.boxes) } : held(row, false, NO_BOXES);
  const beside = reads.filter((r) => !base.boxes.has(r.id));
  const greys = beside.length ? { choseReads: beside.map((r) => r.id), seen: new Map([...(base.seen ?? []), ...beside.map((r) => [r.id, r.at] as const)]) } : {};
  stays.set(row.id, { ...base, boxes: new Set([...base.boxes, DECISION_BOX, ...beside.map((r) => r.id)]), ...greys, kept: true, word, said: true, ...(drewTo !== undefined ? { drewTo } : {}), ...pressed });
  return recordPress(m, stays, row.id, pressKey(row.id, [DECISION_BOX]), deadline);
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
  // Greyed whole already (an answer from the dialog on a card he greyed): it stays so, its minute starts again.
  const base = was ?? held(row, false, NO_BOXES);
  const answered = new Map(was?.answered ?? []).set(approvalId, word);
  stays.set(row.id, was?.whole ? was : { ...base, boxes: new Set([...base.boxes, box]), kept: true, answered });
  return recordPress(m, stays, row.id, pressKey(row.id, [box]), deadline);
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

/** His press on the decision was its Acknowledge: closed, nothing chosen (decision-ack.ts). */
export const ackedStay = (s: Pick<Stay, 'said' | 'word'>): boolean => !!s.said && s.word === ACK_WORD;

/**
 * What his presses greyed on the stay `s`, each box with the time it showed, his choice on the decision among them. Not the
 * boxes he only wrote from (`followed`): his Reply reads the message it answers and no other of that box, and the row says
 * which as soon as it is sent. Counted as the whole box read, his next press found nothing left and greyed the card whole,
 * "Snoozed" at its head, with a message in it still unread (2026-12-25). Pure.
 */
export const greyedOn = (s: Pick<Stay, 'word' | 'boxes' | 'said' | 'seen' | 'followed' | 'there' | 'drewTo' | 'asks'> | undefined): Press[] =>
  s ? [...new Set([...[...s.boxes].filter((id) => !s.followed?.has(id)), ...(s.said ? [DECISION_BOX] : [])])].map((id) => { const at = s.seen?.get(id); return { id, ...(at ? { at } : {}), ...(id !== DECISION_BOX ? {} : ackedStay(s) ? { there: true as const, ack: true as const } : s.there ? { there: true as const } : {}), ...(id === DECISION_BOX && s.drewTo !== undefined ? { drewTo: s.drewTo } : {}), ...(id === DECISION_BOX && s.asks !== undefined ? { asks: s.asks } : {}) }; }) : [];

/**
 * Something on the card `id` besides what he presses now (`pressing`) is still his to read or to decide. The one
 * question every press on a part asks, answered by the one status list (thread-pressed.ts leftOnPress) with what his
 * presses greyed before counted as read: the row a stay holds is the row as at that press, which still says them unread.
 * What the card draws never overrules it: his choice beside an update whose key it had not noted greyed the whole card, and
 * the head left Needs you with the update unread (2026-12-25). A key it draws for words the list cannot name (`acks`,
 * othersWait) waits too. Pure but for the clock.
 */
export function elseWaits(m: AckStays, id: string, acks: readonly { id: string; at: string }[] | undefined, row: OrgThread, pressing: readonly Press[] = []): boolean {
  return leftOnPress(row, [...greyedOn(m.stays.get(id)), ...pressing]).his || !!othersWait(m, id, acks);
}

/**
 * What a card greyed by his choice says: "Chose <label>" for an option he clicked (an answer whose
 * words are one of the card's options too), else "Replied" for words he typed. Pure.
 */
export function choiceWord(row: OrgThread, how: LeaveHow, words?: string, pressed?: boolean): string {
  if (isDecisionAck(words)) return ACK_WORD;
  // A pick says its option, whatever words of his own went with it.
  const said = pressSaid(row, how, words, pressed);
  return said.pick ? choseWord(said.text) : REPLIED_WORD;
}

/** What a card in its stay goes on saying once he writes on it again: what he answered its decision with. A later sentence is no other answer to it, here as in the store. None where he answered none, or only acknowledged it. Pure. */
export const answerStood = (s: Stay | undefined): string | undefined => (s?.said && !ackedStay(s) ? s.word : undefined);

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
 * `now` with the summary `was` (his row at his press) had, when what stands there since is his own words
 * ("You wrote back: ...": how the letter or Board choice he answered ended) or nothing: his press did
 * that, and drawn under his hand it said his words a second time and made the card grow (2026-12-24, 55 px). Pure.
 */
export function withSummaryOf(now: OrgThread, was: OrgThread): OrgThread {
  if ((now.reply_by !== 'human' && now.reply?.trim()) || (now.reply === was.reply && now.replyAt === was.replyAt)) return now;
  const { reply: _r, replyAt: _a, reply_by: _b, ...rest } = now;
  const { reply, replyAt, reply_by } = was;
  return { ...rest, ...(reply !== undefined ? { reply } : {}), ...(replyAt !== undefined ? { replyAt } : {}), ...(reply_by !== undefined ? { reply_by } : {}) };
}

/**
 * `now` with the time of its ask as `was` had it, once he answered that very decision: a decision its task holds is drawn
 * on the row with no `needsAt`, and the write of his answer stores when it was asked. That time is older than his answer
 * but newer than all he had read, so it read as news and ended the grey of his own reply (2026-12-24). Asked again, or
 * another decision: its own time stands. Pure.
 */
function withAskTimeOf(now: OrgThread, was: OrgThread): OrgThread {
  if (asksHim(now) || !was.askId || now.askId !== was.askId || now.needsAt === was.needsAt) return now;
  const { needsAt: _n, ...rest } = now;
  return was.needsAt ? { ...rest, needsAt: was.needsAt } : rest;
}

/**
 * Something newer for him on `now` than on `was` (his row at his choice): his own words filed since,
 * waiting for an answer, left out, and so is the line of how the letter he wrote back on ended. Pure.
 */
export function newerForHim(row: OrgThread, was: OrgThread, base: string): boolean {
  const now = withAskTimeOf(withSummaryOf(row, was), was);
  const had = new Set(was.messages.map((x) => x.id));
  const own = now.messages.some((x) => !had.has(x.id) && !x.answer);
  return readBase(own ? { ...now, messages: now.messages.filter((x) => had.has(x.id) || !!x.answer) } : now) > base || cameForHim(row, was, base);
}

/**
 * His Acknowledge of `ackIds`, boxes of `row` that leave it while the card stays for him: they grey
 * in the card, drawn as it stood at his first press on it, and its minute starts again at `now`. The
 * same for boxes his Follow up from their own field read (`followed`, threads_box_input). Pure.
 */
export function stayBoxes(m: AckStays, row: OrgThread, ackIds: readonly string[], now: number, followed = false, at?: Readonly<Record<string, string>>): AckStays {
  const stays = new Map(m.stays);
  // News came on it since (settleStays): this press is of the card as it is now.
  const { news, ...had } = stays.get(row.id) ?? ({} as Partial<Stay>);
  const was = stays.has(row.id) ? had as Stay : undefined;
  const boxes = new Set([...(was?.boxes ?? []), ...ackIds]);
  const said = followed ? new Set([...(was?.followed ?? []), ...ackIds]) : was?.followed;
  const seen = at ? new Map([...(was?.seen ?? []), ...ackIds.filter((id) => at[id] !== undefined).map((id) => [id, at[id]!] as const)]) : was?.seen;
  // Its place alone was held (ack-stay-place.ts placeOnly), from before the words he has in front of him now: this press is told from what
  // comes after them (2026-12-25: read as news, they took the grey off at once, and his Undo with it).
  const fromNow = was && !was.whole && !was.said && !was.pending && (news || (was.place && !was.boxes.size)) ? { row, base: readBase(row) } : {};
  const next: Stay = was ? { ...was, ...fromNow, boxes } : held(row, false, boxes);
  stays.set(row.id, { ...next, ...(said?.size ? { followed: said } : {}), ...(seen?.size ? { seen } : {}) });
  return recordPress(m, stays, row.id, pressKey(row.id, ackIds), now + ACK_STAY_MS);
}

/**
 * His press on `ackId`, the box the list draws as the card's last unread one: that box greys and the
 * card keeps its place (`kept`) while the write is out (`pending`), never the card greyed whole on a
 * guess from the list as drawn: the server may read nothing of it, its entry filed anew since he saw it
 * (2026-12-08 review R1: a one-box card greyed whole, then put back live with no word). Pure.
 */
export function stayLastBox(m: AckStays, row: OrgThread, ackId: string | readonly string[], now: number, at?: Readonly<Record<string, string>>): AckStays {
  // One key may read several boxes (a Request's Responses, RequestCard.tsx): they grey as one, named by the last.
  const ids = typeof ackId === 'string' ? [ackId] : ackId;
  const next = stayBoxes(m, row, ids, now, false, at);
  const s = next.stays.get(row.id)!;
  return { ...next, stays: new Map(next.stays).set(row.id, { ...s, kept: true, pending: { row, kept: !!m.stays.get(row.id)?.kept, box: ids[ids.length - 1]! } }) };
}

/**
 * The server answered his press on the card's last box (stayLastBox): `read`, it read it, so the card is
 * his Acknowledge and greys whole, as it stood at his press (its minute starts again at `now`); else
 * (nothing read: its entry filed anew since he saw it) only that box stays greyed as he saw it, and the
 * card is drawn as the list holds it, the new words a live box of their own. `owed`: the thread as the server answered
 * it still has a message for him (thread-pressed.ts leftOnPress), so only what he pressed is grey and the card keeps its place. Pure.
 */
export function boxPressAnswered(m: AckStays, id: string, read: boolean, now: number, owed = false): AckStays {
  const s = m.stays.get(id);
  if (!s?.pending) return m;
  const rest = unpend(s);
  if (read && owed) return { ...m, stays: new Map(m.stays).set(id, { ...rest, kept: true }) };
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
  return s?.whole && !s.word && !s.snoozed && !s.gone && s.boxes.size <= 1 ? s.lastBox : undefined;
}

/**
 * His press on a box that the page read as one box of a card staying for him (stayBoxes), and the
 * server's row then takes the card from its group (2026-12-08: a card in Waiting, its box read, filed
 * as a new Acknowledge, read Known and vanished at once): `row`, the card as the list drew it at the
 * press, greys whole, as for a press on its last box; with something on it still his (`owed`,
 * thread-pressed.ts leftOnPress) the card stays live in the place it had (`kept`), the box he read greyed. Pure.
 */
export function boxPressMoved(m: AckStays, row: OrgThread, owed: boolean, now: number): AckStays {
  const s = m.stays.get(row.id);
  if (!s || s.whole) return m;
  // Held by his choice, the box he read stays greyed on its own, as on its last box (boxPressAnswered).
  if (owed || s.said) return s.kept ? m : { ...m, stays: new Map(m.stays).set(row.id, { ...s, kept: true }) };
  return stayAcked(m, row, now);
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
 * (`kept`) until its minute is over. Pure.
 */
export function stayFollowed(m: AckStays, row: OrgThread, ackId: string, now: number, last: boolean, words?: string): AckStays {
  const next = stayBoxes(m, row, [ackId], now, true);
  const s = { ...next.stays.get(row.id)!, ...pressWordsWith(m.stays.get(row.id), words) };
  return { ...next, stays: new Map(next.stays).set(row.id, !last || s.kept ? s : { ...s, kept: true }) };
}

/**
 * His Follow up from a box's own field with nothing to read in it (his own question still waiting there), on a list
 * that holds every press: the card greys whole "Followed up" where it stands, as from its own field (stayChose), and
 * his words are drawn on it as they are filed (`drawn`): the box's field closed at his send and shows none. Pure.
 */
export function stayFollowedCard(m: AckStays, row: OrgThread, now: number, words?: string): AckStays {
  const next = stayChose(m, row, now, REPLIED_WORD, false, words);
  return { ...next, stays: new Map(next.stays).set(row.id, { ...next.stays.get(row.id)!, drawn: true }) };
}

/** The card stands greyed whole. Pure. */
export const cardGreyed = (m: AckStays, id: string): boolean => !!m.stays.get(id)?.whole;

/**
 * An earlier press of his read that box of the card his last press greyed whole: its label stays at it, and the card's says the last
 * one, whose Undo gives the keys back to it (stay-label.tsx useLastHere; by conversation it has its own Undo all along). Pure.
 */
export function readBefore(m: AckStays, id: string, ackId: string | undefined): boolean {
  const s = m.stays.get(id);
  const press = s?.whole && ackId && s.boxes.has(ackId) ? undoOf(m, id, ackId, true) : undefined;
  return !!press && press !== s!.taken!.at(-1);
}

/** That box stands greyed because his Follow up from its own field read it (it says "Followed up"). Pure. */
export function boxFollowed(m: AckStays, id: string, ackId: string | undefined): boolean {
  return boxGreyed(m, id, ackId) && !!m.stays.get(id)?.followed?.has(ackId!);
}

/**
 * His answer on the card, an option or words of his, read that box: a message he had before him as he answered, which no press of its own
 * read and the card did not call read then. It says he replied, as the server files it (request-replied.ts), from his press on. His
 * Acknowledge of the question says its own word. `reply`: its name in the status list, where a press calls it by its number. Pure.
 */
export function readByAnswer(m: AckStays, id: string, ackId: string | undefined, reply = ackId): boolean {
  const s = m.stays.get(id);
  if (!ackId || !s?.said || ackedStay(s)) return false;
  return s.whole ? !s.boxes.has(ackId) && (s.row as { status5?: { messages?: Record<string, string> } }).status5?.messages?.[reply ?? ackId] !== 'acknowledged' : !!s.choseReads?.includes(ackId);
}

/**
 * That box of the card stands greyed in it (never in a card greyed whole: one grey, not two); with
 * `at` (the time the box shows), only as he saw it: the same entry filed anew since is live. Pure.
 */
export function boxGreyed(m: Pick<AckStays, 'stays'>, id: string, ackId: string | undefined, at?: string): boolean {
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
  // (2026-12-08 review M1: the card was drawn at that press for its whole stay, the node's news hidden).
  const s = at.pending ? unpend(at) : at;
  const stays = new Map(m.stays);
  const { lastBox: _l, ...live } = s;
  const next: Stay = ackIds ? { ...s, boxes: new Set([...s.boxes].filter((b) => !ackIds.includes(b))) } : { ...live, whole: false };
  if (next.whole || next.boxes.size) stays.set(id, next); else stays.delete(id);
  if (!stays.size) return NO_STAYS;
  const presses = new Map(m.presses);
  presses.delete(pressKey(id, ackIds));
  return { stays, presses, deadline: lastEnd(presses) ?? m.deadline };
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
 * (stayLastBox) or one the server refused. `alone`: the box is drawn with no card around it (stay-label.tsx
 * BoxAloneContext), so on a card greyed whole it still names its own press, else the card's. Pure.
 */
export function undoOf(m: AckStays, id: string, ackId?: string, alone = false): FiledPress | undefined {
  const s = m.stays.get(id);
  if (!s?.taken?.length || s.pending) return undefined;
  if (ackId === undefined) return s.whole && !s.word ? s.taken.at(-1) : undefined;
  if (alone && s.whole) return s.word ? undefined : [...s.taken].reverse().find((p) => !p.boxes.length || p.boxes.includes(ackId));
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
  // An answer taken back by its name is unread again, so the box around it is read whole no more: his presses on its other answers say so by their names.
  const gone = [...press.boxes, ...boxesOver(s.row, s.boxes, press.boxes)];
  const back = press.boxes.length && card.stays.has(id) ? refusePress(card, id, gone) : card;
  const left = back.stays.get(id);
  if (!s.whole || !left || left.whole) return back;
  // The card is back in the list by his Undo: no news that would end the grey of the boxes left, as when they were pressed.
  const { undoing: _u, ...boxesOnly } = left;
  return { ...back, stays: new Map(back.stays).set(id, { ...boxesOnly, filed: false, done: false }) };
}

/** His Undo of `press`, one of boxes on the card `id` greyed whole, is out (`on`) or answered: what the list reads meanwhile ends no grey (settleStays). Pure. */
export function undoWaits(m: AckStays, id: string, press: FiledPress | undefined, on: boolean): AckStays {
  const s = m.stays.get(id);
  if (!s || !!s.undoing === on || (on && !(s.whole && press?.boxes.length))) return m;
  const { undoing: _u, ...rest } = s;
  return { ...m, stays: new Map(m.stays).set(id, on ? { ...rest, undoing: true } : rest) };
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
  const stay = m.stays.get(id);
  // The boxes his choice read with it (stayChose `reads`) are his to read again, with the decision.
  const { choseReads, ...bare } = stay ?? {} as Stay;
  const s: Stay | undefined = choseReads?.length ? { ...bare, boxes: new Set([...bare.boxes].filter((b) => !choseReads.includes(b))) } : stay;
  if (s && s !== stay) m = { ...m, stays: new Map(m.stays).set(id, s) };
  if (!was || !s?.said) {
    const back = refusePress(m, id, owed ? [DECISION_BOX] : undefined);
    const left = back.stays.get(id);
    if (was || !s?.said || !left) return back;
    // His choice was the first press of the stay and he pressed another box since: only that box stays greyed, and nothing of
    // the choice does (its word, what he sent, the hold of the card as at it: the card went on being drawn as answered).
    const { said: _s, word: _w, sent: _t, kept: _k, pressWords, ...rest } = left;
    const words = pressWords?.slice(1);
    return { ...back, stays: new Map(back.stays).set(id, { ...rest, ...(words?.length ? { pressWords: words } : {}) }) };
  }
  const boxes = new Set([...was.boxes, ...[...s.boxes].filter((b) => b !== DECISION_BOX)]);
  const presses = new Map(m.presses);
  presses.delete(pressKey(id, owed ? [DECISION_BOX] : undefined));
  const stays = new Map(m.stays).set(id, { ...was, boxes, ...(s.seen ? { seen: s.seen } : {}), ...(s.followed ? { followed: s.followed } : {}) });
  return { stays, presses, deadline: lastEnd(presses) ?? m.deadline };
}
