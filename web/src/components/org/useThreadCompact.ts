/**
 * Compact on one thread card (experiment threads_compact): the hooks around the pure model
 * (thread-compact-model.ts).
 *
 *  - useThreadCompact: the card's boxes ask which of them are drawn as one combined box. It keeps the
 *    latch (a record Walnut wrote by itself is not drawn while he looks at the card), and tells the
 *    card's menu what it may offer. The server's rules are asked with the boxes the card drew
 *    (partsOfBoxes, compactDrawnOf, compactRefusalOf), so a card works its boxes out once per draw.
 *  - useCompactMenu: the card's menu (ThreadCardMenu.tsx) asks what to offer and gets the two
 *    calls. "Compact replies" asks the agent that keeps the thread, and the card says so: its replies
 *    stay a box each until that agent writes one. While a call runs the rows are busy; nothing is drawn
 *    as done from its answer: a record comes with the node's next read of its threads. Undo names
 *    the record the card draws (its `at`): when Walnut combined the replies again since, the server
 *    refuses it (`stale`), the card says so, and the newer record is drawn.
 *  - useCompactFailure: the card's own line says whom a call asked, or that it did not go.
 *
 * The boxes and the menu are far apart in the card (the menu sits in its tools row), so what the
 * boxes know is kept per drawn card, by the card's own id (useLeaveCard.ts ThreadCardId), and dropped
 * when that card is drawn no more. A card drawn outside a list's ThreadItem has no id and no menu rows.
 *
 * With the experiment off no card is in that store and none listens to it: a list of a few hundred
 * cards would else hold three listeners a card for a feature that draws nothing (compactListenersForTests).
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { ApiError } from '@/api/api-error';
import { compactUndoStale, runThreadsCompact, undoThreadsCompact } from '@/api/org-threads-compact';
import { useExperimental } from '@/hooks/useExperimental';
import { useMinuteNow } from '@/utils/minute-clock';
import { log } from '@/utils/log';
import { COMPACT_ASKED_MIN, COMPACT_ID, compactDrawnOf, compactParts, compactRecordOf, compactRefusalOf, partsOfBoxes, sameParts, storedOfRow, type CompactPart, type CompactThread } from '../../../../src/core/org/thread-compact';
import type { CardBox } from './thread-card-boxes-model';
import { boxGreyed } from './ack-stay';
import { COMPACT_FAILED_WORDS, NO_COMPACT_MENU, UNDO_COMPACT_FAILED_WORDS, UNDO_COMPACT_NOTHING_WORDS, UNDO_COMPACT_STALE_WORDS, compactFoldOf, compactMenuOf, compactRunWords, latchNext, type CompactFold, type CompactLatch, type CompactMenu } from './thread-compact-model';
import { UNREACHED_WORDS, type WriteFailure } from './thread-write-failure';
import { useAckStaysOf } from './ack-stay-store';
import { ThreadCardId } from './useLeaveCard';

/**
 * What one drawn card knows of its compact: where its thread is kept, what its menu offers, a call
 * out, a call that failed. `at`: the record the card draws (its time), which its Undo names. `stale`:
 * the record his Undo named that the server holds no more (replaced by a newer one).
 */
/** `owner`: the task whose record the card drew (a card of a task below): its Compact and Undo name it. */
interface CardCompact { node?: string; owner?: string; thread: string; menu: CompactMenu; busy: boolean; failure: WriteFailure | null; at?: string; stale?: string }

const cards = new Map<string, CardCompact>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const NO_SUBSCRIBE = (): (() => void) => () => {};
const tell = (): void => { for (const fn of [...listeners]) fn(); };
/** What a hook of a card listens with: the store, only for a card with an id while the experiment is on. */
const listenWhen = (on: boolean, card: string | undefined): typeof subscribe => (on && card ? subscribe : NO_SUBSCRIBE);

/** Tests: how many readers listen to the store, and how many cards it holds. */
export function compactListenersForTests(): { listeners: number; cards: number } {
  return { listeners: listeners.size, cards: cards.size };
}

/** One card's entry changed (a new object, so its readers draw again); `null` drops it. */
function put(card: string, next: Partial<CardCompact> | null): void {
  const was = cards.get(card);
  if (!next) { if (was) { cards.delete(card); tell(); } return; }
  const now: CardCompact = { thread: '', menu: NO_COMPACT_MENU, busy: false, failure: null, ...was, ...next };
  if (was && was.node === now.node && was.owner === now.owner && was.thread === now.thread && was.menu.compact === now.menu.compact && was.menu.undo === now.menu.undo && was.busy === now.busy && was.failure === now.failure && was.at === now.at && was.stale === now.stale) return;
  cards.set(card, now);
  tell();
}

/** The element is inside the window now. Coarse on purpose: a card scrolled out inside its list reads in view here, and the observer says otherwise a frame later. */
function inWindow(el: Element | null): boolean {
  if (!el || typeof document === 'undefined' || document.hidden) return false;
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth && (r.width > 0 || r.height > 0);
}

