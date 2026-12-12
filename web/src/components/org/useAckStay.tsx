/**
 * A Threads list keeps the cards he acknowledges in place, greyed, until its one timer runs out
 * (experiment threads_ack_stays; the model and its reasons: ack-stay.ts). OrgThreads draws its lists
 * through the state this returns, and its cards and group heads read the greyed set from
 * AckStayContext (ackStayAttrs, AckStayLabel, ThreadGroupHead.tsx GroupCount). Off: the list's own state, untouched.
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
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { listedForHim, snoozedNow } from '@open-walnut/thread-view';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { HeardBox, LeaveSettle, OrgThreadsState, WriteOpts } from './useOrgThreads';
import { cardMoves, patchLeaves, type AckSeen, type LeaveHow } from './thread-left';
import { ackAnswersPatch } from './thread-card-ack';
import { APPROVED_WORD, DENIED_WORD, REPLIED_WORD } from './stay-words';
import { armDeadline } from './stay-clock';
import { DECISION_BOX, NO_STAYS, approvalBox, approvalRow, placeAfterUndo, foldHeld, keepHeldFolds, stayFolded, approvalNews, othersWait, choiceWord, boxGreyed, boxPressAnswered, boxPressMoved, cardGreyed, refuseChoice, pressFiled, pressGone, refusePress, localPress, snoozeUndoOf, stayAcked, stayBoxes, stayChose, stayFollowed, stayLastBox, staySnoozed, stayApproved, undoOf, undoStay, unreadAnswerLeft, type AckStays, type FiledPress } from './ack-stay';
import { clearPast, dropStay, drawStays, greyedCount, letPlacesGo, placedIds, releaseAll, releaseAtTimer, settleStays } from './ack-stay-draw';
import { useLetGoOnInput } from './let-go-input';
import { noteReleased, type StayClear } from './ack-stay-release';
import { sentAccepted, withSent } from './stay-sent';
import { useStayRows } from './stay-row-read';
import { nodeClosesBetween, stayNodeClosed } from './node-close-stay';
import { undoGone } from './thread-write-failure';
import { CARD_ROWS, ENTRY_ROWS, heldNoLeave } from './leave-motion-parts';
import { focusOnward, focusPastClear } from './ack-stay-focus';
import type { ApprovalPress } from '@/components/approvals/ApprovalPrompts';
import '@/styles/thread-ack-stay.css';

/** The greyed cards of the list a card or a group head is drawn in (none outside a list). */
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

/** Reopen of a card its node closed while it stays greyed (node-close-stay.ts), in a list that greys (none outside one). */
export const AckReopenContext = createContext<((threadId: string) => void) | null>(null);

/** His Clear all of the list's greyed cards and boxes (threads_ack_clear); none outside a list, with the switch off, or with nothing greyed. */
export const AckClearContext = createContext<StayClear | null>(null);

/** The Clear all a greyed card's or box's label offers in the list it is drawn in (stay-label.tsx StayLabel `clear`). */
export const useStayClear = (): StayClear | null => useContext(AckClearContext);

export { LATE_MS, armDeadline } from './stay-clock';

export interface AckStayList {
  /** The list's state: its rows with each greyed card as it stood, its Acknowledge greying the card. */
  state: OrgThreadsState;
  /** The list's tree, with its greyed set for its cards and heads. */
  provide: (tree: ReactNode) => ReactNode;
  /** The greyed set itself (none while the switch is off). */
  greyed: AckStays;
}

/**
 * How a list holds his presses. `every`: every press of his on a card greys it in place for the stay,
 * his Follow up and his Snooze too (which leave at once on a list without it): the Threads list
 * (OrgThreads.tsx) and the new Threads screen's old cards (request-view-old-cards.tsx), where the rule
 * is that nothing he does takes a card away. Guards: tests/web/thread-list-stay-every-guard.test.ts
 * (every caller), tests/web/request-view-old-cards-stay.test.ts (every press on the old cards).
 * `seen`: a card the list drew open for him in its last read; a node's close of one of them stays greyed
 * in its place (node-close-stay.ts). None given: every card counts as seen.
 * `node`: the node whose Threads the list shows, when `key` is not its id (a held card's row is read there: stay-row-read.ts).
 * `placeTillInput`: a card holding only its place (news ended its grey) keeps it past the timer, till his next
 * input elsewhere in the list (the Threads list, whose groups hold it there: turn-groups.ts `placed`); without
 * it, it leaves with the rest at the timer.
 */
