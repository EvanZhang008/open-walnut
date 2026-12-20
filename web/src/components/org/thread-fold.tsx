/**
 * A Threads card folded by its × (NoticeClose) to one line in its list: its group's dot and word,
 * its title and Show (actions/AskFold.tsx). It never acknowledges, snoozes or closes the thread; a
 * card that moves to another group or holds a new ask opens again by itself. Both kinds of card
 * fold this way: the node's own (OrgThreads ThreadCard) and a thread of a task below
 * (PoppedThreadCard). The top of a chat folds as a whole instead (TopThread's ×).
 *
 * A card also starts folded by the word it shows (thread-fold-default.ts; once experiment
 * threads_fold_by_state): his Show or × wins and is kept, and its line says when a reply waits unread
 * (the unread dot) with the newest words.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { OrgThread } from '@/api/org-threads';
import { AskFoldLine, FOLD_WORDS, keepAskFolds, useAskFold } from '@/components/actions/AskFold';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import { ThreadState } from './ThreadState';
import { drawnOnFoldedRow, headTldrOf } from './thread-tldr';
import type { ThreadBadge } from './thread-badge';
import { holdingAckRead } from '@open-walnut/thread-view';
import { cardStartsFolded, foldGroupOf, inTurn, keptMarkOf, keptStep, unreadNewsOf, type FoldPlace } from './thread-fold-default';
import { cardStreamIn } from './card-stream-model';
import { useLiveSwapped } from './card-stream';
import { useSessionStatusOf } from '@/hooks/useSessionStatus';
import type { StoredSessionStatus } from '@/stores/session-status-store';
import { useLetGoOnInput } from './let-go-input';

const runningOf = (s: StoredSessionStatus | null): boolean => s?.process_status === 'running';
/**
 * Whether session `sid` runs a turn now, redrawing its reader only when that changes: every status
 * write is a new snapshot, so a card reading the whole status drew again for each one of a turn.
 */
