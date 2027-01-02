/**
 * A Threads card folded by its × (NoticeClose) to one line in its list: its group's dot and word,
 * its title and Show (actions/AskFold.tsx). It never acknowledges, snoozes or closes the thread; a
 * card that moves to another group or holds a new ask opens again by itself. Both kinds of card
 * fold this way: the node's own (OrgThreads ThreadCard) and a thread of a task below
 * (PoppedThreadCard). The top of a chat folds as a whole instead (TopThread's ×).
 *
 * With experiment threads_fold_by_state a card also starts folded by the word it shows
 * (thread-fold-default.ts): a manual Show or × wins and is kept, and its line says when a reply waits
 * unread (the unread dot) with the newest words.
 */
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { viewOf } from '@/utils/clip-ancestors';
import type { OrgThread } from '@/api/org-threads';
import { AskFoldLine, FOLD_WORDS, keepAskFolds, useAskFold } from '@/components/actions/AskFold';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import { ThreadState, UNREAD_REPLY_WORDS } from './ThreadState';
import { useCardNames } from './ConversationStatus';
import { useLastAnswer } from './last-answer';
import { drawnOnFoldedRow, headTldrOf } from './thread-tldr';
import type { ThreadBadge } from './thread-badge';
import { holdingAckRead } from '@open-walnut/thread-view';
import { answersHim, cardStartsFolded, foldGroupOf, inTurn, keptMarkOf, keptStep, unreadNewsOf, type FoldPlace } from './thread-fold-default';
import { cardStreamIn } from './card-stream-model';
import { useLiveSwapped } from './card-stream';
import { useSessionStatusOf } from '@/hooks/useSessionStatus';
import type { StoredSessionStatus } from '@/stores/session-status-store';
import { useLetGoOnInput } from './let-go-input';
import { typedInCard } from './thread-box-draft';

const runningOf = (s: StoredSessionStatus | null): boolean => s?.process_status === 'running';
/**
 * Whether session `sid` runs a turn now, redrawing its reader only when that changes: every status
 * write is a new snapshot, so a card reading the whole status drew again for each one of a turn.
 */
export const useSessionRunning = (sid: string | null | undefined): boolean => useSessionStatusOf(sid, runningOf);
import { AckFoldContext } from './useAckStay';
import { useWordsWritten } from './thread-words-held';
import { useAckStaysOf } from './ack-stay-store';
import { foldHeld, readHeld } from './ack-stay';
import { useKeysBelow } from './keys-below';
import { useLightCard } from './light-card';
import { cardFolds, isShown, noteShown, startAnew, useDrawingOf, useDrawnAnew, useDrawnOpen } from './drawn-open';
import { DrawnSinceContext, InTimeContext } from './thread-by-time';
import { treeBadgeOf, type HeadStatus } from './conversation-status';
import { AtPressRoot, FoldedStayLabel } from './stay-label';
import { CARD_ROWS } from './leave-motion-names';
import { STAY_GREYED, STAY_LIVE } from '@/utils/stay-live';
import { useAckStayAttrs } from './ack-stay-store';
import { useCardIds } from './card-ids';
import { FoldedTime } from './thread-by-time';
import { TREE_ROW_TITLE, taskLabelOf, treeRowLabel, useTreeRow, useTreeRowLook } from './thread-tree-row';

/**
 * How many thread cards keep his fold, and as many his Show. A lead can hold a few hundred open
 * threads, and with threads_fold_by_state every quiet card he opens is a Show kept by its id. A
 * usual pair (a 15-character thread id and a signature like "waiting||") is 32 characters, so 240
 * fill about 7,700 of the 8,000 a keyed view may hold (view-memory VIEW_IDS_CHARS, under the
 * server's 8 KB per pref); longer ids leave room for fewer, and the oldest go first.
 */
export const THREAD_FOLDS_MAX = 240;
keepAskFolds('org-thread', THREAD_FOLDS_MAX);

/**
 * The cards the turn hold keeps open (useThreadFold), for this page's life only: never stored as his
 * Show, so a reload or another tab draws each by its word's rule again (2026-12-12 review: the hold's
 * Show was kept as if he had opened the card). '' while its answer is on its way, then the signature
 * the turn ended on: the hold lasts while the card keeps that word, and goes with its next change.
 */
