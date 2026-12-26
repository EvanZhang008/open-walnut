/**
 * One Tab in a dialog: the stops of a panel, the stop a Tab goes to, and the step itself
 * (keepTabInside). The two dialog hooks call it: useDialogFocus (a panel that marks itself a
 * dialog) and useModalOverlay (every dialog that closes on Escape). Here and not in either hook, so
 * a test that stands in for one hook leaves the other its walk.
 */
import { focusStopFrom } from '@/utils/focus-walk';

/** A dialog's panel, as every dialog marks it. */
export const MODAL_PANEL = '[aria-modal="true"]';

/**
 * Every control the browser puts in the Tab order. The trap moves focus on every Tab (below), so a
 * kind left out here can never be reached by keyboard inside a dialog: a fold's native `<summary>`
 * was (2026-12-11 design review: What it reads and Memory & instructions could not open a layer).
 * A summary is a stop only as its details' first summary, as the browser has it.
 */
const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', 'iframe', 'audio[controls]', 'video[controls]', '[contenteditable]:not([contenteditable="false"])',
  'details > summary:first-of-type', '[tabindex]',
].join(', ');

/**
 * Inside a closed fold, past its summary: not reachable. Chromium hides a closed details' body with
 * content-visibility, which still gives it boxes (getClientRects), and a focus() there does nothing,
 * so the trap stood still on the fold's summary (2026-12-11: Tab never left the first fold).
 */
function inClosedFold(el: HTMLElement): boolean {
  for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])') ?? null) {
    const summary = d.querySelector(':scope > summary');
    if (!summary || !summary.contains(el)) return true;
  }
  return false;
}

/**
 * In the browser's Tab order with no tabindex of its own, though its `tabIndex` reads -1: an editor
 * (contenteditable) and a player with controls. Left out, Tab could not reach a dialog's editor
 * (2026-12-25 review: the Scratchpad's raw view, the player of a voice recording).
 */
const EDITOR = '[contenteditable]:not([contenteditable="false"])';
const ORDERED_WITHOUT_TABINDEX = `${EDITOR}, audio[controls], video[controls]`;

function inTabOrder(el: HTMLElement): boolean {
  return el.tabIndex >= 0 || (!el.hasAttribute('tabindex') && el.matches(ORDERED_WITHOUT_TABINDEX));
}

/** A group of radios is one stop, as the browser has it: the checked one, or the first when none is. */
function radioGroupStop(el: HTMLElement, all: readonly HTMLElement[]): boolean {
  const radio = el as HTMLInputElement;
  if (el.tagName !== 'INPUT' || radio.type !== 'radio' || !radio.name) return true;
  const group = all.filter((o) => o.tagName === 'INPUT' && (o as HTMLInputElement).type === 'radio'
    && (o as HTMLInputElement).name === radio.name && (o as HTMLInputElement).form === radio.form) as HTMLInputElement[];
  return el === (group.find((o) => o.checked) ?? group[0]);
}

/** The panel's Tab stops in DOM order, visible ones only (`selector`: what counts as one). */
export function tabStops(root: ParentNode, selector = FOCUSABLE): HTMLElement[] {
  const stops = Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => inTabOrder(el) && !el.closest('fieldset:disabled') && !inClosedFold(el)
      && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]'));
  return stops.filter((el) => radioGroupStop(el, stops));
}

/** Node.DOCUMENT_POSITION_FOLLOWING by its value: a page under test has a Node without the name. */
const FOLLOWING = 4;

/**
 * Where a Tab from `current` goes: the next (or previous) stop, wrapping at
 * the ends. The trap moves focus on EVERY Tab, not only at the ends: WebKit
 * (the Mac app) skips buttons in its own Tab order unless they carry an
 * explicit tabindex, so leaving the middle to the browser jumped over the
 * rail (C25) without adding tabIndex to every button.
 */
export function nextTabStop(stops: readonly HTMLElement[], current: Element | null, back: boolean): HTMLElement | null {
  if (!stops.length) return null;
  const i = stops.indexOf(current as HTMLElement);
  if (i < 0) {
    // Focus on something that is not a stop (the panel itself): the first stop after it in DOM order.
    const after = current ? stops.find((s) => current.compareDocumentPosition(s) & FOLLOWING) : undefined;
    if (!back) return after ?? stops[0];
    const idx = after ? stops.indexOf(after) : stops.length;
    return stops[(idx - 1 + stops.length) % stops.length];
  }
  return stops[(i + (back ? -1 : 1) + stops.length) % stops.length];
}