export const useSessionRunning = (sid: string | null | undefined): boolean => useSessionStatusOf(sid, runningOf);
import { useAckStaysOf } from './ack-stay-store';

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
 * With threads_fold_by_state on, a card with no choice of his starts as its word's rule says
 * (`place`: where the list draws it); `line`: a card that is one line already (a merged record)
 * never starts folded. `byState` tells the card its folded line says the news. With
 * threads_holding_ack in force his fold holds only for the words it showed when he folded it: newer
 * words he has not read open it again (useAskFold `news`).
 *
 * The hold (2026-12-11: a card he followed up folded to its one line for 12.5 s while its words were
 * written): a card drawn open when its answer starts on its way stays open, whatever word the turn
 * and its end give it, until that word changes again after the turn (turnHolds; 2026-12-12 review:
 * a turn ending Waiting or Acknowledged folded the card at the swap). Its answer is on its way while
 * its words are written (`live`, the card's own read of the stream) or while his message on it waits
 * on its Working card, whether or not its session `sid` runs yet: his message filed and "running"
 * come by two channels in either order, and a message queued to a stopped session starts later
 * (inTurn with `running` true). His own fold or Show still wins, and a card folded before stays one line.
 *
 * `nameHeld`: with threads_card_stream in force, a card in a Threads list (`inList`, THREADS_LIST: where
 * his input lets it go) holds its head's TLDR line while the session runs the turn (inTurn as the
 * groups read it), and past it when the stored card took the live card's place, until his next input
 * in a Threads list outside this card (useLetGoOnInput) or the node's next change of the card
 * (nodeChanged; thread-tldr.ts heldTldrOf). `cardRef` (the card's own element): kept as long, the card
 * keeps at least the height its live words last drew, so a stored answer that draws fewer controls
 * than the live rooms kept (an Acknowledge a reply that ends Working or Waiting does not bring: 46 px,
 * 2026-12-12) shrinks nothing at the swap either. A card drawn folded holds nothing: its row's line
 * is its only news.
 */
export function useThreadFold(t: OrgThread, badge: ThreadBadge, on: boolean, { focused = false, place, line = false, live = false, sid, inList = false }: { focused?: boolean; place?: FoldPlace; line?: boolean; live?: boolean; sid?: string; inList?: boolean } = {}) {
  const group = foldGroupOf(badge);
  // His press holds it in its list's stay: read here from the store its data-ack-stay reads (FoldPlace `stay`).
  const pressHeld = useAckStaysOf((m) => m.stays.has(t.id));
  const starts = !line && cardStartsFolded(badge, place, pressHeld);
  const sig = `${group}|${t.heldAsk?.id ?? ''}|${t.ask_id ?? ''}`;
  // threads_holding_ack in force: his fold holds for the words the card showed then (unreadNewsOf).
  const fold = useAskFold('org-thread', on ? t.id : '', sig, undefined, starts, holdingAckRead() ? unreadNewsOf(t) : undefined);
  const { byDefault, show, folded } = fold;
  const id = on ? t.id : '';
  const holding = inTurn(t, live, true);
  const bound = id ? turnHolds.get(id) : undefined;
  // How it was drawn before its answer was on its way: read only while it is.
  const [was, setWas] = useState(() => folded && bound === undefined);
  const held = !!id && byDefault && (holding ? !was : bound === '' || (bound !== undefined && bound === sig));
  const drawnFolded = folded && !held;
  useEffect(() => { if (!holding && was !== drawnFolded) setWas(drawnFolded); }, [holding, drawnFolded, was]);
  // Only his fold or a change of word ends a hold: a place that draws this thread folded, or open by
  // its word, never ends another place's (2026-12-12 review: two lists drawing it differently fought).
  useEffect(() => {
    if (!id) return;
    if (holding) { if (!drawnFolded && bound !== '') holdFor(id, ''); return; }
    // Past the turn: kept for the word it ended on, until the word changes.
    if (bound === '') holdFor(id, sig); else if (bound !== undefined && bound !== sig) turnHolds.delete(id);
  }, [id, holding, drawnFolded, bound, sig]);
  useEffect(() => { if (focused && drawnFolded) show(); }, [focused, drawnFolded, show]);
  // His fold lets the hold go, in the turn too (a new ask in it drops his fold but not this).
  const foldIt = useLeanCallback(() => { if (id) turnHolds.delete(id); setWas(true); fold.fold(); }, [id]);
  // Both hooks run on every render: a hook on the right of && is skipped when the left is false.
  const running = useSessionRunning(sid);
  const roomNow = cardStreamIn(useExperimentalFlags()) && inTurn(t, live, running);
  const kept = useKeptRoom(t, roomNow, useLiveSwapped(t));
  // The stretch the head's TLDR line is held in a Threads list (nameHeld, thread-tldr.ts heldTldrOf).
  const nameHeld = inList && kept && !drawnFolded;
  const cardRef = useKeptHeight(roomNow, kept && !roomNow);
  return { ...fold, fold: foldIt, folded: drawnFolded, byDefault: byDefault && !held, nameHeld, cardRef };
}

/**
 * The card's element, and its height as its live words last drew it (`now`), kept as its min-height
 * while `past` (useThreadFold `cardRef`). Written on the element itself, before paint, so the swap's
 * first frame already has it; the card's own style is never React's here (a Watching copy's is: it
 * passes its own ref).
 */
function useKeptHeight(now: boolean, past: boolean) {
  const ref = useRef<HTMLLIElement>(null);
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
 * The held stretch of the head's TLDR line (useThreadFold `nameHeld`): on while `now`, then kept past it only when the
 * stored card took the live card's place (`swapped`): words that went with no stored write (an error,
 * his stop) take the room and the kept height with them. Kept until his next input in a Threads list
 * outside this card, or the node's next change of the card (nodeChanged; his own Acknowledge is no
 * such change, so it greys the card in place at its height). '' while on, the card's keptMarkOf
 * once kept past it, null when let go.
 */
