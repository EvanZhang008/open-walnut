/**
 * The bar row of a Threads list (ThreadListBar.tsx): whether it is drawn, what its Clear all key
 * reads, and where the list's Clear all starts from when the press is on that key. Pure; the React
 * file reads only this.
 */
import { STAY_GREYED } from '@/utils/stay-live';
import { CLEAR_ALL_WORD } from './stay-words';

/** The row's class (styles/thread-list-bar.css), sticky or not: what `clearFrom` finds its list by. */
export const BAR_ROW = 'thread-list-bar';

/** The row is drawn when anything is in it: the sweep's count, or a key. Never an empty bar. Pure. */
export const barDrawn = (sweep: boolean, keys: number): boolean => sweep || keys > 0;

/** The key's words: the stay's own "Clear all" (stay-words.ts) and how many cards it lets go. Pure. */
export const clearKeyWords = (n: number): string => `${CLEAR_ALL_WORD} (${n})`;

/** A card or a box greyed in place, on either Threads screen (useAckStay.tsx ackStayAttrs, utils/stay-live.ts STAY_GREYED). */
const GREYED = `[data-ack-stay], [${Object.keys(STAY_GREYED)[0]}]`;

/**
 * What the list's Clear all is given for a press on the bar's key. Its `run` reads the pressed
 * element only to send the focus on to a card that stays (ack-stay-focus.ts focusPastClear,
 * OrgRequestView.tsx clearPast), and the bar's key is in no card: so it is given the first greyed
 * card or box of the bar's own list, and the focus goes on from there by the list's one rule (the
 * key itself leaves with the last greyed card). With none drawn there, the key. Pure over the DOM.
 */
export function clearFrom(key: HTMLElement): HTMLElement {
  const list = key.closest<HTMLElement>(`.${BAR_ROW}`)?.parentElement;
  return list?.querySelector<HTMLElement>(GREYED) ?? key;
}
