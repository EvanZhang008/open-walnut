/**
 * A composer that is replaced while the person types keeps the caret.
 *
 * 2026-11-11, the Mac app's typing record: 3 keys landed on the page body two seconds after
 * keys in a composer, with nothing else focused. A focused textarea that React removes and
 * mounts again (a parent re-keyed, a layout switch) leaves the caret on the body, and every
 * key after it is lost, while the new box under the same draft key already holds the text
 * (its draft is written at unmount). Two answers, both keyed on the box's `data-draft-key`:
 *
 *   at mount    a box whose draft key is the one the person was just typing in, mounted while
 *               the caret is on the body, takes the caret back where it was
 *   at a key    a printable key that reaches no text box while the box the person was typing
 *               in is gone moves the caret into its replacement first; a focus moved during
 *               keydown takes that key's character, so it is not lost either
 *
 * 2026-11-12, the same record five times in a day: 3 to 8 keys on the body right after a send,
 * the box still on the page ("body", no "box replaced"). A box that stays but loses the caret
 * (code blurred it, a focused neighbour went away, the engine moved focus) loses the keys the
 * same way, so the key path gives the caret back to that box too, when it can still take text.
 *
 * 2026-12-23: he sent from a thread card's Reply and typed on. The send puts the focus on the card's
 * Reply key (his next words must never land in the field that answers the decision), so the next key
 * landed on that key and was lost. Such a send hands the focus over by parkAfterSend, which says how
 * its field opens again: the next printable key goes back into it.
 *
 * 2026-12-24, 5 keys on the body "after a click": a mouse press on a box's own Send, or on the empty
 * part of its frame (the row of keys under the words), took the caret out of the words, and what he typed
 * on was lost. Such a press leaves the caret where it is (keepsCaret), so a send by the mouse goes on as
 * one by Enter does. The send empties the box, which disables its Send, and a disabled key that holds
 * the focus drops it to the page: so his own press on Send that begins with the caret anywhere else (on
 * the page, on that key, in another box) puts it in that Send's box before the send (intoOwnBox). A press
 * code makes for him moves nothing. The one rule of every input box, a thread card's reply included
 * (tests/web/reply-send-focus-guard.test.ts; in a browser: chat-send-click-focus.spec.ts, thread-send-click-focus.spec.ts).
 *
 * 2026-12-25: he answered a decision, the card greyed, the focus went on to its label, and the sentence he typed on
 * with was gone. After a send the words he types on are never lost, whatever the page drew since and however long he
 * paused, until he presses somewhere, Tab or Escape himself: the next printable key goes to the field he sent from
 * (opened again when its send closed it), else to the box that has its draft key now, else to a field of the same
 * card, else to the composer of the same panel (afterSend; every box sends through ChatInput.tsx, which says so: sentFrom).
 *
 * Only a caret code took away: a person who clicked, tapped, pressed Tab or Escape after typing
 * keeps their choice, and a remount after such a press (a Save that re-keys the composer) leaves
 * the caret where the person put it.
 */

import { isTypingPlace } from './focus-unless-typing';
import { hasOpenOverlayLayer } from '@/hooks/useOverlayLayer';

/** Keys within this long after typing in a box still belong to it. */
export const KEEP_MS = 2_000;

/** A box words are typed in: a composer's textarea, or the one-line field of a small reply. */
type TextBox = HTMLTextAreaElement | HTMLInputElement;

interface Typed extends Box { at: number; start: number; end: number }

/** A box, its draft key, and what it stands in (AROUND), the nearest first: found again by them once it is drawn anew. */
interface Box { box: HTMLTextAreaElement; key: string; around: string[] }

let typed: Typed | null = null;
let installed = false;
let onRestore: ((via: 'mount' | 'key', key: string, kept: boolean) => void) | null = null;

/** Where a send of his left the focus, and the way back to its field for the words he types on. */
let parked: { field: () => HTMLTextAreaElement | null | undefined } | null = null;
/** The box his last send went from. */
let sent: Box | null = null;
/** He pressed somewhere, Tab or Escape since he last wrote or pressed Send: a send that goes only now (a picture still on its way, words still being dictated) brings nothing back. */
let moved = false;

/** What a box stands in, as a place to find it or its neighbour again: a thread's card, then the panel around it. */
const AROUND = ['data-thread-id', 'data-session-id'] as const;

/** Every input box says here that his words went from it, at his send (ChatInput.tsx). */
export function sentFrom(box: HTMLTextAreaElement | null | undefined): void {
  if (box && !moved) sent = { box, key: box.dataset.draftKey ?? '', around: aroundOf(box) };
}
const aroundOf = (box: HTMLTextAreaElement): string[] => AROUND.flatMap((a) => { const v = box.closest?.(`[${a}]`)?.getAttribute(a); return v ? [`[${a}="${v.replace(/["\\]/g, '\\$&')}"]:not([data-copy])`] : []; });

