/**
 * Where the reader is in a list of lighter cards (threads_light_card): the card and the Request that stand under the bar,
 * once their own names have left the top, for the bar to say (ThreadLightWhere.tsx). And what of that card still waits for
 * the reader, Request by Request, for the menu that line opens.
 *
 * DOM only, and no hit test: the card there is found by its place, outward from the last one (light-bar-land.ts heldAt).
 */
import { viewOf } from '@/utils/clip-ancestors';
import { CARD, REQUEST, asksIn, columnOf, heldAt, type AskKind, type Column } from './light-bar-land';
import { listBarOf } from './thread-focus';
import { barLinePx, barStuck } from './thread-list-bar-model';

const HEAD = ':scope .thread-light-name [data-testid="org-thread-title"], :scope .light-from-name';
/** How far under the bar the card and the Request being read are looked for (px). */
const READS_AT = 44;
/** The least of the view a card fills under the bar for the bar to name it: less is the end of one already scrolled past. */
const FILLS = 0.2;

export interface Where {
  card: HTMLElement;
  /** Its thread's id, and the name its head draws. */
  thread: string; name: string;
  /** "Request 2 Order the soil"; null while its title is in sight, and between two. */
  request: string | null;
}

const words = (el: Element | null | undefined): string => (el?.textContent ?? '').trim();
/** What a Request is called: its number and its title, as its own line says them. */
export function requestWords(request: Element): string {
  const title = request.querySelector('.org-request-title');
  return [words(title?.querySelector('.org-request-name')), words(title?.querySelector('[data-testid="org-request-asks"]'))].filter(Boolean).join(' ');
}

/** Where the reader is in the list `root`; null: a head there says it itself, or no card fills the view. `column`: its cards, as a list that is looked at again and again keeps them. */
export function whereIn(root: HTMLElement, column: () => Column = () => columnOf(root)): Where | null {
  const bar = listBarOf(root);
  if (!bar || !barStuck(bar)) return null;
  const top = bar.getBoundingClientRect().bottom + barLinePx(bar), held = heldAt(column(), top + READS_AT);
  // The view is worked out only for a card that may be nearly over: it is never taller than the window.
  const over = (bottom: number): boolean => bottom <= top + (window.innerHeight - top) * FILLS && bottom <= top + (viewOf(bar).bottom - top) * FILLS;
  const at = held.filter((x) => x.matches(REQUEST)).pop();
  // A thread drawn inside another's card that is nearly over leaves the card around it to be named.
  for (const card of held.filter((x) => x.matches(CARD)).reverse()) {
    if (over(card.getBoundingClientRect().bottom)) continue;
    const head = card.querySelector(HEAD);
    // Folded to its line, or not drawn yet: it has no head to miss. One in sight says it itself.
    if (!head || head.getBoundingClientRect().bottom >= top + 6) return null;
    const request = at?.closest(CARD) === card ? at : null;
    const title = request && [...request.querySelectorAll('.org-request-title :is(.org-request-name, [data-testid="org-request-asks"])')].pop();
    return { card, thread: card.dataset.threadId ?? '', name: words(head), request: title && title.getBoundingClientRect().bottom < top + 8 ? requestWords(request!) || null : null };
  }
  return null;
}

/** One Request of a card with something for the reader: how many of each kind, and the first of them. */
export interface Waiting { request: Element | null; count: Record<AskKind, number>; first: HTMLElement; kind: AskKind }

/** What of `card` waits for the reader, by Request, down the card. */
export function waitsByRequest(card: HTMLElement): Waiting[] {
  const all = (['decide', 'read'] as const).flatMap((kind) => asksIn(card, kind).map((el) => ({ kind, el })))
    .sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const by = new Map<Element | null, Waiting>();
  for (const { kind, el } of all) {
    const request = el.closest(REQUEST), had = by.get(request);
    if (had) had.count[kind] += 1;
    else by.set(request, { request, count: { decide: kind === 'decide' ? 1 : 0, read: kind === 'read' ? 1 : 0 }, first: el, kind });
  }
  return [...by.values()];
}