const turnHolds = new Map<string, string>();
/** At most this many held cards: the oldest go first (a page open for days follows many turns). */
const TURN_HOLDS_MAX = 500;
const holdFor = (id: string, sig: string) => { turnHolds.delete(id); turnHolds.set(id, sig); if (turnHolds.size > TURN_HOLDS_MAX) turnHolds.delete(turnHolds.keys().next().value!); };
/** A reload, as the tests draw one: every card the hold kept follows its rule again. */
export const forgetTurnHolds = (): void => turnHolds.clear();


/**
 * The card's fold, kept per thread until its group, its held ask or the decision it asks changes
 * (useAskFold drops it then, so a thread back in Needs you with a new question opens). A card the
 * user opened from a chat's thread link (`focused`) opens too, so its focus mark shows on the card.
 * With threads_fold_by_state on, a card with no choice of the user's starts as its word's rule says
 * (`place`: where the list draws it); `line`: a card that is one line already (a merged record)
 * never starts folded. `byState` tells the card its folded line says the news. With
 * threads_holding_ack in force a manual fold holds only for the words the card showed when folded:
 * newer unread words open it again (useAskFold `news`).
 *
 * The hold (a card must not fold to its one line while the answer to a follow-up is written): a
 * card drawn open when its answer starts on its way stays open, whatever word the turn and its end
 * give it, until that word changes again after the turn (turnHolds; without it a turn ending Waiting
 * or Acknowledged would fold the card at the swap). Its answer is on its way while its words are
 * written (`live`, the card's own read of the stream) or while a sent message on it waits on its
 * Working card, whether or not its session `sid` runs yet: the filed message and "running" come by
 * two channels in either order, and a message queued to a stopped session starts later (inTurn with
 * `running` true). A manual fold or Show still wins.
 *
 * A card its word folded opens when the reply to a message sent on it starts being written
 * (answersHim; 2026-12-22: the session opens the card for his chat itself, Working from the start, and
 * the answer to the question he had just asked was one line reading "Writing"), and is held from then as
 * a card that was open. A session's own writing on it, nothing of his waiting, leaves it one line: a list
 * holds many Working cards, and each opening moves the ones below it. The hold also ends with his press
 * that reads the card (once its stay lets go), and never folds words of his not sent yet (typedInCard).
 *
 * `room`: with threads_card_stream in force, the head keeps its latest line's room while the session
 * runs the turn (inTurn as the groups read it), and past it when the stored card took the live
 * card's place, until his next input in a Threads list outside this card (useLetGoOnInput) or the
 * node's next change of the card (nodeChanged): a stored answer with no latest
 * line of its own (one that ends Working, or with none) then moves nothing at the swap
 * (card-live-words.tsx LiveLatestRoom; a stored latest line takes the room's place). `cardRef` (the
 * card's own element): kept as long, the card keeps at least the height its live words last drew, so
 * a stored answer that draws fewer controls than the live rooms kept (an Acknowledge a reply that
 * ends Working or Waiting does not bring: 46 px, 2026-12-12) shrinks nothing at the swap either.
 * The head's latest line is drawn, or not, as it was when the turn began, for as long as the room is
 * kept (`latest`: the stored card's head draws one of its own). A head that drew one gets the room in
 * the turn and the stored line takes it at the swap; a head that drew none gets no room at his press
 * (else a decision's own field grows above the box being typed in) and `latestHeld`: a line
 * the stored answer brings stays undrawn past the swap, until the room's release (else the card grows at
 * the swap). A turn that starts while kept reads what the head draws then, a held line counting as
 * none. A card drawn folded holds nothing: its row's line is its only news. Only a card
 * drawn in a Threads list (`inList`, THREADS_LIST: where his input lets it go) holds the line; any
 * other place (the compact card above a chat) draws it at the swap, and a turn starting while kept
 * there reads that drawn line (nothing lets a held line go above a chat).
 *
 * With threads_keys_below one rule: a card with nothing for the user to read or decide is one line once its
 * stay is over, so an acknowledged card takes no more room than it needs. Acknowledge itself only greys it,
 * whole where it stands: no fold, no scroll, so the page does not move under the pointer.
 * `status`: what its own head says (useHeadStatus), so the line and the open card never
 * differ. Words typed in a Reply of it (`boxKeys`: its boxes) keep it open. In the stay Show opens it and
 * its x folds it again; a link that brings the user to it opens it too.
 */
