/**
 * A composer that is replaced while the person types keeps the caret.
 *
 * Keys typed in a composer must not land on the page body when nothing else has been
 * focused. A focused textarea that React removes and
 * mounts again (a parent re-keyed, a layout switch) leaves the caret on the body, and every
 * key after it is lost, while the new box under the same draft key already holds the text
 * (its draft is written at unmount). Two answers, both keyed on the box's `data-draft-key`:
 *
 *   at mount    a box whose draft key is the one the person was just in (he typed in it a moment ago, or it
 *               was drawn away with his caret in it a moment ago, however long he had paused), mounted while
 *               the caret is on the body, takes the caret back where it was
 *   at a key    a printable key that reaches no text box while the box the person was typing
 *               in is gone moves the caret into its replacement first; a focus moved during
 *               keydown takes that key's character, so it is not lost either
 *
 * Keys can also land on the body right after a send with the box still on the page (the typing
 * record says "body", no "box replaced"). A box that stays but loses the caret
 * (code blurred it, a focused neighbour went away, the engine moved focus) loses the keys the
 * same way, so the key path gives the caret back to that box too, when it can still take text.
 *
 * A mouse press on a box's own Send, or on the empty part of its frame (the row of keys under the
 * words), would by default take the caret out of the words, and the keys typed next would be lost.
 * Such a press leaves the caret where it is (keepsCaret), so a send by the mouse goes on as
 * one by Enter does. The send empties the box, which disables its Send, and a disabled key that holds
 * the focus drops it to the page: so a person's own press on Send that begins with the caret anywhere else (on
 * the page, on that key, in another box) puts it in that Send's box before the send (intoOwnBox). A press
 * made by code moves nothing. The one rule of every input box, a thread card's reply included
 * (tests/web/reply-send-focus-guard.test.ts; in a browser: chat-send-click-focus.spec.ts, thread-send-click-focus.spec.ts).
 *
 * Text typed right after answering a decision must not be lost, so a send must not leave the focus on a key or on the
 * label of the greyed card. A next key caught there and sent back is not enough: the first letter of an input method
 * is typed raw while the focus is on a key, and a voice tool or a paste writes into the box that holds the focus, or
 * nowhere. So after a send the focus itself stays in the box the send came from, until the person presses somewhere, Tab or Escape:
 * every box says its send (sentFrom, ChatInput.tsx), a field that closes as it sends stays in the page unseen under
 * the sent words (thread-box-reply.tsx, chat-card-reply-row.tsx; styles/thread-stay-field.css), and a page drawn anew
 * without that box gives the focus to its place at once, before anything can be typed (keepSent): the box that has its
 * draft key now, else a field of the same thread (under a decision just answered, its Reply); never one whose words would answer a question still waiting for an answer
 * (answersAsk), and never another chat's composer, since text that continues a decision's thread must not go into the
 * chat box at the bottom. Once more is typed, only the box with that key, which has the words.
 * A menu or dialog that is open, and that the box is not in, keeps its keys, and a send that leaves only after the person moved on (a picture still on its
 * way, words still being dictated) brings nothing back.
 * It is remembered until the person presses or moves elsewhere (forgetSend), in one place. Code that takes the focus out of a box
 * on purpose does it by dropFocus, never a bare blur(), which would be undone. A focus that does not hold ends it too: otherwise a
 * keeper of its own that refuses the focus (hidden Home) and this one would pass it to and fro for ever.
 *
 * Only a caret code took away: a person who clicked, tapped, pressed Tab or Escape after typing
 * keeps their choice, and a remount after such a press (a Save that re-keys the composer) leaves
 * the caret where the person put it.
 */

import { isTypingPlace } from './focus-unless-typing';
import { insideAwayHome } from './home-away';
import { hasOpenOverlayLayer } from '@/hooks/useOverlayLayer';

/** Keys within this long after typing in a box still belong to it. */
export const KEEP_MS = 2_000;

/** A box words are typed in: a composer's textarea, or the one-line field of a small reply. */
type TextBox = HTMLTextAreaElement | HTMLInputElement;

/** `gone`: when it was drawn away with his caret in it. */
interface Typed extends Box { at: number; start: number; end: number; gone?: number }

/** A box, its draft key, and what it stands in (AROUND), the nearest first: found again by them once it is drawn anew. */
interface Box { box: HTMLTextAreaElement; key: string; around: string[] }

