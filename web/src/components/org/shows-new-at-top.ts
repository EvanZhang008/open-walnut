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
import { cardsHolding, useLetGoOnInput } from './let-go-input';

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
export const showsNewAtTopIn = (root: HTMLElement | null): boolean => showsNewAtTop(listTopOf(root));

/** The threads whose cards he writes in now (by his keys or his voice) in `root`; null when he writes in none of its fields. */
export function writingIn(root: HTMLElement | null, doc: Doc = page()): ReadonlySet<string> | null {
  const at = root ? writingAt(root, doc) : [];
  if (!at.length) return null;
  const out = new Set<string>();
  for (const el of at) for (const id of cardsHolding(el)) out.add(id);
  return out;
}

/**
 * Whether his writing in the cards `wrote` is over at the end of an input of his in the cards
 * `inside`: he writes in no field now, and the input was in none of those cards. A press on the card
 * he was writing in (its Send, its Acknowledge) leaves the list as it is: what he reaches for next is
 * in that card. Pure.
 */
export function writingOver(wrote: ReadonlySet<string>, inside: ReadonlySet<string>, typing: boolean): boolean {
  if (typing) return false;
  for (const id of wrote) if (inside.has(id)) return false;
  return true;
}

/** The rule of one list as its views read it: `free()` now, and `turn`, which changes when his writing ended (draw again). */
export interface ListTopRule { free: () => boolean; turn: number }

/**
 * THE rule for the list at `rootRef`, with his writing remembered until the input that left it has
 * ENDED. Leaving a field is the START of a press (the focus goes at pointerdown): a list that took
 * its true order then would move under his pointer before his click landed. So the list stays as he
 * wrote in it until his next input in the list ends (let-go-input.ts: the frame after a press's end,
 * a key's end, a wheel), and through any input in the card he was writing in (writingOver).
 */
export function useShowsNewAtTop(on: boolean, rootRef: RefObject<HTMLElement | null>): ListTopRule {
  const wrote = useRef<ReadonlySet<string> | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const root = rootRef.current;
    if (!on || !root) { wrote.current = null; return; }
    const note = () => { wrote.current = writingIn(root) ?? wrote.current; };
    note();
    root.addEventListener('focusin', note);
    const off = onDictationChange(note);
    return () => { root.removeEventListener('focusin', note); off(); };
  }, [on, rootRef]);
  useLetGoOnInput(on, (inside) => {
    const root = rootRef.current;
    if (!wrote.current || !writingOver(wrote.current, inside, listTopOf(root).typing)) return;
    wrote.current = null;
    setTurn((n) => n + 1);
  });
  const free = useLeanCallback(() => on && !wrote.current && showsNewAtTopIn(rootRef.current), [on, rootRef]);
  return { free, turn };
}