export function useThreadFold(t: OrgThread, badge: ThreadBadge, on: boolean, { focused = false, place, line = false, live = false, sid, latest = false, inList = false, status, boxKeys }: { status?: HeadStatus | null; boxKeys?: readonly string[]; focused?: boolean; place?: FoldPlace; line?: boolean; live?: boolean; sid?: string; latest?: boolean; inList?: boolean } = {}) {
  const byState = useExperimental('threads_fold_by_state');
  // In the Tree every card is its one line, whatever its fold in the List is (thread-tree-row.ts): the fold kept is untouched.
  const treeRow = useTreeRow();
  const group = byState ? foldGroupOf(badge) : badge.group;
  const below = useKeysBelow();
  const drawing = useDrawingOf(t.id);
  // His press holds it in its list's stay: read here from the store its data-ack-stay reads (FoldPlace `stay`).
  const pressHeld = useAckStaysOf((m) => m.stays.has(t.id));
  const starts = byState ? !line && cardStartsFolded(badge, place, pressHeld, below ? status : null) : undefined;
  const sig = `${group}|${t.heldAsk?.id ?? ''}|${t.ask_id ?? ''}`;
  // threads_holding_ack in force: his fold holds for the words the card showed then (unreadNewsOf).
  const fold = useAskFold('org-thread', on ? t.id : '', sig, undefined, starts, holdingAckRead() ? unreadNewsOf(t) : undefined);
  // In a list that holds folds (the retired request view's old cards) his × greys the card in place, kept
  // open till the stay ends (ack-stay.ts stayFolded); his fold is kept at once, his Undo shows it again.
  const holdFold = useContext(AckFoldContext);
  const stayHeld = useAckStaysOf((m) => foldHeld(m, t.id));
  const { unshow } = fold;
  // In the Time view what he opened is open for this visit only: a Show from before it, there or in another view, opens nothing.
  const visit = useContext(InTimeContext), came = useContext(DrawnSinceContext);
  const [, drawShown] = useState(0);
  // With threads_keys_below, in any view, for the drawing he opened it in (drawn-open.ts): grey, it is its line again once out of his sight, after a reload, and at his Clear all.
  const stills = below && on && !treeRow && !place?.approval;
  const before = !!starts && !fold.folded && (visit ? !visit.opened.has(t.id) : stills && !isShown(drawing));
  const byDefault = fold.byDefault || before;
  const show = useLeanCallback(() => { fold.show(); noteShown(drawing); visit?.opened.add(t.id); drawShown((n) => n + 1); }, [fold.show, visit, t.id, drawing]);
  // Open while he writes its title or description, whatever its word becomes.
  const writing = useWordsWritten(t.id);
  const folded = (fold.folded || before) && !stayHeld && !writing;
  const id = on ? t.id : '';
  const holding = inTurn(t, live, true);
  const bound = id ? turnHolds.get(id) : undefined;
  // How it was drawn before its answer was on its way: read only while it is.
  const [was, setWas] = useState(() => folded && bound === undefined);
  // The reply to his message starts being written: it opens once, so his own fold in the turn holds.
  const [seen, setSeen] = useState(false);
  const opens = answersHim(t, live) && !seen;
  const sticks = !!bound && bound !== sig && typedInCard(t);
  const held = !!id && byDefault && (opens || sticks || (holding ? !was : bound === '' || (bound !== undefined && bound === sig)));
  // His Acknowledge of the whole card, in its stay: greyed whole here; his Show, or the link that opened it, no longer holds it open once the stay ends.
  const read = useAckStaysOf((m) => readHeld(m, t.id)) && below && !!id && !line && !place?.approval;
  useEffect(() => { if (read) unshow(); }, [read]); // eslint-disable-line react-hooks/exhaustive-deps -- once, at his press
  const wrote = below && !!id && folded && byDefault && typedInCard(t, boxKeys);
  const byRule = folded && !held && !wrote;
  // With threads_keys_below a card drawn open stays open whatever its word becomes: only he folds it (drawn-open.ts).
  const still = below && !!id && !treeRow && !place?.approval;
  useDrawnOpen(still ? drawing : '', true);
  useDrawnAnew(still ? drawing : '', useLeanCallback(() => { visit?.opened.delete(t.id); drawShown((n) => n + 1); }, [visit, t.id]));
  const since = visit?.drawn ?? came;
  if (since && still && !since.has(id)) { since.add(id); startAnew(drawing); }
  const drawnFolded = still ? cardFolds(drawing, byRule, !byDefault) : byRule;
  // Kept as it is drawn (as useStayHeld): from an effect the whole card was drawn once more for it, each time it folded.
  // One pass settles it: `drawnFolded` reads `was` only in a turn that does not open the card.
  if ((opens || !holding) && was !== drawnFolded) setWas(drawnFolded);
  useEffect(() => {
    if (opens) setSeen(true); else if (!holding && seen) setSeen(false);
  }, [opens, holding, seen]);
  // His press on it (its stay keeps it open till it ends) has read it.
  const pressed = !!place?.stay && pressHeld;
  // Only his fold, his press or a change of word ends a hold: a place that draws this thread folded, or open by
  // its word, never ends another place's (2026-12-12 review: two lists drawing it differently fought).
  useEffect(() => {
    if (!id) return;
    if (holding) { if (!drawnFolded && bound !== '') holdFor(id, ''); return; }
    // Past the turn: kept for the word it ended on, until the word changes or he has read it.
    if (bound === undefined) return;
    if (!sticks && (pressed || (bound !== '' && bound !== sig))) turnHolds.delete(id);
    else if (bound !== sig) holdFor(id, sig);
  }, [id, holding, drawnFolded, bound, sig, sticks, pressed]);
  // The link that brought him to it opens it, once: an Acknowledge or his own × after it folds the card for good (`over`), a new
  // link opens it again. 2026-12-25: a × pressed while the link's mark still stood (2.4 s) was undone at once, and the card stayed open.
  const link = useRef<'none' | 'open' | 'over'>('none');
  useEffect(() => {
    if (!focused) { link.current = 'none'; return; }
    if (read && link.current === 'open') link.current = 'over';
    if (link.current === 'over') return;
    link.current = 'open';
    if (!drawnFolded) return;
    show();
  }, [focused, read, drawnFolded, show]);
  // His fold lets the hold go, in the turn too (a new ask in it drops his fold but not this).
  const head = useHeadKept(t.id, drawnFolded);
  const foldIt = useLeanCallback(() => { head.hold(); if (link.current === 'open') link.current = 'over'; if (id) turnHolds.delete(id); setWas(true); fold.fold(); holdFold?.(t.id, show); }, [id]);
  const showIt = useLeanCallback(() => { head.hold(); show(); }, [show]);
  // Asked for this card, never whether the session runs: every card of a node's list reads that one session, so a turn's
  // start and its end would draw them all, for the few the message waits on.
  const streams = cardStreamIn(useExperimentalFlags());
  const roomNow = useSessionStatusOf(sid, (s) => streams && inTurn(t, live, runningOf(s)));
  const kept = useKeptRoom(t, roomNow, useLiveSwapped(t), !below);
  const had = useLineAtStart(latest, kept, roomNow, !inList);
  const room = kept && had;
  // The stretch the head's lines are held in a Threads list: its latest line (latestHeld) and its TLDR line (nameHeld, thread-tldr.ts heldTldrOf).
  const nameHeld = inList && kept && !drawnFolded;
  const latestHeld = nameHeld && !had;
  const keptRef = useKeptHeight(roomNow, kept && !roomNow);
  const cardRef = useLeanCallback((el: HTMLLIElement | null) => { keptRef.current = el; }, [keptRef]);
  // `seen`: drawn where he can read it, the one answer both views give their list (useAckStay.tsx useCardOpen): open in the List, or its row in the Tree.
  return { ...fold, fold: foldIt, show: showIt, folded: drawnFolded || !!treeRow, seen: !!treeRow || !drawnFolded, byDefault: byDefault && !held, byState, room, latestHeld, nameHeld, cardRef };
}