const fieldsIn = (doc: Document, q: string) => [...doc.querySelectorAll<HTMLTextAreaElement>(q)].filter(canTakeCaret);
/** The box with the draft key `key` on the page now. */
const boxOfKey = (doc: Document, key: string) => (key ? fieldsIn(doc, 'textarea[data-draft-key]').find((b) => b.dataset.draftKey === key) : undefined);
/** A card whose question still waits on him: its own field answers that, so words that went on from somewhere else never go there. */
const ASKING = '[data-state="needs"]';

/** The box `was` now: the one with its draft key, else the last field of what it stood in (a card's own field, a panel's composer). */
function boxNow(doc: Document, was: Box): HTMLTextAreaElement | null {
  return boxOfKey(doc, was.key) ?? was.around.map((q) => fieldsIn(doc, `${q}:not(${ASKING}) textarea[data-draft-key]`).at(-1)).find((b) => !!b) ?? null;
}

/**
 * His send puts the focus on `key` (a card's Reply), and what he types on goes back to
 * `field()`: the send's own field, opened again and drawn by the time it returns. Every field whose send
 * leaves the focus on a key goes through here (tests/web/reply-send-focus-guard.test.ts).
 */
export function parkAfterSend(key: HTMLElement | null | undefined, field: () => HTMLTextAreaElement | null | undefined): void {
  if (!key) return;
  key.focus({ preventScroll: true });
  parked = { field };
}

/** The same with the focus left where it is: what he types on with goes to `field()`, or, when that gives none, where any send's does (afterSend). */
export function typeOnIn(field: () => HTMLTextAreaElement | null | undefined): void {
  parked = { field };
}

/** The field his next words go to after a send of his (the file's head says the order); null: none on the page takes them. */
function afterSend(doc: Document): HTMLTextAreaElement | null {
  const own = parked?.field();
  if (own && canTakeCaret(own)) return own;
  if (!sent) return null;
  return canTakeCaret(sent.box) ? sent.box : boxNow(doc, sent);
}

/** A printable key after his send that reaches no text box: into the field his words go on in, at its end. Space on a key presses it, as on any. */
function backToSentField(k: KeyboardEvent, doc: Document): boolean {
  if ((!parked && !sent) || hasOpenOverlayLayer()) return false;
  const active = doc.activeElement;
  if (k.key === ' ' && active?.matches?.('button, a, summary, [role="button"], [role="menuitem"], [role="option"]')) return false;
  const box = afterSend(doc);
  parked = null;
  sent = null;
  if (!box) return false;
  box.focus({ preventScroll: true });
  try { box.setSelectionRange(box.value.length, box.value.length); } catch { /* not a text box any more */ }
  onRestore?.('key', box.dataset.draftKey ?? '', true);
  return true;
}

/** The caret sits nowhere a person put it: the body, or nothing. */
function caretOnNothing(doc: Document): boolean {
  const a = doc.activeElement;
  return !a || a === doc.body || a === doc.documentElement;
}

/** Every input box's frame (styles/input-box.css). */
const FRAME = '.wn-input';
/** What sends the words of the box beside it: the frame's own Send, and any other key marked so (a Send under its box, a row of the send menu). tests/web/box-press-keeps-caret.test.ts finds a Send with neither. */
const SEND = '.wn-input-send, [data-sends-words]';
/**
 * A key among the Sends that sends nothing itself: the Stop that stands in Send's place while a turn runs, the
 * row of the send menu that stops the turn, and the key that opens that menu. A press on one leaves the caret
 * where it is like a Send's, but brings none: the next Enter would send the words.
 */
const NO_SEND = '.chat-stop-btn-icon, [data-stops-turn], [aria-haspopup]';
/** A box whose Send keeps the caret under a finger too (a thread card's reply: ReplyComposer.tsx); elsewhere a finger's press puts the phone's keyboard away. */
export const FINGER_KEEPS = { 'data-finger-keeps-caret': '' } as const;
const FINGER_KEEPS_AT = '[data-finger-keeps-caret]';
/** What a press inside a frame is for, when it is not the frame's empty part. */
const CONTROL = 'button, a, input, textarea, select, label, summary, [role], [tabindex], [draggable="true"], [contenteditable="true"], img, .wn-overlay';
/** Words drawn in the frame (why a file did not go, the quote he answers): a press there selects them. */
const hasWords = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && !!n.textContent?.trim());

