/**
 * His own leaves and his input, as every run of a thread card's close reads them (leave-motion.ts):
 * the threads he just took away himself and the answers he acknowledged alone (useLeaveCard.ts), his
 * last press, where the pointer rests, and the page's visibility. Moved out of leave-motion-parts.ts to
 * keep it a size a person can read (2026-12-12 review r2 m5); the behaviour is unchanged.
 */
import { inputPressedAt } from '@/utils/input-time';
import { CARD_ROWS } from './leave-motion-names';

/** How long his own action on a card counts as his (a write the server answers late, flag leave-at-once off). */
const OWN_LEAVE_MS = 30_000;

// ---------- his own leaves (useLeaveCard.ts) ----------

/** Each thread he just took away himself: when (performance.now()). */
const ownLeaves = new Map<string, number>();

/**
 * He took this thread's card away himself (useLeaveCard): its close is his, never held for the
 * pointer. With the switch off (`on` false) nothing is written: nothing would read it. Returns the
 * undo his write's refusal calls: only an accepted write makes a leave his (2026-12-07: a press the
 * server refused was still his when the node moved the card a few seconds later, so its leave was
 * logged and drawn as his Acknowledge).
 */
export function noteOwnLeave(threadId: string, on: boolean): () => void {
  if (!on) return NO_UNDO;
  const now = performance.now();
  pruneOwnLeaves(now);
  // Timed from the press itself when this runs in its handler (the event reached the page a moment before).
  const at = input && now - input.at < INPUT_MS ? input.at : now;
  const was = ownLeaves.get(threadId);
  ownLeaves.set(threadId, at);
  return () => { if (ownLeaves.get(threadId) !== at) return; if (was === undefined) ownLeaves.delete(threadId); else ownLeaves.set(threadId, was); };
}

const NO_UNDO = (): void => {};

/**
 * His press on this thread's card is held greyed in place by its list for the stay (useAckStay.tsx
 * hold): it takes the card nowhere, so its note as his own leave goes. Only the stay's end lets the card
 * go (a release), and a move the node makes meanwhile is the node's: its greyed copy stays in the old
 * place at the card's height, "Moved to <group>" (leave-motion-stay.ts staysForMove), as for a card he
 * never pressed (the old list, 2026-12-10: news moving a card he had followed up left a one-line note
 * there, the cards below rising). A refused write's undo of that note then does nothing.
 */
export function heldNoLeave(threadId: string): void {
  ownLeaves.delete(threadId);
}

function pruneOwnLeaves(now: number): void {
  for (const [id, at] of ownLeaves) if (now - at > OWN_LEAVE_MS) ownLeaves.delete(id);
}

/** How many of his own leaves are kept now (tests/web/leave-motion-costs.test.ts). */
export const ownLeaveCount = (): number => ownLeaves.size + ownEntries.size;

/** Each answer of a card he acknowledged alone, by thread and the id its Acknowledge sent: when. */
const ownEntries = new Map<string, number>();
const entryKey = (threadId: string, ackId: string) => `${threadId}\n${ackId}`;

/** He acknowledged these answers of the card alone (the card stays): each leaves with the close motion. Off: nothing is written. Returns the undo of a refused write (noteOwnLeave). */
export function noteOwnEntryAcks(threadId: string, ackIds: readonly string[], on: boolean): () => void {
  if (!on) return NO_UNDO;
  const now = performance.now();
  for (const [k, at] of ownEntries) if (now - at > OWN_LEAVE_MS) ownEntries.delete(k);
  const at = input && now - input.at < INPUT_MS ? input.at : now;
  const was = new Map(ackIds.map((id) => [entryKey(threadId, id), ownEntries.get(entryKey(threadId, id))] as const));
  for (const k of was.keys()) ownEntries.set(k, at);
  return () => {
    for (const [k, before] of was) {
      if (ownEntries.get(k) !== at) continue;
      if (before === undefined) ownEntries.delete(k); else ownEntries.set(k, before);
    }
  };
}

/**
 * The read his accepted Acknowledge of answers starts lands this soon after the server took it (ms):
 * a card that leaves later is the node's doing, not his (2026-12-07: the node moved a card to Needs you
 * seconds after his press on one of its boxes, and its leave was his, so it never stayed to say so).
 */
export const ANSWERED_MS = 3_000;
/** When the server took his Acknowledge of answers of each thread (performance.now()). */
const answered = new Map<string, number>();

