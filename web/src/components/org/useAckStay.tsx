/**
 * A Threads list keeps the cards he acknowledges in place, greyed, for a minute from his last press on each
 * (experiment threads_ack_stays; the model and its reasons: ack-stay.ts; the clock: stay-minute.ts). OrgThreads draws its lists
 * through the state this returns; its cards read the greyed set from its store (ack-stay-store.tsx), its
 * group heads from AckStayContext (ThreadGroupHead.tsx GroupCount). Off: the list's own state, untouched.
 *
 * Only a list greys: the card above a chat and a task row's card show one card at a time, draw from
 * the node's own state and keep leaving as they did (tests/web/ack-stay-guard.test.ts).
 *
 * His Acknowledge goes to the server at once, as before (`given.update`); the card he acted on is
 * never taken away in the frame of his action (no `card` is passed on), so it stays drawn, from the
 * row as it stood at his click. A write that fails takes it out of the set: the card is back as it was.
 *
 * His choice on a decision (`leave`, and `hold` with threads_leave_at_once off) ends the same way: the
 * card stays drawn where it was, greyed, saying what he chose (ack-stay.ts stayChose).
 */
import { createContext, use, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { listedForHim, snoozedNow } from '@open-walnut/thread-view';
import { heldAskSeen, holdsItem } from '../../../../src/core/org/held-marks';
import { FOR_HIM_GROUPS, threadGroupOf } from '@open-walnut/thread-groups';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { onlyRowOwner } from '@/api/thread-owner';
import type { HeardBox, LeaveSettle, OrgThreadsState, WriteOpts } from './useOrgThreads';
import { readNothing } from './org-threads-state';
import { cardMoves, patchLeaves, type AckSeen, type LeaveHow } from './thread-left';
import { ackAnswersPatch } from './thread-card-ack';
import { APPROVED_WORD, DENIED_WORD, REPLIED_WORD } from './stay-words';
import { endOf } from './ack-stay-ends';
import { useStayMinutes } from './stay-minute';
import { answerStood, ACK_STAY_MS, DECISION_BOX, NO_STAYS, approvalBox, approvalRow, foldHeld, keepHeldFolds, placeOnly, stayUnread, pressWordsOn, stayFolded, approvalNews, elseWaits, greyedOn, choiceWord, boxGreyed, boxPressAnswered, boxPressMoved, cardGreyed, refuseChoice, pressFiled, pressGone, refusePress, snoozeUndoOf, stayAcked, stayBoxes, stayChose, stayFollowed, stayFollowedCard, stayLastBox, staySnoozed, stayAside, stayApproved, undoOf, undoWaits, type AckStays, type FiledPress, type Stay, rowOf } from './ack-stay';
import { pressRecordOf } from './ack-stay-place';
import { answersReadWith, boxesReadWith, cameSince, leftOnPress, saidWithDecision } from './thread-pressed';
import { asAsked, heldAsAsked } from './kept-question';
import { pickAnswered, type PickOut } from './last-pick';
export { pressRecordOf };
import { asideRefused, dropStay, drawStays, letPlacesGo, placedIds, settleStays, undoSteps } from './ack-stay-draw';
import { useKeysBelow } from './keys-below';
import { useLetGoOnInput } from './let-go-input';
import { noteReleased, type StayClear } from './ack-stay-release';
import { ListClearContext, useClearAll } from './stay-clear-all';
import { sentAccepted, withSent } from './stay-sent';
import { pressSaid } from './option-words';
import { UNDONE, decisionWaits, undoAck } from './ack-grace';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';
import { missingStays, useStayRows } from './stay-row-read';
import { AckStaysStoreContext, stayAttrsOf, staysModel, useAckStaysOf, type StayAttrs } from './ack-stay-store';
import type { Writers } from './closed-reason';
import { answerFields, useWrittenHeld } from './answer-held';
import { goneBetween, goneKey, stayGone } from './gone-stay';
import { answeredThereBetween, anyUntold, asSeenTill, picksFollowed, stayThere } from './answered-there-stay';
import { NoStayClock } from './stay-ring';
import { undoGone } from './thread-write-failure';
import { CARD_ROWS, ENTRY_ROWS, heldNoLeave } from './leave-motion-parts';
import { boxPressOf, focusAfterUndo, focusAfterWords, focusHomeAgain, focusOnward, focusThroughUndo, wordsPressOf, type BoxPress, type FocusOnward } from './ack-stay-focus';
import type { ApprovalPress } from '@/components/approvals/ApprovalPrompts';
import '@/styles/thread-ack-stay.css';

/**
 * The greyed set the list's rows were drawn with (none outside a list), new in the commit of his press:
 * read only by what is drawn with those rows (a group's count, the lines of cards that left). A card's
 * own parts read the list's store (ack-stay-store.tsx useAckStaysFor, useAckStaysOf), the source of its data-ack-stay.
 */
export const AckStayContext = createContext<AckStays>(NO_STAYS);

/** A box's own Acknowledge as a card draws it: the id it sends and the time it shows. */
export interface DrawnAck { id: string; at: string }

/**
 * Where a card drawn as boxes tells its list which boxes it draws with their own Acknowledge
 * (thread-card-boxes.tsx; null when it is no longer drawn), so his choice on its decision greys the
 * card whole only when nothing else on it waits for him (ack-stay.ts othersWait). None outside a list.
 */
export const AckStayDrawnContext = createContext<((threadId: string, acks: readonly DrawnAck[] | null, was?: readonly DrawnAck[]) => void) | null>(null);

/**
 * What a card last told through AckStayDrawnContext, read back (undefined: it draws no boxes), so its
 * header says "Chose" once no box on it waits for him (ack-stay.ts headWordOf). None outside a list.
 */
export const AckStayDrawnOfContext = createContext<((threadId: string) => readonly DrawnAck[] | undefined) | null>(null);

/** His Undo of the press that greyed a card (`ackId` none) or one of its boxes, in a list that greys (none outside one). */
export const AckUndoContext = createContext<((threadId: string, ackId?: string) => void) | null>(null);

/**
 * His × on a card of a list that holds folds (useAckStay `folds`): the card greys "Folded" in place and
 * folds to its line when the stay ends; `show` opens it again (his Undo). None elsewhere: the × folds at once.
 */
export const AckFoldContext = createContext<((threadId: string, show: () => void) => void) | null>(null);

/** Takes back what another's write did to a card that stays greyed for it (Reopen, Unsnooze: gone-stay.ts goneKey), in a list that greys (none outside one). */
export const AckTakeBackContext = createContext<((threadId: string) => void) | null>(null);

/** His Clear all of the list's greyed cards and boxes (threads_ack_clear); none outside a list, with the switch off, or with nothing greyed. */
export const AckClearContext = createContext<StayClear | null>(null);

/** A card tells its list while it is drawn where he can read it (useCardOpen); returns the end of it. Null outside a list that greys. */
const CardOpenContext = createContext<((threadId: string) => () => void) | null>(null);
/**
 * Says to the card's list that this card is drawn for him to read (`open`: thread-fold.tsx useThreadFold `seen`, the one
 * answer of both views): open in the List, where one folded to its line or in a folded group he does not look at, or as
 * its row in the Tree, where the line is all a card ever is. A card another's write takes stays greyed in place by this
 * alone (gone-stay.ts goneBetween), so it does in both views (2026-12-23: asked "is it open", every row of the Tree
 * answered no, and a thread another task closed while he read the Tree lost its row at once, the rows under it jumping up).
 */
export function useCardOpen(threadId: string, open: boolean): void {
  const tell = useContext(CardOpenContext);
  useLayoutEffect(() => (open ? tell?.(threadId) : undefined), [tell, threadId, open]);
}
/** Who could have made a write on the list's threads, for the words of a card one took out of it (stay-label.tsx GoneLabel). */
export const StayWritersContext = createContext<Writers>({ name: 'its node' });

/**
 * The Clear all a greyed card's or box's label offers in the list it is drawn in (stay-label.tsx StayLabel `clear`). It is a
 * new one at each of his presses, so it is read only where a label is drawn (`drawn`): a card not greyed draws nothing for a
 * press on another (2026-12-25: each press drew three parts of all 59 other cards).
 */
export const useStayClear = (drawn = true): StayClear | null => (drawn ? use(AckClearContext) : null);

export interface AckStayList {
  /** The list's state: its rows with each greyed card as it stood, its Acknowledge greying the card. */
  state: OrgThreadsState;
  /** The list's tree, with its greyed set for its cards and heads. */
  provide: (tree: ReactNode) => ReactNode;
  /** The greyed set itself (none while the switch is off). */
  greyed: AckStays;
  /** His answers on a decision the server did not take, by thread, in order (none while the switch is off). */
  refused: readonly string[];
}

/**
 * How a list holds his presses. `every`: every press of his on a card greys it in place for the stay,
 * his Follow up and his Snooze too (which leave at once on a list without it): the Threads list
 * (OrgThreads.tsx), where the rule is that nothing he does takes a card away. Guard:
 * tests/web/thread-list-stay-every-guard.test.ts (every caller).
 * `drawnOnly`: only a card drawn for him to read (useCardOpen: open in the List or its row in the Tree, its group open) stays greyed in its place
 * when another's write takes it out of the list (gone-stay.ts); off, every card of the last read. `writers`: who could have
 * made that write, for its words.
 * `node`: the node whose Threads the list shows, when `key` is not its id (a held card's row is read there: stay-row-read.ts).
 * `placeTillInput`: a card holding only its place (news ended its grey) keeps it past its minute, till his next
 * input elsewhere in the list (the Threads list, whose groups hold it there: turn-groups.ts `placed`); without
 * it, it leaves at the end of it.
 * `liveUndo` (the old cards only): his Undo of the card's own press ends its grey at once (undoAtOnce); on the Threads
 * list it stays greyed till the server answers, through a Clear all too (thread-list-stay-every-guard.test.ts).
 * `keep`: a name the greyed set is kept under while the page lives, for a card drawn anew under his eyes (a chat's row as its turn ends).
 * `rests`: the card is one message, no list's row: once this holds for the row as read, what comes on the thread later is not its news,
 * and its grey stays as he left it.
 * `single`: the card draws one question and nothing else of its thread, so his answer to it greys it whole, whatever waits elsewhere on the thread.
 * `answeredAs`: holds the cards he answered in a place no press here tells of (answered-in-chat-stay.ts), before the list's own ways. One function for the page's life.
 * `noClock`: no minute runs and no ring is drawn: a card inside a chat stays greyed till he leaves the chat, as the words round it do.
 * `answersHeld`: the rows come with the question he answers held already (top-stays.ts).
 * `onward`: where the focus goes on past what he greyed (ack-stay-focus.ts focusOnward), the Threads list's rule when none.
 */
export interface AckStayOpts { every?: boolean; folds?: boolean; drawnOnly?: boolean; answersHeld?: boolean; writers?: Writers; node?: string; placeTillInput?: boolean; liveUndo?: boolean; keep?: string; single?: boolean; rests?: (row: OrgThread) => boolean; answeredAs?: (m: AckStays, was: readonly OrgThread[] | null, now: readonly OrgThread[] | null) => AckStays; noClock?: boolean; onward?: FocusOnward }

/** The most times one render judges its greyed set again (useAckStay `m`): it rests after one, and a set that never did would hold the page. */
const SETTLE_ROUNDS = 8;

/** The greyed sets kept by name (AckStayOpts.keep): one that ends leaves nothing. */
const keptStays = new Map<string, AckStays>();
const keepAs = (name: string) => (m: AckStays): void => { if (m.stays.size) keptStays.set(name, m); else keptStays.delete(name); };
/** The same under the name the list has now: a card's may change while it is drawn (chat-thread-card.tsx askKey holds the node's words). */
const keepUnder = (name: { readonly current: string | undefined }) => (m: AckStays): void => { if (name.current) keepAs(name.current)(m); };

/** `key`: what the list shows (a node); another one shown starts with none greyed. */
export function useAckStay(served: OrgThreadsState, key: string, opts?: AckStayOpts): AckStayList {
  const every = !!opts?.every, single = !!opts?.single;
  const tillInput = !!opts?.placeTillInput;
  const folds = !!opts?.folds;
  const liveUndo = every && !!opts?.liveUndo;
  const onward = opts?.onward;
  // The cards drawn for him to read in this list now, by thread (useCardOpen): each copy of one counts.
  const openCards = useRef(new Map<string, number>());
  const cardOpen = useLeanCallback((threadId: string): (() => void) => {
    const add = (n: number) => { const c = (openCards.current.get(threadId) ?? 0) + n; if (c > 0) openCards.current.set(threadId, c); else openCards.current.delete(threadId); };
    add(1);
    return () => add(-1);
  }, []);
  const drawnOnly = !!opts?.drawnOnly;
  const on = useExperimental('threads_ack_stays');
  const clearOn = useExperimental('threads_ack_clear');
  const replyEnds = useExperimental('threads_answer_before_ask');
  // threads_keys_below: a box's own Reply keeps what he sent drawn where he wrote it (thread-box-reply.tsx), so the stay need not draw it.
  const sentInBox = useKeysBelow();
  // The greyed set, one copy for the list and its cards (ack-stay-store.tsx): his press draws its card first (`setPressed`), the list right after.
  const keepName = useRef(opts?.keep);
  const [model] = useState(() => staysModel({ key, m: (opts?.keep && keptStays.get(opts.keep)) || NO_STAYS }, keepUnder(keepName)));
  const { set: setHeld, press: setPressed, latest, drawn } = model;
  useSyncExternalStore(model.held.subscribe, model.held.asked);
  const held = model.held.get();
  // His answers the server did not take, by thread, in order: what a list that moved on after one goes back to (top-onward.tsx).
  const [refused, setRefused] = useState<readonly string[]>([]);
  const base = on && held.key === key ? held.m : NO_STAYS;
  // A card he writes on is taken by no other's write: it greys only once he is through with his words (answer-held.ts).
  const given = useWrittenHeld(served, key, (t) => on && !base.stays.has(t.id) && (!drawnOnly || openCards.current.has(t.id) || answerFields(t).length > 0), !opts?.answersHeld);
  // The node's rows, with a held card's own row read on its own when the list holds it no more (stay-row-read.ts).
  const { rows: live, away } = useStayRows(opts?.node ?? key, given.threads, base);
  // The page's minute, only while a card is greyed (minute-clock.ts): what his view lists is read at it.
  const tick = useMinuteNow(base.stays.size > 0);
  // The list as last served: a card another's write took out of it since stays greyed in its place (gone-stay.ts). As served, never with a
  // held card's own read beside it (`live`): that row goes with its stay, which is no leaving of the card's.
  const lastRead = useRef<{ key: string; rows: OrgThread[] | null }>({ key, rows: null });
  const was = on && lastRead.current.key === key ? lastRead.current.rows : null;
  // News on a greyed card takes it out of the set in this render (ack-stay-draw.ts settleStays). The cards one read took out are greyed
  // once (`left`: that read): news in the same read ends such a grey, and greyed again for it the list never came to rest (2026-12-23, the page crashed).
  const left = held.left === given.threads;
  // The boxes each card draws with their own Acknowledge, as it last drew them (AckStayDrawnContext).
  const drawnAcks = useRef(new Map<string, readonly DrawnAck[]>());
  const rests = opts?.rests, answeredAs = opts?.answeredAs;
  const m = useMemo(() => {
    // One whose decision he answered on another card first: that is his own answer, never another's write.
    const there = left ? [] : answeredThereBetween(was, given.threads);
    const gone = left ? [] : goneBetween(was, given.threads, drawnOnly ? (t) => openCards.current.has(t.id) : undefined);
    const follows = picksFollowed(left || !answeredAs ? base : answeredAs(base, was, given.threads), given.threads), at = there.length || gone.length ? Date.now() : 0, own = there.length ? stayThere(follows, there, at, (id) => drawnAcks.current.get(id)) : follows;
    const b = gone.length ? stayGone(own, gone, at) : own;
    if (!b.stays.size || !live || (rests && live.every((t) => !b.stays.has(t.id) || rests(t)))) return b;
    // As the lists read the clock (useThreadLists): the re-read at a snooze's end must not wait for the page's next minute.
    const minute = Math.max(tick, Date.now()), listed = new Set(listedForHim(live, minute).map((t) => t.id));
    // Without the Clear all key nothing would end a grey the one stay keeps: the old ways out hold (settleStays `needs` null).
    const settle = (of: AckStays) => settleStays(of, live, listed, every, away, clearOn ? (row) => FOR_HIM_GROUPS.includes(threadGroupOf(row, listed.has(row.id), minute)) : null);
    // Until it rests: what one news leaves may be judged once more.
    let next = settle(b);
    for (let more = 0; more < SETTLE_ROUNDS; more++) { const again = next.stays.size ? settle(next) : next; if (again === next) break; next = again; }
    return next;
  }, [base, left, given.threads, live, away, tick, every, clearOn, rests, answeredAs]);
  // Drawn once more only where the draw above read less than `m` asks for: a card to read on its own (useStayRows), the minute (useMinuteNow), a card answered on another (asSeenTill).
  // The last grey ended asks for none: the draw above is without it already, and the minute is let go at the next one.
  useLayoutEffect(() => {
    model.held.drew(held);
    if (held.key === key && m === base) return;
    model.settled(held, { key, m, left: given.threads }, (!!m.stays.size && !base.stays.size) || anyUntold(m, base) || missingStays(m, given.threads).join() !== missingStays(base, given.threads).join());
  });
  useLayoutEffect(() => { lastRead.current = { key, rows: given.threads }; });
  const keep = opts?.keep;
  useLayoutEffect(() => { keepName.current = keep; if (keep) keepAs(keep)(m); });
  // His Snooze writes still out, by card (its Undo waits for one).
  const snoozing = useRef(new Map<string, Promise<boolean>>());
  // The time his last Snooze put each card aside to: as he sent it, then as the server answered. Its Undo names it (`snooze_undo`).
  const snoozedTo = useRef(new Map<string, string>());
  // What each box press named, by card: read only for the boxes still greyed there.
  const boxSeen = useRef(new Map<string, readonly AckSeen[]>());
  // `was`: what a card no longer drawn had told; another copy of it that told since keeps its own.
  const noteDrawn = useLeanCallback((threadId: string, acks: readonly DrawnAck[] | null, was?: readonly DrawnAck[]): void => {
    if (acks) drawnAcks.current.set(threadId, acks);
    else if (drawnAcks.current.get(threadId) === was) drawnAcks.current.delete(threadId);
  }, []);
  // Read in a render that the greyed set changed (a press, an Undo), so the header and the boxes agree.
  const drawnOf = useLeanCallback((threadId: string): readonly DrawnAck[] | undefined => drawnAcks.current.get(threadId), []);
  // News ended a card's grey and it holds only its place: his next input in a Threads list outside it
  // lets it go where its state puts it, the frame after his press ends (let-go-input.ts, letPlacesGo).
  // Never where he has the Clear all key (threads_ack_clear): there only his Clear all and his Undo let such a place go,
  // so a click or a key elsewhere moves no card he pressed.
  useLetGoOnInput(tillInput && !clearOn && placedIds(m).length > 0, (inside) => {
    const go = letPlacesGo(latest.current, inside);
    if (!go.ids.length) return;
    noteReleased(go.ids);
    setHeld((h) => ({ key: h.key, m: letPlacesGo(h.m, inside).next }));
  });
  // His Clear all, and the Undo of it (stay-clear-all.ts): the list's one, for its cards' keys and for the Organize menu.
  // Each write of his says it is on its way (`pressOut`).
  const { clear: listClear, pressOut, isOut } = useClearAll({ on: on && clearOn, listKey: key, m, drawn, setModel: (f) => setHeld((h) => ({ key: h.key, m: f(h.m) })) });
  // Each greyed card leaves by itself a minute after the last press on it, with the key and without it.
  const till = useRef(tillInput);
  useLayoutEffect(() => { till.current = tillInput; });
  useStayMinutes(m, { latest, tillInput: () => till.current, isOut, set: (f) => setHeld((h) => ({ key: h.key, m: f(h.m) })) }, opts?.noClock);
  const clearCount = listClear?.n ?? 0, clearNow = listClear?.run;
  const clear = useMemo(() => (clearNow ? clearOf(clearCount, clearNow) : null), [clearCount, clearNow]);

  // His Undo, Reopen or Snooze undo of a greyed card of a task below names its task, so it reaches that record, never the node's own by the id (api/thread-owner.ts onlyRowOwner).
  const rowOwner = (threadId: string): Pick<WriteOpts, 'owner'> => { const owner = onlyRowOwner(drawStays(live, latest.current), threadId, ''); return owner ? { owner } : {}; };
  const update = useLeanCallback(async (threadId: string, patch: OrgThreadPatch, card?: string, opts?: WriteOpts): Promise<boolean> => {
    const rows = drawStays(live, latest.current) ?? [];
    const row = rows.find((t) => t.id === threadId);
    // Whether it takes the card is read on the list as it stands (a box he read earlier is read there), never on its picture.
    const now = live?.find((t) => t.id === threadId);
    // The boxes greyed on it count as read there too: a press whose write the list has not shown yet
    // (two in one frame) still makes his last box the card's whole Acknowledge; one read already is skipped.
    const seen = patch.ack_answers ?? [];
    const stay = latest.current.stays.get(threadId);
    // One he only wrote from is read as far as the list says it is (ack-stay.ts greyedOn).
    const before = stay && !stay.whole && seen.length ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id) && !stay.followed?.has(s.id)) : [];
    const all = [...before, ...seen];
    const judged = before.length ? { ...patch, ...ackAnswersPatch(all) } : patch;
    const leaves = row && now && !opts?.quiet && patch.close !== 'dropped' ? patchLeaves(judged, now, live ?? undefined) : undefined;
    // While one message of the card is his, a press on others greys those alone, whatever group the card goes to for it.
    const how = leaves === 'ack' && !patch.close && seen.length > 0 && leftOnPress(now!, [...greyedOn(stay), ...seen]).his ? null : leaves;
    // His Acknowledge of the card (it greys whole), or of boxes that leave it while it stays for him (they
    // grey in it). A box's own press greys that box only, also on the card's last box: the card greys
    // whole once the server says it read it (stayLastBox, boxPressAnswered; 2026-12-08 review R1).
    const box = opts?.box;
    const whole = how === 'ack' && box === undefined;
    // Never with a message of the card still his beside it (elseWaits): a card's other unread answers were greyed "Acknowledged" with it.
    const boxAck = how === 'ack' && box !== undefined && seen.length > 0;
    const last = boxAck && !(row && elseWaits(latest.current, threadId, undefined, row, seen));
    const boxes = row && (how === null || boxAck) && !opts?.quiet && seen.length ? seen.map((a) => a.id) : undefined;
    const at = Object.fromEntries(seen.map((a) => [a.id, a.at]));
    // His Snooze on a list that holds every press: the card greys "Snoozed" in place (staySnoozed), never taken away.
    const snooze = every && how === 'snooze' && !!row;
    const wasStay = snooze ? latest.current.stays.get(threadId) : undefined;
    const wasTo = snooze ? snoozedTo.current.get(threadId) : undefined;
    if (snooze) {
      focusOnward(threadId, CARD_ROWS, onward);
      // A new time on a card snoozed already: its Undo puts that time back (staySnoozed `was`).
      const was = now && snoozedNow(now, Date.now()) ? now.snoozed!.until : '';
      setPressed((h) => ({ key: h.key, m: staySnoozed(h.m, row!, Date.now(), was) }));
      snoozedTo.current.set(threadId, patch.snooze!);
    }
    // One message put aside, or brought back: the card keeps its place, whatever group that puts its thread in.
    // So does one he marked a message of unread.
    const unread = every && row && !opts?.quiet && patch.unack && patch.unack.at === undefined ? [...patch.unack.boxes ?? [], ...(box ? [box] : [])] : null;
    const aside = every && !!row && !opts?.quiet && (!!patch.snooze_replies || !!unread) && (!stay || placeOnly(stay));
    if (aside) setHeld((h) => ({ key: h.key, m: stayAside(h.m, row!, Date.now()) }));
    if (whole || boxes) {
      // A box's press, the last box's too, keeps the focus in the card (QA round 2, 2026-12-20); the card's own press moves it on.
      focusOnward(threadId, whole ? CARD_ROWS : ENTRY_ROWS, onward, !whole);
      if (boxes) boxSeen.current.set(threadId, all);
      else boxSeen.current.delete(threadId);
      setPressed((h) => ({ key: h.key, m: whole ? stayAcked(h.m, row!, Date.now()) : last ? stayLastBox(h.m, row!, boxes!, Date.now(), at) : stayBoxes(h.m, row!, boxes!, Date.now(), false, at) }));
    }
    let none = false;
    // A press on boxes of a card staying for him whose read the server files as taking the card from
    // its group (a card in Waiting read Known): it is the card's leave all the same (boxPressMoved).
    const oneBox = !!boxes && !last;
    let moved = false;
    let owed = false;
    const onSkipped = (s: Parameters<NonNullable<WriteOpts['skipped']>>[0]) => { none = readNothing(s, seen.length); opts?.skipped?.(s); };
    // The server's record of this press (OrgThread.ackUndo): what its Undo names (ack-stay.ts pressFiled).
    let filed: FiledPress | undefined;
    const named = patch.ack_answers?.map((a) => a.id) ?? (patch.ack_answer !== undefined ? [patch.ack_answer] : []);
    // What is left for him is the server's word, the row it answers with, whatever the page guessed at the press.
    const onFiled = (t: OrgThread | undefined) => { filed = filedPress(t, named); if (t) owed = leftOnPress(t, []).his; };
    // The server took his press: what it makes of the grey, and its record, as one change. Told as the answer comes (`saved`,
    // before the lists draw the row it brought), so the card is drawn once for it, not three times over.
    let answered = false;
    const taken = () => {
      if (answered || !(whole || boxes)) return;
      answered = true;
      // The card's own key read what it named, and the server still has a message for him: only what he read stays grey.
      const read = whole && owed && seen.length ? seen.map((a) => a.id) : null;
      const leaves = oneBox && moved && !none, record = pressRecordOf(filed, read ?? boxes, none, Date.now());
      setHeld((h) => {
        // The stay runs from his press: its end stays where the press set it (the card carries it, and drew again for a new one).
        const end = endOf(h.m, threadId), since = end === null ? Date.now() : end - ACK_STAY_MS;
        const part = () => { const m = stayBoxes(refusePress(h.m, threadId, undefined), row!, read!, since, false, at), s = m.stays.get(threadId)!; return { ...m, stays: new Map(m.stays).set(threadId, { ...s, kept: true as const }) }; };
        const next = read ? part() : last ? boxPressAnswered(h.m, threadId, !none, since, owed) : leaves ? boxPressMoved(h.m, row!, owed, since) : h.m;
        return { key: h.key, m: record ? pressFiled(next, threadId, record) : next };
      });
      // The card greys whole: its own label takes the place of the box's, which held the focus.
      if (leaves || (last && !none)) focusHomeAgain(threadId, onward);
    };
    const onSaved = (t: OrgThread | undefined) => { moved = !!t && !!now && cardMoves(now, t, live ?? undefined); onFiled(t); opts?.saved?.(t); taken(); };
    const keep = (t: OrgThread | undefined) => { onFiled(t); opts?.saved?.(t); taken(); };
    const back = (t: OrgThread | undefined) => { setHeld((h) => ({ key: h.key, m: stayUnread(h.m, t ?? row!, unread!, Date.now()) })); opts?.saved?.(t); };
    const told: WriteOpts | undefined = unread ? { ...opts, saved: back } : last ? { ...opts, held: true, skipped: onSkipped, saved: keep } : oneBox ? { ...opts, skipped: onSkipped, saved: onSaved } : whole || boxes ? { ...opts, saved: keep } : snooze ? { ...opts, saved: (t) => { if (t?.snoozed) snoozedTo.current.set(threadId, t.snoozed.until); opts?.saved?.(t); } } : opts;
    const end = pressOut(threadId);
    const greys = whole || !!boxes || snooze;
    // A press that greys: the write, and the node's lists it draws, once the grey is on screen.
    const write = greys ? model.afterPress(() => given.update(threadId, patch, undefined, told)) : given.update(threadId, patch, card, told);
    // His Undo of this Snooze waits for it to be written (2026-12-10 review L4: an Unsnooze sent beside it raced it).
    if (snooze) snoozing.current.set(threadId, write);
    try {
      const ok = await write;
      if (snooze && snoozing.current.get(threadId) === write) snoozing.current.delete(threadId);
      if (snooze && !ok) {
        // The Snooze before this one, if any, is the one its Undo takes back again.
        if (wasTo) snoozedTo.current.set(threadId, wasTo); else snoozedTo.current.delete(threadId);
        setHeld((h) => ({ key: h.key, m: refuseChoice(h.m, threadId, wasStay, false) }));
      }
      if (aside && !ok) setHeld((h) => ({ key: h.key, m: asideRefused(h.m, threadId, stay) }));
      if (ok) taken();
      else if (whole || boxes) setHeld((h) => ({ key: h.key, m: refusePress(h.m, threadId, boxes) }));
      return ok;
    } finally { end(); }
  }, [given.update, live, every, onward]);

  // His press on a box's own Send, read before its send (ack-stay-focus.ts BoxPress): where his focus goes after it (heard).
  // One per card and box (two sends in flight on one card each keep their own); a send that failed lets it go (review rz m4).
  const pressed = useRef(new Map<string, BoxPress>());
  const boxPress = useLeanCallback((threadId: string, box: HeardBox): (() => void) => {
    const at = pressKey(threadId, box);
    const p = boxPressOf(threadId, box.key);
    if (p) pressed.current.set(at, p); else pressed.current.delete(at);
    return () => { if (pressed.current.get(at) === p) pressed.current.delete(at); };
  }, []);

  // His Follow up from one box's own field (threads_box_input): that box greys with "Followed up"; never the card whole, also from its last box (ack-stay.ts stayFollowed): then
  // the card keeps its place, his new question live in it.
  const heard = useLeanCallback((threadId: string, saved?: OrgThread, words?: string, box?: HeardBox, drewTo?: string): void => {
    const seen = box?.seen;
    // Taken whatever is drawn now: no record outlives the send it was read for.
    const press = box ? pressed.current.get(pressKey(threadId, box)) : undefined;
    if (box) pressed.current.delete(pressKey(threadId, box));
    // Judged on the rows the stay draws from (`live`: a held card's row the list no longer holds included), as his Acknowledge is.
    const row = seen || (every && box) ? (drawStays(live, latest.current) ?? []).find((t) => t.id === threadId) : undefined;
    const now = live?.find((t) => t.id === threadId);
    // His focus stays in a text field after any send filed under a box, never on the Send a click focused:
    // a box with nothing to read too (his question still waiting, which the card's one field files under:
    // thread-card-field.tsx). Never onward to a button (focusOnward is his Acknowledge's).
    if (box) focusAfterWords(threadId, press);
    // Words that came as he typed (words-begun.ts) are his to read: the box stays live, only his words are told to the stay.
    if (seen && row && now && cameSince(row, seen)) setHeld((h) => ({ key: h.key, m: pressWordsOn(h.m, threadId, words ?? '') }));
    else if (seen && row && now) {
      // The boxes greyed on it count as read there too, as for his Acknowledge (update above).
      const stay = latest.current.stays.get(threadId);
      const before = stay && !stay.whole ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
      const last = patchLeaves(ackAnswersPatch([...before, seen]), now, live ?? undefined) === 'ack';
      boxSeen.current.set(threadId, [...before, seen]);
      setHeld((h) => ({ key: h.key, m: stayFollowed(h.m, row, seen.id, Date.now(), last, words ?? '') }));
    } else if (every && box && row) {
      // From a box with nothing to read (his own question still waiting): his press all the same, on a list that holds
      // every press. The card greys whole "Followed up" where it stands, as from its own field (hold); with something
      // else on it still his, the words are only told to the stay it has, which they must not end (hisActSince).
      const owed = elseWaits(latest.current, threadId, drawnAcks.current.get(threadId), row);
      setHeld((h) => ({ key: h.key, m: owed ? pressWordsOn(h.m, threadId, words ?? '') : sentInBox ? stayChose(h.m, row, Date.now(), answerStood(h.m.stays.get(threadId)) ?? REPLIED_WORD, false, words ?? '') : stayFollowedCard(h.m, row, Date.now(), words ?? '') }));
    }
    given.heard(threadId, saved, words, box, drewTo);
  }, [given.heard, live, every, sentInBox]);

  // His choice on a decision (a choice, a reply in its field, an answer): the card greys in place saying
  // what he chose, drawn from the row as the list shows it now (stayChose). Its settle takes the write's
  // answer: one that did not go puts the stay back; until it comes, his Clear all waits for the card (`pressOut`).
  const picksOut = useRef<PickOut<Stay | undefined>[]>([]);
  const hold = useLeanCallback((threadId: string, how: LeaveHow, words?: string, pictures = 0, drewTo?: string, pressed?: boolean): ((ok?: boolean, why?: string) => void) | undefined => {
    // His Follow up that names no box of the card, on a list that holds every press: see `owed`.
    const followUp = every && how === 'follow-up';
    if (!holdsChoice(how) && !followUp) return undefined;
    const drawn = (drawStays(live, latest.current) ?? []).find((t) => t.id === threadId);
    if (!drawn) return undefined;
    // What he answers is held as it asked him: a question kept open while its agent is at work again too (kept-question.ts), or the
    // server's copy ended it on the card he answered it on, whose foot then said his answer a second time (2026-12-26).
    const row = followUp ? drawn : heldAsAsked(drawn);
    // His press on the decision (a choice, his typed reply, an answer) reads the decision's box and what stood before it in its Request, on the server too:
    // the card greys whole only when nothing else on it is his (ack-stay.ts elseWaits); else the decision's box greys
    // alone and the rest stays live, each box with its own Acknowledge.
    // The words of the letter or Board choice he answers are what he answers, no other box of the card: the server reads
    // them with his answer (heldAskSeen), so the card greys whole (2026-12-24: its head went on asking him to decide).
    const asked = how === 'answer' && replyEnds ? heldAskSeen(row) : [];
    // So are words that only say the decision again (saidWithDecision): his answer reads them, so a box of theirs the card
    // draws is no one else's wait, and it greys with the decision (2026-12-25: it went on saying "Needs you" after his pick,
    // the card ungreyed, while the head and the server said it was handled).
    // And so is every message that stood in the decision's Request (boxesReadWith), of a letter or a Board choice too. The question of a task's own report is no message of the card.
    const reads = followUp ? asked : [...asked, ...saidWithDecision(row)], own = followUp || (how === 'answer' && !holdsItem(row));
    // His Acknowledge of the question reads that question alone: what stands beside it keeps its own.
    const setAside = isDecisionAck(words), alone = own || setAside;
    const withIt = new Set(alone ? [] : boxesReadWith(row, drewTo)), each = alone ? [] : answersReadWith(row, drewTo);
    const drawnNow = drawnAcks.current.get(threadId);
    const readBy = (d: DrawnAck) => withIt.has(d.id) || reads.some((a) => a.id === d.id && a.at === d.at);
    const acks = drawnNow?.filter((d) => !readBy(d));
    // His Follow up that names no box comes from a card with none that takes his words (closed, or drawn without boxes):
    // the server reads the whole card with it, so it greys whole. The field at the end of a card of boxes names the box it
    // answers (thread-card-field.tsx, PoppedThreadCard.tsx) and greys that one alone (heard).
    const owed = !followUp && !single && elseWaits(latest.current, threadId, acks, row, [{ id: DECISION_BOX, ...(setAside ? { there: true as const, ack: true as const } : {}), ...(drewTo ? { drewTo } : {}) }, ...asked]);
    // His words from the card's field keep the focus in a text field (he goes on typing in the card he writes in); a key goes on as his Acknowledge's does.
    const typed = how === 'follow-up' || how === 'reply' ? wordsPressOf(threadId) : null;
    if (typed) focusAfterWords(threadId, typed); else focusOnward(threadId, owed ? ENTRY_ROWS : CARD_ROWS, onward, owed);
    if (!owed) boxSeen.current.delete(threadId);
    // The stay before his choice, put back as it was when the write did not go (refuseChoice).
    const askId = how === 'choice' ? asAsked(row).askId : undefined;
    const mine: PickOut<Stay | undefined> = { was: latest.current.stays.get(threadId), ...(askId ? { asks: `${threadId}\n${askId}` } : {}) };
    picksOut.current.push(mine);
    const word = (followUp ? answerStood(mine.was) : undefined) ?? choiceWord(row, how, words, pressed);
    // What he sent, drawn where the field was from his send on (stay-sent.ts): his words, or the option he clicked marked.
    // With the decision box greyed alone too, whatever holds the question: else the field stood empty and greyed, his
    // words nowhere on the card till the page was drawn anew (2026-12-29, a letter's).
    const said = pressSaid(row, how, words, pressed);
    const sent = holdsChoice(how) && !setAside && (words?.trim() || pictures) ? { ...said, pictures } : null;
    setPressed((h) => { const next = stayChose(h.m, row, Date.now(), word, owed, words ?? '', [...(drawnNow?.filter(readBy) ?? []), ...(owed ? each : [])], drewTo); return { key: h.key, m: sent ? withSent(next, threadId, sent) : next }; });
    const end = pressOut(threadId);
    // Held in place, the card goes nowhere at his press: a move meanwhile is the node's (heldNoLeave).
    heldNoLeave(threadId);
    // The one way the write's answer reaches the stay: taken, his words read as sent; refused, the stay before is back.
    return (ok = false, why) => {
      end();
      const last = pickAnswered(picksOut.current, mine, ok);
      if (!ok && !last) return;
      if (!ok) { setHeld((h) => ({ key: h.key, m: refuseChoice(h.m, threadId, mine.was, owed) })); if (why !== UNDONE) setRefused((r) => [...r, threadId]); }
      else if (sent) setHeld((h) => ({ key: h.key, m: sentAccepted(h.m, threadId) }));
    };
  }, [live, every, single, onward]);

  // His answer to an approval on a card of a list that holds every press (ack-stay.ts stayApproved), one
  // rule on both lists (the lead, 2026-12-10 15:00Z): with anything else on it still his (`others`: another
  // approval on it; its decision; a box or answer unread) only that approval greys and the rest stays
  // live; else the card greys whole in place saying what he answered, drawn as at his press, and leaves
  // when the stay ends, as his Acknowledge does (2026-12-10 review M1). Nothing goes to the thread's store.
  const approved = useLeanCallback((threadId: string, how: ApprovalPress, approvalId: string, others: boolean): ((taken?: boolean) => void) | undefined => {
    const now = latest.current;
    const row = (drawStays(given.threads, now) ?? []).find((t) => t.id === threadId);
    if (!row) return undefined;
    const s = now.stays.get(threadId);
    const owed = others || elseWaits(now, threadId, drawnAcks.current.get(threadId), row);
    focusOnward(threadId, owed ? APPROVAL_ROWS : CARD_ROWS, onward, owed);
    const box = approvalBox(approvalId);
    setPressed((h) => ({ key: h.key, m: stayApproved(h.m, row, Date.now(), approvalId, how === 'deny' ? DENIED_WORD : APPROVED_WORD, owed) }));
    const end = pressOut(threadId);
    return (taken = false) => { end(); if (!taken) setHeld((h) => ({ key: h.key, m: owed ? refusePress(h.m, threadId, [box]) : refuseChoice(h.m, threadId, s, false) })); };
  }, [given.threads, onward]);

  // The approvals live on each card as last told while it was not greyed whole (ThreadApprovals.tsx): kept
  // here, so a card drawn anew under its grey (its parts remounted) still knows which ones are new. One
  // that comes on a card greyed whole is news: its grey ends, its place kept (approvalNews; review M-C).
  const approvalsAt = useRef(new Map<string, ReadonlySet<string>>());
  const approvalsLive = useLeanCallback((threadId: string, ids: readonly string[]): void => {
    const was = approvalsAt.current.get(threadId);
    if (!cardGreyed(latest.current, threadId) || !was) { approvalsAt.current.set(threadId, new Set(ids)); return; }
    // The card as the list holds it now, or as it stood at his press when his own press closed it (approvalRow).
    const at = approvalRow(given.threads?.find((t) => t.id === threadId), latest.current.stays.get(threadId));
    if (at && ids.some((id) => !was.has(id))) setHeld((h) => ({ key: h.key, m: approvalNews(h.m, at.row, at.own) }));
  }, [given.threads]);

  // threads_leave_at_once: the store's mark draws the thread as the server files it on every other
  // surface at once; this list holds the card of his choice, never takes it away (no `card` passed on).
  const leave = useLeanCallback((threadId: string, how: LeaveHow, words?: string, card?: string, pictures?: number, drewTo?: string, pressed?: boolean): LeaveSettle => {
    const undo = hold(threadId, how, words, pictures, drewTo, pressed);
    const settle = given.leave!(threadId, how, words, undo ? undefined : card, pictures, drewTo);
    return (ok, saved, why) => { undo?.(ok, why); settle(ok, saved, why); };
  }, [given.leave, hold]);

  // His Undo on a greyed card or box: the server takes back that one press (thread-ack-undo.ts). The card's own press on a list
  // with `liveUndo` (the old cards) is live at once, drawn as before it while the write is out (undoAtOnce; QA 2026-12-14: grey
  // 2.5 s on); else the grey goes once it answered (undoStay), so nothing flashes as read or gone. Refused: grey kept or back, its failure said.
  const undoing = useRef(new Set<string>());
  // What opens each card his × greyed again (stayFolded), by card: his Undo calls it.
  const unfolds = useRef(new Map<string, () => void>());
  useLayoutEffect(() => keepHeldFolds(unfolds.current, m), [m]);
  const undo = useLeanCallback(async (threadId: string, ackId?: string): Promise<void> => {
    // His Acknowledge of a decision has not gone yet (ack-grace.ts): taken back here, the card is as it was before it (hold).
    if (decisionWaits(threadId, ackId)) {
      const settled = focusThroughUndo(threadId, onward);
      undoAck(threadId);
      requestAnimationFrame(settled);
      return;
    }
    const was = latest.current;
    // A box named on a card greyed whole: one drawn on its own (the Time view), its Undo its own press.
    const press = undoOf(was, threadId, ackId, true);
    const key = `${threadId}\n${ackId ?? ''}`;
    // His Undo of his Snooze puts back the snooze the card had at his press ('' for none: his Unsnooze).
    const back = ackId === undefined ? snoozeUndoOf(was, threadId) : undefined;
    const folded = ackId === undefined && foldHeld(was, threadId);
    if ((!press && back === undefined && !folded) || undoing.current.has(key)) return;
    undoing.current.add(key);
    // The key he pressed goes in whichever draw ends the grey: the focus stays on this card through it (ack-stay-focus.ts).
    const settled = focusThroughUndo(threadId, onward);
    const end = pressOut(threadId);
    // What it takes back (his Snooze's stay or his ×'s, else the press the server filed), and when the grey ends (undoSteps).
    const how = { press, snooze: back !== undefined, live: liveUndo && ackId === undefined && (back !== undefined || (!!press && !press.local)), every };
    const steps = undoSteps(was, threadId, how);
    const taken = () => setHeld((h) => ({ key: h.key, m: steps.settle(h.m, true, Date.now()) }));
    try {
      // His Undo of his × (stayFolded): the card open again, live in its place; nothing was written. Live in this
      // frame like a live Undo, so its key goes now: the focus to the card's own label (QA 1215e: it fell to the page).
      if (folded) { unfolds.current.get(threadId)?.(); unfolds.current.delete(threadId); taken(); focusAfterUndo(threadId, onward); return; }
      // Live at once (the old cards): the key he pressed goes in this frame, the focus stays on the card's own label.
      if (steps.atOnce) { setHeld((h) => ({ key: h.key, m: h.m === was ? steps.atOnce! : undoSteps(h.m, threadId, how).atOnce ?? h.m })); focusAfterUndo(threadId, onward); }
      // `gone`: refused as too late: no Undo key offers that press again. Refused live: the grey is back, the focus on its label.
      const answered = (ok: boolean, gone = false) => {
        setHeld((h) => { const m = undoWaits(steps.settle(h.m, ok, Date.now()), threadId, press, false); const next = gone && press ? pressGone(m, threadId, press) : m; return next === h.m ? h : { key: h.key, m: next }; });
        if (!ok && steps.atOnce) focusAfterUndo(threadId, onward);
      };
      // His Undo of his Snooze (staySnoozed): the snooze as it was put back, then the card is live again in its place.
      if (back !== undefined) {
        const out = snoozing.current.get(threadId);
        // The Snooze not written: nothing to take off, the card is back as it was (update's refusal did it).
        if (out && !(await out)) { if (steps.atOnce) answered(true); return; }
        // A time that came meanwhile is no snooze to put back.
        const snooze = back && Date.parse(back) > Date.now() ? back : '';
        // Which Snooze it takes back: his Unsnooze never says it (api/org-threads.ts snooze_undo).
        const to = snoozedTo.current.get(threadId);
        // Drawn as the server answers (`undo`): the row his Snooze left may lack what the card is drawn by (a task's thread's owner).
        answered(await given.update(threadId, { snooze, ...(to ? { snooze_undo: to } : {}) }, undefined, { undo: true, ...rowOwner(threadId) }));
        return;
      }
      if (!press) return;
      // A press the server read nothing of: nothing to take back there, the box goes back as the card drew it before.
      if (press.local) { taken(); return; }
      if (!steps.atOnce && undoWaits(was, threadId, press, true) !== was) setPressed((h) => ({ key: h.key, m: undoWaits(h.m, threadId, press, true) }));
      let gone = false; const failed = (err: unknown) => { gone = undoGone(err); };
      answered(await model.afterPress(() => given.update(threadId, { unack: { at: press.at, ...(press.boxes.length ? { boxes: [...press.boxes] } : {}) } }, undefined, { ...(ackId !== undefined ? { box: ackId } : {}), ...rowOwner(threadId), failed })), gone);
    } finally { undoing.current.delete(key); settled(); end(); }
  }, [given.update, every, liveUndo, onward]);
  const undoKey = useLeanCallback((threadId: string, ackId?: string) => { void undo(threadId, ackId); }, [undo]);
  // His × on a list that holds folds: the card greys "Folded" where it is, drawn as at his press (stayFolded).
  const fold = useLeanCallback((threadId: string, show: () => void) => {
    const row = (drawStays(given.threads, latest.current) ?? []).find((t) => t.id === threadId);
    if (!row) return;
    focusOnward(threadId, CARD_ROWS, onward);
    unfolds.current.set(threadId, show);
    setPressed((h) => ({ key: h.key, m: stayFolded(h.m, row, Date.now()) }));
  }, [given.threads, onward]);
  // The key of a card another's write took out of the list, while it stays greyed: the card is live again once the server took it.
  // One of a task below has no row here till the list lists it again: it stays till that row ends its grey in place (settleStays),
  // else it went for a moment and came back as a new card, which a list he reads holds back.
  const takeBack = useLeanCallback((threadId: string) => {
    const s = latest.current.stays.get(threadId);
    const key = s?.gone && goneKey(s.gone, Date.now());
    if (!s || !key || !('back' in key)) return;
    // Its key goes with the grey like an Undo's: the focus stays on this card through it (ack-stay-focus.ts).
    const settled = focusThroughUndo(threadId, onward);
    const end = pressOut(threadId);
    void given.update(threadId, key.back, undefined, rowOwner(threadId)).then((ok) => { if (ok && rowOf(lastRead.current.rows ?? [], s.row)) setHeld((h) => ({ key: h.key, m: dropStay(h.m, threadId) })); }).finally(() => { settled(); end(); });
  }, [given.update, onward]);

  const rows = useMemo(() => asSeenTill(drawStays(live, m), m, base, was), [live, m, base]); // eslint-disable-line react-hooks/exhaustive-deps -- `was`: the read before, new with `m`
  const state = useMemo<OrgThreadsState>(() => (on ? { ...given, threads: rows, update, heard, boxPress, hold, ...(every ? { approved, approvalsLive } : {}), ...(given.leave ? { leave } : {}) } : given), [on, given, rows, update, heard, boxPress, hold, leave, every, approved, approvalsLive]);
  // Read per card from this store (ack-stay-store.tsx): a press draws its card, not every card of the list.
  const store = model.cards;
  const { name, node: writer, backing, tasks } = opts?.writers ?? { name: 'its node' };
  const writers = useMemo((): Writers => ({ name, node: writer, backing, tasks }), [name, writer, backing, tasks]);
  const provide = (tree: ReactNode): ReactNode => (on ? <CardOpenContext.Provider value={cardOpen}><StayWritersContext.Provider value={writers}><AckStaysStoreContext.Provider value={store}><AckStayContext.Provider value={m}><AckStayDrawnContext.Provider value={noteDrawn}><AckStayDrawnOfContext.Provider value={drawnOf}><AckUndoContext.Provider value={undoKey}><AckTakeBackContext.Provider value={takeBack}><ListClearContext.Provider value={listClear}><AckClearContext.Provider value={clear}><AckFoldContext.Provider value={folds ? fold : null}>{opts?.noClock ? <NoStayClock.Provider value>{tree}</NoStayClock.Provider> : tree}</AckFoldContext.Provider></AckClearContext.Provider></ListClearContext.Provider></AckTakeBackContext.Provider></AckUndoContext.Provider></AckStayDrawnOfContext.Provider></AckStayDrawnContext.Provider></AckStayContext.Provider></AckStaysStoreContext.Provider></StayWritersContext.Provider></CardOpenContext.Provider> : tree);
  return { state, provide, greyed: m, refused };
}

