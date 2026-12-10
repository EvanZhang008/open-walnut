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
import { listedForHim } from '@open-walnut/thread-view';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import { ICON_CHECK } from '@/components/common/Icons';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { HeardBox, LeaveSettle, OrgThreadsState, WriteOpts } from './useOrgThreads';
import { cardMoves, patchLeaves, type AckSeen, type LeaveHow } from './thread-left';
import { ackAnswersPatch } from './thread-card-ack';
import { ACK_WORD, APPROVED_WORD, DENIED_WORD, FOLLOWED_WORD, UNDO_WORD } from './stay-words';
import { armDeadline } from './stay-clock';
import { DECISION_BOX, NO_STAYS, approvalBox, dropStay, othersWait, choiceWord, boxFollowed, boxGreyed, boxPressAnswered, boxPressMoved, cardGreyed, choseWordOf, drawStays, refuseChoice, pressFiled, pressGone, refusePress, localPress, releaseBoxes, releaseIds, settleStays, snoozeHeld, stayAcked, stayBoxes, stayChose, stayFollowed, stayLastBox, staySnoozed, stayApproved, undoOf, undoStay, unreadAnswerLeft, type AckStays, type FiledPress } from './ack-stay';
import { noteReleased } from './ack-stay-release';
import { undoGone } from './thread-write-failure';
import { CARD_ROWS, ENTRY_ROWS } from './leave-motion-parts';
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
 * his Follow up and his Snooze too (which leave at once on the other lists): the new Threads screen's
 * old cards (request-view-old-cards.tsx), where the screen's rule is that nothing he does takes a card away.
 */
export interface AckStayOpts { every?: boolean }

