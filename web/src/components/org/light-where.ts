/**
 * Where the reader is in a list of lighter cards (threads_light_card): the card and the Request that stand under the bar,
 * once their own names have left the top, for the bar to say (ThreadLightWhere.tsx). And what of that card still waits for
 * the reader, Request by Request, for the menu that line opens.
 *
 * DOM only, and one hit test a look: no card is measured but the one that is there.
 */
import { viewOf } from '@/utils/clip-ancestors';
import { asksIn, type AskKind } from './light-bar-land';
import { listBarOf } from './thread-focus';
import { barLinePx, barStuck } from './thread-list-bar-model';

const CARD = '.org-thread:not(.thread-decision-only), .thread-time-item', REQUEST = '.org-thread-box.is-request';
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

/** Where the reader is in the list `root`; null: a head there says it itself, or no card fills the view. Undefined: something stands over the list (a menu), so it is as it was. */
export function whereIn(root: HTMLElement): Where | null | undefined {
  const bar = listBarOf(root);
  if (!bar || !barStuck(bar) || typeof document.elementFromPoint !== 'function') return null;
  const box = root.getBoundingClientRect(), view = viewOf(bar), top = bar.getBoundingClientRect().bottom + barLinePx(bar);
  const hit = document.elementFromPoint(box.left + box.width / 2, top + READS_AT);
  if (!hit || !root.contains(hit)) return undefined;
  const least = top + (view.bottom - top) * FILLS;
  // A thread drawn inside another's card that is nearly over leaves the card around it to be named.
  for (let card = hit.closest<HTMLElement>(CARD); card && root.contains(card); card = card.parentElement!.closest<HTMLElement>(CARD)) {
    if (card.getBoundingClientRect().bottom <= least) continue;
    const head = card.querySelector(HEAD);
    // Folded to its line, or not drawn yet: it has no head to miss. One in sight says it itself.
    if (!head || head.getBoundingClientRect().bottom >= top + 6) return null;
    const at = hit.closest(REQUEST), request = at?.closest(CARD) === card ? at : null;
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