/** A Tab press that moves the focus (Ctrl+Tab and Cmd+Tab are the window's). */
export function isTabKey(e: KeyboardEvent): boolean {
  return e.key === 'Tab' && !e.ctrlKey && !e.metaKey;
}

/** Bodies given a tabindex of -1 here (notePress, scrollKeyToBody), so they could take the focus: one can still become a stop. */
const pressFocusable = new WeakSet<HTMLElement>();

/**
 * A scrolling body with nothing to focus in it gets a stop of its own (tabindex 0), so the keyboard
 * can reach it and scroll it. Chromium makes such a scroller a stop by itself; a walk that lists
 * its stops would pass it by (2026-12-25 review: a command's output under its Close key).
 */
function markScrollStops(panel: HTMLElement): void {
  if (typeof getComputedStyle !== 'function') return;
  const stops = tabStops(panel);
  const found: HTMLElement[] = [];
  for (const el of Array.from(panel.querySelectorAll<HTMLElement>('*'))) {
    // Not in an editor: an attribute written into its content is an edit to it.
    if ((el.hasAttribute('tabindex') && !pressFocusable.has(el)) || el.closest(EDITOR)) continue;
    const tall = el.scrollHeight > el.clientHeight + 1;
    const wide = el.scrollWidth > el.clientWidth + 1;
    if (!tall && !wide) continue;
    const style = getComputedStyle(el);
    const scrolls = (tall && /^(?:auto|scroll)$/.test(style.overflowY)) || (wide && /^(?:auto|scroll)$/.test(style.overflowX));
    if (scrolls && !stops.some((stop) => el.contains(stop))) found.push(el);
  }
  // Written after the last read: a write between two reads lays a long transcript out once more
  // for every scrolling block in it.
  for (const el of found) {
    el.setAttribute('tabindex', '0');
    // A body a press made focusable is a stop like any other from here on, with a stop's ring.
    if (pressFocusable.delete(el)) el.removeAttribute('data-modal-focus');
  }
}

/** Panels whose tabindex was written here, so the script could focus them (not the component's own). */
const scriptFocusable = new WeakSet<HTMLElement>();

/** The panel itself takes the focus: it gets a tabindex for that when it has none. */
export function focusPanel(panel: HTMLElement): void {
  if (!panel.hasAttribute('tabindex')) {
    panel.setAttribute('tabindex', '-1');
    scriptFocusable.add(panel);
  }
  panel.focus({ preventScroll: true });
}

/**
 * A press inside the panel: the tabindex written by focusPanel goes, before the press picks what it
 * focuses. With it, a click on plain words focused the panel, and the scroll keys (PageDown, Space,
 * the arrows) then started from the panel, which is outside the body that scrolls: 2026-12-25,
 * measured in a session's raw view in Chromium and WebKit, scrollTop stayed 0 after five keys.
 * Without it the click focuses nothing, and the engine scrolls the body last clicked in.
 */
export function releasePanelFocus(panel: HTMLElement): void {
  if (scriptFocusable.delete(panel)) panel.removeAttribute('tabindex');
}