export interface AckStayOpts { every?: boolean; folds?: boolean; seen?: (t: OrgThread) => boolean; node?: string; placeTillInput?: boolean }

/** `key`: what the list shows (a node); another one shown starts with none greyed. */
export function useAckStay(given: OrgThreadsState, key: string, opts?: AckStayOpts): AckStayList {
  const every = !!opts?.every;
  const tillInput = !!opts?.placeTillInput;
  const folds = !!opts?.folds;
  const seen = opts?.seen;
  const on = useExperimental('threads_ack_stays');
  const clearOn = useExperimental('threads_ack_clear');
  const [held, setHeld] = useState<{ key: string; m: AckStays }>({ key, m: NO_STAYS });
  if (held.key !== key) setHeld({ key, m: NO_STAYS });
  const base = on && held.key === key ? held.m : NO_STAYS;
  // The node's rows, with a held card's own row read on its own when the list holds it no more (stay-row-read.ts).
  const { rows: live, away } = useStayRows(opts?.node ?? key, given.threads, base);
  // The page's minute, only while a card is greyed (minute-clock.ts): what his view lists is read at it.
  const minute = useMinuteNow(base.stays.size > 0);
  // The rows of the list's last read: a card its node closed as finished since stays greyed in its place (node-close-stay.ts).
  const lastRead = useRef<{ key: string; rows: OrgThread[] | null }>({ key, rows: null });
  const was = on && lastRead.current.key === key ? lastRead.current.rows : null;
  // News on a greyed card takes it out of the set in this render (ack-stay-draw.ts settleStays).
  const m = useMemo(() => {
    const closes = nodeClosesBetween(was, live, seen);
    const b = closes.length ? stayNodeClosed(base, closes, Date.now()) : base;
    return b.stays.size && live ? settleStays(b, live, new Set(listedForHim(live, minute).map((t) => t.id)), every, away) : b;
  }, [base, live, away, minute, every]);
  if (m !== base) setHeld({ key, m });
  useLayoutEffect(() => { lastRead.current = { key, rows: live }; });
  const latest = useRef(m);
  useLayoutEffect(() => { latest.current = m; });
  // His Snooze writes still out, by card (its Undo waits for one).
  const snoozing = useRef(new Map<string, Promise<boolean>>());
  // What each box press named, by card: read only for the boxes still greyed there.
  const boxSeen = useRef(new Map<string, readonly AckSeen[]>());
  // The boxes each card draws with their own Acknowledge, as it last drew them (AckStayDrawnContext).
  const drawnAcks = useRef(new Map<string, readonly DrawnAck[]>());
  // `was`: what a card no longer drawn had told; another copy of it that told since keeps its own.
  const noteDrawn = useLeanCallback((threadId: string, acks: readonly DrawnAck[] | null, was?: readonly DrawnAck[]): void => {
    if (acks) drawnAcks.current.set(threadId, acks);
    else if (drawnAcks.current.get(threadId) === was) drawnAcks.current.delete(threadId);
  }, []);
  // Read in a render that the greyed set changed (a press, an Undo), so the header and the boxes agree.
  const drawnOf = useLeanCallback((threadId: string): readonly DrawnAck[] | undefined => drawnAcks.current.get(threadId), []);
  // The list's one release (ack-stay-draw.ts releaseAtTimer): at its timer's end (`deadline`, kept only
  // while no press restarted it). Told first, so the close motion plays their leaving as one
  // (ack-stay-release.ts); seen late, they are simply gone, never a motion half run. A card holding only
  // its place keeps it till his next input elsewhere in a Threads list (below).
  const letGo = useLeanCallback((deadline: number, late: boolean): void => {
    const all = tillInput ? releaseAtTimer(latest.current) : releaseAll(latest.current);
    if (!late) noteReleased(all.ids, all.boxes);
    setHeld((h) => (h.m.deadline === deadline ? { key: h.key, m: all.next } : h));
  }, [tillInput]);
  // News ended a card's grey and it holds only its place: his next input in a Threads list outside it
  // lets it go where its state puts it, the frame after his press ends (let-go-input.ts, letPlacesGo).
  useLetGoOnInput(tillInput && placedIds(m).length > 0, (inside) => {
    const go = letPlacesGo(latest.current, inside);
    if (!go.ids.length) return;
    noteReleased(go.ids);
    setHeld((h) => ({ key: h.key, m: letPlacesGo(h.m, inside).next }));
  });
  useEffect(() => {
    if (m.deadline === null) return;
    const deadline = m.deadline;
    return armDeadline(deadline, (late) => letGo(deadline, late));
  }, [m.deadline]);
  // His writes still on their way to the server, by card (his press, his choice, his Undo, his Reopen):
  // Clear all keeps their stays, so none leaves and comes back when the answer is in (clearPast).
  const out = useRef(new Map<string, number>());
  // His Clear all (threads_ack_clear), read from the model as it stands now: what still waits on the
  // server stays. The focus goes on first to a card that stays (the key he pressed may leave). A stay
  // drawn anew since the model he saw (a press made in the same frame) is his newer act: it stays too.
  const clearNow = useLeanCallback((from?: HTMLElement): void => {
    const seen = latest.current;
    const c = clearPast(seen, new Set(out.current.keys()));
    focusPastClear(from, new Set(c.ids));
    noteReleased(c.ids, c.boxes);
    setHeld((h) => ({ key: h.key, m: clearPast(h.m, new Set([...h.m.stays].filter(([id, s]) => seen.stays.get(id) !== s || c.next.stays.has(id)).map(([id]) => id))).next }));
  }, []);
  const clearCount = on && clearOn ? greyedCount(m) : 0;
  const clear = useMemo(() => clearOf(clearCount, clearNow), [clearCount, clearNow]);

  const update = useLeanCallback(async (threadId: string, patch: OrgThreadPatch, card?: string, opts?: WriteOpts): Promise<boolean> => {
    const rows = drawStays(live, latest.current) ?? [];
    const row = rows.find((t) => t.id === threadId);
    // Whether it takes the card is read on the list as it stands (a box he read earlier is read there), never on its picture.
    const now = live?.find((t) => t.id === threadId);
    // The boxes greyed on it count as read there too: a press whose write the list has not shown yet
    // (two in one frame) still makes his last box the card's whole Acknowledge; one read already is skipped.
    const seen = patch.ack_answers ?? [];
    const stay = latest.current.stays.get(threadId);
    const before = stay && !stay.whole && seen.length ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
    const all = [...before, ...seen];
    const judged = before.length ? { ...patch, ...ackAnswersPatch(all) } : patch;
    const how = row && now && !opts?.quiet && patch.close !== 'dropped' ? patchLeaves(judged, now, live ?? undefined) : undefined;
    // His Acknowledge of the card (it greys whole), or of boxes that leave it while it stays for him (they
    // grey in it). A box's own press greys that box only, also on the card's last box: the card greys
    // whole once the server says it read it (stayLastBox, boxPressAnswered; 2026-12-08 review R1).
    const box = opts?.box;
    const whole = how === 'ack' && box === undefined;
    const last = how === 'ack' && box !== undefined && seen.length === 1;
    const boxes = row && (how === null || last) && !opts?.quiet && seen.length ? seen.map((a) => a.id) : undefined;
    const at = Object.fromEntries(seen.map((a) => [a.id, a.at]));
    // His Snooze on a list that holds every press: the card greys "Snoozed" in place (staySnoozed), never taken away.
    const snooze = every && how === 'snooze' && !!row;
    const wasStay = snooze ? latest.current.stays.get(threadId) : undefined;
    if (snooze) {
      focusOnward(threadId, CARD_ROWS);
      // A new time on a card snoozed already: its Undo puts that time back (staySnoozed `was`).
      const was = now && snoozedNow(now, Date.now()) ? now.snoozed!.until : '';
      setHeld((h) => ({ key: h.key, m: staySnoozed(h.m, row!, Date.now(), was) }));
    }
    if (whole || boxes) {
      focusOnward(threadId, whole ? CARD_ROWS : ENTRY_ROWS);
      if (boxes) boxSeen.current.set(threadId, all);
      else boxSeen.current.delete(threadId);
      setHeld((h) => ({ key: h.key, m: whole ? stayAcked(h.m, row!, Date.now()) : last ? stayLastBox(h.m, row!, boxes![0]!, Date.now(), at) : stayBoxes(h.m, row!, boxes!, Date.now(), false, at) }));
    }
    let none = false;
    // A press on boxes of a card staying for him whose read the server files as taking the card from
    // its group (a card in Waiting read Known): it is the card's leave all the same (boxPressMoved).
    const oneBox = !!boxes && !last;
    let moved = false;
    let owed = false;
    const onSkipped = (s: Parameters<NonNullable<WriteOpts['skipped']>>[0]) => { none = s.length >= seen.length; opts?.skipped?.(s); };
    // The server's record of this press (OrgThread.ackUndo): what its Undo names (ack-stay.ts pressFiled).
    let filed: FiledPress | undefined;
    const named = patch.ack_answers?.map((a) => a.id) ?? (patch.ack_answer !== undefined ? [patch.ack_answer] : []);
    const onFiled = (t: OrgThread | undefined) => { filed = filedPress(t, named); };
    const onSaved = (t: OrgThread | undefined) => { moved = !!t && !!now && cardMoves(now, t, live ?? undefined); owed = !!t && unreadAnswerLeft(t); onFiled(t); opts?.saved?.(t); };
    const keep = (t: OrgThread | undefined) => { onFiled(t); opts?.saved?.(t); };
    const told: WriteOpts | undefined = last ? { ...opts, held: true, skipped: onSkipped, saved: keep } : oneBox ? { ...opts, skipped: onSkipped, saved: onSaved } : whole || boxes ? { ...opts, saved: keep } : opts;
    const end = beginOut(out.current, threadId);
    const write = given.update(threadId, patch, whole || boxes || snooze ? undefined : card, told);
    // His Undo of this Snooze waits for it to be written (2026-12-10 review L4: an Unsnooze sent beside it raced it).
    if (snooze) snoozing.current.set(threadId, write);
    try {
      const ok = await write;
      if (snooze && snoozing.current.get(threadId) === write) snoozing.current.delete(threadId);
      if (snooze && !ok) setHeld((h) => ({ key: h.key, m: refuseChoice(h.m, threadId, wasStay, false) }));
      if ((whole || boxes) && !ok) setHeld((h) => ({ key: h.key, m: refusePress(h.m, threadId, boxes) }));
      else if (last) setHeld((h) => ({ key: h.key, m: boxPressAnswered(h.m, threadId, !none, Date.now()) }));
      else if (oneBox && moved && !none) setHeld((h) => ({ key: h.key, m: boxPressMoved(h.m, row!, owed, Date.now()) }));
      const record = ok && (whole || boxes) ? pressRecordOf(filed, boxes, none, Date.now()) : undefined;
      if (record) setHeld((h) => ({ key: h.key, m: pressFiled(h.m, threadId, record) }));
      return ok;
    } finally { end(); }
  }, [given.update, live, every]);

  // His Follow up from one box's own field (threads_box_input): that box greys with "Followed up", one
  // timer, one release; never the card whole, also from its last box (ack-stay.ts stayFollowed): then
  // the card keeps its place, his new question live in it.
  const heard = useLeanCallback((threadId: string, saved?: OrgThread, words?: string, box?: HeardBox): void => {
    const seen = box?.seen;
    // Judged on the rows the stay draws from (`live`: a held card's row the list no longer holds included), as his Acknowledge is.
    const row = seen ? (drawStays(live, latest.current) ?? []).find((t) => t.id === threadId) : undefined;
    const now = live?.find((t) => t.id === threadId);
    if (seen && row && now) {
      // The boxes greyed on it count as read there too, as for his Acknowledge (update above).
      const stay = latest.current.stays.get(threadId);
      const before = stay && !stay.whole ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
      const last = patchLeaves(ackAnswersPatch([...before, seen]), now, live ?? undefined) === 'ack';
      // Never onward to a button (focusOnward is his Acknowledge's): a second Enter would acknowledge a box he may not have read.
      focusAfterWords(threadId);
      boxSeen.current.set(threadId, [...before, seen]);
      setHeld((h) => ({ key: h.key, m: stayFollowed(h.m, row, seen.id, Date.now(), last, words ?? '') }));
    }
    given.heard(threadId, saved, words, box);
  }, [given.heard, live]);

  // His choice on a decision (a choice, a reply in its field, an answer): the card greys in place saying
  // what he chose, drawn from the row as the list shows it now (stayChose). Its settle takes the write's
  // answer: one that did not go puts the stay back; until it comes, his Clear all keeps the card (`out`).
  const hold = useLeanCallback((threadId: string, how: LeaveHow, words?: string, pictures = 0): ((ok?: boolean) => void) | undefined => {
    // His Follow up on a list that holds every press greys the card whole, as his reply on a decision does.
    const followUp = every && how === 'follow-up';
    if (!holdsChoice(how) && !followUp) return undefined;
    const row = (drawStays(live, latest.current) ?? []).find((t) => t.id === threadId);
    if (!row) return undefined;
    // His reply or choice on the thread's own decision reads the whole card (its send carries `seen`): it greys
    // whole, never the decision box alone with a live Acknowledge beside it (2026-12-11, the lead). His answer
    // to a letter, a Board choice or a held ask carries no `seen`, so the server reads none of the card's other
    // boxes: while another box still waits for him only the decision box greys and the rest keep their
    // Acknowledge (2026-12-11 review M1; the whole-card rule there waits for `seen` on those paths).
    const owed = how === 'answer' && (othersWait(latest.current, threadId, drawnAcks.current.get(threadId)) ?? unreadAnswerLeft(row));
    focusOnward(threadId, owed ? ENTRY_ROWS : CARD_ROWS);
    if (!owed) boxSeen.current.delete(threadId);
    // The stay before his choice, put back as it was when the write did not go (refuseChoice).
    const was = latest.current.stays.get(threadId);
    const word = choiceWord(row, how, words);
    // What he sent, drawn where the field was from his send on (stay-sent.ts): his words, or the option he clicked marked.
    // Only on a card greyed whole: the decision box greyed alone keeps its own answer row.
    const sent = !owed && holdsChoice(how) && (words?.trim() || pictures) ? { text: words?.trim() ?? '', pictures, ...(word !== REPLIED_WORD ? { pick: true as const } : {}) } : null;
    setHeld((h) => { const next = stayChose(h.m, row, Date.now(), word, owed, words ?? ''); return { key: h.key, m: sent ? withSent(next, threadId, sent) : next }; });
    const end = beginOut(out.current, threadId);
    // Held in place, the card goes nowhere at his press: a move meanwhile is the node's (heldNoLeave).
    heldNoLeave(threadId);
    // The one way the write's answer reaches the stay: taken, his words read as sent; refused, the stay before is back.
    return (ok = false) => {
      end();
      if (!ok) setHeld((h) => ({ key: h.key, m: refuseChoice(h.m, threadId, was, owed) }));
      else if (sent) setHeld((h) => ({ key: h.key, m: sentAccepted(h.m, threadId) }));
    };
  }, [live, every]);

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
    const choiceOpen = row.state === 'needs' && !row.closed && !s?.said;
    const owed = others || choiceOpen || (othersWait(now, threadId, drawnAcks.current.get(threadId)) ?? unreadAnswerLeft(row));
    focusOnward(threadId, owed ? APPROVAL_ROWS : CARD_ROWS);
    const box = approvalBox(approvalId);
    setHeld((h) => ({ key: h.key, m: stayApproved(h.m, row, Date.now(), approvalId, how === 'deny' ? DENIED_WORD : APPROVED_WORD, owed) }));
    const end = beginOut(out.current, threadId);
    return (taken = false) => { end(); if (!taken) setHeld((h) => ({ key: h.key, m: owed ? refusePress(h.m, threadId, [box]) : refuseChoice(h.m, threadId, s, false) })); };
  }, [given.threads]);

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
  const leave = useLeanCallback((threadId: string, how: LeaveHow, words?: string, card?: string, pictures?: number): LeaveSettle => {
    const undo = hold(threadId, how, words, pictures);
    const settle = given.leave!(threadId, how, words, undo ? undefined : card);
    return (ok, saved, why) => { undo?.(ok); settle(ok, saved, why); };
  }, [given.leave, hold]);

  // His Undo on a greyed card or box: the server takes back that one press (thread-ack-undo.ts); only
  // once it answered does the grey go (undoStay), the row drawn as the server returned it, so nothing
  // flashes as read or gone meanwhile. A write that did not go keeps the grey, its failure said there.
  const undoing = useRef(new Set<string>());
  // What opens each card his × greyed again (stayFolded), by card: his Undo calls it.
  const unfolds = useRef(new Map<string, () => void>());
  useLayoutEffect(() => keepHeldFolds(unfolds.current, m), [m]);
  // On a list that holds every press the card his Undo makes live keeps its place till the timer (placeAfterUndo).
  const undone = (was: AckStays, after: AckStays, threadId: string): AckStays => (every ? placeAfterUndo(was, after, threadId) : after);
  const undo = useLeanCallback(async (threadId: string, ackId?: string): Promise<void> => {
    const press = undoOf(latest.current, threadId, ackId);
    const key = `${threadId}\n${ackId ?? ''}`;
    // His Undo of his Snooze puts back the snooze the card had at his press ('' for none: his Unsnooze).
    const back = ackId === undefined ? snoozeUndoOf(latest.current, threadId) : undefined;
    if ((!press && back === undefined && !(ackId === undefined && foldHeld(latest.current, threadId))) || undoing.current.has(key)) return;
    undoing.current.add(key);
    const end = beginOut(out.current, threadId);
    try {
      // His Undo of his × (stayFolded): the card open again, live in its place; nothing was written.
      if (ackId === undefined && foldHeld(latest.current, threadId)) {
        unfolds.current.get(threadId)?.();
        unfolds.current.delete(threadId);
        setHeld((h) => ({ key: h.key, m: undone(h.m, dropStay(h.m, threadId), threadId) }));
        return;
      }
      // His Undo of his Snooze (staySnoozed): the snooze as it was put back, then the card is live again in its place.
      if (back !== undefined) {
        const out = snoozing.current.get(threadId);
        // The Snooze not written: nothing to take off, the card is back as it was (update's refusal did it).
        if (out && !(await out)) return;
        // A time that came meanwhile is no snooze to put back.
        const snooze = back && Date.parse(back) > Date.now() ? back : '';
        // Drawn as the server answers (`undo`): the row his Snooze left may lack what the card is drawn by (a task's thread's owner).
        if (await given.update(threadId, { snooze }, undefined, { undo: true })) setHeld((h) => ({ key: h.key, m: undone(h.m, dropStay(h.m, threadId), threadId) }));
        return;
      }
      if (!press) return;
      // A press the server read nothing of: nothing to take back there, the box goes back as the card drew it before.
      if (press.local) { setHeld((h) => ({ key: h.key, m: undone(h.m, undoStay(h.m, threadId, press), threadId) })); return; }
      // Refused as too late: the grey stays, its failure said there, and no Undo key offers that press again.
      const failed = (err: unknown) => { if (undoGone(err)) setHeld((h) => ({ key: h.key, m: pressGone(h.m, threadId, press) })); };
      const ok = await given.update(threadId, { unack: { at: press.at, ...(press.boxes.length ? { boxes: [...press.boxes] } : {}) } }, undefined, { ...(ackId !== undefined ? { box: ackId } : {}), failed });
      if (ok) setHeld((h) => ({ key: h.key, m: undone(h.m, undoStay(h.m, threadId, press), threadId) }));
    } finally { undoing.current.delete(key); end(); }
  }, [given.update, every]);
  const undoKey = useLeanCallback((threadId: string, ackId?: string) => { void undo(threadId, ackId); }, [undo]);
  // His × on a list that holds folds: the card greys "Folded" where it is, drawn as at his press (stayFolded).
  const fold = useLeanCallback((threadId: string, show: () => void) => {
    const row = (drawStays(given.threads, latest.current) ?? []).find((t) => t.id === threadId);
    if (!row) return;
    focusOnward(threadId, CARD_ROWS);
    unfolds.current.set(threadId, show);
    setHeld((h) => ({ key: h.key, m: stayFolded(h.m, row, Date.now()) }));
  }, [given.threads]);
  // Reopen on a card its node closed while it stays greyed: the card is live again once the server took it.
  const reopen = useLeanCallback((threadId: string) => {
    const end = beginOut(out.current, threadId);
    void given.update(threadId, { reopen: true }).then((ok) => { if (ok) setHeld((h) => ({ key: h.key, m: dropStay(h.m, threadId) })); }).finally(end);
  }, [given.update]);

  const state = useMemo<OrgThreadsState>(() => (on ? { ...given, threads: drawStays(live, m), update, heard, hold, ...(every ? { approved, approvalsLive } : {}), ...(given.leave ? { leave } : {}) } : given), [on, given, live, m, update, heard, hold, leave, every, approved, approvalsLive]);
  const provide = (tree: ReactNode): ReactNode => (on ? <AckStayContext.Provider value={m}><AckStayDrawnContext.Provider value={noteDrawn}><AckStayDrawnOfContext.Provider value={drawnOf}><AckUndoContext.Provider value={undoKey}><AckReopenContext.Provider value={reopen}><AckClearContext.Provider value={clear}><AckFoldContext.Provider value={folds ? fold : null}>{tree}</AckFoldContext.Provider></AckClearContext.Provider></AckReopenContext.Provider></AckUndoContext.Provider></AckStayDrawnOfContext.Provider></AckStayDrawnContext.Provider></AckStayContext.Provider> : tree);
  return { state, provide, greyed: m };
}

