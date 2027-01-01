/**
 * The one clock of a list's greyed cards (experiment threads_ack_stays): each leaves by itself one minute after the last press on
 * it (ack-stay-ends.ts), with the "Hide all acknowledged" key and without it. Nothing else ends a stay by time
 * (tests/web/stay-minute-guard.test.ts).
 *
 * Nothing he reads may move for it. So a card whose minute is over stays while he is in it: the line at the middle of its scroll
 * box runs through it (reads-here.ts, the line the list's keeper holds), or he writes in it (stay-writing.ts; an empty field with the focus counts while the card is in view). It goes once he has
 * scrolled on or left it, asked at the end of a scroll and at a change of the focus, and its minute never starts again. So does one
 * whose leaving no scroll could make good for the line he reads (stay-room.ts: near the top of a list). So do a card with a write of
 * his the server has not answered yet (gone now, it would come back with the answer) and every one while he holds a press down (what
 * moves then moves from under it). A Threads list that cannot scroll has no way to scroll on, so there the middle line keeps no card.
 *
 * The cards go in one commit around the middle line (minute-going.ts) with no motion (noteReleased `still`): a copy that fades keeps its room, and the keeper would read
 * heights that are about to go. One timeout for the next end of the list, never one a card; read again when the page is shown again.
 */
import { useEffect, useState } from 'react';
import { whenPressServed } from '@/utils/press-served';
import { scrollBoxOf } from '@/utils/scroll-box';
import { subscribeWorkingSecond } from '@/utils/working-clock';
import type { AckStays, Stay } from './ack-stay';
import { clearPast, undoStillOut } from './ack-stay-draw';
import { endOf, nextEnd, overAt, withoutEnds } from './ack-stay-ends';
import { focusPastClear } from './ack-stay-focus';
import { placeOnly } from './ack-stay-place';
import { noteReleased } from './ack-stay-release';
import { pressPending, watchPresses } from './let-go-input';
import { goAroundHisLine } from './minute-going';
import { readsHere } from './reads-here';
import { armDeadline } from './stay-clock';
import { waitForRoom } from './stay-room';
import { MIC_AT_WORK, cardsDrawn, writingIn } from './stay-writing';
import { inViewNow } from './thread-sweep-frame';

/** What a scroll says when it has ended: no engine but the newest tells it. */
const SCROLL_END_MS = 150;

/** What the clock of one list asks it. */
export interface MinuteOf {
  latest: { readonly current: AckStays };
  set: (f: (m: AckStays) => AckStays) => void;
  /** A card holding only its place keeps it past the minute, till his next input (useAckStay `placeTillInput`). */
  tillInput: () => boolean;
  /** A write of his on that card is not answered yet (stay-clear-all.ts `isOut`, as his Clear all asks it). */
  isOut?: (id: string) => boolean;
}

/** He reads `card` where it stands; `list`: in a Threads list, where that asks for a box he can scroll on in. */
function readsIn(card: HTMLElement, list: boolean): boolean {
  const box = list ? scrollBoxOf(card) : null;
  return (!box || box.scrollHeight > box.clientHeight + 1) && readsHere(card);
}

/** Why card `id` stays past its minute: he is in it (`in`), or something no event ends (`wait`); null: it goes. `away`: he comes back to the page, and has read nothing yet. */
function heldBy(id: string, s: Stay, of: MinuteOf, away: boolean): 'in' | 'wait' | null {
  if (s.pending || s.undoing || of.isOut?.(id)) return 'wait';
  if (typeof document === 'undefined') return null;
  const cards = cardsDrawn(id, endOf(of.latest.current, id));
  // The one card of the Card view (OneCardView.tsx), scrolled or not. One that is still his ends its minute as in a list, though it is all he looks at: what he is done
  // with on it goes in its line; words he has not sent keep it, and the caret in its field. One he came back to with nothing left on it stays as it is till he steps on.
  // Nor does its mic, which is on from card to card (card-voice.ts): the part it stands in is held by request-stands.ts.
  if (cards.some((c) => c.closest('.one-card-body') ? !c.closest('[data-his]') && inViewNow(c) : c.querySelector(MIC_AT_WORK))) return 'wait';
  if (cards.some((c) => c.closest('.one-card-body'))) return cards.some((c) => writingIn(c, document.activeElement)) ? 'in' : null;
  // Words not sent hold it wherever it is. A field with nothing in it does while he sees it: after a send the focus stays there by itself (composer-caret-keep.ts), however far he reads on.
  return cards.some((c) => writingIn(c, null) || (inViewNow(c) && (writingIn(c, document.activeElement) || (!away && readsIn(c, of.tillInput()))))) ? 'in' : null;
}

/** The focus is on a card that leaves, or on a box that does. */
function focusGoes({ ids, boxes }: { ids: readonly string[]; boxes: ReadonlyArray<readonly [string, string]> }): boolean {
  const on = typeof document === 'undefined' ? null : document.activeElement;
  if (!on || on === document.body) return false;
  const box = on.closest<HTMLElement>('[data-ack-id]')?.dataset.ackId;
  return ids.some((id) => cardsDrawn(id, null).some((c) => c.contains(on))) || boxes.some(([id, ack]) => ack === box && cardsDrawn(id, null).some((c) => c.contains(on)));
}