/** The body around `at` that scrolls up and down, inside the panel; null when none does. */
function scrollerAround(at: Element, panel: HTMLElement): HTMLElement | null {
  if (typeof getComputedStyle !== 'function') return null;
  for (let el = at as HTMLElement | null; el && el !== panel; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /^(?:auto|scroll)$/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

/**
 * What a press gives the focus to: a field, or anything with a tabindex. A key or a link is left
 * out: WebKit on the Mac passes them over and gives the focus to what is around them.
 */
const TAKES_PRESS = `[tabindex], input, textarea, select, ${EDITOR}`;

/**
 * The node last pressed inside a dialog, until a Tab starts from it. Held weakly: a closed dialog's
 * page (a long transcript) is not kept in memory by the press that was in it.
 */
let lastPress: WeakRef<Element> | null = null;

/**
 * A press somewhere in the panel (the hooks call it from a capture mousedown): the panel gives up
 * the tabindex written for it (releasePanelFocus), and the pressed node is where the next Tab
 * starts when the press focused no stop. A click on plain words focuses nothing, and the browser's
 * own Tab goes on from the click; the walk here started at the panel's first stop instead
 * (2026-12-25, measured in the task detail view and the routine form, Chromium and WebKit: Tab
 * after a click in the middle went to the close key, Shift+Tab to the last key).
 */
export function notePress(panel: HTMLElement, target: EventTarget | null): void {
  const at = target as (Element & { nodeType?: number }) | null;
  if (!at || typeof at.nodeType !== 'number' || !panel.contains(at)) return;
  releasePanelFocus(panel);
  lastPress = typeof WeakRef === 'function' ? new WeakRef(at) : null;
  // The press is about to focus something around the body it is in (a panel that keeps a tabindex
  // of its own, as the older hook's panels do, or a box around the body), and the scroll keys would
  // then start outside the body that scrolls: 2026-12-25, measured in What it reads, Chromium and
  // WebKit, scrollTop stayed 0 after five keys. The body takes that focus instead: a click can
  // focus it, Tab does not stop on it, and it draws no ring (overlay-family.css). Nothing is
  // written when the press focuses nothing (the engine scrolls the body pressed in) or something in
  // the body, the body itself included (a long text box scrolls and is its own body: a tabindex
  // of -1 on it took it out of the Tab order), nor into an editor, whose content is the person's.
  const body = scrollerAround(at, panel);
  const taker = body && typeof at.closest === 'function' ? at.closest(TAKES_PRESS) : null;
  if (!body || !taker || body.contains(taker) || body.closest(EDITOR)) return;
  body.setAttribute('tabindex', '-1');
  body.setAttribute('data-modal-focus', '');
  pressFocusable.add(body);
}

/** A key the browser scrolls with. Shift goes with Space alone (it scrolls up): with an arrow it selects. */
function isScrollKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === ' ' || (!e.shiftKey && /^(?:PageDown|PageUp|ArrowDown|ArrowUp|Home|End)$/.test(e.key));
}

/**
 * The panel's largest body that scrolls up and down; null when the panel itself scrolls, or nothing
 * in it does. A box that scrolls inside such a body is not one: a tool's output inside a transcript
 * can be larger than the transcript in a short window, and may stand out of view.
 */
function mainScroller(panel: HTMLElement): HTMLElement | null {
  if (typeof getComputedStyle !== 'function') return null;
  const scrolls = (el: HTMLElement): boolean => el.scrollHeight > el.clientHeight + 1 && /^(?:auto|scroll)$/.test(getComputedStyle(el).overflowY);
  if (scrolls(panel)) return null;
  let best: HTMLElement | null = null;
  let size = 0;
  // In document order, so a body is met before what scrolls inside it.
  const bodies: HTMLElement[] = [];
  for (const el of Array.from(panel.querySelectorAll<HTMLElement>('*'))) {
    // Not a text box (it scrolls its own words) and nothing of an editor's.
    if (!scrolls(el) || el.matches('input, textarea, select') || el.closest(`${EDITOR}, [inert], [aria-hidden="true"]`)) continue;
    if (bodies.some((body) => body.contains(el))) continue;
    bodies.push(el);
    const area = el.clientWidth * el.clientHeight;
    if (area > size) { best = el; size = area; }
  }
  return best;
}

/**
 * A scroll key while the panel itself has the focus, as it does when a dialog opens: the panel's
 * main body takes the focus, and the same key already scrolls it (2026-12-26, a made-up page in
 * Chromium and WebKit: PageDown 175 and 160 px with the focus handed over in the keydown, 0
 * without). The keys started from the panel, outside the body that scrolls: in What it reads and a
 * session's raw view, both engines, scrollTop stayed 0 after PageDown, the arrows, Space and End
 * until a click, while the shortcuts help, whose panel scrolls itself, scrolled.
 * Called after the page's own handlers: a key one of them took (prevented) is left alone. A block
 * that keeps its keys from the page (keepKeysInside) calls it itself, for the dialog inside it.
 * `covered`: whether a newer dialog stands over this panel; the key is that dialog's then.
 */
export function scrollKeyToBody(panel: HTMLElement, e: KeyboardEvent, covered?: () => boolean): void {
  if (!isScrollKey(e) || e.defaultPrevented) return;
  if (document.activeElement !== panel || e.target !== panel || covered?.()) return;
  // While a modal box stands in the panel, only a body of the box: the panel's own content is
  // behind it, and must not scroll under a question.
  const body = mainScroller(boxOf(panel));
  if (!body) return;
  if (!body.hasAttribute('tabindex')) {
    body.setAttribute('tabindex', '-1');
    pressFocusable.add(body);
  }
  // No ring on a body that is no Tab stop (its own tabindex of -1 too, as a code editor's scroller has).
  if (body.getAttribute('tabindex') === '-1') body.setAttribute('data-modal-focus', '');
  body.focus({ preventScroll: true });
}

/** A field whose parts Tab steps through (hour, minute, day): the step inside it is the browser's. */
const FIELD_WITH_PARTS = /^(?:date|time|datetime-local|month|week)$/;

/**
 * The box that holds Tab: the panel, or a modal box drawn inside it while one stands (a form or a
 * question over a sheet's own content, marked aria-modal as a dialog is): the last one drawn.
 * 2026-12-26, measured: the Org chart's node form stands in the chart's panel, and Tab walked out
 * of the form into the chart behind it (35 of 40 presses in Chromium, 33 in WebKit).
 */
function boxOf(panel: HTMLElement): HTMLElement {
  if (typeof panel.querySelectorAll !== 'function') return panel;
  const inner = Array.from(panel.querySelectorAll<HTMLElement>(MODAL_PANEL))
    .filter((b) => (typeof b.getClientRects !== 'function' || b.getClientRects().length > 0) && !b.closest('[inert], [aria-hidden="true"]'));
  return inner.at(-1) ?? panel;
}

/**
 * One Tab in a dialog: the focus goes to the panel's next stop (the one before with Shift), round
 * its ends, and the key is taken; a panel with no stop takes the focus itself. Left alone: a Tab
 * something already took (an editor that uses Tab itself), and a Tab while the focus is in another
 * layer over the panel (a menu's portal, a reader). In a date or time field the step is the
 * browser's, which moves between the field's parts; when that step leaves the panel, the focus is
 * put on the stop after the field a turn later.
 * `behind`: whether an element outside the panel is the page or a dialog under this one; the focus
 * is brought back from there. Without it only a lost focus (on <body>) is.
 * `scrollers`: a scrolling body with nothing to focus in it is made a stop first (markScrollStops).
 * `covered`: whether a newer dialog stands over this panel; its Tab is that dialog's then.
 */
export function keepTabInside(dialog: HTMLElement, e: KeyboardEvent, opts: { behind?: (el: Element) => boolean; scrollers?: boolean; covered?: () => boolean } = {}): void {
  if (!isTabKey(e) || e.defaultPrevented || opts.covered?.()) return;
  // A modal box inside the dialog's panel holds Tab while it stands: the panel's own content is
  // behind it then, and a focus left there comes into the box.
  const panel = boxOf(dialog);
  const active = document.activeElement;
  const inside = !!active && panel.contains(active);
  const ours = (el: Element | null): boolean => !el || el === document.body || (panel !== dialog && dialog.contains(el)) || !!opts.behind?.(el);
  // Focus in another layer (a reader over the panel): not ours to move.
  if (!inside && !ours(active)) return;
  const back = e.shiftKey;
  if (opts.scrollers) markScrollStops(panel);
  const stops = tabStops(panel);
  // Where the walk starts: the node last pressed in the panel (notePress), once, while the press is
  // still where the person is: it focused nothing (the focus is lost), or something around it (the
  // panel, a body that scrolls). Not when the focus went elsewhere since (arrow keys onto a row, a
  // script onto a heading): then, as without a press, the element that has the focus.
  const press = lastPress?.deref() ?? null;
  lastPress = null;
  const from = press && press !== active && press.isConnected && panel.contains(press) && (!inside || active.contains(press)) ? press : null;
  // A stop around the press (the body it is in, the key whose icon was pressed) is where the
  // person already is: the walk goes to the stop after it or before it, never back onto it.
  const around = from ? stops.filter((s) => !s.contains(from)) : stops;
  const target = from ? nextTabStop(around.length ? around : stops, from, back) : nextTabStop(stops, inside ? active : null, back);
  // From that stop on, the one walk: a stop that cannot take the focus is passed over.
  const step = (): void => {
    if (target) focusStopFrom(stops, stops.indexOf(target), back);
    else focusPanel(panel);
  };
  if (inside && active.tagName === 'INPUT' && FIELD_WITH_PARTS.test((active as HTMLInputElement).type)) {
    // The stops were read with the key: the timer only moves the focus, and reads no layout.
    setTimeout(() => {
      if (typeof document === 'undefined' || !panel.isConnected) return;
      const now = document.activeElement;
      if (!(now && panel.contains(now)) && ours(now)) step();
    }, 0);
    return;
  }
  e.preventDefault();
  step();
}