/**
 * The server's record of the press that named `boxes` (none: the card's own), on the row it returned:
 * its last record, when it names exactly those boxes. Pure.
 */
export function filedPress(t: OrgThread | undefined, boxes: readonly string[]): FiledPress | undefined {
  const r = t?.ackUndo?.at(-1);
  return r && r.boxes.length === boxes.length && r.boxes.every((b) => boxes.includes(b)) ? { at: r.at, boxes: r.boxes } : undefined;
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

/** The Clear all a list offers: none with nothing greyed (built at module level: it keeps no render alive, useLeanCallback.ts). */
const clearOf = (n: number, run: StayClear['run']): StayClear | null => (n > 0 ? { n, run } : null);

/** One write of his on the card `id` is on its way (useAckStay `out`) until the end this returns runs, once. */
function beginOut(out: Map<string, number>, id: string): () => void {
  out.set(id, (out.get(id) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (out.get(id) ?? 1) - 1;
    if (n > 0) out.set(id, n); else out.delete(id);
  };
}

/** His acts on a card's decision that hold it greyed for the stay (stayChose). */
const holdsChoice = (how: LeaveHow): boolean => how === 'choice' || how === 'reply' || how === 'answer';

/** A box's own Follow up field (thread-card-answer.tsx FollowUp with a box). */
const BOX_FIELDS = '[data-testid="org-thread-box-follow-input"]';

/**
 * Which of a card's live box fields takes the focus after his words from the box `typedKey`: the
 * field of a box no key in `before` names (his new question's box, the newest), else his own box's
 * while it still takes words, else none, never another box's (he would type into that box). Pure.
 */
export function fieldAfterWords<F>(live: readonly F[], keyOf: (f: F) => string, before: ReadonlySet<string>, typedKey: string): F | null {
  return live.filter((f) => !before.has(keyOf(f))).at(-1) ?? live.find((f) => keyOf(f) === typedKey) ?? null;
}

/** A box of a card, by its key (thread-card-boxes.tsx CardBoxRow `data-entry`). */
const BOX_ROW = '[data-testid="org-thread-entry"]';

/**
 * After his words from one box's own field (threads_box_input) the focus stays in a text field, never
 * on a button a second Enter or Space would press, and never in another box's field (he would type
 * into that box): his new question's box, the box no key of the card had when he sent; else the box
 * he typed in while it takes words still (his words joined its waiting question); else nowhere. A box
 * not drawn yet (a slow answer, the server's record taking the place of the drawn one) is waited for
 * while nothing else holds the focus, for KEEP_FIELD_MS. Never scrolls.
 */
function focusAfterWords(threadId: string): void {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined' || typeof MutationObserver === 'undefined') return;
  const typed = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const from = typed?.closest<HTMLElement>(CARD_ROWS);
  if (!typed || !from || from.dataset.threadId !== threadId) return;
  const list = from.closest<HTMLElement>('[data-testid=org-threads]') ?? document.body;
  const keyOf = (el: Element) => el.closest<HTMLElement>(BOX_ROW)?.dataset.entry ?? '';
  const before = new Set(Array.from(from.querySelectorAll<HTMLElement>(BOX_ROW)).map((b) => b.dataset.entry ?? ''));
  const typedKey = keyOf(typed);
  const cardNow = () => (from.isConnected ? from : list.querySelector<HTMLElement>(`${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`));
  let mine: HTMLElement | null = null;
  // Where the focus may be while this still places it: nowhere, a group's head (OrgThreadsByState
  // keepFocusHome took it from a field that went), the field he typed in, or the one placed here.
  const ours = (a: Element | null) => !a || a === document.body || a === typed || a === mine || a.matches('[data-testid="org-thread-group-head"]') || !!a.closest('[data-ack-stay-box], [data-ack-stay], [inert]');
  let frame = 0;
  const place = () => {
    frame = 0;
    const active = document.activeElement;
    if (!ours(active)) { stop(); return; }
    const card = cardNow();
    const live = Array.from(card?.querySelectorAll<HTMLElement>(BOX_FIELDS) ?? []).filter((f) => !f.closest('[data-ack-stay-box], [data-ack-stay], [inert]'));
    const target = fieldAfterWords(live, keyOf, before, typedKey);
    if (target) {
      if (active !== target) target.focus({ preventScroll: true });
      mine = target;
    } else if (active instanceof HTMLElement && active !== document.body && card?.contains(active)) active.blur();
  };
  const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(place); });
  const timer = setTimeout(() => stop(), KEEP_FIELD_MS);
  function stop() { observer.disconnect(); clearTimeout(timer); if (frame) cancelAnimationFrame(frame); frame = 0; }
  observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'data-ack-stay', 'data-ack-stay-box'] });
  requestAnimationFrame(() => { frame = requestAnimationFrame(place); });
}
/** How long after his words the focus follows his new box's field when it is drawn anew. */
const KEEP_FIELD_MS = 3000;

/**
 * What a greyed card's row carries: its look (thread-ack-stay.css: what he could do on it takes no
 * pointer, what its words link to still opens) and when it leaves. It stays readable text (selected,
 * copied, found in the page); AckStayLabel takes its controls out of the keyboard's way, the links in
 * its words aside. Nothing for any other card.
 */
export function ackStayAttrs(m: AckStays, threadId: string): { 'data-ack-stay'?: ''; 'data-ack-until'?: string } {
  return cardGreyed(m, threadId) ? { 'data-ack-stay': '', 'data-ack-until': String(m.deadline) } : {};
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
  return cardGreyed(useContext(AckStayContext), threadId);
}

/** His choice on the card's decision is held greyed (the card whole, or its decision box): "Your reply is sent." stays out of it, the stay's word says it. */
export function useChoiceHeld(threadId: string): boolean {
  const m = useContext(AckStayContext);
  return cardGreyed(m, threadId) || boxGreyed(m, threadId, DECISION_BOX);
}

/** An approval drawn on a card (ThreadApprovals.tsx): what his answer on it greys when the card stays his. */
const APPROVAL_ROWS = '.approval-thread-box';
