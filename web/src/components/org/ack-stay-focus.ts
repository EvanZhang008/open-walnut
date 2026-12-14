/**
 * Where the focus goes when a list greys or lets go what he pressed (useAckStay.tsx): on past the card
 * or box he greyed, and past every card his Clear all lets go. Never to a greyed key (a second Enter
 * would act on what he did not see), never a scroll.
 */
import { CARD_ROWS } from './leave-motion-parts';
import { isLocalWords } from './thread-drawn-now';
import { viewOf } from './stay-press-place';

/**
 * The focus in the card or box he greys (its Acknowledge is hidden, which would drop the focus to the
 * page) goes on as his eyes do: from a box, to the next Acknowledge of a box still live in the same
 * card (else the one before it); else to the head of the next card he can act on in the list, else
 * the last one before it. Never scrolls. `rows`: what he greys.
 * The new Threads screen's old cards are a list of their own (OLD_ONWARD): only a card in his view takes
 * it, else it stays on the greyed card's own label, never the page (the task owner, 2026-12-14: QA saw
 * the focus on the page after his Follow up there; a field of another card would take keys he typed
 * for this one). A click that gave no key the focus (WebKit) is read from the card it greys there.
 */
export function focusOnward(threadId: string, rows: string): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  const lost = !active || active === document.body;
  const pressed = active?.closest<HTMLElement>(rows) ?? (lost ? document.querySelector<HTMLElement>(`${OLD_LIST} ${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`) : null);
  const card = pressed?.closest<HTMLElement>(CARD_ROWS);
  if (!pressed || !card || card.dataset.threadId !== threadId) return;
  focusOnwardFrom(pressed, card, card.closest(OLD_LIST) ? OLD_ONWARD : LIST_ONWARD);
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
 * Where focusOnwardFrom looks: the keys inside a card, the list around it, its cards and the head each card
 * is entered by. `seen`: only a key or head in his view takes it, else `home` (the card he greyed) does.
 */
export interface FocusOnward { keys: string; list: string; cards: string; head: string; seen?: boolean; home?: (card: HTMLElement) => void }

/**
 * The focus's way on from `pressed` (a box or a whole card he greyed, inside `card`), the one rule of
 * every screen that greys what he pressed (the new Threads screen too, request-view-cards.tsx): the
 * next live key in the same card, else the head of the next card he can act on, else the last before.
 * Never to a greyed key (a second Enter would act on what he did not see), never a scroll.
 */
export function focusOnwardFrom(pressed: HTMLElement, card: HTMLElement, o: FocusOnward): void {
  const seen = (el: HTMLElement | null | undefined): el is HTMLElement => !!el && (!o.seen || inView(el));
  if (pressed !== card) {
    const keys = Array.from(card.querySelectorAll<HTMLElement>(o.keys)).filter((k) => !pressed.contains(k) && !k.closest('[data-ack-stay-box]') && seen(k));
    const key = keys.find((k) => pressed.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) ?? keys.at(-1);
    if (key) { key.focus({ preventScroll: true }); return; }
  }
  const live = Array.from(card.closest(o.list)?.querySelectorAll<HTMLElement>(o.cards) ?? []).filter((c) => c !== card && !card.contains(c) && !c.hasAttribute('data-ack-stay') && seen(c.querySelector<HTMLElement>(o.head)));
  const next = live.find((c) => card.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) ?? live.at(-1);
  const head = next?.querySelector<HTMLElement>(o.head);
  if (head) head.focus({ preventScroll: true }); else o.home?.(card);
}

/** Wholly inside the window and the box it scrolls in. */
const inView = (el: HTMLElement): boolean => { const r = el.getBoundingClientRect(); const v = viewOf(el); return r.height > 0 && r.top >= v.top && r.bottom <= v.bottom; };

/**
 * The focus on the greyed card's own label (its status, or the slot that holds its Undo), once the stay
 * draws it, while it is still nowhere or in that card (a few frames at most). Never scrolls.
 */
function focusOwnLabel(card: HTMLElement): void {
  if (typeof requestAnimationFrame === 'undefined') return;
  let frames = 0;
  const tick = () => {
    const a = document.activeElement;
    if (a && a !== document.body && !card.contains(a)) return;
    const label = card.querySelector<HTMLElement>('[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]');
    if (!label) { if (++frames < 10 && card.isConnected) requestAnimationFrame(tick); return; }
    if (a === label) return;
    if (!label.hasAttribute('tabindex')) label.setAttribute('tabindex', '-1');
    label.focus({ preventScroll: true });
  };
  requestAnimationFrame(tick);
}

/** A box's own Acknowledge. */
const BOX_KEYS = '[data-testid="org-thread-entry-ack"]';

/** Where the focus goes on in a Threads list (focusOnwardFrom). */
const LIST_ONWARD: FocusOnward = { keys: BOX_KEYS, list: '[data-testid=org-threads]', cards: CARD_ROWS, head: '[data-testid=org-thread-head]' };
/** The new Threads screen's old cards (request-view-old-cards.tsx): their own list, read in his view only, home the card's own label. */
const OLD_LIST = '[data-testid=org-request-old]';
const OLD_ONWARD: FocusOnward = { ...LIST_ONWARD, list: OLD_LIST, seen: true, home: focusOwnLabel };

