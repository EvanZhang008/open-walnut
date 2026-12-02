/**
 * Names the observers behind a "ResizeObserver loop completed with undelivered notifications".
 *
 * The browser raises that error with no file and no stack, so its log line could not say which
 * of the page's many observers changed a box inside its own callback (2026-11-23: 43 in a day in
 * the Mac app, filed as "Other in the unknown chunk"). Every observer the page makes is wrapped:
 * each callback that runs notes the boxes it was told about (named with their depth in the page,
 * and a box first observed inside the delivery marked so, only when a loop is logged), and
 * the logger adds the notes of the frame the error ended to its line, and of the frame after it:
 * the browser delivers the notifications it left undelivered there, so those are the boxes a
 * callback resized inside its own delivery (2026-11-25: two loops left after the composer fix
 * named only the observers that ran, a dozen layout boxes). Only names are kept: a
 * tag, up to two classes and a test id, never text. (tests/e2e/browser/resize-observer-culprits.ts
 * names boxes the same way inside an init script, which cannot import this.)
 */

// The boxes this frame's callbacks were told about (and boxes first observed in the delivery), named
// only when a loop is logged.
let frame: Array<{ el: Element; observed?: boolean }> = [];
let tickArmed = false;
// True from the first callback of a delivery until the task after it: a box observed then (a
// render in a microtask between two callbacks, a MutationObserver's observeAll) gets its first
// notification inside the delivery, and one no deeper than the boxes already delivered waits.
let delivering = false;

function nameOf(el: Element | undefined): string {
  if (!el) return '?';
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
  const id = el.getAttribute('data-testid');
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}${id ? `[${id}]` : ''}`.slice(0, 80);
}

function armTick(): void {
  if (tickArmed) return;
  tickArmed = true;
  // A frame's animation callbacks run before its observers, so a note made after this frame's
  // tick belongs to this frame.
  requestAnimationFrame(() => { tickArmed = false; frame = []; });
}

/** How deep a box sits: the browser leaves undelivered a change no deeper than the boxes it has delivered. */
function depthOf(el: Element): number {
  let d = 0;
  for (let p = el.parentElement; p; p = p.parentElement) d++;
  return d;
}

/** The observers whose callbacks ran in this frame, in order, each once, with the box's depth. */
export function resizeLoopWitness(): string {
  // 2026-12-01: a dozen names filled the line with Home's layout boxes, so the observers after
  // them (an app page's own, beside Home) went unnamed.
  const out = new Set<string>();
  for (const n of frame) {
    out.add(`${nameOf(n.el)}@${depthOf(n.el)}${n.observed ? ' (observed in the delivery)' : ''}`);
    if (out.size >= 40) break;
  }
  return [...out].join(', ');
}

/** Runs `then` once the next frame's observers have run, with their notes. */
export function afterNextFrame(then: (next: string) => void): void {
  // The next frame's animation callbacks run first (this one after the tick that clears the
  // notes), then its observers; a task queued from here runs after that frame is drawn.
  requestAnimationFrame(() => { setTimeout(() => then(resizeLoopWitness()), 0); });
}

export function installResizeLoopWitness(): void {
  const Native = typeof window !== 'undefined' ? window.ResizeObserver : undefined;
  if (!Native || (Native as unknown as { __walnutWitness?: boolean }).__walnutWitness) return;
  class Witnessed extends Native {
    static __walnutWitness = true;
    constructor(cb: ResizeObserverCallback) {
      super((entries, ro) => {
        for (const e of entries) if (frame.length < 96) frame.push({ el: e.target });
        armTick();
        if (!delivering) { delivering = true; setTimeout(() => { delivering = false; }, 0); }
        // As the native observer calls it: `this` is the observer.
        cb.call(ro, entries, ro);
      });
    }
    private watched = new WeakSet<Element>();
    unobserve(target: Element): void {
      this.watched.delete(target);
      super.unobserve(target);
    }
    observe(target: Element, options?: ResizeObserverOptions): void {
      // Observing a box again is no new notification: only a new one is noted.
      if (delivering && !this.watched.has(target) && frame.length < 96) frame.push({ el: target, observed: true });
      this.watched.add(target);
      super.observe(target, options);
    }
  }
  window.ResizeObserver = Witnessed;
  // A hidden tab draws no frame, so the tick that forgets the notes never comes: forget them here,
  // and the boxes they name are not kept alive.
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.hidden) frame = []; });
}
