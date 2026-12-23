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
import { isTypingField } from '@/utils/focus-unless-typing';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { dictatingIn } from '@/utils/dictation-live';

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
export function listTopOf(root: HTMLElement | null, doc: Pick<Document, 'activeElement'> | undefined = typeof document === 'undefined' ? undefined : document): ListTop {
  if (!root) return { atTop: false, typing: false };
  const box = scrollBoxOf(root);
  const active = doc?.activeElement ?? null;
  return { atTop: !box || box.scrollTop <= AT_TOP_PX, typing: (!!active && root.contains(active) && isTypingField(active)) || dictatingIn(root) };
}

/** The rule read from a list's root. */
export const showsNewAtTopIn = (root: HTMLElement | null): boolean => showsNewAtTop(listTopOf(root));