/** The card taken as in front of him: what a render assumes before the card was measured (useThreadCompact). */
const IN_VIEW = (): boolean => true;
/** The card taken as out of his view: a record he was just told about is drawn at once. */
const AWAY = (): boolean => false;
const NO_PARTS: readonly CompactPart[] = [];

type Box = CardBox<OrgThreadMessage>;
/** The page's copy of a thread as the server's rules read it: the same fields, which the page's types name on their own. */
const forRules = (t: OrgThread): CompactThread => t as unknown as CompactThread;
const NO_SHARED: ReadonlySet<string> = new Set();

/**
 * The combined box of this card, or null. `open`: its open boxes as drawn. `ground`: the element the
 * boxes are drawn in, watched only while a record waits for the card to leave his view. `node`: the
 * task that keeps the thread (the card's menu calls the server with it).
 */
export function useThreadCompact(t: OrgThread, open: readonly Box[], x: { node?: string; ground: RefObject<Element | null> }): CompactFold<OrgThreadMessage> | null {
  const on = useExperimental(COMPACT_ID);
  const card = useContext(ThreadCardId);
  const stay = useAckStaysOf((m) => m.stays.get(t.id));
  const { node, ground } = x;
  // Nothing changes under his eyes (latchNext says why): kept for this drawing of the card, so a list
  // opened again draws what is stored. The latch is state, moved only by a drawing React kept: a
  // render writes nothing and measures nothing (one React throws away would else move the latch).
  // A compact he undid is kept on the thread as a memory with no words: no record to draw (compactRecordOf).
  const record = on ? compactRecordOf(t.compact) : null;
  const [latch, setLatch] = useState<CompactLatch>(() => latchNext(undefined, record, IN_VIEW));
  // His Undo named the record this card draws and the server holds a newer one (`stale`): he was told
  // the card shows the newer version, so that one is drawn at once, in view or not.
  const staleAt = useSyncExternalStore(listenWhen(on, card), () => (on && card ? cards.get(card)?.stale : undefined));
  const told = !!staleAt && latch.shown?.at === staleAt;
  // What this render draws: the same rule, a record Walnut wrote by itself taken as in front of him
  // until the card was measured (below), so the card never changes first and is held after.
  const { shown, held } = latchNext(latch, record, told ? AWAY : IN_VIEW);
  // Drawn: now the card is measured, and a record that came for a card out of his view is taken.
  useLayoutEffect(() => {
    const next = latchNext(latch, record, () => !told && inWindow(ground.current));
    if (next !== latch) setLatch(next);
  }, [latch, record, ground, told]);
  useEffect(() => {
    if (!held) return undefined;
    const take = (): void => setLatch((was) => latchNext(was, held, AWAY));
    const el = ground.current;
    // Nothing to watch it with: never held for good.
    if (!el || typeof IntersectionObserver === 'undefined') { take(); return undefined; }
    const seen = new IntersectionObserver((entries) => { if (entries.length && !entries[entries.length - 1]!.isIntersecting) take(); });
    seen.observe(el);
    return () => seen.disconnect();
  }, [held, ground]);
  // The card's unread replies, from the boxes it drew: worked out once, for the record drawn and for the menu.
  const parts = useMemo(() => (on ? partsOfBoxes(forRules(t), open) : NO_PARTS), [on, t, open]);
  // The server's one rule for a record that is drawn (compactDrawnOf), on the record this card shows.
  const drawn = useMemo(() => compactDrawnOf(parts, shown ?? undefined, true), [parts, shown]);
  const fold = useMemo(() => compactFoldOf(open, drawn, (a) => boxGreyed({ stays: new Map(stay ? [[t.id, stay]] : []) }, t.id, a.id, a.at)), [open, drawn, stay, t.id]);
  // The card of a task below draws its boxes by its own rules (its decision box, a completed task's
  // reasons: PoppedThreadCard.tsx), the server by those of the thread's own card, on the record where
  // it lives: it offers Compact only where both take the same replies, so a press never asks for what
  // the server would not take, nor combines a reply this card keeps apart.
  // The minute clock, only on such a card: the server's rule reads the time (a reply still being written).
  const minute = useMinuteNow(on && !!t.owner);
  const agrees = useMemo(() => !on || !t.owner || sameParts(parts, compactParts(storedOfRow(forRules(t)), NO_SHARED, minute)), [on, t, parts, minute]);
  // The menu's "Compact replies": the server's rule for what it would take when he asks.
  const refusal = useMemo(() => (on && !t.closed && agrees ? compactRefusalOf(parts, forRules(t), COMPACT_ASKED_MIN) : 'few'), [on, t, parts, agrees]);
  const menu = compactMenuOf({ on, closed: !!t.closed, refusal, drawn: !!fold });
  // The record its Undo names: the one drawn.
  const at = fold && shown ? shown.at : undefined;
  useLayoutEffect(() => {
    if (!card) return;
    // Off: the card keeps nothing (an entry from while it was on is dropped), so nothing is told to anyone.
    if (!on) { put(card, null); return; }
    const was = cards.get(card)?.menu;
    // Its rows changed: what a call asked for is drawn now (call), so they are no longer busy.
    const moved = !!was && (was.compact !== menu.compact || was.undo !== menu.undo);
    put(card, { ...(node ? { node } : {}), ...(t.owner ? { owner: t.owner.task_id } : {}), thread: t.id, menu, at, ...(moved ? { busy: false } : {}), ...(moved && cards.get(card)?.failure?.said ? { failure: null } : {}) });
  }, [card, on, node, t.owner?.task_id, t.id, menu.compact, menu.undo, at]); // eslint-disable-line react-hooks/exhaustive-deps -- the menu by its two rows
  useLayoutEffect(() => () => { if (card) put(card, null); }, [card]);
  return fold;
}

