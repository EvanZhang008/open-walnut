/**
 * Where the focus goes when a list greys or lets go what he pressed (useAckStay.tsx): it stays in the
 * card he greyed (focusOnwardFrom), and goes past every card his Clear all lets go. Never to the page,
 * never to another card at his press, never a scroll.
 */
import { CARD_ROWS, ENTRY_ROWS, wholeIn } from './leave-motion-parts';
import { boxAround } from './leave-motion-names';
import { isLocalWords } from './thread-drawn-now';
import { viewOf } from '@/utils/clip-ancestors';
import { isTypingPlace } from '@/utils/focus-unless-typing';
import { dropFocus } from '@/utils/composer-caret-keep';

/**
 * The focus in the card or box he greys (its Acknowledge is hidden, which would drop the focus to the
 * page) stays in that card (focusOnwardFrom): from a box, on the next Acknowledge of a box still live
 * in the same card (else the one before it); else on the label of what he greyed. Never scrolls. `rows`: what he greys. `o`: the list's own way on (useAckStay
 * `onward`), the Threads list's (LIST_ONWARD) when it gives none. A click that gave no key the focus
 * (WebKit) is read from the key he pressed when the list keeps it (`o.pressedIn`). `stays`: the card
 * stays his after this press (a box greyed while its decision or another part still waits on him): the
 * focus never leaves it (focusOnwardFrom).
 */
export function focusOnward(threadId: string, rows: string, o: FocusOnward = LIST_ONWARD, stays = false): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  // He writes in it, or has just sent from it: the focus is where his next words go.
  if (isTypingPlace(active)) return;
  const lost = !active || active === document.body;
  const pressed = boxAround(active, rows) ?? (lost ? o.pressedIn?.(threadId, rows) ?? null : null);
  const card = pressed?.closest<HTMLElement>(CARD_ROWS);
  if (!pressed || !card || card.dataset.threadId !== threadId) return;
  focusOnwardFrom(pressed, card, o, stays);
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

/**
 * Where focusOnwardFrom looks: the keys inside a card (`list`, `cards` and `head` name the list around it for
 * his Clear all, clearFocusOf). `seen`: only a key in his view takes it, else `home` (the card he greyed) does.
 * `pressedIn`: the part of a card his last press was in, kept by the list (focusOnward).
 */
export interface FocusOnward { keys: string; list: string; cards: string; head: string; seen?: boolean; home?: (card: HTMLElement, at?: HomeFrom) => void; pressedIn?: (threadId: string, rows: string) => HTMLElement | null }

/** Where `home` takes the focus from: the part of the card he pressed (a box: its own label first), and the key that held the focus at his press (it may be taken). */
export interface HomeFrom { pressed?: HTMLElement; from?: Element | null; /** The label that holds the focus and that the card's own is about to replace: it is no end of the wait. */ replaced?: Element | null }

/**
 * Where the focus goes when his press greyed what held his key (`pressed`: a box or the whole card,
 * inside `card`), the one rule of every key that greys (useAckStay: Acknowledge, Acknowledge of several
 * replies, a choice, an approval, Snooze, the card's ×): it stays in that same card, never on another
 * card and never on the page. From a box: the next live key of the same card (else the one before it).
 * Else `home` (the Threads list's: the label of what he greyed, its Undo; the card itself where it draws
 * none, focusOwnLabel). A focus on what he pressed itself (the sweep's frame, the card he greyed whole)
 * stays there. Never a scroll.
 *
 * Until 2026-12-24 a card greyed whole sent the focus on to the head of the next card he could act on,
 * wherever in the list that was: his second Enter opened a card far below and took the view there
 * (2845 px at 1440 wide, 4592 px at 390). The page stays still: so does the focus.
 * `stays` (the card stays his after this press) is kept for the callers; every press stays in its card now.
 */
