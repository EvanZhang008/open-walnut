/**
 * What a greyed card or box says where its controls were ("Acknowledged", what was chosen, with its
 * Undo), and the quiet it puts on the controls around it while it is drawn: the label UI of a list
 * that greys (useAckStay.tsx holds the list's model and the presses; ack-stay.ts the model itself).
 */
import { Fragment, createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react';
import { ICON_CHECK } from '@/components/common/Icons';
import { ACK_WORD, CHOSE_WORD, CLEAR_ALL_PARTS, FOLDED_WORD, REPLIED_WORD, NO_UNDO_WORDS, UNDONE_WORD, UNDO_WORD, clearAllName } from './stay-words';
import { DECISION_BOX, boxFollowed, answersDecision, boxGreyed, cardGreyed, cardLabelBox, choseWordOf, foldHeld, endsAt, headSaysStay, lastPress, pressFinal, pressNaming, readBefore, readBy, snoozeHeld, takenBy, undoOf, type AckStays } from './ack-stay';
import { CARD_ROWS, ENTRY_ROWS } from './leave-motion-parts';
import { boxAround, DECISION_ROWS } from './leave-motion-names';
import { AckTakeBackContext, AckUndoContext, StayWritersContext, useStayClear } from './useAckStay';
import { useAckStaysFor, useAckStaysOf } from './ack-stay-store';
import type { StayClear } from './ack-stay-release';
import { typedOf } from './stay-sent';
import { StayRing } from './stay-ring';
import { goneKey, goneShort, goneWords } from './gone-stay';
import { useAckWaits } from './ack-grace';
import { useAtWork } from './at-work-hooks';
import { useOpenThread } from './open-thread';
import { openThreadHere } from '@/utils/thread-open-here';
import { useOtherWriter } from './thread-opener-from';
import { useMinuteNow } from '@/utils/minute-clock';
import type { OrgThread } from '@/api/org-threads';
import { STAY_GREYED, STAY_LIVE_SELECTOR, STAY_QUIET_SELECTOR } from '@/utils/stay-live';
import { outOfView, placeAtPress, type StayPresses } from './stay-press-place';
import { LIVE_FIELD, clearOfFields } from './stay-label-clear';
import { useKeysBelow } from './keys-below';
import { ToolsInHead, useLightCard } from './light-card';
import { useExperimental } from '@/hooks/useExperimental';
import { focusLabel, ownLabelIn } from './ack-stay-focus';

/** The boxes drawn with no card around them (ThreadTimeList.tsx): what greys the card whole greys each of them, and each says so itself. */
export const BoxAloneContext = createContext(false);

/**
 * How many messages his last press in this list named, where this card, or this box of it, is the one it greyed; 0 for an
 * earlier press: its word stays in its row, and Undo and Clear all stand with the last one alone (threads_request_response).
 * His Undo of that one gives them back to the press before it. A box drawn with no card around it (Time by conversation) keeps
 * the keys of its own press, whatever he pressed since (2026-12-25: the Undo of one took the others' Undo away).
 */
export function useLastHere(threadId: string, ackId?: string): number {
  const one = useExperimental('threads_request_response');
  const alone = useContext(BoxAloneContext) && ackId !== undefined;
  return useAckStaysOf((m) => {
    if (!(cardGreyed(m, threadId) || boxGreyed(m, threadId, ackId))) return 1;
    // A card of plain messages: once the last press greyed it whole, its foot has the keys, and an earlier press its word.
    if (!one) return !alone && readBefore(m, threadId, ackId) ? 0 : 1;
    if (alone) return readBy(pressNaming(m, threadId, ackId)) || 1;
    // Nothing of it greyed: the same answer at every press, so no press on another card draws this one.
    const last = lastPress(m);
    if (!last) return 1;
    if (last.id !== threadId) return 0;
    if (cardGreyed(m, threadId)) return readBefore(m, threadId, ackId) ? 0 : 1;
    return ackId === undefined ? 1 : last.boxes.includes(ackId) ? readBy(last.boxes) : 0;
  });
}

/**
 * A box of a card (an answer with its own Acknowledge) he acknowledged while the card stays for him:
 * what its row carries (the look of a greyed card, thread-ack-stay.css), and its "Acknowledged"
 * where its Acknowledge was. Nothing for any other box, nor for a box of a card greyed whole, but one an
 * earlier press of his read (readBefore: its word stays at it, by conversation its own Undo too) and the
 * box whose Acknowledge greyed it (cardLabelBox): the card's label, with the card's Undo, stands there.
 * Either label offers his Clear all beside its Undo, as every stay's label does, so a list whose only
 * greyed thing is one box still has the key. It fits the foot at every width because the label is in
 * the foot's flow there and its word gives way to its check mark (thread-ack-stay.css, "A box's foot").
 */
export function useBoxStay(threadId: string, ackId: string | undefined, at?: string, rows: string = ENTRY_ROWS): { attrs: Partial<typeof STAY_GREYED> & { 'data-ack-until'?: string }; label: ReactNode; /** Takes the press that greyed it back, and what that press named: for a place that draws an Undo of its own (thread-light-answer.tsx). */ undo?: { run: () => void; boxes: readonly string[] }; on: boolean; followed: boolean; /** useLastHere of it: 0, its label is its word alone. */ last: number; /** The last message its press named (endsAt). */ end?: string; /** The card is greyed whole, and its label stands at this box. */ whole?: true } {
  // Only a box the stay greys, or whose label is the card's, reads the stay: the others draw nothing as each press moves its end.
  const alone = useContext(BoxAloneContext) && !!ackId;
  const mine = useAckStaysOf((all) => (alone && cardGreyed(all, threadId)) || readBefore(all, threadId, ackId) || boxGreyed(all, threadId, ackId, at) || (!!ackId && cardLabelBox(all, threadId) === ackId));
  const m = useAckStaysFor(mine ? threadId : '');
  const on = boxGreyed(m, threadId, ackId, at);
  // Read by his Follow up from its own field, not its Acknowledge: it says so.
  const followed = boxFollowed(m, threadId, ackId);
  const word = choseWordOf(m, threadId, ackId) ?? (followed ? REPLIED_WORD : ACK_WORD);
  const last = useLastHere(threadId, ackId);
  const undo = useContext(AckUndoContext);
  const took = on && undo ? undoOf(m, threadId, ackId) : undefined, can = !!took;
  if ((alone && cardGreyed(m, threadId)) || readBefore(m, threadId, ackId)) {
    // Each box its own Undo: the press that greyed it, whichever came last on the thread.
    const press = undo ? undoOf(m, threadId, ackId, true) : undefined, card = !!press;
    return {
      ...(press ? { undo: { run: () => undo!(threadId, ackId), boxes: press.boxes } } : {}),
      attrs: alone ? { ...STAY_GREYED, 'data-ack-until': String(m.deadline) } : {}, on: true, followed, last, whole: true,
      label: <BoxStayLabel threadId={threadId} scope={alone ? ENTRY_ROWS : rows} last={last} word={stayWordOf(m, threadId)} {...(card ? { undo: () => undo!(threadId, ackId) } : {})} />,
    };
  }
  if (!!ackId && cardLabelBox(m, threadId) === ackId) {
    const press = undo ? undoOf(m, threadId) : undefined, card = !!press;
    return { ...(press ? { undo: { run: () => undo!(threadId), boxes: press.boxes } } : {}), attrs: {}, label: <BoxStayLabel threadId={threadId} scope={CARD_ROWS} last={last} {...(card ? { undo: () => undo!(threadId) } : {})} />, on: false, followed, last, whole: true };
  }
  return {
    ...(took ? { undo: { run: () => undo!(threadId, ackId), boxes: took.boxes } } : {}),
    attrs: on ? { ...STAY_GREYED, 'data-ack-until': String(m.deadline) } : {},
    label: on ? <BoxStayLabel threadId={threadId} scope={rows} last={last} word={word} final={!can && ackId !== undefined && pressFinal(m, threadId, ackId)} {...(can ? { undo: () => undo!(threadId, ackId) } : {})} /> : null,
    on,
    followed,
    last,
    end: on ? endsAt(m, threadId, ackId!) : undefined,
  };
}

/** A greyed box's label. It alone reads the list's Clear all, which changes at each of his presses: a box not greyed, or whose keys went to a later press, draws nothing for it. */
function BoxStayLabel({ last = 1, undo, final = false, ...props }: { threadId: string; scope: string; word?: string; final?: boolean; undo?: () => void; last?: number }) {
  const clear = useStayClear(!!last);
  return <StayLabel on place="end" clear={clear} final={!!last && final} {...(last && undo ? { undo } : {})} {...props} />;
}

/** The word a card greyed whole says of his press: what he chose, snoozed, followed up or folded, else "Acknowledged". Pure. */
export const stayWordOf = (m: AckStays, threadId: string): string => choseWordOf(m, threadId) ?? ACK_WORD;
/** Undo takes the press that greyed the card whole back (an Acknowledge or choice filed, a Snooze, an x). Pure. */
export const stayUndoable = (m: AckStays, threadId: string): boolean => !!undoOf(m, threadId) || snoozeHeld(m, threadId) || foldHeld(m, threadId);

/**
 * A greyed card drawn as its one line (thread-fold.tsx ThreadFoldedItem: an Acknowledge folded it, or
 * the Tree draws every card as its line): what its card says of the stay, in that line. The word and
 * the Undo are the card's own (stayWordOf, stayUndoable, as AckStayLabel reads them; a card another's
 * write took says who did what, with its one key: GoneLabel), so a row never says less than the card it stands for:
 * a card snoozed in the List must not read as a plain "Needs you" row in the Tree.
 * The line has a Show of its own (to the card, in the List from a row of the Tree): a card that went elsewhere says
 * so in its words alone on its line (GoneLabel `wordsOnly`), in both views.
 */
export function FoldedStayLabel({ threadId }: { threadId: string }) {
  const m = useAckStaysFor(threadId);
  const undo = useContext(AckUndoContext);
  const gone = m.stays.get(threadId)?.gone;
  if (gone) return <GoneLabel threadId={threadId} gone={gone} place="end" wordsOnly />;
  const can = !!undo && stayUndoable(m, threadId);
  return <BoxStayLabel threadId={threadId} scope={CARD_ROWS} word={stayWordOf(m, threadId)} final={!can && pressFinal(m, threadId)} {...(can ? { undo: () => undo!(threadId) } : {})} />;
}

/** What he could act on in a card: what he could DO on it is gone while the card is greyed. */
const CONTROLS = 'a[href], button, input, select, textarea, summary, [contenteditable], [tabindex]';
/**
 * What still works on a greyed card: the stay's own label (its Undo), a key marked live (the chat
 * card's title and Reply), a message in a greyed box he has not read (EachResponse.tsx: his press was on
 * another part of it, and its Acknowledge stood there turned off; a question beside the answer he read in a Request that
 * stands for it, too), and its words, whose
 * renderers mark their root live (utils/stay-live.ts), less a part of them marked quiet (it writes).
 */
const STAY_LIVE = `.thread-ack-stay-label, .org-thread:not([data-ack-stay]) .org-request-asked [data-needs-him], [data-ack-stay-box] [data-needs-him], ${STAY_LIVE_SELECTOR}`;
const isLive = (el: Element): boolean => !!el.closest(STAY_LIVE) && !el.closest(STAY_QUIET_SELECTOR) && !replyOff(el);
/**
 * A question that waits on him inside a box whose words he acknowledged (a Request draws it in the box of the answer that came after
 * it): his press read those words and answered no question, so its choices stay his to press (2026-12-31: they were off for the
 * whole minute, with nothing else on the card to do). Its own label turns them off once he answered it.
 */
const asksStill = (el: Element, card: HTMLElement): boolean => {
  const asked = card.matches('.org-thread-box') ? el.closest('[data-decision-box]') : null;
  return !!asked && asked !== card && card.contains(asked) && !asked.matches('[data-ack-stay-box]') && !replyOff(el);
};
/**
 * A reply place of a card another's write took (gone-stay.ts): off, the card's one key takes it back first. On a
 * card the user acknowledged it stays usable, and so does a field the user is writing in.
 */
const replyOff = (el: Element): boolean => {
  const place = el.closest('[data-ack-gone] :is(.org-thread-follow, .org-answer-words, .org-thread-box-reply-key)');
  return !!place && !place.contains(document.activeElement);
};

/** A control that is off, as it was before, and every greyed card or box that holds it off. */
interface Quieted { tab: string | null; off: string | null; by: Set<object> }
const quieted = new WeakMap<HTMLElement, Quieted>();
const putBack = (el: HTMLElement, w: Quieted): void => {
  quieted.delete(el);
  if (w.tab === null) el.removeAttribute('tabindex'); else el.setAttribute('tabindex', w.tab);
  if (w.off === null) el.removeAttribute('aria-disabled'); else el.setAttribute('aria-disabled', w.off);
};

/**
 * Its controls out of the keyboard's way and closed to a click while `card` is greyed (a click a
 * screen reader sends included), each put back as it was when it is not; what is live (isLive: a
 * link in its words, say) is left as it is. The returned undo does it. Two labels can quiet one control (a box's own and
 * its card's, two in one box): what it was is kept once for all of them, and the last to let go puts it back. Each with
 * a copy of its own, the second took the first one's "off" for how the control was, and an Undo left the card dead.
 */
function quietControls(card: HTMLElement): () => void {
  const me = {}, mine = new Set<HTMLElement>(), live = (el: Element): boolean => isLive(el) || asksStill(el, card);
  const letGo = (el: HTMLElement): void => { const w = quieted.get(el); if (w?.by.delete(me) && !w.by.size) putBack(el, w); };
  const quiet = () => {
    for (const el of Array.from(card.querySelectorAll<HTMLElement>(CONTROLS))) {
      // One that turns live during the stay (another option of what he picked) works from then on.
      // Live to this one alone (asksStill), it stays off while another holds it.
      if (live(el)) { letGo(el); continue; }
      const w = quieted.get(el);
      if (w) w.by.add(me); else quieted.set(el, { tab: el.getAttribute('tabindex'), off: el.getAttribute('aria-disabled'), by: new Set([me]) });
      mine.add(el);
      // Written only when it differs: a key React drew again in place with its own props is quieted
      // again, and this write is no change the watch below hears twice.
      if (el.getAttribute('tabindex') !== '-1') el.setAttribute('tabindex', '-1');
      // aria-disabled passes to every focusable inside it (ARIA), so a quiet key holding a live one (his
      // bubble, a link in his words) is not marked: the link would read as off. It still takes no focus
      // and its own click is refused below.
      const holdsLive = Array.from(el.querySelectorAll(CONTROLS)).some(live);
      if (!holdsLive && el.getAttribute('aria-disabled') !== 'true') el.setAttribute('aria-disabled', 'true');
    }
  };
  quiet();
  // The greyed card draws its live row (D1, 2026-12-11): a key that comes with news during the stay is
  // quieted as it comes, so none in it ever looks or works as pressable (the off look: thread-ack-stay.css).
  const watch = typeof MutationObserver === 'undefined' ? null : new MutationObserver(quiet);
  // Its attributes too (review r2 nit): a key React rewrites in place would come back as a tab stop.
  watch?.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ['tabindex', 'aria-disabled', 'data-stay-live'] });
  const refuse = (e: Event) => {
    // Judged by the control the click lands on, the nearest: a link in his words inside a bubble
    // that shows the message takes the click, the bubble around it does not.
    const control = e.target instanceof Element ? e.target.closest(CONTROLS) : null;
    if (!control || live(control)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  card.addEventListener('click', refuse, true);
  return () => {
    watch?.disconnect();
    card.removeEventListener('click', refuse, true);
    for (const el of mine) letGo(el);
  };
}

/**
 * A greyed card's "Acknowledged", drawn first in its row of controls (hidden with its room kept), at
 * the row's start. A screen reader hears it once, as a status. While it is drawn the card's controls
 * take no focus and no click (quietControls). Null for any other card.
 */
export function AckStayLabel({ m, threadId, place = 'start' }: { m: AckStays; threadId: string; place?: 'start' | 'end' }) {
  const undo = useContext(AckUndoContext);
  const last = useLastHere(threadId), clear = useStayClear(!!last && cardGreyed(m, threadId));
  // His Acknowledge of its decision has not gone yet (ack-grace.ts): its Undo stays till it does, whatever he presses meanwhile.
  const waits = useAckWaits(threadId);
  // Another's write took it: what happened to it, where his own word would stand.
  const gone = m.stays.get(threadId)?.gone;
  if (gone) return <GoneLabel threadId={threadId} gone={gone} place={place} />;
  // Greyed whole by a box's Acknowledge: the card's label stands in that box (useBoxStay); held by his
  // typed reply: its label stands in the tools row (CardStayTools), not here.
  if (cardLabelBox(m, threadId) || (cardGreyed(m, threadId) && typedOf(m, threadId))) return null;
  // Greyed by his x: its label stands where the x was (FoldStayHead), never in the row.
  if (cardGreyed(m, threadId) && foldHeld(m, threadId)) return null;
  const can = !!undo && (stayUndoable(m, threadId) || (waits && answersDecision(m.stays.get(threadId))));
  if (undoneLive(m, threadId)) return <UndoneWord />;
  return <StayLabel threadId={threadId} on={cardGreyed(m, threadId)} scope={CARD_ROWS} place={place} word={stayWordOf(m, threadId)} clear={clear} final={!!last && !can && pressFinal(m, threadId)} {...((last || waits) && can ? { undo: () => undo!(threadId) } : {})} />;
}

/** The stay label of a list's card, read from the store its data-ack-stay reads (ack-stay-store.tsx), so the two are drawn in one commit. */
export function CardStayLabel({ threadId }: { threadId: string }) {
  return <AckStayLabel m={useAckStaysFor(threadId)} threadId={threadId} />;
}

/**
 * What a card another's write took out of the list says while it stays greyed (gone-stay.ts): who did what
 * and where it went, with its one key (Reopen, Unsnooze, Show). Drawn where the card's own label stands on
 * every surface (AckStayLabel): a row of its own would be hidden in the card above a chat with little room.
 * No Clear all beside a key of its own: there it would cut the words to a few at the side rail's narrowest width;
 * an acknowledged card in the same list offers it, and it lets this one go too.
 * A card with no key of its own (the node moved it on: nothing to take back) offers Clear all itself: with the Clear
 * all key no clock lets it go, so a list whose only greyed card it is must hold the key.
 */
function GoneLabel({ threadId, gone, place, wordsOnly = false }: { threadId: string; gone: OrgThread; place: 'start' | 'end'; wordsOnly?: boolean }) {
  const given = useContext(StayWritersContext);
  const row = useAckStaysFor(threadId).stays.get(threadId)?.row, listClear = useStayClear();
  // The task that wrote, by its own name where the list was not given it (the card above a chat knows its own task alone).
  const now = useMinuteNow(true);
  const by = takenBy(gone, now);
  const title = useOtherWriter(by, given.node);
  const writers = title && by ? { ...given, tasks: [...(given.tasks ?? []), { id: by.slice('task:'.length), title }] } : given;
  // The group its line names is the one its list draws it in: read with the list's working tasks and backing node.
  const groups = { working: useAtWork(), node: given.backing };
  const takeBack = useContext(AckTakeBackContext);
  const openThread = useOpenThread();
  // `wordsOnly` (a card's one line, in the List or as its row in the Tree): no key that goes where the thread went. The line has one key named Show, its own, which
  // shows this card, and that card has the key (2026-12-23: a moved or merged row had two keys both named Show).
  // A key that takes the write back (Reopen, Unsnooze) is another name and stays.
  const found = goneKey(gone, now);
  const key = wordsOnly && found && 'to' in found ? null : found;
  const press = (from: HTMLElement): void => {
    if (!key) return;
    if ('back' in key) { takeBack?.(threadId); return; }
    // In this list where the thread lives on its own node, else in the place he clicked, else where it is kept (open-thread.ts).
    const node = key.to.task ?? writers.node;
    const here = node === writers.node;
    if (node && (here || !openThreadHere(key.to.id, from))) openThread(node, key.to.id, here ? node : undefined);
  };
  // A card's one line is one line at every width: narrow, it says the one word of what happened, the sentence being its label's hover and name.
  return <StayLabel threadId={threadId} on scope={CARD_ROWS} place={place} word={goneWords(gone, writers, now, row, groups)} {...(wordsOnly ? { short: goneShort(gone, now, row, groups) } : {})} went clear={found ? null : listClear} {...(key ? { act: { word: key.word, press } } : {})} />;
}

/** The same on a card with no label of its own for his press: an old card answered by a letter's or a choice's own keys (OrgThreads.tsx). Null for any other stay. */
export function GoneStayLabel({ threadId }: { threadId: string }) {
  const gone = useAckStaysFor(threadId).stays.get(threadId)?.gone;
  return gone ? <GoneLabel threadId={threadId} gone={gone} place="start" /> : null;
}

/** His Undo took the press greying `threadId` whole back and the card is live again (ack-stay-place.ts placeAfterUndo `undone`). Pure. */
export const undoneLive = (m: AckStays, threadId: string): boolean => !cardGreyed(m, threadId) && !!m.stays.get(threadId)?.undone;

/**
 * "Undone", where the card's label stood once his Undo took (undoneLive): said to a screen reader, nothing
 * drawn (D4: no word, no key moves). Every place a card's own label is drawn draws it (AckStayLabel,
 * DecisionStayLabel, stay-said.tsx HeldField), so the focus his Undo key held stays in that card (ack-stay-focus.ts focusOwnLabel).
 */
export function UndoneWord() {
  return <StayWord className="thread-stay-undone" testId="thread-stay-undone">{UNDONE_WORD}</StayWord>;
}

/**
 * Where a decision's choices are drawn (thread-decision-box.tsx): what he chose, while the card is
 * greyed whole (AckStayLabel) or only its decision box is (the box's label). Null while it is live.
 * `place`: `end` in the decision's last row, where its status and keys are (threads_keys_below); else at the start of its choices. */
export function DecisionStayLabel({ threadId, place = 'start' }: { threadId: string; place?: 'start' | 'end' }) {
  const m = useAckStaysFor(threadId);
  const last = useLastHere(threadId, DECISION_BOX), clear = useStayClear(!!last && boxGreyed(m, threadId, DECISION_BOX));
  const undo = useContext(AckUndoContext), waits = useAckWaits(threadId);
  const alone = useContext(BoxAloneContext), headed = useContext(ToolsInHead);
  // Drawn with no card around it (ThreadTimeList.tsx) there is no tools row, so what CardStayTools says there is said here.
  if (alone && cardGreyed(m, threadId) && typedOf(m, threadId)) return <TypedStayLabel m={m} threadId={threadId} place={place} />;
  // Put aside, or taken by another's write, the lighter card's head says so with its one key: not a second time here.
  if (headed && headSaysStay(m, threadId)) return null;
  if (cardGreyed(m, threadId)) return <AckStayLabel m={m} threadId={threadId} place={place} />;
  // His Undo of the whole card took: its one label says so, as AckStayLabel does (a decision's card draws no other).
  if (undoneLive(m, threadId) && !boxGreyed(m, threadId, DECISION_BOX)) return <UndoneWord />;
  const word = choseWordOf(m, threadId, DECISION_BOX);
  const can = waits && !!undo && !!word;
  return <StayLabel threadId={threadId} on={boxGreyed(m, threadId, DECISION_BOX)} scope={ENTRY_ROWS} roots={DECISION_ROOTS} place={place} clear={clear} final={!!last && !can && pressFinal(m, threadId, DECISION_BOX)} {...(word ? { word } : {})} {...(can ? { undo: () => undo(threadId, DECISION_BOX) } : {})} />;
}

/** A decision's label at his press: in its box's slot, else (a card not drawn as boxes: thread-card-answer.tsx) the card's (review ov6 r2 m4). */
const DECISION_ROOTS = [DECISION_ROWS, CARD_ROWS] as const;

/**
 * "Acknowledged" while `on`, drawn in the row of controls it stands in for (a card's, or a box's
 * foot where its Acknowledge is) and placed there by the layout (thread-ack-stay.css: at the row's
 * start, or at a box's foot's end in the place of its Acknowledge), so it moves with the row when the list is
 * resized. The controls of the card or box around it (`scope`) take no focus and no click meanwhile;
 * what its words link to still opens (quietControls isLive).
 * `clear`: his Clear all of the list's greyed cards (threads_ack_clear), after Undo, on the side away
 * from the row's edge, so Undo keeps its place; every caller passes its list's (null: none drawn).
 * In a list that keeps the stay's keys in sight (StayKeysInViewContext): `final` (a press no Undo takes
 * back: ack-stay-place.ts pressFinal) says so in words where the Undo would be, and nothing scrolls the
 * list for the stay: a label its place draws out of his view is drawn where his press was, in the slot
 * of the root of the card or box it greys (`scope`, AtPressRoot), a plain child of that root, absolutely,
 * as FoldStayHead is drawn at the card's top, so the grey is an overlay and the card's layout does not
 * change (stay-press-place.ts placeAtPress). Never a portal: React takes a portal's children out of
 * the card as the card goes, before the close motion copies it, so the copy would leave without it.
 * `head`: at the card's top right, where his x was (FoldStayHead). `roots`: the roots whose slot it is drawn in,
 * the first drawn around it (default: `scope`'s). A label with none around it there is marked `data-stay-rootless`,
 * a fault the stay look guard notes (tests/e2e/browser/stay-look-guard.ts), so a decision box needs one too.
 * The label is one element whether its keys are drawn or not, and carries the focus it holds into the slot, so
 * the focus on it (ack-stay-focus.ts focusOwnLabel) is never dropped to the page by a redraw.
 */
export function StayLabel({ threadId, on, scope, within, roots, place, word = ACK_WORD, short, undo, act, went = false, clear, final = false }: { /** The card whose stay it says; none: a label of no list, whose grey no minute ends. */ threadId?: string; on: boolean; scope: string; /** The one part of `scope` the label quiets, when it greys that part alone and stands outside it (a decision's box, its word in the card's tools row): the rest of the card stays live. */ within?: string; roots?: readonly string[]; place: 'start' | 'end' | 'tools' | 'head'; word?: string; /** `went`: the one word drawn in its place where a row has no room for the sentence (thread-keys-below.css); the sentence stays the label's name. */ short?: string; undo?: () => void; act?: { word: string; press: (from: HTMLElement) => void }; went?: boolean; clear: StayClear | null | undefined; final?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const presses = useContext(StayKeysInViewContext), light = useLightCard();
  useLayoutEffect(() => {
    // A decision drawn with no card around it (the chat's, a conversation's): its own box.
    const around = boxAround(ref.current, scope);
    const host = within ? around?.querySelector<HTMLElement>(within) : around;
    return host ? quietControls(host) : undefined;
  }, [on, scope, within]);
  // A press no Undo takes back says so in words where the Undo would be.
  const noted = !!presses && final && !undo && !act;
  // Drawn as a slot of keys, or as its word alone, in one element either way (draw).
  const keyed = !!(undo || act || clear || noted);
  // Once its usual place is out of his view: drawn in the slot of the root of the card or box it greys (AtPressRoot), at his press.
  const slots = useContext(AtPressSlotsContext);
  const root = (roots ?? [scope]).find((r) => !!slots[r]) ?? roots?.[0] ?? scope;
  const slot = slots[root];
  const id = useId();
  const [moved, setMoved] = useState(false);
  // The label as the slot draws it (a callback ref: the slot draws it after this label's own effects ran).
  const [at, setAt] = useState<HTMLSpanElement | null>(null);
  const atPress = on && !!presses && !!slot;
  if (!atPress && moved) setMoved(false);
  // The render that moves it into the slot, while the label in place still stands: whether it holds the focus, which the slot's then takes.
  const carry = useRef(false);
  const drawnMoved = useRef(false);
  if (moved && !drawnMoved.current && typeof document !== 'undefined') carry.current = !!ref.current?.contains(document.activeElement);
  useLayoutEffect(() => { drawnMoved.current = moved; });
  useLayoutEffect(() => {
    if (!moved || !at || !carry.current) return;
    carry.current = false;
    const a = document.activeElement;
    const target = !a || a === document.body ? ownLabelIn(at) : null;
    if (target) focusLabel(target);
  }, [moved, at]);
  useLayoutEffect(() => {
    const drawnNow = () => (moved ? at : ref.current);
    const card = atPress ? drawnNow()?.closest<HTMLElement>(CARD_ROWS) : null;
    const press = card?.dataset.threadId ? () => presses!.placeOf(card.dataset.threadId!) : null;
    if (!card || !press) return;
    const host = moved ? at!.closest<HTMLElement>(root) : null;
    // At his press: placed before it is painted, then again when its size or its host's changes (its Undo comes, a font).
    const place = () => { const p = press(); if (host && at && p) placeAtPress(at, host, p); };
    if (host) place();
    let frame = 0;
    // In its usual place, read after each draw of it and of its card (the answer's "Sent to" line comes after
    // his send and pushes the row down: QA 800 px reply), once the list's own keepers ran.
    const read = () => { if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      const el = drawnNow();
      if (host) place();
      else if (el && press() && el.closest(root) && outOfView(el)) setMoved(true);
    }); };
    if (!host) read();
    const watch = host || typeof MutationObserver === 'undefined' ? null : new MutationObserver(read);
    watch?.observe(card, { childList: true, subtree: true, characterData: true });
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    const el = drawnNow();
    if (el) sized?.observe(el);
    if (host) sized?.observe(host);
    return () => { watch?.disconnect(); sized?.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [atPress, moved, at, presses, root, keyed]);
  // In its row's place, never over the reply field the card keeps usable in its stay: beside it, after each
  // draw and each change of size (stay-label-clear.ts; at his press placeAtPress does the same). The field of a card another's write took is off (replyOff): nothing to keep clear of.
  useLayoutEffect(() => {
    const el = ref.current;
    const host = on && !moved && !went ? boxAround(el, scope) : null;
    if (!el || !host) return;
    let frame = 0;
    const clear = () => { frame = 0; clearOfFields(el, host, true); };
    clear();
    const fields = host.querySelectorAll(LIVE_FIELD);
    if (!fields.length || typeof ResizeObserver === 'undefined') return;
    const sized = new ResizeObserver(() => { if (!frame) frame = requestAnimationFrame(clear); });
    sized.observe(host);
    for (const f of Array.from(fields)) sized.observe(f);
    return () => { sized.disconnect(); if (frame) cancelAnimationFrame(frame); };
  });
  // What he did ("Chose <option>", "Replied") on a narrow card stands where its row's hidden status was (thread-keys-below.css), before the
  // row's time: whether it ends before that time. It does for a short name, and the time stays; else the time gives way.
  useLayoutEffect(() => { if (ref.current?.matches('[data-stay-chose], [data-stay-replied]')) placeByTime(ref.current); });
  // On the lighter card its Undo is the quiet key every message there has.
  const quiet = light && place === 'end' ? ' btn-ghost btn-message' : '';
  const note = noted ? <span className="thread-ack-stay-final" data-testid="thread-ack-stay-final">{NO_UNDO_WORDS}</span> : null;
  const rootless = on && !!presses && !slot, ring = threadId && <StayRing threadId={threadId} />;
  const draw = (r: Ref<HTMLSpanElement>, held: boolean): ReactNode => {
    const cls = `thread-ack-stay-label is-${place}${went ? ' is-went' : ''}`;
    // The word in its own element: a box's foot too narrow for word and keys draws the check mark alone (thread-ack-stay.css).
    const words = went ? <><span className="thread-ack-stay-word">{word}</span>{short && <span className="thread-ack-stay-short" aria-hidden="true">{short}</span>}</> : <>{ICON_CHECK}<span className="thread-ack-stay-said">{word}</span></>;
    // `data-stay-ack`: its word is "Acknowledged", which a message's own status beside it may say already (thread-keys-below.css: one word, once).
    // `data-stay-chose`: its word names the option he picked, as long as that option's name: a narrow row gives it its first line and cuts it at the line's end (thread-keys-below.css).
    // `data-stay-replied`: he answered in his own words; no check mark says that, so a narrow row keeps the word.
    const marks = { ...(held ? AT_PRESS : {}), ...(rootless ? { 'data-stay-rootless': '' } : {}), ...(!went && word === ACK_WORD ? { 'data-stay-ack': '' } : {}), ...(!went && word.startsWith(`${CHOSE_WORD} `) ? { 'data-stay-chose': '' } : {}), ...(!went && word === REPLIED_WORD ? { 'data-stay-replied': '' } : {}) };
    // Its word alone: the same element (a span here) as the slot of keys below, so when its Undo comes React keeps
    // the element, and the focus on it (review ov6 r2 M2: a component here was replaced, the focus fell to the page).
    if (!keyed) return <span ref={r} {...marks} className={cls} data-testid="thread-ack-stay-label" role="status" {...(went ? { title: word } : {})}>{words}{ring}</span>;
    const label = <StayWord className={cls} testId="thread-ack-stay-label" {...(went ? { title: word } : {})}>{words}</StayWord>;
    // His Undo of the press that greyed it (or the key of a card another's write took: GoneLabel), beside the word, then his
    // Clear all, on the side away from the row's edge: the keys in it that work (quietControls lets the label's own through).
    const key = act
      ? <button ref={presses ? takeLabelFocus : undefined} type="button" className={`btn btn-sm${quiet} thread-ack-stay-key`} data-testid="thread-stay-gone-key" onClick={(e) => act.press(e.currentTarget)}>{act.word}</button>
      : undo ? <button ref={presses ? takeLabelFocus : undefined} type="button" className={`btn btn-sm${quiet} thread-ack-stay-key`} data-testid="thread-ack-stay-undo" onClick={undo}>{UNDO_WORD}</button> : note;
    const all = clear ? <ClearKey clear={clear} /> : null;
    return <span ref={r} {...marks} className={`thread-ack-stay-label is-slot is-${place}${went ? ' is-went' : ''}${act || undo ? ' is-keyed' : ''}`} data-testid="thread-ack-stay-slot">{place === 'end' ? <>{all}{key}{label}{ring}</> : place === 'head' ? <>{all}{label}{ring}{key}</> : <>{label}{ring}{key}{all}</>}</span>;
  };
  // Drawn at his press: put in its root's slot after every draw (its words, its Undo), taken out when it goes.
  const held = on && moved ? draw(setAt, true) : null;
  useLayoutEffect(() => { slot?.put(id, held); });
  useLayoutEffect(() => () => slot?.put(id, null), [slot, id]);
  if (!on || held) return null;
  return draw(ref, false);
}

/**
 * His Undo (or Reopen) drawn into a label that holds the focus (it came after his press was filed, on the old
 * cards): the focus goes on to it, the key the label names (ack-stay-focus.ts OWN_LABEL). Run as the key is
 * drawn, so a label drawn in its root's slot, whose keys come a render later, gets it too.
 */
function takeLabelFocus(key: HTMLButtonElement | null): void {
  if (key && typeof document !== 'undefined' && document.activeElement === key.closest('[data-testid="thread-ack-stay-slot"]')) key.focus({ preventScroll: true });
}

/** The room between what he chose and the row's time after it (the row's own gap on a narrow card). */
const TIME_GAP = 6;
/**
 * Whether what `el` says ends before its row's time (`data-stay-fits`). "Replied" is short enough, but not with Hide all before it: that key then
 * goes after the time (`--after-time`), where the row holds it, so his word, the ring and the time are each in sight and none has moved.
 */
function placeByTime(el: HTMLElement): void {
  const row = el.closest<HTMLElement>('.org-thread-entry-meta'), time = row?.querySelector(':scope > .org-thread-entry-by')?.getBoundingClientRect();
  const at = el.getBoundingClientRect(), all = el.hasAttribute('data-stay-replied') ? el.querySelector<HTMLElement>(':scope > .is-clear') : null;
  let fits = !!time && at.right + TIME_GAP <= time.left;
  if (row && time && all) {
    const said = [...el.children].filter((x) => !x.matches('.is-clear')).map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0);
    const wide = Math.max(...said.map((r) => r.right)) - Math.min(...said.map((r) => r.left)), after = time.right + TIME_GAP;
    fits = said.length > 0 && at.left + wide + TIME_GAP <= time.left && after + all.getBoundingClientRect().width <= row.getBoundingClientRect().right - TIME_GAP;
    if (fits) all.style.setProperty('--after-time', `${Math.round(after - at.left)}px`);
  }
  el.toggleAttribute('data-stay-fits', fits);
}

/** A label drawn at his press (StayLabel): out of every row's place rules, from the host's top left, over its keys; placeAtPress moves it. */
const AT_PRESS: { style: CSSProperties; 'data-at-press': '' } = { style: { position: 'absolute', top: 0, left: 0, right: 'auto', bottom: 'auto', transform: 'none', zIndex: 2 }, 'data-at-press': '' };

/** His Clear all of the list's greyed cards and boxes: the one key, wherever a stay offers it. */
function ClearKey({ clear }: { clear: StayClear }) {
  return <button type="button" className="btn btn-sm thread-ack-stay-key is-clear" data-testid="thread-ack-stay-clear" aria-label={clearAllName(clear.n)} onClick={(e) => clear.run(e.currentTarget)}>{CLEAR_ALL_PARTS[0]}<span className="thread-ack-stay-more">{CLEAR_ALL_PARTS[1]}</span></button>;
}

/**
 * The stay's part in a greyed card's own tools row (ThreadTools, the Snooze of PoppedThreadCard.tsx):
 * at the row's start, in its flow and one key tall, so the row keeps its height (thread-ack-stay.css
 * `.is-tools`). A card held by his typed reply says its word ("Replied") here with its Clear all, not
 * over his words in the held field (stay-said.tsx; 2026-12-11 picture review), and, in a list that keeps
 * the stay's keys in sight, that no Undo takes it back (StayLabel `final`). Null for any other card: a
 * card greyed whole by its only box's Acknowledge has its label, with Undo and Clear all, in that box's
 * foot (useBoxStay).
 */
export function CardStayTools({ threadId }: { threadId: string }) {
  const m = useAckStaysFor(threadId);
  if (!typedOf(m, threadId)) return null;
  // The list's Clear all is read by the labels alone: read here, each press on one card drew this row of every other card.
  if (cardGreyed(m, threadId)) return <TypedStayLabel m={m} threadId={threadId} place="tools" />;
  return boxGreyed(m, threadId, DECISION_BOX) ? <DecisionStayTools m={m} threadId={threadId} /> : null;
}

/**
 * His typed reply greyed the decision's box alone (something else on the card is still unread by him): its word stands
 * in the tools row too, as on a card greyed whole: his words fill the held field, which says only "Sent" (2026-12-24). It
 * quiets the decision's box alone (`within`): every other key of the card stays live, the unread answer's Acknowledge first.
 * With the keys below the decision's own last row says it (thread-decision-box.tsx): said here too it stood twice on the card.
 */
function DecisionStayTools({ m, threadId }: { m: AckStays; threadId: string }) {
  const clear = useStayClear();
  if (useKeysBelow()) return null;
  return <StayLabel threadId={threadId} on scope={CARD_ROWS} within={DECISION_ROWS} place="tools" word={choseWordOf(m, threadId, DECISION_BOX) ?? ACK_WORD} clear={clear} final={pressFinal(m, threadId, DECISION_BOX)} />;
}

/** The label of a card held by his typed reply. */
function TypedStayLabel({ m, threadId, place }: { m: AckStays; threadId: string; place: 'start' | 'end' | 'tools' }) {
  const last = useLastHere(threadId), clear = useStayClear(!!last);
  const undo = useContext(AckUndoContext);
  const can = !!undo && !!undoOf(m, threadId);
  // A typed reply no Undo takes back: "Can't be undone" beside "Replied" here too, so the old cards' reply
  // stay says it as well.
  return <StayLabel threadId={threadId} on scope={CARD_ROWS} place={place} word={choseWordOf(m, threadId) ?? ACK_WORD} clear={clear} final={!!last && !can && pressFinal(m, threadId)} {...(last && can ? { undo: () => undo!(threadId) } : {})} />;
}

/**
 * A card greyed by his x (ack-stay-place.ts stayFolded): "Folded" with its Undo and his Clear all at the
 * card's top right, over the hidden x, so the Undo is where his press was and nothing scrolls the list to
 * it (on a tall card the row's own label can sit far below the visible part of the list). Drawn
 * beside the card's x (AskCardFrame `closeStay`, OrgThreads.tsx ThreadCard). Null for any other card.
 */
export function FoldStayHead({ threadId }: { threadId: string }) {
  const m = useAckStaysFor(threadId);
  const clear = useStayClear(cardGreyed(m, threadId) && foldHeld(m, threadId));
  const undo = useContext(AckUndoContext);
  if (!cardGreyed(m, threadId) || !foldHeld(m, threadId)) return null;
  return <StayLabel threadId={threadId} on scope={CARD_ROWS} place="head" word={FOLDED_WORD} clear={clear} {...(undo ? { undo: () => undo(threadId) } : {})} />;
}

/**
 * A list whose greyed cards keep their stay's keys in his sight and say when a press has none: his
 * presses there (stay-press-place.ts), which StayLabel reads. No list provides it now (the section that
 * did went with the request view), so StayLabel draws every label in its row's place.
 */
export const StayKeysInViewContext = createContext<StayPresses | null>(null);

/**
 * The stay's one live line: its word while the card or box is greyed ("Acknowledged", "Chose ..."), and
 * "Undone" once his Undo put it back live, hidden from sight (D4: no word drawn, no key moves). A line,
 * not a card: it clears with the stay, so it has no × (tests/web/notice-close-guard.test.ts records it).
 */
function StayWord({ className, testId, title, children }: { className: string; testId: string; title?: string; children: ReactNode }) {
  return <span className={className} data-testid={testId} role="status" {...(title ? { title } : {})}>{children}</span>;
}

/**
 * The slot of a root a greyed card's or box's label is drawn in at his press (StayLabel): what the labels
 * in it put there, drawn as plain children of the root, so the close motion's copy of the card keeps them
 * (a portal's children are taken out before it copies the card: 2026-12-14, 800 px approve-only).
 */
interface AtPressSlot { put(id: string, node: ReactNode): void; subscribe(fn: () => void): () => void; drawn(): readonly (readonly [string, ReactNode])[] }

function atPressSlot(): AtPressSlot {
  let drawn: readonly (readonly [string, ReactNode])[] = [];
  const fns = new Set<() => void>();
  return {
    put(id, node) {
      const i = drawn.findIndex(([k]) => k === id);
      if (node === null && i < 0) return;
      drawn = node === null ? drawn.filter(([k]) => k !== id) : i < 0 ? [...drawn, [id, node]] : drawn.map((d, j) => (j === i ? [id, node] as const : d));
      for (const fn of fns) fn();
    },
    subscribe(fn) { fns.add(fn); return () => { fns.delete(fn); }; },
    drawn: () => drawn,
  };
}

/** The slots of the roots around a label, by the root's selector (a StayLabel's `scope`). */
const AtPressSlotsContext = createContext<Readonly<Record<string, AtPressSlot>>>({});

/**
 * Inside a card's or box's root element (the one its labels' `scope` names): its slot for a label drawn at
 * his press, drawn before its children, as BoxStayLabelContext carries a box's label to its row. Draws
 * nothing unless a label in it is out of his view in a list that keeps the stay's keys in sight.
 */
export function AtPressRoot({ scope, children }: { scope: string; children: ReactNode }) {
  const around = useContext(AtPressSlotsContext);
  const [slot] = useState(atPressSlot);
  const slots = useMemo(() => ({ ...around, [scope]: slot }), [around, scope, slot]);
  // The slot first: drawn absolutely it takes no room, and the root's own `:last-child` rules still see its last child (review ov6 r2 m6).
  return <AtPressSlotsContext.Provider value={slots}><AtPressDrawn slot={slot} />{children}</AtPressSlotsContext.Provider>;
}

function AtPressDrawn({ slot }: { slot: AtPressSlot }) {
  const drawn = useSyncExternalStore(slot.subscribe, slot.drawn, slot.drawn);
  return <>{drawn.map(([id, node]) => <Fragment key={id}>{node}</Fragment>)}</>;
}

/** A box row's "Acknowledged", for the place of its Acknowledge further in (BoxStaySlot). */
export const BoxStayLabelContext = createContext<ReactNode>(null);

/** Where a box row's Acknowledge is drawn: its "Acknowledged" while the row is greyed (useBoxStay). */
export function BoxStaySlot() {
  return <>{useContext(BoxStayLabelContext)}</>;
}
