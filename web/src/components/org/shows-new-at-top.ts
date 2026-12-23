/**
 * Whether a card that enters a list of threads ABOVE what he sees is simply drawn there, in view.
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
 * Typing lasts until the input that left the field has ended, and no longer: ANY input of his that
 * ends, anywhere on the page, with no field of the list being typed in, ends it (useShowsNewAtTop).
 * And while a press of his is down nothing is drawn at the top: it would move what he presses on.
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
import { pressPending, useLetGoOnInput } from './let-go-input';

/** How far from 0 the box's scroll still counts as its very top. */
export const AT_TOP_PX = 1;

/** Where he is in a list: at its very top, and typing in one of its fields (by his keys, or by his voice). */
export interface ListTop { atTop: boolean; typing: boolean }

/** THE rule: a card entering above what he sees is drawn in view. Pure. */
export function showsNewAtTop(at: ListTop): boolean {
  return at.atTop && !at.typing;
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

/**
 * Where he is in the list `root`: the box that scrolls it at its very top (a list in no scrolling box
 * is at it), and the focus in a field of the list he types in (isTypingField) or a dictation running
 * at a mic key of the list (dictationPlacesIn).
 */
export function listTopOf(root: HTMLElement | null, doc: Doc = page()): ListTop {
  if (!root) return { atTop: false, typing: false };
  const box = scrollBoxOf(root);
  return { atTop: !box || box.scrollTop <= AT_TOP_PX, typing: writingAt(root, doc).length > 0 };
}

/** The rule read from a list's root. */

/** The rule read from a list's root. */
export const showsNewAtTopIn = (root: HTMLElement | null): boolean => showsNewAtTop(listTopOf(root));

/**
 * Whether his writing is over, asked when an input of his has ended (anywhere on the page) or a
 * dictation has: he writes in no field of the list now (`typing`: no focused field, no live
 * dictation) and no press of his is down (`pressed`: its end asks again). Pure.
 */
export function writingOver(at: { typing: boolean; pressed: boolean }): boolean {
  return !at.typing && !at.pressed;
}

/** THE rule with what the list remembers: free while it holds, he left no field by an input still to end (`wrote`), and no press is down. Pure. */
export function freeAtTop(at: ListTop & { wrote: boolean; pressed: boolean }): boolean {
  return !at.wrote && !at.pressed && showsNewAtTop(at);
}

/** The rule of one list as its views read it: `free()` now, and `turn`, which changes when his writing ended (draw again). */
export interface ListTopRule { free: () => boolean; turn: number }

/**
 * THE rule for the list at `rootRef`, with his writing remembered until the input that left it has
 * ENDED. Leaving a field is the START of a press (the focus goes at pointerdown): a list that took
 * its true order then would move under his pointer before his click landed. `wrote` carries "he was
 * typing" across that ONE input and no further: his writing is over when ANY input of his ends,
 * wherever on the page (the card he wrote in, its Send, another card, the chat, another pane:
 * let-go-input.ts, the frame after a press's end, a key's end, a wheel), and he writes in no field
 * then; and when a dictation ends while no press is down (writingOver).
 * While a press is down the list is not free (freeAtTop): a card drawn at the top then would move
 * what he presses on before his click. What was refused for that press alone is drawn when it ends.
 */
export function useShowsNewAtTop(on: boolean, rootRef: RefObject<HTMLElement | null>): ListTopRule {
  const wrote = useRef(false);
  // A view asked during a press and was refused for it alone: asked again once the press has ended.
  const owed = useRef(false);
  const [turn, setTurn] = useState(0);
  // Asked at the end of an input of his and of a dictation: his writing over, or a press's refusal to make good.
  const ended = useLeanCallback(() => {
    const at = { typing: listTopOf(rootRef.current).typing, pressed: pressPending() };
    if (at.pressed) return;
    const over = wrote.current && writingOver(at);
    if (!over && !owed.current) return;
    if (over) wrote.current = false;
    owed.current = false;
    setTurn((n) => n + 1);
  }, [rootRef]);
  useEffect(() => {
    const root = rootRef.current;
    if (!on || !root) { wrote.current = false; owed.current = false; return; }
    const note = () => { if (listTopOf(root).typing) wrote.current = true; };
    note();
    root.addEventListener('focusin', note);
    const off = onDictationChange(() => { note(); ended(); });
    return () => { root.removeEventListener('focusin', note); off(); };
  }, [on, rootRef, ended]);
  useLetGoOnInput(on, ended, true);
  const free = useLeanCallback(() => {
    if (!on) return false;
    const at = { ...listTopOf(rootRef.current), wrote: wrote.current, pressed: pressPending() };
    if (at.pressed && freeAtTop({ ...at, pressed: false })) owed.current = true;
    return freeAtTop(at);
  }, [on, rootRef]);
  return { free, turn };
}
