/**
 * The one tooltip a control shows the moment the pointer or the keyboard focus is on it, never a
 * native title with its delay (2026-11-11, the worker folds: "立马就显示一个 hover over"): a control
 * with `data-hover-tip` shows its words in one fixed `wn-tip` box on the body. It is placed above the control by default, or below or at its right (`data-hover-tip-side`), on
 * the other side when there is no room, and kept inside the window, so a narrow column or its
 * scroller never cuts it off. A disabled key that says why it cannot be pressed (aria-disabled, so
 * Tab still reaches it) carries its reason this way, and names the same words with aria-describedby;
 * on a phone, with no hover, a tap on it shows the reason.
 */
const SELECTOR = '[data-hover-tip]';
const GAP = 6;
const EDGE = 6;

let installed = false;
let box: HTMLDivElement | null = null;
let anchor: HTMLElement | null = null;
/** What opened the box: a pointer leaving hides only a hover's, a blur only a focus's, a press elsewhere a tap's. */
let source: 'hover' | 'focus' | 'tap' = 'hover';
let watch: number | null = null;
/** Where the pointer last was: WebKit sends no pointerout when the layout moves a control away. */
let px = -1;
let py = -1;

const wordsOf = (el: HTMLElement): string => el.dataset.hoverTip ?? '';

function hide(): void {
  anchor = null;
  if (box) box.hidden = true;
  if (watch !== null) { window.clearInterval(watch); watch = null; }
}

function place(el: HTMLElement): void {
  if (!box) {
    box = document.createElement('div');
    box.className = 'hover-tip wn-tip';
    box.setAttribute('role', 'tooltip');
    box.dataset.testid = 'hover-tip';
    document.body.appendChild(box);
  }
  box.textContent = wordsOf(el);
  box.hidden = false;
  const r = el.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const side = el.dataset.hoverTipSide;
  let left: number;
  let top: number;
  if (side === 'right' && r.right + GAP + w <= window.innerWidth - EDGE) {
    left = r.right + GAP;
    top = Math.max(EDGE, Math.min(r.top + r.height / 2 - h / 2, window.innerHeight - h - EDGE));
  } else {
    left = Math.max(EDGE, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - EDGE));
    const above = r.top - GAP - h;
    const below = r.bottom + GAP;
    top = side === 'below'
      ? (below + h <= window.innerHeight - EDGE ? below : Math.max(EDGE, above))
      : (above >= EDGE ? above : Math.min(below, window.innerHeight - h - EDGE));
  }
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;
}

/** The box follows its control: gone, emptied or (for a hover) no longer under the pointer, it
    hides; new words (React reuses the button that turns from take-out into put-back) or a new
    place, it redraws. */
function follow(): void {
  if (!anchor || !box) return;
  const words = wordsOf(anchor);
  const r = anchor.getBoundingClientRect();
  if (!anchor.isConnected || !words || (r.width === 0 && r.height === 0)) { hide(); return; }
  // A hover's control moved out from under a still pointer (a row it added pushed it down).
  if (source === 'hover' && !(px >= r.left && px <= r.right && py >= r.top && py <= r.bottom)) { hide(); return; }
  place(anchor);
}

function show(el: HTMLElement, from: 'hover' | 'focus' | 'tap'): void {
  if (!wordsOf(el)) return;
  anchor = el;
  source = from;
  place(el);
  if (watch === null) watch = window.setInterval(follow, 150);
}

function tipOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? (target.closest(SELECTOR) as HTMLElement | null) : null;
}

/** Installs the one document listener set; safe to call from every control's render. */
export function installHoverTip(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; }, true);
  document.addEventListener('pointerover', (e) => {
    px = e.clientX; py = e.clientY;
    // A touch screen has no hover: its arrows always show and say what they do by their place.
    if (e.pointerType === 'touch') return;
    const el = tipOf(e.target);
    if (el && el !== anchor) show(el, 'hover');
  }, true);
  document.addEventListener('pointerout', (e) => {
    if (!anchor || source !== 'hover' || tipOf(e.target) !== anchor) return;
    const to = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (!to || !anchor.contains(to)) hide();
  }, true);
  document.addEventListener('focusin', (e) => {
    const el = tipOf(e.target);
    if (el && el.matches(':focus-visible')) show(el, 'focus');
  }, true);
  document.addEventListener('focusout', (e) => { if (anchor && source === 'focus' && tipOf(e.target) === anchor) hide(); }, true);
  // A phone has no hover and its taps rarely focus: a tap on a control that rests (aria-disabled)
  // shows why, until the next press somewhere else.
  document.addEventListener('click', (e) => {
    const el = tipOf(e.target);
    const resting = e.target instanceof Element && !!e.target.closest('[aria-disabled="true"]');
    if (el && resting && el !== anchor) show(el, 'tap');
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (anchor && source === 'tap' && !(e.target instanceof Node && anchor.contains(e.target))) hide();
  }, true);
  // A scroll (one a keyboard focus starts, or another pane's) moves the control: the box follows it.
  document.addEventListener('scroll', follow, true);
  window.addEventListener('blur', hide);
}