/** The clock of one list. Built at module level, so it holds no render of it (useLeanCallback.ts). */
export function stayMinutes(of: MinuteOf): { follow: () => void; stop: () => void } {
  let armed: number | null = null, disarm: (() => void) | null = null;
  let unwatch: (() => void) | null = null, unpress: (() => void) | null = null;
  // What no event tells (a mic at work, a write on its way) is asked for again with the page's one second clock.
  let again: (() => void) | null = null, soon: ReturnType<typeof setTimeout> | undefined, turn = 0;
  const drawn = (id: string): HTMLElement[] => (typeof document === 'undefined' ? [] : cardsDrawn(id, endOf(of.latest.current, id)));

  const arm = (): void => {
    const end = nextEnd(of.latest.current, Date.now());
    if (end === armed && disarm) return;
    disarm?.();
    armed = end;
    disarm = end === null ? null : armDeadline(end, (late) => { disarm = null; armed = null; look(late); });
  };

  /** It reads where the cards stand, so it waits for a press being served: his press draws first. */
  function look(away = false): void {
    const asked = turn;
    whenPressServed('stay minute', arm, () => { if (asked === turn) letGo(away); });
  }
  const quiet = (): void => { again?.(); again = null; };

  /** Lets go of every card whose minute is over and that nothing holds. */
  function letGo(away: boolean): void {
    clearTimeout(soon);
    const m = of.latest.current, over = overAt(m, Date.now());
    const kept = of.tillInput() ? placeOnly : undoStillOut;
    const places = over.filter(([, s]) => kept(s)), due = over.filter(([, s]) => !kept(s));
    const down = due.length > 0 && pressPending();
    const by = new Map(due.map(([id, s]) => [id, down ? 'wait' as const : heldBy(id, s, of, away)]));
    const free = () => new Set([...by].filter(([, why]) => !why).map(([id]) => id));
    const without = (x: AckStays, go: ReadonlySet<string>) => clearPast(x, new Set([...x.stays.keys()].filter((id) => !go.has(id))));
    // In a list he reads in, those it cannot scroll back for wait as one he is in does.
    if (of.tillInput() && !away && typeof document !== 'undefined' && document.visibilityState !== 'hidden' && free().size) for (const id of waitForRoom(without(m, free()), drawn)) by.set(id, 'in');
    const go = free(), held = [...by.values()];
    // A place alone holds no longer than its card's next input: its end is over, never asked for again.
    const spent = of.tillInput() ? places.map(([id]) => id) : [];
    if (go.size || spent.length) {
      const next = (x: AckStays) => { const left = go.size ? without(x, go) : { ids: [], boxes: [], next: x }; return { ...left, next: spent.length ? withoutEnds(left.next, spent) : left.next }; };
      const told = next(m);
      if (go.size) {
        // The focus goes on first from what leaves with it, as at his Hide all.
        if (focusGoes(told)) focusPastClear(undefined, new Set(told.ids));
        noteReleased(told.ids, told.boxes, { still: true });
      }
      const boxes = of.tillInput() ? [...go].flatMap(drawn).map((card) => scrollBoxOf(card)).filter((box) => box !== null) : [];
      goAroundHisLine(boxes, () => of.set((x) => next(x).next));
    }
    const waits = held.some((why) => why);
    if (waits && !unwatch) unwatch = watchHim(look);
    if (!waits) { unwatch?.(); unwatch = null; }
    if (!held.some((why) => why === 'wait')) quiet();
    else again ??= subscribeWorkingSecond(Date.now(), look);
    arm();
  }

  return {
    // The set changed: the next end may be another one, and one kept for a write goes as soon as it is answered. Asked after this commit, which it may not draw in.
    follow: () => {
      const m = of.latest.current;
      if (m.stays.size && !unpress && typeof document !== 'undefined') unpress = watchPresses();
      if (!m.stays.size) { unpress?.(); unpress = null; }
      if (overAt(m, Date.now()).length) { clearTimeout(soon); soon = setTimeout(look, 0); } else { unwatch?.(); unwatch = null; quiet(); arm(); }
    },
    stop: () => { disarm?.(); disarm = null; armed = null; unwatch?.(); unwatch = null; unpress?.(); unpress = null; turn++; quiet(); clearTimeout(soon); },
  };
}

/** Asks again (`look`) once he may have left: a scroll ended, the focus went, he pressed something, the page was resized or hidden. Only while a card is held. */
function watchHim(look: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, frame = 0;
  const scrolled = () => { clearTimeout(timer); timer = setTimeout(() => look(), SCROLL_END_MS); };
  // The frame after it: the page as his act left it, the focus on what it went to.
  const acted = () => { if (frame) cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { frame = 0; if (!pressPending()) look(); }); };
  const hidden = () => look();
  const on: ReadonlyArray<readonly [string, () => void]> = [['scroll', scrolled], ['focusin', acted], ['focusout', acted], ['click', acted], ['visibilitychange', hidden]];
  for (const [type, fn] of on) document.addEventListener(type, fn, { capture: true, passive: true });
  window.addEventListener('resize', scrolled);
  return () => {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    for (const [type, fn] of on) document.removeEventListener(type, fn, true);
    window.removeEventListener('resize', scrolled);
  };
}

/** Runs the clock of the list whose greyed set is `m` (useAckStay.tsx). `off`: a card that has none (AckStayOpts.noClock). */
export function useStayMinutes(m: AckStays, of: MinuteOf, off = false): void {
  const [clock] = useState(() => stayMinutes(of));
  useEffect(() => { if (!off) clock.follow(); }, [clock, m, off]);
  useEffect(() => () => clock.stop(), [clock]);
}
