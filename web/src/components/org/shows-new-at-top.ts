/**
 * Whether a card that enters a list of threads ABOVE what he sees is simply drawn there, in view.
 *
 * OFF since 2026-12-23 (DRAWN_IN_VIEW below): every view holds what he sees and shows a dot. The
 * text under this line says what the rule was while it was on; the one place stays so that every
 * view keeps asking it here and none writes its own.
 *
 * THE rule, one for every view that lists the same threads newest first (the Threads list: its feed,
 * useFeedHold.ts R3, and its scroll keeper, useThreadsHold.ts; a time-ordered view of them): each
 * view calls `showsNewAtTop` (through `showsNewAtTopIn` for a list root) and never writes its own.
 *
 *  - the list is at its very top and he is typing in no field of it: the new card is drawn at the
 *    top, in view, and no top dot shows (he is where news comes in, and nothing he was doing is
 *    moved from under him). The keeper lets go only for that: a card that entered, or was placed
 *    again, above the row it holds (hooks/scroll-anchor-rows.ts aboveChanged); a card above that
 *    only grows or shrinks is held as everywhere else;
 *  - he scrolled down, or he is typing in a card's field: nothing he sees moves; the card lands
 *    above the view, the keeper holds what he reads, and the top dot goes to the card.
 * Typing lasts until the input that left the field has ended, and no longer: while a press of his
 * is still to end nothing is drawn at the top (it would move what he presses on), and that is all
 * the list keeps of his typing (useShowsNewAtTop).
 * DICTATING into a card's field is typing (the phone app reads it the same way): while a dictation
 * whose mic key is in the list records, or its words still arrive, a card drawn above would push
 * away the field he is speaking into. It is read from the dictation itself (utils/dictation-live.ts),
 * never from the focus, which can leave the field while he speaks.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { isTypingField } from '@/utils/focus-unless-typing';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { dictationPlacesIn, onDictationChange } from '@/utils/dictation-live';
import { pressPending, useInputEnded } from './let-go-input';

/** How far from 0 the box's scroll still counts as its very top. */
export const AT_TOP_PX = 1;

/** Where he is in a list: at its very top, and typing in one of its fields (by his keys, or by his voice). */
export interface ListTop { atTop: boolean; typing: boolean }

/**
 * Whether any place draws a new card in his view by itself. None does (2026-12-23, the user, after a
 * new card at the very top pushed away the card he was talking to: "the thread in my page, you may
 * not move its place ... show a dot and let the user click it; if it is not in my view, fine"):
 * what he sees is his anchor wherever he is, at the very top too.
 */
const DRAWN_IN_VIEW = false as boolean;

/** THE rule: a card entering above what he sees is drawn in view. Never now (DRAWN_IN_VIEW): it waits behind its dot. Pure. */
export function showsNewAtTop(at: ListTop): boolean {
  return DRAWN_IN_VIEW && at.atTop && !at.typing;
}

/**
 * Where he is in the list `root`: the box that scrolls it at its very top (a list in no scrolling box
 * is at it), and the focus in a field of the list he types in (isTypingField) or a dictation running
 * at a mic key of the list (dictatingIn).
 */
type Doc = Pick<Document, 'activeElement'> | undefined;
const page = (): Doc => (typeof document === 'undefined' ? undefined : document);

/** The places of `root` he writes at now: the field of it with the focus, and each mic key of it a dictation runs at. */
function writingAt(root: HTMLElement, doc: Doc): Element[] {
  const active = doc?.activeElement ?? null;
  return [...(active && root.contains(active) && isTypingField(active) ? [active] : []), ...dictationPlacesIn(root)];
}

/** He writes in the list `root` now, by his keys or by his voice: read from the focus and the dictations, no place on the page. */
const writesIn = (root: HTMLElement | null, doc: Doc = page()): boolean => !!root && writingAt(root, doc).length > 0;

/**
 * Where he is in the list `root`: the box that scrolls it at its very top (a list in no scrolling box
 * is at it), and the focus in a field of the list he types in (isTypingField) or a dictation running
 * at a mic key of the list (dictationPlacesIn).
 */
export function listTopOf(root: HTMLElement | null, doc: Doc = page()): ListTop {
  if (!root) return { atTop: false, typing: false };
  const box = scrollBoxOf(root);
  return { atTop: !box || box.scrollTop <= AT_TOP_PX, typing: writesIn(root, doc) };
}

/** The rule read from a list's root. */

/** The rule read from a list's root. */
export const showsNewAtTopIn = (root: HTMLElement | null): boolean => showsNewAtTop(listTopOf(root));

/**
 * Whether his writing is over, asked when an input of his has ended (anywhere on the page) or a
 * dictation has: he writes in no field of the list now (`typing`: no focused field, no live
 * dictation) and no press of his is still to end (`pressed`: its end asks again). Pure.
 */
export function writingOver(at: { typing: boolean; pressed: boolean }): boolean {
  return !at.typing && !at.pressed;
}

/** THE rule while a press of his may still land: free when it holds and no press is still to end. Pure. */
export function freeAtTop(at: ListTop & { pressed: boolean }): boolean {
  return !at.pressed && showsNewAtTop(at);
}

/** The rule of one list as its views read it: `free()` now, and `turn`, which changes when his writing ended (draw again). */
export interface ListTopRule { free: () => boolean; turn: number }

/**
 * THE rule for the list at `rootRef`, read from what is true NOW and nothing remembered: he is at
 * the very top, he writes in no field of the list, and no press of his is still to end
 * (let-go-input.ts pressPending: from its start until its click is delivered, or the frame after a
 * press that made none). Leaving a field is the START of a press (the focus goes at pointerdown): a
 * list that took its true order then would move under his pointer before his click landed, and so
 * would a card drawn at the top during any other press. The press itself carries "he was typing"
 * across the one input that left the field, so nothing can outlast it (2026-12-23 review: a memory
 * of the cards he wrote in ended only at an input in another card of the list, so after his Send,
 * a click in the chat, a dictation stopped with no field focused, or a field the page itself took
 * the focus from, the list was never free again and every new card waited behind a dot).
 * `turn` asks the views to draw again once what refused them is over: at the end of ANY input of
 * his, wherever on the page (a press's click as it is delivered, the frame after a press that made
 * none, a key's end, a wheel), and at a dictation's end, when he writes in no field then (writingOver).
 */
export function useShowsNewAtTop(on: boolean, rootRef: RefObject<HTMLElement | null>): ListTopRule {
  // A view asked while he wrote or pressed and was refused: asked again once that is over.
  const owed = useRef(false);
  const [turn, setTurn] = useState(0);
  const ended = useLeanCallback(() => {
    // Asked at every key he types and every wheel: his writing alone, never where the list is scrolled, which lays the page out.
    if (!owed.current || !writingOver({ typing: writesIn(rootRef.current), pressed: pressPending() })) return;
    owed.current = false;
    setTurn((n) => n + 1);
  }, [rootRef]);
  useEffect(() => {
    if (!on) { owed.current = false; return; }
    return onDictationChange(ended);
  }, [on, ended]);
  useInputEnded(on, ended);
  const free = useLeanCallback(() => {
    if (!on) return false;
    const at = { ...listTopOf(rootRef.current), pressed: pressPending() };
    if (at.typing || at.pressed) owed.current = true;
    return freeAtTop(at);
  }, [on, rootRef]);
  return { free, turn };
}