export function focusOnwardFrom(pressed: HTMLElement, card: HTMLElement, o: FocusOnward, _stays = false): void {
  const seen = (el: HTMLElement | null | undefined): el is HTMLElement => !!el && wholeIn(el.getBoundingClientRect(), viewOf(el));
  if (pressed !== card) {
    const keys = Array.from(card.querySelectorAll<HTMLElement>(o.keys)).filter((k) => !pressed.contains(k) && !k.closest('[data-ack-stay-box]') && (!o.seen || seen(k)));
    const key = keys.find((k) => pressed.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) ?? keys.at(-1);
    if (key) { key.focus({ preventScroll: true }); return; }
  }
  const from = document.activeElement;
  if (from !== pressed) (o.home ?? focusOwnLabel)(card, { ...(pressed !== card ? { pressed } : {}), from });
}

/** What on a greyed card's own label takes the focus: its Undo or Reopen key, else the label, else "Undone" once his Undo took. */
const OWN_KEY = '[data-testid="thread-ack-stay-undo"], [data-testid="thread-stay-gone-key"]';
const OWN_LABEL = [OWN_KEY, '[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"], [data-testid="thread-stay-undone"]'];
const OWN_ANY = OWN_LABEL.join(', ');

/** What of `root` (a label, or a part holding one) takes the focus, by OWN_LABEL's order; `root` itself counts. Pure over the DOM. */
export function ownLabelIn(root: HTMLElement): HTMLElement | null {
  for (const q of OWN_LABEL) { const el = root.matches(q) ? root : root.querySelector<HTMLElement>(q); if (el) return el; }
  return null;
}

/** The focus on `el`, a card's own label: a key as it is; a label with a role and its words as its name, never a scroll. */
export function focusLabel(el: HTMLElement): void {
  if (!el.matches('button')) {
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    if (!el.getAttribute('role')) el.setAttribute('role', 'status');
    el.setAttribute('aria-label', (el.textContent ?? '').trim());
  }
  el.focus({ preventScroll: true });
}

/**
 * The label of the part he pressed (`part`: a box), else the card's own: never the label of another box he
 * greyed before (review ov6 r2 M3: box A's Undo took the focus his press on box B left, so a second Enter
 * undid A). Pure over the DOM.
 */
function ownLabelOf(card: HTMLElement, part: HTMLElement | null): HTMLElement | null {
  const mine = part ? ownLabelIn(part) : null;
  if (mine) return mine;
  for (const q of OWN_LABEL) {
    const el = Array.from(card.querySelectorAll<HTMLElement>(q)).find((l) => { const box = l.closest('[data-ack-stay-box]'); return !box || (!!part && box.contains(part)); });
    if (el) return el;
  }
  return null;
}

/**
 * The focus on the greyed card's own label (ownLabelOf) once the stay draws it, placed once, never a
 * scroll: its Undo key (a button: named, Enter acts), else the label itself, a status named by its words.
 * Taken only from the page, from the key he pressed (`at.from`) or from the card's own label; a focus he
 * moved anywhere else ends it (review ov6 r2 m7a: a field he clicked into after his Undo). The label keeps
 * the focus itself when it is drawn anew (stay-label.tsx StayLabel), so nothing here holds it.
 */