/** A box's own Follow up field (thread-card-answer.tsx FollowUp with a box). */
const BOX_FIELDS = '[data-testid="org-thread-box-follow-input"]';

/**
 * Which of a card's live box fields takes the focus after his words from the box `typedKey`: the
 * field of a box no key in `before` names (his new question's box, the newest), else the box his
 * words went into (`joined`: they joined a question of his still waiting there, main's rule merges
 * them; the task owner, 2026-12-13: the focus follows his words, as into a new box), else his own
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
export interface BoxPress { typed: HTMLElement; key: string; card: HTMLElement; before: ReadonlySet<string>; said: ReadonlySet<string> }

/**
 * The press on the box `key` of the card `threadId` now (BoxPress), found by that box's key, never by
 * where the focus is: a clicked Send in WebKit (the Mac app, iOS) focuses nothing and blurs his field,
 * so the focus is on the page (review rz M2). The card the focus is in comes first (one card drawn on
 * two surfaces). No key (a send from no box's own field): read where the focus is. Null when that box
 * or card is not drawn, or, with no key, when the focus is not in the card.
 */
export function boxPressOf(threadId: string, key?: string): BoxPress | null {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return null;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const inCard = active?.closest<HTMLElement>(CARD_ROWS);
  const focused = inCard?.dataset.threadId === threadId ? inCard : null;
  let typed: HTMLElement | null = null;
  let card: HTMLElement | null = null;
  if (key === undefined) [typed, card] = [focused ? active : null, focused];
  else {
    const cards = Array.from(document.querySelectorAll<HTMLElement>(`${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`));
    for (const c of focused ? [focused, ...cards.filter((x) => x !== focused)] : cards) {
      const field = Array.from(c.querySelectorAll<HTMLElement>(BOX_FIELDS)).find((f) => keyOf(f) === key);
      if (field) { card = c; typed = active && field.closest(BOX_ROW)?.contains(active) ? active : field; break; }
    }
  }
  if (!typed || !card) return null;
  return { typed, key: key ?? keyOf(typed), card, before: new Set(Array.from(card.querySelectorAll<HTMLElement>(BOX_ROW)).map((b) => b.dataset.entry ?? '')), said: new Set(saidIn(card)) };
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
 * still drawn, his focus anywhere else ends it: nothing is pulled back (review rz M1). Never scrolls.
 */
export function focusAfterWords(threadId: string, press?: BoxPress | null): void {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined' || typeof MutationObserver === 'undefined') return;
  const at = press ?? boxPressOf(threadId);
  if (!at) return;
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
  let frame = 0;
  let stopped = false;
  const place = () => {
    frame = 0;
    if (stopped) return;
    const active = document.activeElement;
    if (!ours(active)) { stop(); return; }
    const card = cardNow();
    const live = Array.from(card?.querySelectorAll<HTMLElement>(BOX_FIELDS) ?? []).filter((f) => !f.closest('[data-ack-stay-box], [data-ack-stay], [inert]'));
    const joined = (f: HTMLElement) => { const box = f.closest<HTMLElement>(BOX_ROW); return !!box && saidIn(box).some((id) => !said.has(id)); };
    const target = fieldAfterWords(live, keyOf, before, typedKey, joined);
    if (target) {
      if (active !== target) target.focus({ preventScroll: true });
      mine = target;
      mineDrawn = isLocalWords({ id: keyOf(target) });
    // No field takes it: off a key a second Enter would press, never off the card's head, the list's home for it.
    } else if (active instanceof HTMLElement && active !== document.body && card?.contains(active) && !ownHead(active)) active.blur();
  };
  const observer = new MutationObserver(() => { if (!stopped && !frame) frame = requestAnimationFrame(place); });
  const begun = Date.now();
  // A read on a busy page can bring the record later than KEEP_FIELD_MS (2026-12-13, round z: the focus left on the card's head).
  const expire = () => { if (stopped) return; if (mineDrawn && Date.now() - begun < RECORD_WAIT_MS) timer = setTimeout(expire, KEEP_FIELD_MS); else stop(); };
  let timer = setTimeout(expire, KEEP_FIELD_MS);
  function stop() { stopped = true; observer.disconnect(); clearTimeout(timer); if (frame) cancelAnimationFrame(frame); frame = 0; }
  observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'data-ack-stay', 'data-ack-stay-box'] });
  // Both frames recorded, so stop() before either runs cancels it (review rz m5).
  frame = requestAnimationFrame(() => { frame = stopped ? 0 : requestAnimationFrame(place); });
}
/** How long after his words the focus follows his new box's field when it is drawn anew. */
const KEEP_FIELD_MS = 3000;
/** How long at most the focus waits for the server's record of his words' box it was placed in. */
const RECORD_WAIT_MS = 20_000;
