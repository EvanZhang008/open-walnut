/**
 * What gives way in the bar over a list of lighter cards (threads_light_card, ThreadListBar.tsx), at every width by one rule: each thing of the
 * bar has a column of its own, so none lies over another, and while the counts' line has no room for all it holds, one more thing gives
 * way, always in this order (BAR_GIVES; thread-light-bar.css draws each):
 *   stack   the two parts of "Hide all" stand under each other, and "New" stands in the seat of the card's name
 *   arrows  the counts' arrows go
 *   words   Filter and Organize are their icons
 *   clear   "Hide all" is the first row of the Organize menu (OrganizeClear.tsx)
 * The first two are a small price, so they are paid for a name that can be read (GOOD); the last two only for what would not fit.
 *
 * What the line holds is as wide as at its most in the visit (ThreadLightBar.tsx), so a count, "New" or a name that changes moves nothing.
 */
import { useLayoutEffect, type RefObject } from 'react';
import { frameLater } from '@/utils/frame-later';

export const BAR_GIVES = ['stack', 'arrows', 'words', 'clear'] as const;
/** The seat of the card's name, px: as wide as a name that can be read. (At its least it is as wide as "New": thread-light-bar.css.) */
const GOOD = 240;
/** Under this width of the row "Hide all" is two lines whatever else stands there: where he is has most of the room. */
const STACKED_PX = 1300;

/** The fewest things that give way, from `first` on, with which it `fits`; all of them where it never does. Pure. */
export function barGives(first: number, fits: (gives: number) => boolean): number {
  let n = first;
  while (n < BAR_GIVES.length && !fits(n)) n += 1;
  return n;
}

/** Nothing of the counts' line ends past its column, and the name's seat is as wide as it is to be. */
function lineFits(line: HTMLElement, seat: number): boolean {
  const end = line.getBoundingClientRect().right - (parseFloat(getComputedStyle(line).paddingRight) || 0);
  return [...line.children].every((el) => {
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    if (style.display === 'none' || style.position === 'absolute') return true;
    if (el.classList.contains('thread-light-where') && r.width < seat - 0.5) return false;
    return r.right + Math.min(0, parseFloat(style.marginRight) || 0) <= end + 0.5;
  });
}

/** `row`: what else the row has (its classes), read anew as that changes. */
export function useBarFit(ref: RefObject<HTMLElement | null>, on: boolean, row: string): void {
  useLayoutEffect(() => {
    const bar = on ? ref.current : null, line = bar?.querySelector<HTMLElement>('.thread-light-keys-line');
    if (!bar || !line || typeof ResizeObserver === 'undefined') return undefined;
    const say = (n: number) => bar.setAttribute('data-gives', BAR_GIVES.slice(0, n).join(' '));
    const read = () => {
      if (!bar.offsetWidth) return;
      say(barGives(bar.offsetWidth < STACKED_PX ? 1 : 0, (n) => { say(n); return lineFits(line, n < 2 ? GOOD : 0); }));
    };
    const later = frameLater(read), sizes = new ResizeObserver(() => later());
    const watch = () => { sizes.disconnect(); for (const el of [bar, ...bar.querySelectorAll(':scope > .thread-list-bar-keys, :scope > .thread-list-bar-line'), ...line.children]) sizes.observe(el); };
    read();
    watch();
    // A key comes or goes ("1 not sent").
    const keys = new MutationObserver(() => { read(); watch(); });
    keys.observe(line, { childList: true });
    return () => { later.cancel(); sizes.disconnect(); keys.disconnect(); bar.removeAttribute('data-gives'); };
  }, [ref, on, row]);
}