function useKeptRoom(t: OrgThread, now: boolean, swapped: boolean): boolean {
  const [kept, setKept] = useState<string | null>(null);
  // keptStep: the answer to his message that waited at the swap is the turn's own write, not the node's next change.
  const next = kept ? keptStep(kept, t) : kept;
  const mark = keptMarkOf(t);
  useEffect(() => {
    if (now) { if (kept !== '') setKept(''); } else if (kept === '') setKept(swapped ? mark : null); else if (next !== kept) setKept(next);
  }, [now, kept, swapped, mark, next]);
  useLetGoOnInput(!now && !!kept, (inside) => { if (!inside.has(t.id)) setKept(null); });
  return now || (kept === '' ? swapped : kept !== null);
}

export const THREAD_CLOSE_LABEL = 'Fold it to one line in this list: the thread stays as it is';

/**
 * The row with a line reads "subject \u00b7 line", the subject
 * whole (it wraps), the latest line giving way with an ellipsis, on the next line when a short part of
 * it would be all that fits beside the subject; Show opens the card to read it whole.
 * `unread`: a reply he has not read waits on it, the one unread dot every
 * list uses (.task-unread-dot) before Show. `byDefault`: folded by its word's rule, not by him.
 * `writing` (threads_card_stream): its session writes its words now; the line keeps its one line and
 * says so with the quiet "Writing" mark the open card's live entry uses. It never opens by itself.
 * Every card head names its thread (once experiment threads_conversation_status): the row's line is the thread's
 * TLDR from its data (headTldrOf over a row that draws nothing: its fresh latest, else the fallback),
 * on every folded row whatever folded it, never only what the open card happened to draw (`desc`: the
 * description the card draws, its time, for freshLatest). It is marked `data-tldr`. `description`: the
 * words of the open card's Description row (cardDescriptionOf), which its line never says, as the open
 * card's head never does, nor a sentence of its boxes' words (`boxWords`, the open card's everyBoxText): folded and open, the card says the same line.
 */
export function ThreadFoldedItem({ t, badge, onShow, desc, description, boxWords, unread = false, byDefault = false, writing = false }: { t: OrgThread; badge: ThreadBadge; onShow: () => void; desc?: { at?: string } | null; description?: string | null; boxWords?: readonly (string | null | undefined)[]; unread?: boolean; byDefault?: boolean; writing?: boolean }) {
  const descAt = desc?.at;
  const latest = useMemo(() => headTldrOf(t, { drawn: drawnOnFoldedRow(description, boxWords), desc: { ...(descAt ? { at: descAt } : {}) } }), [t, descAt, description, boxWords]);
  const words = latest
    ? (<span className="org-thread-folded-words" data-testid="org-thread-folded-words">
        <span className="org-thread-folded-subject" data-testid="org-thread-title">{t.title}</span>
        <span className="org-thread-folded-latest" data-testid="org-thread-folded-latest" title={latest}>
          <span className="org-thread-folded-sep" aria-hidden="true">{' \u00b7 '}</span><span data-testid="org-thread-latest" data-tldr="">{latest}</span>
        </span>
      </span>)
    : <span className={FOLD_WORDS} data-testid="org-thread-title">{t.title}</span>;
  return (
    <li className="org-thread-folded" data-testid="org-thread" data-thread-id={t.id} data-state={t.closed ? 'closed' : t.state} data-group={badge.group} data-user-folded="true" data-fold-default={byDefault ? 'true' : undefined} data-unread={unread ? 'true' : undefined} data-writing={writing ? 'true' : undefined}>
      <AskFoldLine testId="org-thread-folded" showTestId="org-thread-show" onShow={onShow} title="Show this thread's card"
        mark={<ThreadState badge={badge} threadId={t.id} />} words={words}
        extra={unread || writing ? (<>
          {writing && <span className="session-working-label org-thread-folded-writing" data-testid="org-thread-folded-writing">Writing</span>}
          {unread && <i className="task-unread-dot org-thread-folded-unread" role="img" aria-label="A reply you have not read" title="A reply you have not read" data-testid="org-thread-folded-unread" />}
        </>) : undefined} />
    </li>
  );
}