export function focusOwnLabel(card: HTMLElement, at: HomeFrom = {}): void {
  if (typeof requestAnimationFrame === 'undefined') return;
  const key = partKey(at.pressed);
  // The part he pressed, drawn anew since (a re-render): found by its key in the card. An approval's box is
  // drawn anew as another element at his press (ThreadApprovals HeldApproval), found by its approval id
  // (review ov6 r3 B1: no key found it, so his Approve, Deny or stop-asking left the focus on the page).
  const part = () => (at.pressed?.isConnected ? at.pressed : key ? card.querySelector<HTMLElement>(`[${key[0]}="${cssValue(key[1])}"]`) : null);
  let frames = 0;
  const tick = () => {
    if (!card.isConnected || ++frames > OWN_LABEL_FRAMES) return;
    const a = document.activeElement;
    if (!(!a || a === document.body || a === at.from || (card.contains(a) && !!a.closest(OWN_ANY)))) return;
    const label = ownLabelOf(card, part());
    if (label && label !== at.replaced) { if (a !== label) focusLabel(label); return; }
    // No label came (the card draws none for this press): the card itself, never the page.
    if (frames === OWN_LABEL_FRAMES) { if (!card.contains(a)) focusCard(card); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** The focus on the card itself, where nothing in it takes it: a group named by its title, never a Tab stop, never a scroll. */
export function focusCard(card: HTMLElement): void {
  if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
  card.focus({ preventScroll: true });
}

/** A folded card's one key (thread-fold.tsx ThreadFoldedItem): it opens the card again, the undo of his ×. */
const SHOW_KEY = '[data-testid="org-thread-show"]';

/**
 * His press on a key of a card that takes that key away without a stay of its own to place the focus (the
 * card's ×, `at`, read before the press (keyPlaceOf): the card folds to its line, drawn anew as another element, or
 * greys "Folded" in place): the focus stays in that same card, by the rule of every greying key
 * (focusOnwardFrom). Drawn anew: its own label, else its Show key (a second Enter opens it again, as an
 * Undo would), else the card. Still drawn: focusOwnLabel. A focus he moved meanwhile is left alone; a
 * click that focused nothing (WebKit) has none to keep. Never a scroll.
 * 2026-12-24: Enter on a card's × left the focus on the page.
 */
export function focusKeptIn(at: KeyPlace | null): void {
  if (!at || typeof requestAnimationFrame === 'undefined') return;
  const { from, was, id, root, copy } = at;
  let frames = 0;
  const tick = () => {
    if (++frames > OWN_LABEL_FRAMES) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== from) return;
    if (was.isConnected) {
      // The key is still his (the press changed nothing yet): wait; gone or disabled: the card's own rule.
      if (from.isConnected && !(from as HTMLButtonElement).disabled) requestAnimationFrame(tick); else focusOwnLabel(was, { from });
      return;
    }
    const card = Array.from(root?.querySelectorAll<HTMLElement>(`${CARD_ROWS}[data-thread-id="${cssValue(id)}"]`) ?? []).find((c) => c.hasAttribute('data-copy') === copy && !c.closest('[inert]'));
    if (!card) { requestAnimationFrame(tick); return; }
    const key = ownLabelOf(card, null) ?? card.querySelector<HTMLElement>(SHOW_KEY);
    if (key) focusLabel(key); else focusCard(card);
  };
  requestAnimationFrame(tick);
}

/** Where a key of a card stands, read before his press takes it (the card may be drawn anew as another element): its card, that card's thread, and the list around it. */
export interface KeyPlace { from: Element; was: HTMLElement; id: string; root: HTMLElement | null; copy: boolean }
export function keyPlaceOf(from: Element | null): KeyPlace | null {
  const was = from?.closest<HTMLElement>(CARD_ROWS);
  const id = was?.dataset.threadId;
  if (!from || !was || !id) return null;
  return { from, was, id, root: was.closest<HTMLElement>(LIST_ONWARD.list) ?? was.parentElement, copy: was.hasAttribute('data-copy') };
}

/**
 * A key of a card pressed that takes itself away with the card drawn anew: its × (`press`: the fold) and the
 * Show of its folded line (the card open again). `press` runs, and the focus his key held stays in that card
 * (focusKeptIn). The one handler of both keys, wherever a card draws them.
 */
export function pressKeepingFocus(press: () => void): void {
  const at = typeof document === 'undefined' ? null : keyPlaceOf(document.activeElement);
  press();
  focusKeptIn(at);
}

/**
 * The focus fell to the page from a key of `card` that went or was disabled at his press, and the card is
 * still drawn (it greyed in place, or only its key changed): back into that card, by the same rule as
 * his press (focusOwnLabel: its own label, else the card). For a list that finds the focus on the page
 * (OrgThreadsByState keepFocusHome); a focus he moved meanwhile is left alone.
 */
export function focusBackIn(card: HTMLElement): void {
  focusOwnLabel(card, { from: null });
}
/** The key a part of a card is found by once drawn anew: a box's `data-entry`, else an approval's `data-approval-id`. */
function partKey(el: HTMLElement | undefined): [string, string] | null {
  const entry = el?.dataset.entry;
  if (entry) return ['data-entry', entry];
  const approval = el?.dataset.approvalId;
  return approval ? ['data-approval-id', approval] : null;
}
/** How many frames focusOwnLabel waits for the label to be drawn (the stay draws it a frame or two after his press). */
const OWN_LABEL_FRAMES = 20;
const cssValue = (v: string): string => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&'));

/**
 * The focus after his Undo on a list that makes the card live at once (useAckStay `liveUndo`), and after its
 * refusal: the key he pressed goes in that frame, so the focus stays on the card's own label (home), never the
 * page. Only while it is on that card's own label (his Undo key, "Undone") or nowhere: a key or field of the
 * card he moved to meanwhile keeps it (review ov6 r2 m7a).
 */
export function focusAfterUndo(threadId: string, o: FocusOnward | undefined): void {
  if (typeof document === 'undefined' || !o?.home) return;
  const a = document.activeElement;
  const lost = !a || a === document.body;
  const card = lost ? o.pressedIn?.(threadId, CARD_ROWS) : a.closest(OWN_ANY) ? a.closest<HTMLElement>(CARD_ROWS) : null;
  if (card?.dataset.threadId === threadId) o.home(card, { from: null });
}

/** A conversation of the Time view (ThreadTimeList.tsx): a box drawn with no card around it, its own row by its `data-group`. */
const TIME_ROW = '[data-testid="thread-time-item"][data-group]';

/**
 * His Undo pressed from its key (Enter, a click that focused it): the focus stays on the card he is on, in
 * every view, whenever the grey goes. A Threads list keeps the card greyed until the server answered, so the
 * key that holds the focus goes later, in some draw after his press (the answer, or a read that came before
 * it), and the focus fell to the page there: only the List had a catch for it (OrgThreadsByState
 * keepFocusHome), the Time view none (2026-12-24, Undo of a Snooze). Watched from his press: in the draw
 * that takes the key, before it is painted, the focus goes to that card's own label ("Undone") when it draws
 * one, else to the card (focusCard), never to a key a second Enter would press again, never a scroll. The
 * card drawn anew as another element is found by its thread.
 *
 * His own move ends it: the focus anywhere else, or a press or a Tab or Escape of his that left it on the
 * page. Returns what `undo` calls once it is over (answered, refused or nothing to write): the draw it
 * brings is waited for OWN_LABEL_FRAMES frames, then the watch ends. `o` with a `home` of its own (a list
 * whose Undo is live at once) places the focus itself (focusAfterUndo).
 */
export function focusThroughUndo(threadId: string, o?: FocusOnward): () => void {
  const none = () => {};
  if (o?.home || typeof document === 'undefined' || typeof MutationObserver === 'undefined' || typeof requestAnimationFrame === 'undefined') return none;
  const pressed = document.activeElement;
  const was = pressed?.closest<HTMLElement>(`${CARD_ROWS}, ${TIME_ROW}`);
  if (!pressed || !was || was.dataset.threadId !== threadId) return none;
  // The key that holds the focus now: his Undo, or the same Undo drawn anew while it waits (stay-label.tsx moves it into view).
  let from: Element = pressed;
  const root = was.closest<HTMLElement>(LIST_ONWARD.list) ?? was.parentElement ?? was;
  const row = was.matches(TIME_ROW) ? `${TIME_ROW}[data-group="${cssValue(was.dataset.group ?? '')}"]` : `${CARD_ROWS}[data-thread-id="${cssValue(threadId)}"]`;
  const copy = was.hasAttribute('data-copy');
  const cardNow = () => (was.isConnected ? was : Array.from(root.querySelectorAll<HTMLElement>(row)).find((c) => c.hasAttribute('data-copy') === copy && !c.closest('[inert]')));
  const box = boxAround(pressed, ENTRY_ROWS), part = partKey(box?.matches(ENTRY_ROWS) ? box : undefined);
  let moved = false;
  // A second press on the key itself (a double click) moves nothing of his.
  const his = (e: Event) => { if (e.type === 'pointerdown' ? !from.contains(e.target as Node | null) : (e as KeyboardEvent).key === 'Tab' || (e as KeyboardEvent).key === 'Escape') moved = true; };
  const stop = () => { watch.disconnect(); document.removeEventListener('pointerdown', his, true); document.removeEventListener('keydown', his, true); };
  const place = (): boolean => {
    const a = document.activeElement;
    if (a === from && !(from as HTMLButtonElement).disabled) return false;
    const card = cardNow();
    if (!moved && a?.matches(OWN_KEY) && card?.contains(a)) { from = a; return false; }
    if (moved || (a && a !== document.body && a !== from)) { stop(); return true; }
    if (!card) return false;
    // A draw that moved the row in the list took the focus off a key that still stands: back on that key.
    if (from.isConnected && !(from as HTMLButtonElement).disabled) { (from as HTMLElement).focus({ preventScroll: true }); return false; }
    const label = ownLabelOf(card, part ? card.querySelector<HTMLElement>(`[${part[0]}="${cssValue(part[1])}"]`) : null);
    if (label) focusLabel(label); else focusCard(card);
    if (label?.matches(OWN_KEY)) { from = label; return false; }
    stop();
    return true;
  };
  const watch = new MutationObserver(() => { place(); });
  watch.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  document.addEventListener('pointerdown', his, true);
  document.addEventListener('keydown', his, true);
  return () => {
    let frames = 0;
    const tick = () => { if (place()) return; if (++frames > OWN_LABEL_FRAMES) stop(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
}

/**
 * The focus his box press left on that box's own label, after the server filed the press as the card's whole
 * (useAckStay: its last box, boxPressAnswered, or one that takes the card from its group, boxPressMoved): the
 * card greys whole and its own label takes the box's place, so the focus goes there, never to the page
 * (2026-12-25: in the Time view a card's last Acknowledge left it on the page). Only while it is on the page or on that card's own
 * label (focusOwnLabel's rule); a list with no `home` keeps its focus as it is.
 */
export function focusHomeAgain(threadId: string, o: FocusOnward = LIST_ONWARD): void {
  if (typeof document === 'undefined' || !o.home) return;
  const a = document.activeElement;
  const lost = !a || a === document.body;
  const card = lost
    ? o.pressedIn?.(threadId, CARD_ROWS) ?? document.querySelector<HTMLElement>(`${CARD_ROWS}[data-thread-id="${cssValue(threadId)}"]:not([data-copy])`)
    : a.closest(OWN_ANY) ? a.closest<HTMLElement>(CARD_ROWS) : null;
  if (card?.dataset.threadId === threadId) o.home(card, { from: null, ...(lost ? {} : { replaced: a }) });
}

/** A box's own Acknowledge. */
const BOX_KEYS = '[data-testid="org-thread-entry-ack"]';

/**
 * Where the focus goes on in a Threads list (focusOnwardFrom). Home: the label of what he greyed, where no key or head takes it.
 */
export const LIST_ONWARD: FocusOnward = { keys: BOX_KEYS, list: '[data-testid=org-threads]', cards: CARD_ROWS, head: '[data-testid=org-thread-head]', home: focusOwnLabel };

/** A box's own Follow up field of an earlier drawing (none is drawn now: the card has one field, CARD_FIELD). */
const BOX_FIELDS = '[data-testid="org-thread-box-follow-input"]';
/** The place of a message's own Reply (thread-box-reply.tsx). */
const BOX_REPLY = '[data-testid="org-thread-box-reply-field"]';
/** The card's one reply field (thread-card-field.tsx CardField; a card of a task below, PoppedThreadCard.tsx): his words from any box's place come from it. */
const CARD_FIELD = '[data-testid="org-thread-follow-input"], [data-testid="org-thread-popped-input"]';
/** The holder of the card's one field and its Send (thread-card-field.tsx; PoppedThreadCard.tsx). */
const CARD_FOLLOW = '[data-testid="org-thread-follow"], .is-popped .ask-card-answer > [data-testid="reply-composer"]';
/** A card's own field, never one of a card drawn inside it. */
const ownFieldOf = (card: HTMLElement): HTMLElement | null => Array.from(card.querySelectorAll<HTMLElement>(CARD_FIELD)).find((f) => f.closest(CARD_ROWS) === card) ?? null;

/**
 * Which of a card's live box fields takes the focus after his words from the box `typedKey`: the
 * field of a box no key in `before` names (his new question's box, the newest), else the box his
 * words went into (`joined`: they joined a question of his still waiting there, main's rule merges
 * them; the focus follows the words there, the same as into a new box), else his own
 * box's while it still takes words, else none, never a box his words did not reach. Pure.
 */
export function fieldAfterWords<F>(live: readonly F[], keyOf: (f: F) => string, before: ReadonlySet<string>, typedKey: string, joined: (f: F) => boolean = () => false): F | null {
  return live.filter((f) => !before.has(keyOf(f))).at(-1) ?? live.filter(joined).at(-1) ?? live.find((f) => keyOf(f) === typedKey) ?? null;
}

/** A box of a card, by its key (thread-card-boxes.tsx CardBoxRow `data-entry`). */
const BOX_ROW = '[data-testid="org-thread-entry"]';
const keyOf = (el: Element) => el.closest<HTMLElement>(BOX_ROW)?.dataset.entry ?? '';
/** His words in a card's boxes, by message id (thread-card-boxes.tsx Question bubbles). */
const SAID = '[data-testid="org-thread-bubble"][data-message-id]';
const saidIn = (el: Element): string[] => Array.from(el.querySelectorAll<HTMLElement>(SAID)).map((b) => b.dataset.messageId ?? '');

/**
 * His press on one box's own Send (threads_box_input), read as he presses it, before the send: the
 * key he pressed (the field, or the Send key a click focused), his box's key, the keys of the card's
 * boxes then, and the ids of his words drawn in them then (`said`: a box holding words of his not
 * among them is the one his words joined).
 * Read later, at the send's answer, both were gone (round z, 2026-12-13): his clicked Send is disabled
 * as the field empties, so the focus fell to the page and the list put it on the card's head
 * (OrgThreadsByState keepFocusHome), and his words' box was drawn already, so no box read as new.
 */
export interface BoxPress { typed: HTMLElement; /** From a message's own Reply: the focus is in that field and stays there; the card's own field files under the same key. */ reply?: true; key: string; card: HTMLElement; before: ReadonlySet<string>; said: ReadonlySet<string> }

/**
 * The press on the box `key` of the card `threadId` now (BoxPress), found by that box's key, never by
 * where the focus is: a clicked Send in WebKit (the Mac app, iOS) focuses nothing and blurs his field,
 * so the focus is on the page (review rz M2). The card the focus is in comes first (one card drawn on
 * two surfaces), and a card under a cover is never his (`[inert]`: the list while its search's found
 * cards stand over it, the same thread's card drawn in both). No key (a send from no box's own
 * field): read where the focus is. Null when that box or card is not drawn, or, with no key, when the
 * focus is not in the card.
 */
export function boxPressOf(threadId: string, key?: string): BoxPress | null {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return null;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const inCard = active?.closest<HTMLElement>(CARD_ROWS);
  const focused = inCard?.dataset.threadId === threadId ? inCard : null;
  let typed: HTMLElement | null = null;
  let card: HTMLElement | null = null;
  let reply = false;
  // A Reply he is in is where he wrote, by whatever key it is sent: a Request's stands in the row of a question he answered, which is a box of another key.
  const inReply = !!focused && !!active?.closest(BOX_REPLY);
  if (key === undefined || inReply) [typed, card, reply] = [focused ? active : null, focused, inReply];
  else {
    const cards = Array.from(document.querySelectorAll<HTMLElement>(`${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`)).filter((c) => !c.closest('[inert]'));
    for (const c of focused ? [focused, ...cards.filter((x) => x !== focused)] : cards) {
      // The card's one field files under the box `key` (thread-card-field.tsx): it is the field he typed in.
      const field = Array.from(c.querySelectorAll<HTMLElement>(BOX_FIELDS)).find((f) => keyOf(f) === key) ?? ownFieldOf(c);
      const holder = field?.closest(BOX_ROW) ?? field?.closest(CARD_FOLLOW);
      if (field) { card = c; typed = active && holder?.contains(active) ? active : field; reply = !!field.closest(BOX_REPLY) && !!active && !!holder?.contains(active); break; }
    }
  }
  if (!typed || !card) return null;
  return { typed, ...(reply ? { reply: true as const } : {}), key: key ?? keyOf(typed), card, before: new Set(Array.from(card.querySelectorAll<HTMLElement>(BOX_ROW)).map((b) => b.dataset.entry ?? '')), said: new Set(saidIn(card)) };
}

/**
 * His press that sends words typed in the card's own field (a Follow up, a reply), read as he presses,
 * before the send: the field, or its Send a click focused; with the focus on the page (a clicked Send
 * in WebKit focuses nothing) the field of the card as drawn, never one under a cover. Null when the
 * focus is on anything else of the card (a choice, a key): that press is no words, its focus goes on
 * as his Acknowledge's does (focusOnward). The focus then stays in a text field (focusAfterWords), so
 * what he types next goes into the card he is writing in, never onto the label of what greyed.
 */
export function wordsPressOf(threadId: string): BoxPress | null {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return null;
  const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  if (active) {
    const at = boxPressOf(threadId);
    return at && (at.typed.matches('textarea, input, [contenteditable="true"]') || !!at.typed.closest(CARD_FOLLOW)) ? at : null;
  }
  const card = Array.from(document.querySelectorAll<HTMLElement>(`${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`)).find((c) => !c.closest('[inert]') && !!ownFieldOf(c));
  const typed = card ? ownFieldOf(card) : null;
  if (!card || !typed) return null;
  return { typed, key: keyOf(typed), card, before: new Set(Array.from(card.querySelectorAll<HTMLElement>(BOX_ROW)).map((b) => b.dataset.entry ?? '')), said: new Set(saidIn(card)) };
}

/**
 * After his words from one box's own field (threads_box_input) the focus stays in a text field, never
 * on a button a second Enter or Space would press, and never in the field of a box his words did not
 * reach (he would type into that box): his new question's box, the box no key of the card had when he
 * pressed Send; else the box his words joined (a question of his still waiting there: words of his
 * drawn in it that it did not hold at his press); else the box he typed in while it takes words
 * still; else nowhere. `press`: read at his press (boxPressOf), else now. A box not drawn yet (a slow answer, the
 * server's record taking the place of the drawn one) is waited for while nothing else holds the
 * focus, for KEEP_FIELD_MS, and while the field it placed is his words' box drawn before the server
 * filed them, till the record takes its place (RECORD_WAIT_MS at most). Once a field is placed and
 * still drawn, his focus anywhere else ends it, at once (his Tab, Escape or click): nothing is pulled
 * back (review rz M1). Never scrolls.
 */
export function focusAfterWords(threadId: string, press?: BoxPress | null): void {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined' || typeof MutationObserver === 'undefined') return;
  const at = press ?? boxPressOf(threadId);
  // From a message's own Reply the focus stays in that field (thread-box-reply.tsx). The card's field, always drawn,
  // would take his next words for the whole thread.
  if (!at || at.reply) return;
  const { typed, key: typedKey, card: from, before, said } = at;
  const list = from.closest<HTMLElement>('[data-testid=org-threads]') ?? document.body;
  const cardNow = () => (from.isConnected ? from : list.querySelector<HTMLElement>(`${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`));
  // This card's own head: the list put the focus there when his clicked Send, disabled by the send, let it fall (keepFocusHome).
  const ownHead = (a: Element) => a.matches(LIST_ONWARD.head) && a.closest<HTMLElement>(CARD_ROWS)?.dataset.threadId === threadId;
  let mine: HTMLElement | null = null;
  // The placed field is in the box his words were drawn in before the server filed them (heardOn): its record comes with the next read.
  let mineDrawn = false;
  // Where the focus may be while this still places it. With the field placed here still drawn: only
  // there (he moved it: a group head, another card, the page). Before that, or once the record took
  // its place: nowhere, a group's head or this card's own (OrgThreadsByState keepFocusHome took it
  // from a key that went), the key he pressed, or a greyed part.
  const ours = (a: Element | null) => (mine?.isConnected ? a === mine
    : !a || a === document.body || a === typed || a.matches(GROUP_HEAD) || ownHead(a) || !!a.closest('[data-ack-stay-box], [data-ack-stay], [inert]'));
  // The field of a question that waits is no place for what he types on with: it may be drawn as a new box right after his words, and his next sentence answered it.
  const answersNext = (f: HTMLElement) => f !== typed && !!f.closest('[data-answers-ask]');
  let frame = 0;
  let stopped = false;
  // How many times the field would not take the focus: tried again for a few frames, never without end.
  let refused = 0;
  const place = () => {
    frame = 0;
    if (stopped) return;
    const active = document.activeElement;
    if (!ours(active)) { stop(); return; }
    const card = cardNow();
    // The card's one field stays live on a greyed card (FollowUp stayLive): only a cover takes it.
    const own = card ? ownFieldOf(card) : null;
    const live = [...Array.from(card?.querySelectorAll<HTMLElement>(BOX_FIELDS) ?? []).filter((f) => !f.closest('[data-ack-stay-box], [data-ack-stay], [inert]') && !answersNext(f)), ...(own && !own.closest('[inert]') && !answersNext(own) ? [own] : [])];
    const joined = (f: HTMLElement) => { const box = f.closest<HTMLElement>(BOX_ROW); return !!box && saidIn(box).some((id) => !said.has(id)); };
    const target = fieldAfterWords(live, keyOf, before, typedKey, joined);
    if (target) {
      if (active !== target) target.focus({ preventScroll: true });
      // Placed only once the field holds the focus. A field that could not take it at this moment (drawn
      // anew, under a cover that goes) is tried again at the next frame: read as placed, the focus found
      // elsewhere at the next pass was taken for his own move, and this stopped for good.
      if (document.activeElement === target) { mine = target; mineDrawn = isLocalWords({ id: keyOf(target) }); }
      else if (!frame && ++refused <= OWN_LABEL_FRAMES) frame = requestAnimationFrame(place);
    // No field takes it: off a key a second Enter would press, never off the card's head, the list's home for it.
    } else if (active instanceof HTMLElement && active !== document.body && card?.contains(active) && !ownHead(active) && !isTypingPlace(active)) dropFocus(active);
  };
  const observer = new MutationObserver(() => { if (!stopped && !frame) frame = requestAnimationFrame(place); });
  const begun = Date.now();
  // A read on a busy page can bring the record later than KEEP_FIELD_MS (2026-12-13, round z: the focus left on the card's head).
  const expire = () => { if (stopped) return; if (mineDrawn && Date.now() - begun < RECORD_WAIT_MS) timer = setTimeout(expire, KEEP_FIELD_MS); else stop(); };
  let timer = setTimeout(expire, KEEP_FIELD_MS);
  // The focus leaving the placed field while it is still drawn is his move (Tab, Escape, a click): it
  // ends this at once, so a re-draw before the next frame cannot pull it back (no mutation tells of a
  // move alone). Read after the event: a field taken off the page (a re-draw) is not his move.
  const left = (e: Event) => {
    if (e.target === mine) queueMicrotask(() => { if (!stopped && mine?.isConnected && document.activeElement !== mine) stop(); });
  };
  list.addEventListener('focusout', left, true);
  function stop() { stopped = true; observer.disconnect(); list.removeEventListener('focusout', left, true); clearTimeout(timer); if (frame) cancelAnimationFrame(frame); frame = 0; }
  observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'data-ack-stay', 'data-ack-stay-box'] });
  // Both frames recorded, so stop() before either runs cancels it (review rz m5).
  frame = requestAnimationFrame(() => { frame = stopped ? 0 : requestAnimationFrame(place); });
}
/** How long after his words the focus follows his new box's field when it is drawn anew. */
const KEEP_FIELD_MS = 3000;
/** How long at most the focus waits for the server's record of his words' box it was placed in. */
const RECORD_WAIT_MS = 20_000;