/** Where the top of card `el` shows: its own place, or, scrolled away, the first of his view it can show at. */
export function placeInView(el: HTMLElement): number {
  const card = el.closest('.org-thread');
  const over = viewOf(el).top + (card ? parseFloat(getComputedStyle(card).getPropertyValue('--head-top')) || 0 : 0);
  return Math.max(over, el.getBoundingClientRect().top);
}

/** The card of thread `id`, open or one line, in the list his press is in (two panes may show the thread). */
const cardIn = (id: string, within: ParentNode) => within.querySelector<HTMLElement>(`[data-testid="org-thread"][data-thread-id="${CSS.escape(id)}"]`);

/**
 * His fold, or his Show, of a card he is part way through: what he pressed stays where it was, its line in
 * the place of the card's top, or of its pinned head when that top is above his view (placeInView), and the card's
 * top in the place of the line (2026-12-23: folded from the middle, the line went above the window and another
 * card came under his pointer).
 */
function useHeadKept(id: string, folded: boolean): { hold: () => void } {
  const kept = useRef<{ list: Element; at: Place; folded: boolean } | null>(null);
  useLayoutEffect(() => {
    const k = kept.current;
    if (!k || k.folded === folded) return;
    kept.current = null;
    const el = cardIn(id, k.list);
    if (el) keepAt(el, k.at);
  }, [id, folded]);
  return { hold: () => {
    // His own press only: a click a program makes is a redraw, and the card he points at keeps its place then (list-scroll-keeper).
    const press = typeof window === 'undefined' || !window.event?.isTrusted ? null : window.event;
    const from = press?.target as Partial<Element> | null | undefined;
    const card = from?.closest?.(`[data-thread-id="${CSS.escape(id)}"]`);
    const list = card && scrollerOf(card);
    const el = list && cardIn(id, list);
    kept.current = el ? { list: list!, at: placeInList(el, placeInView(el)), folded } : null;
  } };
}