/** What the card's menu draws for Compact: its rows, whether a call is out, and the calls. Null: no row. */
export interface CompactMenuState { menu: CompactMenu; busy: boolean; run: () => void; undo: () => void; clear: () => void }

async function call(card: string, how: 'run' | 'undo'): Promise<void> {
  const c = cards.get(card);
  if (!c?.node || c.busy) return;
  const { node, owner, thread, at } = c;
  put(card, { busy: true, failure: null, stale: undefined });
  let why: string | null = null;
  let said: true | undefined;
  let stale: string | undefined;
  try {
    if (how === 'run') { const r = compactRunWords(await runThreadsCompact(node, thread, owner)); why = r?.words ?? null; said = r?.said; }
    // Undo names the record he sees drawn, so a newer one Walnut wrote since is never taken off unseen.
    else if (!(await undoThreadsCompact(node, thread, at, owner)).undone) why = UNDO_COMPACT_NOTHING_WORDS;
  } catch (err) {
    log.warn('org-threads', how === 'run' ? 'compact not run' : 'compact not undone', { taskId: node, threadId: thread, error: err instanceof Error ? err.message : String(err) });
    // No answer at all: the server was not reached (thread-write-failure.tsx failureWords).
    const unreached = !(err instanceof ApiError) || err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504;
    // The record he saw was replaced by a newer one: nothing was undone, and the card draws the newer one.
    if (how === 'undo' && compactUndoStale(err)) stale = at;
    why = unreached ? UNREACHED_WORDS : stale ? UNDO_COMPACT_STALE_WORDS : how === 'run' ? COMPACT_FAILED_WORDS : UNDO_COMPACT_FAILED_WORDS;
  }
  // The card may be drawn no more by now: nothing is kept for it then.
  if (!cards.has(card)) return;
  // Taken: the rows stay busy until the node's next read shows it (the menu's rows change), so a
  // second press never asks for what is already on its way; never for good.
  const failure: WriteFailure | null = why ? { how: 'other', why, ...(said ? { said } : {}) } : null;
  put(card, { busy: !why, failure, stale });
  if (!why) setTimeout(() => { if (cards.has(card)) put(card, { busy: false }); }, SETTLE_MS);
  // Said until he opens the menu again (ThreadCardMenu.tsx); whom it asked, until the card's rows change
  // too. A failure never for good: a card whose menu
  // has no row left has nothing to press that would take the line away.
  else if (!said) setTimeout(() => { if (cards.get(card)?.failure === failure) put(card, { failure: null }); }, FAILURE_MS);
}

/** The longest the rows stay busy after a call the server took, waiting for the read that shows it. */
const SETTLE_MS = 10_000;
/** How long a call that did not go is said on the card. */
const FAILURE_MS = 30_000;

/** Built at module level (hooks/useLeanCallback.ts says why): its calls keep the card's id, never the render that asked for them. */
function compactMenuState(card: string | undefined, c: CardCompact | undefined): CompactMenuState | null {
  if (!card || !c?.node || (!c.menu.compact && !c.menu.undo)) return null;
  return { menu: c.menu, busy: c.busy, run: () => void call(card, 'run'), undo: () => void call(card, 'undo'), clear: () => put(card, { failure: null }) };
}

/** The Compact rows of this card's menu (thread-compact-menu.tsx), or null when it has none. */
export function useCompactMenu(): CompactMenuState | null {
  const on = useExperimental(COMPACT_ID);
  const card = useContext(ThreadCardId);
  const c = useSyncExternalStore(listenWhen(on, card), () => (on && card ? cards.get(card) : undefined));
  return useMemo(() => compactMenuState(card, c), [card, c]);
}

/** A Compact call of this card that did not go, for the card's own failure line (thread-write-failure.tsx CardWriteFailure). */
export function useCompactFailure(): WriteFailure | null {
  const on = useExperimental(COMPACT_ID);
  const card = useContext(ThreadCardId);
  return useSyncExternalStore(listenWhen(on, card), () => (on && card ? cards.get(card)?.failure ?? null : null));
}