/**
 * The server's record of the press that named `boxes` (none: the card's own), on the row it returned:
 * its last record, when it names exactly those boxes. Pure.
 */
export function filedPress(t: OrgThread | undefined, boxes: readonly string[]): FiledPress | undefined {
  const r = t?.ackUndo?.at(-1);
  return r && r.boxes.length === boxes.length && r.boxes.every((b) => boxes.includes(b)) ? { at: r.at, boxes: r.boxes } : undefined;
}

/** The Clear all a list offers: none with nothing greyed (built at module level: it keeps no render alive, useLeanCallback.ts). */
const clearOf = (n: number, run: StayClear['run']): StayClear | null => (n > 0 ? { n, run } : null);

/** His acts on a card's decision that hold it greyed for the stay (stayChose). */
const holdsChoice = (how: LeaveHow): boolean => how === 'choice' || how === 'reply' || how === 'answer';

/**
 * What a greyed card's row carries: its look (thread-ack-stay.css: what he could do on it takes no
 * pointer, what its words link to still opens) and when it leaves. It stays readable text (selected,
 * copied, found in the page); AckStayLabel takes its controls out of the keyboard's way, the links in
 * its words aside. Nothing for any other card.
 */
export function ackStayAttrs(m: AckStays, threadId: string): StayAttrs {
  return stayAttrsOf(cardGreyed(m, threadId) ? String(endOf(m, threadId)) : null, !!m.stays.get(threadId)?.gone);
}

