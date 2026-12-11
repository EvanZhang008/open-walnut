/**
 * Where the focus goes when a list greys or lets go what he pressed (useAckStay.tsx): on past the card
 * or box he greyed, and past every card his Clear all lets go. Never to a greyed key (a second Enter
 * would act on what he did not see), never a scroll.
 */
import { CARD_ROWS } from './leave-motion-parts';

/**
 * The focus in the card or box he greys (its Acknowledge is hidden, which would drop the focus to the
 * page) goes on as his eyes do: from a box, to the next Acknowledge of a box still live in the same
 * card (else the one before it); else to the head of the next card he can act on in the list, else
 * the last one before it. Never scrolls. `rows`: what he greys.
 */
export function focusOnward(threadId: string, rows: string): void {
  if (typeof document === 'undefined') return;
  const pressed = document.activeElement?.closest<HTMLElement>(rows);
  const card = pressed?.closest<HTMLElement>(CARD_ROWS);
  if (!pressed || !card || card.dataset.threadId !== threadId) return;
  focusOnwardFrom(pressed, card, LIST_ONWARD);
}

/**
 * His Clear all, pressed on a greyed card or box (`from`: the key, the focus's place when the click gave
 * it none, as in WebKit): the focus goes to the head of a card that stays (clearFocusOf), never to one
 * that leaves in this clear (`leaving`). Never scrolls.
 */
export function focusPastClear(from: HTMLElement | undefined, leaving: ReadonlySet<string>): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const at = active?.closest<HTMLElement>(CARD_ROWS) ? active : from;
  const card = at?.closest<HTMLElement>(CARD_ROWS);
  const list = card?.closest<HTMLElement>(LIST_ONWARD.list);
  if (card && list) clearFocusOf(card, list, leaving)?.focus({ preventScroll: true });
}

/**
 * Where the focus goes after his Clear all pressed in `card`: the head of that card when it stays (only a
 * box of it left), else of the next card after it that stays, else the last one before it, else the head
 * of the list's first group. A card stays unless `leaving` names it; a copy of the close motion never
 * takes it. Pure over the DOM.
 */
export function clearFocusOf(card: HTMLElement, list: HTMLElement, leaving: ReadonlySet<string>): HTMLElement | null {
  const stays = (c: HTMLElement) => !c.hasAttribute('data-copy') && !leaving.has(c.dataset.threadId ?? '');
  const cards = Array.from(list.querySelectorAll<HTMLElement>(LIST_ONWARD.cards)).filter((c) => c === card || stays(c));
  const at = cards.indexOf(card);
  const next = stays(card) ? card : cards.slice(at + 1).find(stays) ?? cards.slice(0, Math.max(0, at)).reverse().find(stays);
  return next?.querySelector<HTMLElement>(LIST_ONWARD.head) ?? list.querySelector<HTMLElement>(GROUP_HEAD);
}

/** A group's head in a Threads list (ThreadGroupHead.tsx): where the focus goes when no card is left to take it. */
const GROUP_HEAD = '[data-testid="org-thread-group-head"]';

/** Where focusOnwardFrom looks: the keys inside a card, the list around it, its cards and the head each card is entered by. */
export interface FocusOnward { keys: string; list: string; cards: string; head: string }

/**
 * The focus's way on from `pressed` (a box or a whole card he greyed, inside `card`), the one rule of
 * every screen that greys what he pressed (the new Threads screen too, request-view-cards.tsx): the
 * next live key in the same card, else the head of the next card he can act on, else the last before.
 * Never to a greyed key (a second Enter would act on what he did not see), never a scroll.
 */
export function focusOnwardFrom(pressed: HTMLElement, card: HTMLElement, o: FocusOnward): void {
  if (pressed !== card) {
    const keys = Array.from(card.querySelectorAll<HTMLElement>(o.keys)).filter((k) => !pressed.contains(k) && !k.closest('[data-ack-stay-box]'));
    const key = keys.find((k) => pressed.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) ?? keys.at(-1);
    if (key) { key.focus({ preventScroll: true }); return; }
  }
  const live = Array.from(card.closest(o.list)?.querySelectorAll<HTMLElement>(o.cards) ?? []).filter((c) => c !== card && !card.contains(c) && !c.hasAttribute('data-ack-stay'));
  const next = live.find((c) => card.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) ?? live.at(-1);
  next?.querySelector<HTMLElement>(o.head)?.focus({ preventScroll: true });
}

/** A box's own Acknowledge. */
const BOX_KEYS = '[data-testid="org-thread-entry-ack"]';

/** Where the focus goes on in a Threads list (focusOnwardFrom). */
const LIST_ONWARD: FocusOnward = { keys: BOX_KEYS, list: '[data-testid=org-threads]', cards: CARD_ROWS, head: '[data-testid=org-thread-head]' };