/** The server took his Acknowledge of answers of this thread (useLeaveCard.ts patchCard). */
export function entryAcksAnswered(threadId: string, now: number = performance.now()): void {
  for (const [id, at] of answered) if (now - at > OWN_LEAVE_MS) answered.delete(id);
  answered.set(threadId, now);
}

/**
 * When he last acknowledged answers of one of these threads (one alone, or all of a card), or null:
 * a card his Acknowledge of its answers takes away (a Working card drawn for him for an unread
 * answer, back in Working once it is read) is his own leave of it too, until ANSWERED_MS after the
 * server took it.
 */
export function answersLeftByHimAt(ids: readonly string[]): number | null {
  const now = performance.now();
  let at: number | null = null;
  for (const [k, t] of ownEntries) {
    const id = k.slice(0, k.indexOf('\n'));
    if (now - t > OWN_LEAVE_MS || !ids.includes(id)) continue;
    const took = answered.get(id);
    if (took !== undefined && took >= t && now - took > ANSWERED_MS) continue;
    at = Math.max(at ?? 0, t);
  }
  return at;
}

/** A look of a thread in a list that is no card of it: its move's line ("Moved to"), its folded line. */
export const LINE_LOOKS = '[data-testid="org-thread-move-note"], [data-user-folded]';

/** When he acknowledged this answer of the thread alone, or null. */
export function entryLeftByHimAt(threadId: string, ackId: string): number | null {
  const at = ownEntries.get(entryKey(threadId, ackId));
  return at !== undefined && performance.now() - at <= OWN_LEAVE_MS ? at : null;
}

/** His last press (a click, a key): when, and whether it was a click outside every card (his own change of the view). */
let input: { at: number; outside: boolean } | null = null;
/** A press this recent is the one a handler running now answers. */
const INPUT_MS = 100;
let watching = false;

/** Listens for his presses on the page (once, with the first surface's run). */
export function watchInput(): void {
  if (watching) return;
  watching = true;
  // Only a click changes the view: a key typed in the chat's box while a card leaves is no change of it.
  // On the page's own clock (inputPressedAt): a stamp on another clock (macOS WebKit under automation
  // gave about 8.2e11 ms) would start every close's fade in the far future, a copy left for good.
  document.addEventListener('click', (e) => { input = { at: inputPressedAt(e), outside: !(e.target instanceof Element) || !e.target.closest(CARD_ROWS) }; }, true);
  document.addEventListener('keydown', (e) => { input = { at: inputPressedAt(e), outside: false }; }, true);
  // Where the pointer rests, for every list: a close held for the card under it (leave-motion.ts).
  const onPointer = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' }; };
  document.addEventListener('pointermove', onPointer, { capture: true, passive: true });
  document.addEventListener('pointerover', onPointer, { capture: true, passive: true });
  document.documentElement.addEventListener('pointerleave', () => { pointer = null; }, { passive: true });
  document.addEventListener('visibilitychange', () => { for (const fn of [...onVisibility]) fn(); });
}

/**
 * Each run's end of what it plays, at a change of the page's visibility: a hidden page draws no frame,
 * so a close it was playing would stall as a grey shell until he comes back.
 */
const onVisibility = new Set<() => void>();
export function whenVisibilityChanges(fn: () => void): () => void {
  onVisibility.add(fn);
  return () => { onVisibility.delete(fn); };
}

let pointer: { x: number; y: number; touch: boolean } | null = null;
/** Where the pointer rests on the page, or null: off it, or not seen yet. `touch`: a finger, which rests nowhere once lifted. */
export const pointerNow = (): { x: number; y: number; touch: boolean } | null => pointer;

/** The card is under the pointer as the browser sees it (`:hover`; a page that cannot tell says yes). */
export function hovered(card: Element): boolean {
  try { return card.matches(':hover'); } catch { return true; }
}
/** The window is his to read: it holds the focus (a page that cannot tell says yes). */
export const windowHis = (): boolean => typeof document.hasFocus !== 'function' || document.hasFocus();

/** When he last clicked outside every card (performance.now() time), or -Infinity. */
export function viewChangedAt(): number {
  return input?.outside ? input.at : -Infinity;
}

/** When he took one of these threads' cards away himself, or null: none of them is his (lately). */
export function leftByHimAt(ids: readonly string[]): number | null {
  pruneOwnLeaves(performance.now());
  const at = ids.map((id) => ownLeaves.get(id)).filter((x): x is number => x !== undefined);
  return at.length ? Math.max(...at) : null;
}