let typed: Typed | null = null;
let installed = false;
let onRestore: ((via: 'mount' | 'key' | 'send', key: string, kept: boolean) => void) | null = null;

/** The box his last send went from, which holds the focus since; `standIn`: another box that holds it in its place, `had` its words then. `wrote`: he writes on in `box`. */
let sent: Sent | null = null;
/**
 * `at`: when he sent. `gives`: how often the focus was given back since, never
 * past GIVES. `doneAt`: the box that lost the focus with a finger as his last press.
 */
interface Sent extends Box { at: number; gives: number; standIn?: HTMLTextAreaElement; had?: string; wrote?: true; doneAt?: HTMLTextAreaElement }
/** More than any page needs to draw a card anew after a send; two codes that move the focus against each other end here. */
const GIVES = 12;
let clock: () => number = () => performance.now();
let redraws: MutationObserver | null = null;
/** His last press: whether it was the mouse's (none yet: his keys), and the input box's frame it was in, till he presses Tab or Escape. */
let mouse = true;
let pressedIn: WeakRef<Element> | null = null;
/** Letters an input method still composes, in any box. */
let composing = false;
/** An input method still composes letters in `box`. */
export const composesIn = (box: HTMLTextAreaElement): boolean => composing && box.ownerDocument.activeElement === box;
/** The focus left his box and may be on its way into a frame, which the page is told of only after the event (onFocusOut). */
let leaving = false;

/** What a box stands in, as a place to find it or its neighbour again: a thread's card (by conversation, one item of it), or the panel of a box on no thread. */
const THREAD = 'data-thread-id', ITEM = 'data-group', PANEL = 'data-session-id';

/**
 * Every input box says here that his words went from it, at his send (ChatInput.tsx). The focus stays in it from here
 * on (keepSent). It comes back to it too from a key of the box's own frame, the microphone he dictated the words with;
 * never from a place he went to since, and never under a finger whose press puts the keyboard away.
 */
export function sentFrom(box: HTMLTextAreaElement | null | undefined): void {
  forgetSend();
  if (!box) return;
  const doc = box.ownerDocument;
  const frame = box.closest?.(FRAME);
  const inFrame = () => !!frame && pressedIn?.deref() === frame && !isTypingPlace(doc.activeElement) && (caretOnNothing(doc) || frame.contains(doc.activeElement));
  if (doc.activeElement !== box && inFrame() && canTakeCaret(box) && (mouse || !!box.closest(FINGER_KEEPS_AT))) box.focus({ preventScroll: true });
  if (doc.activeElement !== box) return;
  sent = { box, key: box.dataset.draftKey ?? '', around: aroundOf(box), at: clock(), gives: 0 };
  if (typeof MutationObserver === 'undefined') return;
  redraws = new MutationObserver(keepSent);
  redraws.observe(doc.documentElement, { childList: true, subtree: true });
}
/** The box he sent from, pressing nothing since, when it is in `el`. */
export const sentFromIn = (el: Element | null): HTMLTextAreaElement | null => (sent && el?.contains(sent.box) ? sent.box : null);
/** He moved the focus himself, or writes elsewhere: what he sent from is his box no more. */
export function forgetSend(): void {
  sent = null;
  redraws?.disconnect();
  redraws = null;
}

/** Takes the focus out of `el` on purpose, for good: the box he sent from does not get it back. THE way code blurs (tests/web/drop-focus-guard.test.ts). */
export function dropFocus(el: Pick<HTMLElement, 'blur'> | null | undefined): void {
  if (!el) return;
  forgetSend();
  el.blur();
}

const attr = (el: Element, a: string) => `[${a}="${(el.getAttribute(a) ?? '').replace(/["\\]/g, '\\$&')}"]`;
function aroundOf(box: HTMLTextAreaElement): string[] {
  const thread = box.closest?.(`[${THREAD}]`);
  if (thread) {
    const it = `${attr(thread, THREAD)}:not([data-copy])`;
    // By conversation a thread is several items: the one he wrote in first.
    return [...(thread.getAttribute(ITEM) ? [`${attr(thread, ITEM)}${it}`] : []), it];
  }
  const panel = box.closest?.(`[${PANEL}]`);
  return panel ? [`${attr(panel, PANEL)}:not([data-copy])`] : [];
}