/** `key`: what the list shows (a node); another one shown starts with none greyed. */
export function useAckStay(given: OrgThreadsState, key: string, opts?: AckStayOpts): AckStayList {
  const every = !!opts?.every;
  const on = useExperimental('threads_ack_stays');
  const [held, setHeld] = useState<{ key: string; m: AckStays }>({ key, m: NO_STAYS });
  if (held.key !== key) setHeld({ key, m: NO_STAYS });
  const base = on && held.key === key ? held.m : NO_STAYS;
  const live = given.threads;
  // The page's minute, only while a card is greyed (minute-clock.ts): what his view lists is read at it.
  const minute = useMinuteNow(base.stays.size > 0);
  // News on a greyed card takes it out of the set in this render (ack-stay.ts settleStays).
  const m = useMemo(() => (base.stays.size && live ? settleStays(base, live, new Set(listedForHim(live, minute).map((t) => t.id)), every) : base), [base, live, minute, every]);
  if (m !== base) setHeld({ key, m });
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
  useEffect(() => {
    if (m.deadline === null) return;
    const deadline = m.deadline;
    return armDeadline(deadline, (late) => {
      // Told first, so the close motion plays their leaving as one (ack-stay-release.ts); seen late,
      // they are simply gone, never a motion half run.
      if (!late) noteReleased(releaseIds(latest.current), releaseBoxes(latest.current));
      setHeld((h) => (h.m.deadline === deadline ? { key: h.key, m: NO_STAYS } : h));
    });
  }, [m.deadline]);

  const update = useLeanCallback(async (threadId: string, patch: OrgThreadPatch, card?: string, opts?: WriteOpts): Promise<boolean> => {
    const rows = drawStays(given.threads, latest.current) ?? [];
    const row = rows.find((t) => t.id === threadId);
    // Whether it takes the card is read on the list as it stands (a box he read earlier is read there), never on its picture.
    const now = given.threads?.find((t) => t.id === threadId);
    // The boxes greyed on it count as read there too: a press whose write the list has not shown yet
    // (two in one frame) still makes his last box the card's whole Acknowledge; one read already is skipped.
    const seen = patch.ack_answers ?? [];
    const stay = latest.current.stays.get(threadId);
    const before = stay && !stay.whole && seen.length ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
    const all = [...before, ...seen];
    const judged = before.length ? { ...patch, ...ackAnswersPatch(all) } : patch;
    const how = row && now && !opts?.quiet && patch.close !== 'dropped' ? patchLeaves(judged, now, given.threads ?? undefined) : undefined;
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
      setHeld((h) => ({ key: h.key, m: staySnoozed(h.m, row!, Date.now()) }));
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
    const onSaved = (t: OrgThread | undefined) => { moved = !!t && !!now && cardMoves(now, t, given.threads ?? undefined); owed = !!t && unreadAnswerLeft(t); onFiled(t); opts?.saved?.(t); };
    const keep = (t: OrgThread | undefined) => { onFiled(t); opts?.saved?.(t); };
    const told: WriteOpts | undefined = last ? { ...opts, held: true, skipped: onSkipped, saved: keep } : oneBox ? { ...opts, skipped: onSkipped, saved: onSaved } : whole || boxes ? { ...opts, saved: keep } : opts;
    const write = given.update(threadId, patch, whole || boxes || snooze ? undefined : card, told);
    // His Undo of this Snooze waits for it to be written (2026-12-10 review L4: an Unsnooze sent beside it raced it).
    if (snooze) snoozing.current.set(threadId, write);
    const ok = await write;
    if (snooze && snoozing.current.get(threadId) === write) snoozing.current.delete(threadId);
    if (snooze && !ok) setHeld((h) => ({ key: h.key, m: refuseChoice(h.m, threadId, wasStay, false) }));
    if ((whole || boxes) && !ok) setHeld((h) => ({ key: h.key, m: refusePress(h.m, threadId, boxes) }));
    else if (last) setHeld((h) => ({ key: h.key, m: boxPressAnswered(h.m, threadId, !none, Date.now()) }));
    else if (oneBox && moved && !none) setHeld((h) => ({ key: h.key, m: boxPressMoved(h.m, row!, owed, Date.now()) }));
    const record = ok && (whole || boxes) ? pressRecordOf(filed, boxes, none, Date.now()) : undefined;
    if (record) setHeld((h) => ({ key: h.key, m: pressFiled(h.m, threadId, record) }));
    return ok;
  }, [given.update, given.threads, every]);

  // His Follow up from one box's own field (threads_box_input): that box greys with "Followed up", one
  // timer, one release; never the card whole, also from its last box (ack-stay.ts stayFollowed): then
  // the card keeps its place, his new question live in it.
  const heard = useLeanCallback((threadId: string, saved?: OrgThread, words?: string, box?: HeardBox): void => {
    const seen = box?.seen;
    const row = seen ? (drawStays(given.threads, latest.current) ?? []).find((t) => t.id === threadId) : undefined;
    const now = given.threads?.find((t) => t.id === threadId);
    if (seen && row && now) {
      // The boxes greyed on it count as read there too, as for his Acknowledge (update above).
      const stay = latest.current.stays.get(threadId);
      const before = stay && !stay.whole ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
      const last = patchLeaves(ackAnswersPatch([...before, seen]), now, given.threads ?? undefined) === 'ack';
      // Never onward to a button (focusOnward is his Acknowledge's): a second Enter would acknowledge a box he may not have read.
      focusAfterWords(threadId);
      boxSeen.current.set(threadId, [...before, seen]);
      setHeld((h) => ({ key: h.key, m: stayFollowed(h.m, row, seen.id, Date.now(), last) }));
    }
    given.heard(threadId, saved, words, box);
  }, [given.heard, given.threads]);

  // His choice on a decision (a choice, a reply in its field, an answer): the card greys in place saying
  // what he chose, drawn from the row as the list shows it now (stayChose). The undo, for a write that did not go.
  const hold = useLeanCallback((threadId: string, how: LeaveHow, words?: string): (() => void) | undefined => {
    // His Follow up on a list that holds every press greys the card whole, as his reply on a decision does.
    const followUp = every && how === 'follow-up';
    if (!holdsChoice(how) && !followUp) return undefined;
    const row = (drawStays(given.threads, latest.current) ?? []).find((t) => t.id === threadId);
    if (!row) return undefined;
    // Another box on the card as drawn still waits for him: only the decision box greys (its row's own answers when it draws no boxes).
    const owed = !followUp && (othersWait(latest.current, threadId, drawnAcks.current.get(threadId)) ?? unreadAnswerLeft(row));
    focusOnward(threadId, owed ? ENTRY_ROWS : CARD_ROWS);
    if (!owed) boxSeen.current.delete(threadId);
    // The stay before his choice, put back as it was when the write did not go (refuseChoice).
    const was = latest.current.stays.get(threadId);
    setHeld((h) => ({ key: h.key, m: stayChose(h.m, row, Date.now(), choiceWord(row, how, words), owed) }));
    return () => setHeld((h) => ({ key: h.key, m: refuseChoice(h.m, threadId, was, owed) }));
  }, [given.threads, every]);

  // His answer to an approval on a card of a list that holds every press (ack-stay.ts stayApproved):
  // the card greys whole in place saying what he answered, drawn as at his press; with anything else on
  // it still his (`others`: another approval on it; its decision; a box or answer unread) only that
  // approval greys and the rest stays live (2026-12-10 review M1). Nothing goes to the thread's store.
  const approved = useLeanCallback((threadId: string, how: ApprovalPress, approvalId: string, others: boolean): (() => void) | undefined => {
    const now = latest.current;
    const row = (drawStays(given.threads, now) ?? []).find((t) => t.id === threadId);
    if (!row) return undefined;
    const s = now.stays.get(threadId);
    const choiceOpen = row.state === 'needs' && !row.closed && !s?.said;
    const owed = others || choiceOpen || (othersWait(now, threadId, drawnAcks.current.get(threadId)) ?? unreadAnswerLeft(row));
    focusOnward(threadId, owed ? APPROVAL_ROWS : CARD_ROWS);
    const box = approvalBox(approvalId);
    setHeld((h) => ({ key: h.key, m: stayApproved(h.m, row, Date.now(), approvalId, how === 'deny' ? DENIED_WORD : APPROVED_WORD, owed) }));
    return () => setHeld((h) => ({ key: h.key, m: owed ? refusePress(h.m, threadId, [box]) : refuseChoice(h.m, threadId, s, false) }));
  }, [given.threads]);

  // threads_leave_at_once: the store's mark draws the thread as the server files it on every other
  // surface at once; this list holds the card of his choice, never takes it away (no `card` passed on).
  const leave = useLeanCallback((threadId: string, how: LeaveHow, words?: string, card?: string): LeaveSettle => {
    const undo = hold(threadId, how, words);
    const settle = given.leave!(threadId, how, words, undo ? undefined : card);
    return (ok, saved, why) => { if (!ok) undo?.(); settle(ok, saved, why); };
  }, [given.leave, hold]);

  // His Undo on a greyed card or box: the server takes back that one press (thread-ack-undo.ts); only
  // once it answered does the grey go (undoStay), the row drawn as the server returned it, so nothing
  // flashes as read or gone meanwhile. A write that did not go keeps the grey, its failure said there.
  const undoing = useRef(new Set<string>());
  const undo = useLeanCallback(async (threadId: string, ackId?: string): Promise<void> => {
    const press = undoOf(latest.current, threadId, ackId);
    const key = `${threadId}\n${ackId ?? ''}`;
    const unsnooze = ackId === undefined && snoozeHeld(latest.current, threadId);
    if ((!press && !unsnooze) || undoing.current.has(key)) return;
    undoing.current.add(key);
    try {
      // His Undo of his Snooze (staySnoozed): the snooze taken off, then the card is live again in its place.
      if (unsnooze) {
        const out = snoozing.current.get(threadId);
        // The Snooze not written: nothing to take off, the card is back as it was (update's refusal did it).
        if (out && !(await out)) return;
        if (await given.update(threadId, { snooze: '' })) setHeld((h) => ({ key: h.key, m: dropStay(h.m, threadId) }));
        return;
      }
      if (!press) return;
      // A press the server read nothing of: nothing to take back there, the box goes back as the card drew it before.
      if (press.local) { setHeld((h) => ({ key: h.key, m: undoStay(h.m, threadId, press) })); return; }
      // Refused as too late: the grey stays, its failure said there, and no Undo key offers that press again.
      const failed = (err: unknown) => { if (undoGone(err)) setHeld((h) => ({ key: h.key, m: pressGone(h.m, threadId, press) })); };
      const ok = await given.update(threadId, { unack: { at: press.at, ...(press.boxes.length ? { boxes: [...press.boxes] } : {}) } }, undefined, { ...(ackId !== undefined ? { box: ackId } : {}), failed });
      if (ok) setHeld((h) => ({ key: h.key, m: undoStay(h.m, threadId, press) }));
    } finally { undoing.current.delete(key); }
  }, [given.update]);
  const undoKey = useLeanCallback((threadId: string, ackId?: string) => { void undo(threadId, ackId); }, [undo]);

  const state = useMemo<OrgThreadsState>(() => (on ? { ...given, threads: drawStays(given.threads, m), update, heard, hold, ...(every ? { approved } : {}), ...(given.leave ? { leave } : {}) } : given), [on, given, m, update, heard, hold, leave, every, approved]);
  const provide = (tree: ReactNode): ReactNode => (on ? <AckStayContext.Provider value={m}><AckStayDrawnContext.Provider value={noteDrawn}><AckStayDrawnOfContext.Provider value={drawnOf}><AckUndoContext.Provider value={undoKey}>{tree}</AckUndoContext.Provider></AckStayDrawnOfContext.Provider></AckStayDrawnContext.Provider></AckStayContext.Provider> : tree);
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

/** His acts on a card's decision that hold it greyed for the stay (stayChose). */
const holdsChoice = (how: LeaveHow): boolean => how === 'choice' || how === 'reply' || how === 'answer';

/**
 * The focus in the card or box he greys (its Acknowledge is hidden, which would drop the focus to the
 * page) goes on as his eyes do: from a box, to the next Acknowledge of a box still live in the same
 * card (else the one before it); else to the head of the next card he can act on in the list, else
 * the last one before it. Never scrolls. `rows`: what he greys.
 */
function focusOnward(threadId: string, rows: string): void {
  if (typeof document === 'undefined') return;
  const pressed = document.activeElement?.closest<HTMLElement>(rows);
  const card = pressed?.closest<HTMLElement>(CARD_ROWS);
  if (!pressed || !card || card.dataset.threadId !== threadId) return;
  focusOnwardFrom(pressed, card, { keys: BOX_KEYS, list: '[data-testid=org-threads]', cards: CARD_ROWS, head: '[data-testid=org-thread-head]' });
}

/** Where focusOnwardFrom looks: the keys inside a card, the list around it, its cards and the head each card is entered by. */
export interface FocusOnward { keys: string; list: string; cards: string; head: string }

/**
 * The focus's way on from `pressed` (a box or a whole card he greyed, inside `card`), the one rule of
 * every screen that greys what he pressed (the new Threads screen too, request-view-cards.tsx): the
 * next live key in the same card, else the head of the next card he can act on, else the last before.
 * Never to a greyed key (a second Enter would act on what he did not see), never a scroll.
 */
export function focusOnwardFrom(pressed: HTMLElement, card: HTMLElement, o: FocusOnward): void {
  if (pressed !== card) {
    const keys = Array.from(card.querySelectorAll<HTMLElement>(o.keys)).filter((k) => !pressed.contains(k) && !k.closest('[data-ack-stay-box]'));
    const key = keys.find((k) => pressed.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) ?? keys.at(-1);
    if (key) { key.focus({ preventScroll: true }); return; }
  }
  const live = Array.from(card.closest(o.list)?.querySelectorAll<HTMLElement>(o.cards) ?? []).filter((c) => c !== card && !card.contains(c) && !c.hasAttribute('data-ack-stay'));
  const next = live.find((c) => card.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) ?? live.at(-1);
  next?.querySelector<HTMLElement>(o.head)?.focus({ preventScroll: true });
}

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
 * What a greyed card's row carries: its look (thread-ack-stay.css: its controls take no pointer) and
 * when it leaves. It stays readable text (selected, copied, found in the page); AckStayLabel takes
 * its controls out of the keyboard's way. Nothing for any other card.
 */
export function ackStayAttrs(m: AckStays, threadId: string): { 'data-ack-stay'?: ''; 'data-ack-until'?: string } {
  return cardGreyed(m, threadId) ? { 'data-ack-stay': '', 'data-ack-until': String(m.deadline) } : {};
}

/**
 * A box of a card (an answer with its own Acknowledge) he acknowledged while the card stays for him:
 * what its row carries (the look of a greyed card, thread-ack-stay.css), and its "Acknowledged"
 * where its Acknowledge was. Nothing for any other box, nor for a box of a card greyed whole.
 */
export function useBoxStay(threadId: string, ackId: string | undefined, at?: string): { attrs: { 'data-ack-stay-box'?: ''; 'data-ack-until'?: string }; label: ReactNode; on: boolean } {
  const m = useContext(AckStayContext);
  const on = boxGreyed(m, threadId, ackId, at);
  // Read by his Follow up from its own field, not its Acknowledge: it says so.
  const word = choseWordOf(m, threadId, ackId) ?? (boxFollowed(m, threadId, ackId) ? FOLLOWED_WORD : ACK_WORD);
  const undo = useContext(AckUndoContext);
  const can = on && !!undo && !!undoOf(m, threadId, ackId);
  return {
    attrs: on ? { 'data-ack-stay-box': '', 'data-ack-until': String(m.deadline) } : {},
    label: <StayLabel on={on} scope={ENTRY_ROWS} place="end" word={word} {...(can ? { undo: () => undo!(threadId, ackId) } : {})} />,
    on,
  };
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

/** A box's own Acknowledge. */
const BOX_KEYS = '[data-testid="org-thread-entry-ack"]';

/** What he could act on in a card: none of it works while the card is greyed. */
const CONTROLS = 'a[href], button, input, select, textarea, summary, [contenteditable], [tabindex]';
/** What still works on a greyed card: the stay's own label (its Undo), and a key marked live (a greyed reply card's Reply, request-view-cards.tsx). */
const STAY_LIVE = '.thread-ack-stay-label, [data-stay-live]';

/**
 * Its controls out of the keyboard's way and closed to a click while `card` is greyed (a click a
 * screen reader sends included), each put back as it was when it is not. The returned undo does it.
 */
function quietControls(card: HTMLElement): () => void {
  const was = new Map<HTMLElement, { tab: string | null; off: string | null }>();
  for (const el of Array.from(card.querySelectorAll<HTMLElement>(CONTROLS))) {
    if (el.closest(STAY_LIVE)) continue;
    was.set(el, { tab: el.getAttribute('tabindex'), off: el.getAttribute('aria-disabled') });
    el.setAttribute('tabindex', '-1');
    el.setAttribute('aria-disabled', 'true');
  }
  const refuse = (e: Event) => {
    // The stay's own label (its Undo) is the one thing in it that works.
    if (!(e.target instanceof Element) || !e.target.closest(CONTROLS) || e.target.closest(STAY_LIVE)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  card.addEventListener('click', refuse, true);
  return () => {
    card.removeEventListener('click', refuse, true);
    for (const [el, w] of was) {
      if (w.tab === null) el.removeAttribute('tabindex'); else el.setAttribute('tabindex', w.tab);
      if (w.off === null) el.removeAttribute('aria-disabled'); else el.setAttribute('aria-disabled', w.off);
    }
  };
}

/**
 * A greyed card's "Acknowledged", drawn first in its row of controls (hidden with its room kept), at
 * the row's start. A screen reader hears it once, as a status. While it is drawn the card's controls
 * take no focus and no click (quietControls). Null for any other card.
 */
export function AckStayLabel({ m, threadId }: { m: AckStays; threadId: string }) {
  const undo = useContext(AckUndoContext);
  const can = !!undo && (!!undoOf(m, threadId) || snoozeHeld(m, threadId));
  return <StayLabel on={cardGreyed(m, threadId)} scope={CARD_ROWS} place="start" word={choseWordOf(m, threadId) ?? ACK_WORD} {...(can ? { undo: () => undo!(threadId) } : {})} />;
}

/**
 * Where a decision's choices are drawn (thread-decision-box.tsx): what he chose, while the card is
 * greyed whole (AckStayLabel) or only its decision box is (the box's label). Null while it is live.
 */
export function DecisionStayLabel({ threadId }: { threadId: string }) {
  const m = useContext(AckStayContext);
  if (cardGreyed(m, threadId)) return <AckStayLabel m={m} threadId={threadId} />;
  const word = choseWordOf(m, threadId, DECISION_BOX);
  return <StayLabel on={boxGreyed(m, threadId, DECISION_BOX)} scope={ENTRY_ROWS} place="start" {...(word ? { word } : {})} />;
}

/**
 * "Acknowledged" while `on`, drawn in the row of controls it stands in for (a card's, or a box's
 * foot where its Acknowledge is) and placed there by the layout (thread-ack-stay.css: at the row's
 * start, or at its end over the hidden Acknowledge), so it moves with the row when the list is
 * resized. The controls of the card or box around it (`scope`) take no focus and no click meanwhile.
 * The new Threads screen's greyed reply cards say theirs with it too (request-view-cards.tsx).
 */
export function StayLabel({ on, scope, place, word = ACK_WORD, undo }: { on: boolean; scope: string; place: 'start' | 'end'; word?: string; undo?: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = ref.current?.closest<HTMLElement>(scope);
    return host ? quietControls(host) : undefined;
  }, [on, scope]);
  if (!on) return null;
  const label = <span ref={undo ? undefined : ref} className={`thread-ack-stay-label is-${place}`} data-testid="thread-ack-stay-label" role="status">{ICON_CHECK}{word}</span>;
  if (!undo) return label;
  // His Undo of the press that greyed it, beside the word, on the side away from the row's edge: the one
  // key in it that works (quietControls lets the label's own through). The word keeps its place.
  const key = <button type="button" className="btn btn-sm thread-ack-stay-undo" data-testid="thread-ack-stay-undo" onClick={undo}>{UNDO_WORD}</button>;
  return <span ref={ref} className={`thread-ack-stay-label is-slot is-${place}`} data-testid="thread-ack-stay-slot">{place === 'end' ? <>{key}{label}</> : <>{label}{key}</>}</span>;
}

/** A box row's "Acknowledged", for the place of its Acknowledge further in (BoxStaySlot). */
export const BoxStayLabelContext = createContext<ReactNode>(null);

/** Where a box row's Acknowledge is drawn: its "Acknowledged" while the row is greyed (useBoxStay). */
export function BoxStaySlot() {
  return <>{useContext(BoxStayLabelContext)}</>;
}


