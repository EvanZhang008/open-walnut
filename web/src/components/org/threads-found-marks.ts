/**
 * The searched words marked on the found cards' own text (threads-found.tsx), and which found card
 * needs the line that says why it matched.
 *
 * The cards are the list's own, so nothing may wrap their text: the marks are ranges painted through
 * the CSS Custom Highlight API (`CSS.highlights`, utils/dom-text-search.ts applyHighlights) under one
 * name, whose one paint rule is in styles/highlights.css. One pass over a layer's hits both paints
 * and decides: a card whose visible text holds a searched word is marked there and needs no line;
 * one that holds none (the match is in a message under its folded Conversation) gets the line above
 * it; a hit whose card draws nothing (it left at once after his press) is `gone`; a card that is
 * only its title yet (cards-soon.tsx) waits for its words with no line. Where the API is
 * missing nothing is painted and nothing breaks: every drawn card then keeps its line, the one place
 * left that shows the match.
 *
 * The name is one per document while several layers can show (two tasks' panes side by side), so
 * each layer hands in its own ranges and the name is painted with all of them.
 */
import { matchWordsOf } from '@/components/tasks/thread-search-hits';
import { applyHighlights, buildDomTextIndex, findMatchOffsets, rangeOfOffsets } from '@/utils/dom-text-search';
import { CARD_ROWS } from './leave-motion-names';
import { openFor } from './long-answer';

/**
 * A card's labels and keys, never read as its words: where it came from and when ("You asked this
 * task"), its state word, the lines about its place, its fold toggles, a reply's sender line and
 * its buttons. A search for "task" must not find every card by its header (2026-12-16 review).
 */
export const CARD_CHROME = '.org-thread-meta, .org-thread-state, .org-thread-follows, .org-thread-toggle, .org-thread-answer-by, .org-thread-stand-in-note, .org-thread-actions, .ask-card-answer, .ask-card-tools, .btn';

/** The highlight name of the marks (styles/highlights.css). */
export const HL_THREADS_FOUND = 'walnut-threads-found';

/** On each hit of a layer (threads-found.tsx `data-found-hit`): its key (thread-search-hits.ts threadHitKey). */
const FOUND_HIT = 'data-found-hit';

/** A hit's card shows none of the searched words (`why`: the line says them), or draws nothing (`gone`). Unset: the card shows its match. */
export type FoundHitMark = 'why' | 'gone';

/** The most ranges one layer paints (20 cards of long text and a common word). */
const MAX_RANGES = 2000;

/** What a card is searched for: the words a hit row marks (matchWordsOf), else the query whole (one letter, say). */
export function foundNeedles(query: string): string[] {
  const words = matchWordsOf(query);
  const whole = query.trim().toLowerCase();
  return words.length ? words : whole ? [whole] : [];
}

/** Whether text holds one of the needles, as the marks match them (any case). Pure. */
export const holdsNeedle = (text: string, needles: readonly string[]): boolean => needles.some((w) => findMatchOffsets(text, w, false, 1).length > 0);

/** Each hit's mark from what the pass read of it (`drawn`: its card is on the page; `holds`: its visible text has a needle; `paints`: the document can mark it). Pure. */
export function foundHitMark(drawn: boolean, holds: boolean, paints: boolean): FoundHitMark | undefined {
  if (!drawn) return 'gone';
  return holds && paints ? undefined : 'why';
}

/**
 * Whether an element's words show inside its card (a folded part does not). Not whether the card is
 * on screen: the marks are the same while Home is away, so a page switch draws nothing again.
 */
function shown(el: Element): boolean {
  const e = el as Element & { checkVisibility?: (o?: object) => boolean };
  return typeof e.checkVisibility === 'function' ? e.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }) : el.getClientRects().length > 0;
}

/** Whether the app's document paints highlights at all (the found cards are never in a frame). */
function canPaint(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { CSS?: { highlights?: unknown }; Highlight?: unknown };
  return !!w.CSS?.highlights && !!w.Highlight;
}

/** The long answers a search opened in its slot for the words it has now: each once, so one he shuts stays shut. */
const opened = new WeakMap<HTMLElement, { query: string; done: Set<string> }>();
function openedOf(slot: HTMLElement, query: string): Set<string> {
  let at = opened.get(slot);
  if (at?.query !== query) opened.set(slot, at = { query, done: new Set() });
  return at!.done;
}

/** The ranges each layer on the page paints now, by the layer's own token. */
const layers = new Map<object, Range[]>();

const paint = (): void => { if (typeof window !== 'undefined') applyHighlights(window, HL_THREADS_FOUND, Array.from(layers.values()).flat()); };

/**
 * One pass over the hits in `slot` for the words of `query`: paints the layer `owner`'s marks and
 * returns each hit's mark by its key. Writes nothing to the page but the opening of a long answer whose hidden words match.
 */
export function markFoundCards(owner: object, slot: HTMLElement, query: string): Map<string, FoundHitMark> {
  const paints = canPaint();
  const needles = foundNeedles(query);
  const marks = new Map<string, FoundHitMark>();
  const ranges: Range[] = [];
  for (const hit of Array.from(slot.querySelectorAll<HTMLElement>(`[${FOUND_HIT}]`))) {
    const key = hit.getAttribute(FOUND_HIT) ?? '';
    // Whether the hit's own one-item list holds anything: a card that draws nothing leaves it empty.
    const drawn = !!hit.querySelector(':scope > .org-thread-list > *');
    const card = drawn ? hit.querySelector(CARD_ROWS) : null;
    // Its title alone so far (cards-soon.tsx draws the card a frame or two later), or hidden as gone by
    // the last pass and drawn again since: shown with no line, and read by the pass its drawing starts.
    if (drawn && (!card || hit.hidden)) continue;
    // Its own words on show only: none in a part the card keeps folded, none of its labels and keys.
    const visible = new Map<Element, boolean>();
    // A long answer that holds the words past its opening is opened first (long-answer.ts): the pass its words start marks them, and till then the card has no line.
    if (card && openFor(card, (hidden) => holdsNeedle(hidden.textContent ?? '', needles), openedOf(slot, query))) continue;
    const index = card ? buildDomTextIndex(card, CARD_CHROME, (t) => {
      const el = t.parentElement;
      if (!el) return true;
      const v = visible.get(el) ?? shown(el);
      visible.set(el, v);
      return !v;
    }) : null;
    const holds = !!index && holdsNeedle(index.text, needles);
    const mark = foundHitMark(drawn, holds, paints);
    if (mark) marks.set(key, mark);
    if (!index || !holds || !paints) continue;
    for (const w of needles) {
      for (const at of findMatchOffsets(index.text, w, false, MAX_RANGES - ranges.length)) {
        const r = rangeOfOffsets(index, at, at + w.length);
        if (r) ranges.push(r);
      }
    }
  }
  layers.set(owner, ranges);
  paint();
  return marks;
}

/** The layer `owner` is gone: its marks go (another layer's stay). */
export function clearFoundMarks(owner: object): void {
  if (layers.delete(owner)) paint();
}

/** Whether two passes read the same marks (the cards are drawn again only when not). Pure. */
export function sameFoundMarks(a: ReadonlyMap<string, FoundHitMark>, b: ReadonlyMap<string, FoundHitMark>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