/** The text boxes `key` stands beside: those of the nearest part of the page around the key that holds one. */
function boxesBeside(key: Element): { part: Element; boxes: HTMLElement[] } | null {
  for (let at = key.parentElement; at; at = at.parentElement) {
    const boxes = [...at.querySelectorAll<HTMLElement>('textarea, input, [contenteditable="true"]')].filter(isTypingPlace);
    if (boxes.length) return { part: at, boxes };
  }
  return null;
}

/** Whether `key` sends the box at `active`: the nearest part of the page around the key that holds a text box holds this one. */
function sendsFrom(key: Element, active: Element): boolean {
  return !!boxesBeside(key)?.part.contains(active);
}

/** A mouse press on `target` leaves the caret in the box he types in: that box's own Send, or the empty part of its frame. */
export function keepsCaret(target: Element | null, active: Element | null): boolean {
  if (!active || !isTypingPlace(active)) return false;
  const control = target?.closest?.(CONTROL);
  if (control?.matches(SEND)) return sendsFrom(control, active);
  const frame = target?.closest?.(FRAME);
  if (!frame?.contains(active)) return false;
  if (control && control !== frame && frame.contains(control)) return false;
  return !hasWords(target!);
}

/** The Send at `target`; null for any other key (NO_SEND too). */
function sendKeyAt(target: Element | null): Element | null {
  const key = target?.closest?.(SEND);
  return key && !key.matches(NO_SEND) ? key : null;
}
/** Whether a press at `target` sends words. */
export const isSendKey = (target: Element | null): boolean => sendKeyAt(target) !== null;

/**
 * The box of the Send at `target`, which his own click on it sends from; null for any other key (NO_SEND too).
 * In a frame its words; a Send outside one (under its box, beside a one-line field) sends the one box it stands
 * beside (sendsFrom's reading), and names none where there are several.
 */
export function boxOfSend(target: Element | null): TextBox | null {
  const key = sendKeyAt(target);
  if (!key) return null;
  const framed = key.closest(FRAME)?.querySelector('textarea');
  if (framed) return framed;
  const beside = boxesBeside(key)?.boxes ?? [];
  const only = beside.length === 1 ? beside[0] : null;
  return only && /^(textarea|input)$/i.test(String(only.tagName)) ? only as TextBox : null;
}

/** A box still on the page that can take text: enabled, writable, drawn, not inert. */
export function canTakeCaret(box: TextBox): boolean {
  if (!box.isConnected || box.disabled || box.readOnly) return false;
  if (box.closest('[inert]')) return false;
  return box.getClientRects().length > 0;
}

/**
 * The person typed in a box a moment ago and the caret is now on nothing: the box they lost. A box that
 * is gone is lost too when code put the focus on a button in its place (2026-12-24: 5 keys on a
 * fold button in the typing record); a press of theirs forgets the box (onPress).
 */
function lostBox(doc: Document, now: number): Typed | null {
  const t = typed;
  // One that is gone took his caret with it, however long he paused: he has pressed nothing since.
  if (!t || (t.box.isConnected && now - t.at > KEEP_MS)) return null;
  return caretOnNothing(doc) || (!t.box.isConnected && !isTypingPlace(doc.activeElement)) ? t : null;
}

/** The person's box is gone and they typed in it a moment ago: the draft key it had. */
function lostKey(doc: Document, now: number): string | null {
  const t = lostBox(doc, now);
  return t && !t.box.isConnected && now - t.at <= KEEP_MS ? t.key : null;
}

function giveBack(box: HTMLTextAreaElement, via: 'mount' | 'key'): void {
  const t = typed;
  if (!t) return;
  typed = null;
  const kept = box === t.box;
  box.focus({ preventScroll: true });
  const len = box.value.length;
  try { box.setSelectionRange(Math.min(t.start, len), Math.min(t.end, len)); } catch { /* not a text box any more */ }
  if (box.ownerDocument.activeElement === box) onRestore?.(via, t.key, kept);
}

function note(box: EventTarget | null, now: number): void {
  // Typing in any other text box (a search field, an input) is the person's new place.
  if (!(box instanceof HTMLTextAreaElement)) { if (isTypingPlace(box as Element | null)) typed = null; return; }
  const key = box.dataset.draftKey;
  if (!key) { typed = null; return; }
  typed = { box, key, around: aroundOf(box), at: now, start: box.selectionStart, end: box.selectionEnd };
}