/**
 * The field is drawn in a list that holds his presses (threads_ack_stays on): his send from it may grey
 * its card or box for a stay drawn only after the press, so the field keeps its height from his send
 * (ReplyComposer holdOnSend). False outside such a list.
 */
export function useHoldsPresses(): boolean {
  return useContext(AckStayDrawnContext) !== null;
}

/** The card `threadId` is greyed whole (threads_ack_stays): its boxes' own fields take no input. */
export function useCardGreyed(threadId: string): boolean {
  return useAckStaysOf((m) => cardGreyed(m, threadId));
}

/** The card `threadId` holds a stay of his press: greyed, or live and held in its place after news (placeOnly) till he lets it go. */
export function useCardStaying(threadId: string): boolean {
  return useAckStaysOf((m) => { const s = m.stays.get(threadId); return cardGreyed(m, threadId) || (!!s && placeOnly(s)); });
}

/** His choice on the card's decision is held greyed (the card whole, or its decision box): "Your reply is sent." stays out of it, the stay's word says it. Never a card another's write took (gone-stay.ts): he chose nothing on it. */
export function useChoiceHeld(threadId: string): boolean {
  return useAckStaysOf((m) => (cardGreyed(m, threadId) && !m.stays.get(threadId)?.gone) || boxGreyed(m, threadId, DECISION_BOX));
}

/** An approval drawn on a card (ThreadApprovals.tsx): what his answer on it greys when the card stays his. */
const APPROVAL_ROWS = '.approval-thread-box';

/** Where his press on one box's own Send is kept (useAckStay pressed): by card and box. */
function pressKey(threadId: string, box: HeardBox): string { return `${threadId}\n${box.re}`; }