const fieldsIn = (doc: ParentNode, q: string) => [...doc.querySelectorAll<HTMLTextAreaElement>(q)].filter((b) => canTakeCaret(b));
/** The box with the draft key `key` on the page now. */
const boxOfKey = (doc: Document, key: string) => (key ? fieldsIn(doc, 'textarea[data-draft-key]').find((b) => b.dataset.draftKey === key) : undefined);
const ANSWERS = '[data-answers-ask]';
/** A field whose words answer the question that waits on him (chat/ReplyComposer.tsx says so), or one on a card that asks, a question it keeps open too (kept-question.ts asksHim): words that went on from somewhere else never go there. */
const answersAsk = (b: Element): boolean => !!b.closest(`${ANSWERS}, [${THREAD}][data-asks]`);

/** A field that stands unseen for his next words after his answer (thread-box-reply.tsx, chat-card-reply-row.tsx): before any other of its thread. */
const READY = '[data-ready]';

/**
 * Where his next words go: the field that stands ready for them on the thread he sent from, else the box itself, else the
 * one with its draft key, else the last field of that thread, or of its panel when it stood in none. Once he wrote on, only
 * the box that has his words. The question asked next may have its field under the key the answered one had, or be the same
 * box: that one is not it (2026-12-26: his next sentence would have answered it).
 */
function boxNow(doc: Document, s: Sent): HTMLTextAreaElement | null {
  const near = (pick: (all: HTMLTextAreaElement[]) => HTMLTextAreaElement | undefined) => s.around.map((q) => pick(fieldsIn(doc, `${q} textarea[data-draft-key]`))).find((b) => !!b);
  const ready = s.wrote ? undefined : near((all) => all.find((b) => b.closest(READY)));
  if (ready || canTakeCaret(s.box)) return ready ?? s.box;
  const same = boxOfKey(doc, s.key);
  if (s.wrote || (same && !same.closest(ANSWERS))) return same ?? null;
  return near((all) => all.filter((b) => !answersAsk(b)).at(-1)) ?? null;
}

/** An open menu, floating card or dialog that `el` is not in: the keys are its own. */
const behindOther = (el: Element): boolean => hasOpenOverlayLayer(el)
  || [...el.ownerDocument.querySelectorAll('[aria-modal="true"], dialog[open]')].some((d) => !d.contains(el) && d.getClientRects().length > 0 && !insideAwayHome(d));

/**
 * Code put the focus on something of the card he sent from that takes no words: its label, or, as the send is handled, a
 * key. On a key later on it is his own reader that moved there: his box is as it was, and he left it.
 */
function onCardPart(active: Element | null, s: Sent): boolean {
  const card = s.around.at(-1);
  if (!card?.startsWith(`[${THREAD}`) || isTypingPlace(active) || !active?.closest?.(card)) return false;
  if (!active.matches?.('button, a, select, input, [role="button"]') || !canTakeCaret(s.box) || clock() - s.at <= KEEP_MS) return true;
  forgetSend();
  return false;
}

/**
 * The page was drawn anew, or the focus left the box he sent from, and he pressed nothing: the focus is where his next
 * words go. A box that only stands in for it, with nothing written in it yet, gives way to a nearer one drawn later.
 */