/**
 * The card's element, and its height as its live words last drew it (`now`), kept as its min-height
 * while `past` (useThreadFold `cardRef`). Written on the element itself, before paint, so the swap's
 * first frame already has it; the card's own style is never React's here (a Watching copy's is: it
 * passes its own ref).
 */
function useKeptHeight(now: boolean, past: boolean) {
  const ref = useRef<HTMLLIElement | null>(null);
  const live = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (now) live.current = el.offsetHeight;
    el.style.minHeight = past && live.current ? `${live.current}px` : '';
  });
  // Its live words grow without drawing the card again (StreamWords): their last height is read as it changes.
  useEffect(() => {
    const el = ref.current;
    if (!now || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { live.current = el.offsetHeight; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [now]);
  return ref;
}

/**
 * The head's latest line's room (useThreadFold `room`): on while `now`, then kept past it only when the
 * stored card took the live card's place (`swapped`): words that went with no stored write (an error,
 * his stop) take the room and the kept height with them. Kept until his next input in a Threads list
 * outside this card (`byInput`: never with threads_keys_below, where a press, a scroll or a return to the
 * window moves nothing; 2026-12-23, a head line that came back at 390 moved the card 19.6 px), or the node's next change of the card (nodeChanged; his own Acknowledge is no
 * such change, so it greys the card in place at its height). '' while on, the card's keptMarkOf
 * once kept past it, null when let go.
 */
function useKeptRoom(t: OrgThread, now: boolean, swapped: boolean, byInput: boolean): boolean {
  const [kept, setKept] = useState<string | null>(null);
  // keptStep: the answer to his message that waited at the swap is the turn's own write, not the node's next change.
  const next = kept ? keptStep(kept, t) : kept;
  const mark = keptMarkOf(t);
  useEffect(() => {
    if (now) { if (kept !== '') setKept(''); } else if (kept === '') setKept(swapped ? mark : null); else if (next !== kept) setKept(next);
  }, [now, kept, swapped, mark, next]);
  useLetGoOnInput(byInput && !now && !!kept, (inside) => { if (!inside.has(t.id)) setKept(null); });
  return now || (kept === '' ? swapped : kept !== null);
}

/**
 * Whether the head drew a latest line when `kept` began: `latest` while not kept, then held while it
 * stays, so a second turn (`now` coming on) in the same kept stretch reads what the head draws: a
 * held line draws nothing, a line `shown` past the swap (no hold where it is drawn) counts.
 */
function useLineAtStart(latest: boolean, kept: boolean, now: boolean, shown: boolean): boolean {
  const [at, setAt] = useState({ had: latest, now });
  const had = !kept ? latest : now && !at.now ? at.had || (shown && latest) : at.had;
  // Derived from the last render (React's "information from previous renders").
  if (had !== at.had || now !== at.now) setAt({ had, now });
  return had;
}

export const THREAD_CLOSE_LABEL = 'Fold it to one line in this list: the thread stays as it is';

/**
 * Drawn again only when what it says changes: its card draws at every step of a press being filed.
 * `latest` (experiment threads_reply_is_card): the row reads "subject \u00b7 latest", the subject
 * whole (it wraps), the latest line giving way with an ellipsis, on the next line when a short part of
 * it would be all that fits beside the subject; Show opens the card to read it whole.
 * `unread` (threads_fold_by_state): a reply he has not read waits on it. The row has one dot, its state
 * mark's, red then whatever its group (ThreadState `unread`; walnut-ui-requirements rule 17: one signal,
 * one red dot; 2026-12-23: every row of the Tree had a second, red, dot before Show, a whole column red),
 * and says so once to a screen reader. No row draws a dot of its own beside the mark: the only row with
 * no mark is a greyed one, which says its stay there. `byDefault`: folded by its word's rule, not by him.
 * In the Tree every card his press holds greyed in the List is greyed on its row, whatever the press
 * (Acknowledge, Snooze, a follow-up, an answer, its node's close), saying the card's own word with its
 * Undo: the row reads the store the card's grey reads (useAckStayAttrs), never a rule of its own.
 * `writing` (threads_card_stream): its session writes its words now; the line keeps its one line and
 * says so with the quiet "Writing" mark the open card's live entry uses. It never opens by itself.
 * With every card head naming its thread (threads_conversation_status), the row's line is the thread's
 * TLDR from its data (headTldrOf over a row that draws nothing: its fresh latest, else the fallback),
 * on every folded row whatever folded it, never only what the open card happened to draw (`desc`: the
 * description the card draws, its time, for freshLatest). It is marked `data-tldr`. `description`: the
 * words of the open card's Description row (cardDescriptionOf), which its line never says, as the open
 * card's head never does, nor a sentence of its boxes' words (`boxWords`, the open card's everyBoxText): folded and open, the card says the same line.
 *
 * In the Tree (thread-tree-row.ts) this same row is every thread's row: its Show goes to the card in
 * the List, a sub-thread is one indent in for each level it is down, the row he came from is marked, and it names the task the
 * card names in the List (the task below it came from, or the one it was moved from).
 */
export const ThreadFoldedItem = memo(function ThreadFoldedItem({ t, badge, onShow, latest: given, desc, description, boxWords, unread = false, byDefault = false, writing = false }: { t: OrgThread; badge: ThreadBadge; onShow: () => void; latest?: string | null; desc?: { at?: string } | null; description?: string | null; boxWords?: readonly (string | null | undefined)[]; unread?: boolean; byDefault?: boolean; writing?: boolean }) {
  const names = useCardNames();
  const oneLine = useKeysBelow();
  const descAt = desc?.at;
  const answer = useLastAnswer(t);
  const tldr = useMemo(() => (names ? headTldrOf(t, { drawn: drawnOnFoldedRow(description, boxWords), desc: { ...(descAt ? { at: descAt } : {}) }, answer }) : null), [names, t, descAt, description, boxWords, answer]);
  // Its ids out before the line is asked whether it says anything: a pointer-only line draws the title alone.
  const ids = useCardIds();
  const shown = ids((names ? tldr : given) ?? '');
  const latest = shown.trim() ? shown : null;
  const title = ids(t.title);
  const stay = useAckStayAttrs(t.id);
  const row = useTreeRowLook(t);
  // Held greyed: its card stands greyed whole (the Tree's row says what its card says), or another's write took it
  // (a line he folded himself in the List too: closed while he read the Tree, it came back a bare line).
  const held = 'data-ack-stay' in stay && (!!row || 'data-ack-gone' in stay);
  // The lighter card's line: its name first, what it asks and when at the end, and the whole row opens it. The Tree keeps its own.
  const light = useLightCard() && !row && !held;
  // Held by his Acknowledge alone: narrow, its check mark says so without the word (thread-keys-below.css); any other word is drawn.
  const acked = useAckStaysOf((m) => readHeld(m, t.id));
  const li = useRef<HTMLLIElement>(null);
  const level = row?.level ?? 0;
  // The threads below it are drawn right under it here, so it says the most urgent of them (as its card's word is said: by the one switch).
  const rolls = !!row && names;
  const said = useMemo(() => (rolls ? treeBadgeOf(badge, t) : badge), [rolls, badge, t]);
  const above = row?.nameAbove;
  // The task the row names: among its words, after its line, where it gives way before the title does (org-requests.css). A greyed row says its stay there instead.
  const from = row && !held ? taskLabelOf(t, row.tree.now().name) : null;
  const words = latest || from
  ? (<span className="org-thread-folded-words" data-testid="org-thread-folded-words">
      <span className="org-thread-folded-subject" data-testid="org-thread-title">{title}</span>
      {latest && <span className="org-thread-folded-latest" data-testid="org-thread-folded-latest" title={latest}>
        <span className="org-thread-folded-sep" aria-hidden="true">{' \u00b7 '}</span><span data-testid="org-thread-latest" {...(names ? { 'data-tldr': '' } : {})}>{latest}</span>
      </span>}
      {from && <span className="org-thread-from org-thread-folded-from" data-testid="org-thread-from" data-origin={from.from} title={from.hover}>{from.words}</span>}
    </span>)
  : <span className={FOLD_WORDS} data-testid="org-thread-title">{title}</span>;
  return (<>
    {above !== undefined && <li className="org-thread-tree-name" data-testid="org-thread-tree-name">{above}</li>}
    <li ref={li} className={`org-thread-folded${oneLine || row ? ' is-one-line' : ''}${level ? ' is-branch' : ''}`} data-testid="org-thread" data-thread-id={t.id} data-owner={t.owner?.task_id} data-state={t.closed ? 'closed' : t.state} data-group={badge.group} data-user-folded="true" data-fold-default={byDefault ? 'true' : undefined} data-unread={unread ? 'true' : undefined} data-writing={writing ? 'true' : undefined} {...(held ? { ...stay, ...STAY_GREYED, ...(acked ? { 'data-stay-ack': '' } : {}) } : {})} {...(row ? { 'data-depth': level, ...(level ? { style: { '--tree-level': level } as CSSProperties } : {}), 'aria-current': row.current ? 'true' as const : undefined } : {})}>
      <AtPressRoot scope={CARD_ROWS}>
      <AskFoldLine testId="org-thread-folded" showTestId="org-thread-show" {...(light ? { className: 'light-fold' } : {})} onShow={row ? () => row.tree.now().open(t, li.current) : onShow} title={row ? TREE_ROW_TITLE : "Show this thread's card"} {...(row ? { goesTo: treeRowLabel(title) } : {})}
        mark={held ? <></> : <ThreadState badge={said} threadId={t.id} unread={unread} />} words={words}
        {...(held ? { live: STAY_LIVE } : {})}
        extra={held ? <FoldedStayLabel threadId={t.id} /> : (<>
          {writing && <span className="session-working-label org-thread-folded-writing" data-testid="org-thread-folded-writing">Writing</span>}
          {unread && <span className="org-thread-folded-unread" data-testid="org-thread-folded-unread">{UNREAD_REPLY_WORDS}</span>}
          <FoldedTime t={t} light={light} />
        </>)} />
      </AtPressRoot>
    </li>
  </>);
});