/** Watch where the person types; call once at startup. */
export function initComposerCaretKeep(opts: { now?: () => number; doc?: Document; restored?: (via: 'mount' | 'key', key: string, kept: boolean) => void } = {}): () => void {
  const doc = opts.doc ?? (typeof document === 'undefined' ? undefined : document);
  if (!doc || (installed && !opts.doc)) return () => {};
  installed = true;
  const now = opts.now ?? (() => performance.now());
  onRestore = opts.restored ?? null;
  const onInput = (e: Event) => { if (e.type === 'input' && typeof (e as InputEvent).isComposing === 'boolean') composing = (e as InputEvent).isComposing; if (e.type === 'input') { parked = null; sent = null; moved = false; } note(e.target, now()); };
  // The person moves the caret themself: a press anywhere outside the box (a button, another
  // box, the page), Tab or Escape. A remount after it gives nothing back either. 2026-11-12: the
  // extension's Save as task re-keyed its composer after the click on Save, and the new box took
  // the caret, so it never docked.
  // A finger's press is left as it is: on a phone it puts the keyboard away.
  let mouse = true;
  // Letters an input method still composes are taken by the box as it loses the caret: a press on a Send keeps
  // the browser's own way, and his click then puts the caret back (intoOwnBox). Only where the click has a box
  // to put it back in: any other kept press holds the caret as ever. An engine that ends a composition with no
  // compositionend says so on the next input (isComposing).
  let composing = false;
  const onComposition = (e: Event) => { composing = e.type === 'compositionstart'; };
  const onPress = (e: Event) => {
    const at = e.target as Element | null;
    if (e.type === 'pointerdown') mouse = (e as PointerEvent).pointerType === 'mouse';
    parked = null;
    sent = null;
    moved = !isSendKey(at);
    const t = typed;
    // The caret stays in his words, so the box stays his too: one drawn anew by the send takes it back, as after Enter.
    const sends = boxOfSend(at);
    if ((mouse || (!!sends && !!at!.closest(FINGER_KEEPS_AT))) && keepsCaret(at, doc.activeElement)) {
      if (e.type === 'mousedown' && (e as MouseEvent).button === 0 && !(composing && sends)) e.preventDefault();
      return;
    }
    if (t && !t.box.contains(e.target as Node | null)) typed = null;
  };
  // His own click (or Enter, Space) on a Send, before the send runs: the caret into that box. Never under a
  // finger where its press puts the keyboard away, and never for a click code makes (isTrusted).
  const intoOwnBox = (e: Event) => {
    const at = e.target as Element | null;
    const box = e.isTrusted ? boxOfSend(at) : null;
    if (!box || doc.activeElement === box || !canTakeCaret(box)) return;
    if (mouse || (e as MouseEvent).detail === 0 || at!.closest(FINGER_KEEPS_AT)) box.focus({ preventScroll: true });
  };
  const onKey = (e: Event) => {
    const k = e as KeyboardEvent;
    if (typeof k.key !== 'string') return;
    if (k.key === 'Tab' || k.key === 'Escape') { typed = null; parked = null; sent = null; moved = true; return; }
    if (k.key.length !== 1 || k.metaKey || k.ctrlKey || k.altKey || k.isComposing) return;
    if (isTypingPlace(k.target as Element | null)) return;
    if (backToSentField(k, doc)) return;
    const t = lostBox(doc, now());
    if (!t) return;
    if (t.box.isConnected) {
      // The box stayed but lost the caret: back into it, if it can still take text.
      if (canTakeCaret(t.box)) giveBack(t.box, 'key');
      return;
    }
    const box = boxOfKey(doc, t.key);
    if (box) giveBack(box, 'key');
  };
  doc.addEventListener('input', onInput, true);
  doc.addEventListener('select', onInput, true);
  doc.addEventListener('keydown', onKey, true);
  doc.addEventListener('pointerdown', onPress, true);
  doc.addEventListener('mousedown', onPress, true);
  doc.addEventListener('touchstart', onPress, true);
  doc.addEventListener('click', intoOwnBox, true);
  doc.addEventListener('compositionstart', onComposition, true);
  doc.addEventListener('compositionend', onComposition, true);
  return () => {
    doc.removeEventListener('input', onInput, true);
    doc.removeEventListener('select', onInput, true);
    doc.removeEventListener('keydown', onKey, true);
    doc.removeEventListener('pointerdown', onPress, true);
    doc.removeEventListener('mousedown', onPress, true);
    doc.removeEventListener('touchstart', onPress, true);
    doc.removeEventListener('click', intoOwnBox, true);
    doc.removeEventListener('compositionstart', onComposition, true);
    doc.removeEventListener('compositionend', onComposition, true);
    typed = null;
    parked = null;
    installed = false;
    onRestore = null;
  };
}

/** A composer just mounted: take the caret back when it replaces the box the person typed in. */
export function caretBackOnMount(box: HTMLTextAreaElement | null, now = performance.now()): void {
  if (!box || box.disabled || !box.dataset.draftKey) return;
  if (lostKey(box.ownerDocument, now) === box.dataset.draftKey) giveBack(box, 'mount');
}