function keepSent(): void {
  const s = sent;
  if (!s || leaving) return;
  // Another page shows, or his phone's own key put the keyboard away (the box is as it was, and nothing else took the focus).
  if (insideAwayHome(s.box) || (s.doneAt && canTakeCaret(s.doneAt) && caretOnNothing(s.box.ownerDocument))) { forgetSend(); return; }
  s.doneAt = undefined;
  const doc = s.box.ownerDocument;
  const active = doc.activeElement;
  // He pressed in a frame (the Board's page): no press of it reaches this page, and the keys are the frame's own.
  if (active?.tagName === 'IFRAME') { typed = null; forgetSend(); return; }
  // A box taken from him (inert, hidden) keeps the focus till the page is next drawn: not his any more.
  if (active === s.box && !s.box.closest('[inert], [hidden]')) return;
  const waits = active === s.box || (!!s.standIn && active === s.standIn && s.standIn.value === s.had && !composing);
  if (!waits && !caretOnNothing(doc) && !onCardPart(active, s)) return;
  const box = boxNow(doc, s);
  if (!box || box === active || behindOther(box)) return;
  if (++s.gives > GIVES) { forgetSend(); return; }
  box.focus({ preventScroll: true });
  if (doc.activeElement !== box) { if (sent === s) forgetSend(); return; }
  if (box === s.box) { s.standIn = undefined; return; }
  s.standIn = box;
  s.had = box.value;
  try { box.setSelectionRange(box.value.length, box.value.length); } catch { /* not a text box any more */ }
  onRestore?.('send', s.key, false);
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
/** A key that shows what he writes on in another view (the threads' List, Tree, Time): the box drawn there under the same draft takes the caret back. */
export const KEEPS_WRITING = { 'data-keeps-writing': '' } as const;
const KEEPS_AT = '[data-keeps-writing]';
/** The box he writes in, as he presses such a key (off the page where the view he leaves draws none): the view he goes to draws the card it is in at once, or the keys until then go nowhere. */
export const boxWritten = (): HTMLTextAreaElement | null => (typed && clock() - typed.at <= KEEP_MS ? typed.box : null);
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

/** A box still on the page that can take text: enabled, writable, drawn, not inert, not in Home while another page shows. */
export function canTakeCaret(box: TextBox): boolean {
  if (!box.isConnected || box.disabled || box.readOnly) return false;
  if (box.closest('[inert]') || insideAwayHome(box)) return false;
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
  // On a key that keeps his writing (the view he is in, pressed again) the keys are for the box still.
  return caretOnNothing(doc) || !!doc.activeElement?.closest?.(KEEPS_AT) || (!t.box.isConnected && !isTypingPlace(doc.activeElement)) ? t : null;
}

/** The person's box is gone, and a moment ago they typed in it or it went with their caret in it: the draft key it had. */
function lostKey(doc: Document, now: number): string | null {
  const t = lostBox(doc, now);
  return t && !t.box.isConnected && now - Math.max(t.at, t.gone ?? t.at) <= KEEP_MS ? t.key : null;
}

function giveBack(box: HTMLTextAreaElement, via: 'mount' | 'key'): void {
  const t = typed;
  if (!t) return;
  typed = null;
  const kept = box === t.box;
  box.focus({ preventScroll: true });
  // Not drawn yet, it takes no caret: still his box, for his next key.
  if (box.ownerDocument.activeElement !== box) { typed ??= t; return; }
  const len = box.value.length;
  try { box.setSelectionRange(Math.min(t.start, len), Math.min(t.end, len)); } catch { /* not a text box any more */ }
  onRestore?.(via, t.key, kept);
}

function note(box: EventTarget | null, now: number): void {
  // He writes on: in the box he sent from, in the one that stands in for it (it is his now), or elsewhere (that is).
  if (sent && isTypingPlace(box as Element | null)) {
    if (box === sent.standIn) { if (sent.standIn.value !== sent.had) { const on = sent.standIn; sent = { ...sent, box: on, key: on.dataset.draftKey ?? '', around: aroundOf(on), standIn: undefined, had: undefined, wrote: true, gives: 0 }; } }
    else if (box !== sent.box) forgetSend();
    else if (sent.box.value) { sent.wrote = true; sent.gives = 0; }
  }
  // Typing in any other text box (a search field, an input) is the person's new place.
  if (!(box instanceof HTMLTextAreaElement)) { if (isTypingPlace(box as Element | null)) typed = null; return; }
  const key = box.dataset.draftKey;
  if (!key) { typed = null; return; }
  typed = { box, key, around: aroundOf(box), at: now, start: box.selectionStart, end: box.selectionEnd };
}

/** Watch where the person types; call once at startup. */
export function initComposerCaretKeep(opts: { now?: () => number; doc?: Document; restored?: (via: 'mount' | 'key' | 'send', key: string, kept: boolean) => void } = {}): () => void {
  const doc = opts.doc ?? (typeof document === 'undefined' ? undefined : document);
  if (!doc || (installed && !opts.doc)) return () => {};
  installed = true;
  const now = opts.now ?? (() => performance.now());
  clock = now;
  onRestore = opts.restored ?? null;
  const onInput = (e: Event) => { if (e.type === 'input' && typeof (e as InputEvent).isComposing === 'boolean') composing = (e as InputEvent).isComposing; note(e.target, now()); };
  // The person moves the caret themself: a press anywhere outside the box (a button, another
  // box, the page), Tab or Escape. A remount after it gives nothing back either. 2026-11-12: the
  // extension's Save as task re-keyed its composer after the click on Save, and the new box took
  // the caret, so it never docked.
  // A finger's press is left as it is: on a phone it puts the keyboard away.
  // Letters an input method still composes are taken by the box as it loses the caret: a press on a Send keeps
  // the browser's own way, and his click then puts the caret back (intoOwnBox). Only where the click has a box
  // to put it back in: any other kept press holds the caret as ever. An engine that ends a composition with no
  // compositionend says so on the next input (isComposing).
  const onComposition = (e: Event) => { composing = e.type === 'compositionstart'; };
  const onPress = (e: Event) => {
    const at = e.target as Element | null;
    if (e.type === 'pointerdown') mouse = (e as PointerEvent).pointerType === 'mouse';
    const pressed = at?.closest?.(FRAME);
    pressedIn = pressed ? new WeakRef(pressed) : null;
    forgetSend();
    // To another view of what he writes on: the box his caret stands in is his, typed in since it was last
    // drawn or not; and the one before still is where the caret went to such a key, or a view took the box away
    // (the Tree draws none): he pressed nothing else since.
    if (mouse && at?.closest?.(KEEPS_AT)) {
      const box = doc.activeElement;
      if (box instanceof HTMLTextAreaElement && box.dataset.draftKey) { note(box, now()); return; }
      if (typed && !isTypingPlace(box)) { typed.at = now(); return; }
    }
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
    if (k.key === 'Tab' || k.key === 'Escape') { typed = null; pressedIn = null; forgetSend(); return; }
    if (k.key.length !== 1 || k.metaKey || k.ctrlKey || k.altKey || k.isComposing) return;
    if (isTypingPlace(k.target as Element | null)) return;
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
  // Read once the code that moved it is through: a focus on its way to another box is no lost one. The window losing it keeps it in the box.
  const onFocusOut = (e: Event) => {
    if (!sent || (e.target !== sent.box && e.target !== sent.standIn)) return;
    if (!mouse) sent.doneAt = e.target as HTMLTextAreaElement;
    // 2026-12-26: his press on the Board's page took the caret back into the reply box he had just sent from, and what he
    // typed there next was lost: the keys went to the frame, which the page did not yet say has the focus.
    // One drawn away under him is not his own move: its place takes the keys at once.
    if (!(e as FocusEvent).relatedTarget && (e.target as Element).isConnected && doc.querySelector('iframe')) {
      leaving = true;
      setTimeout(() => { leaving = false; keepSent(); }, 0);
      return;
    }
    queueMicrotask(keepSent);
  };
  doc.addEventListener('focusout', onFocusOut, true);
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
    doc.removeEventListener('focusout', onFocusOut, true);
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
    forgetSend();
    mouse = true;
    pressedIn = null;
    composing = false;
    leaving = false;
    installed = false;
    onRestore = null;
  };
}

/** A composer about to leave the page with the person's caret in it: his place still, however long ago he typed, and where the caret stands now (Home or a press in his words moved it with no input). */
export function caretGoesWith(box: HTMLTextAreaElement | null, now = clock()): void {
  if (box && typed?.box === box && box.ownerDocument.activeElement === box) typed = { ...typed, gone: now, start: box.selectionStart, end: box.selectionEnd };
}

/** His caret goes on in `box`, the field his next words are for now: his place from here on, as if he had typed in it. */
export function caretGoesOnIn(box: HTMLTextAreaElement): void {
  if (!canTakeCaret(box)) return;
  box.focus({ preventScroll: true });
  if (box.ownerDocument.activeElement === box) note(box, clock());
}

/** A composer just mounted: take the caret back when it replaces the box the person typed in. */
export function caretBackOnMount(box: HTMLTextAreaElement | null, now = performance.now()): void {
  if (!box || box.disabled || !box.dataset.draftKey) return;
  if (lostKey(box.ownerDocument, now) === box.dataset.draftKey) giveBack(box, 'mount');
}

/** The same for a box in `root` that was not drawn as it mounted, so it could not take the caret: called once it is. */
export function caretBackIn(root: Element, now = clock()): void {
  const key = lostKey(root.ownerDocument, now), box = key && fieldsIn(root, 'textarea[data-draft-key]').find((b) => b.dataset.draftKey === key);
  if (box) giveBack(box, 'mount');
}
