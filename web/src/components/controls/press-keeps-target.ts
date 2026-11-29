/**
 * A press keeps the control it began on: every shared button control (components/controls: Tab,
 * Chip, DisclosureButton) and Settings' SettingsButton, ToggleSwitch and menu buttons.
 *
 * The browser clicks an element only when both the press and the release land on it. Settings
 * rows change height on their own: a receipt's few seconds run out ("Checked just now: same
 * result"), a reading arrives. When that happens between the press and the release, the control
 * moves out from under a pointer that never moved, the release lands on whatever took its place,
 * and nothing happens (2026-11-05, Remote Hosts in WebKit: Revoke sent nothing; the row above lost
 * its receipt line in that moment and everything below moved up a line. 2026-11-29, Phones & Cloud:
 * a tab bar reflowed as its tags arrived, the press went down on All devices and came up on
 * Tailscale, and no tab opened). Guard: tests/web/shared-controls-keep-press.test.ts.
 *
 * So a press that began on the control and was released where it began (the pointer moved at
 * most SLOP_PX) is that control's click, wherever the control went meanwhile. A pointer that moved
 * away still cancels, as it always has; a release on the control itself gets the browser's own
 * click; keys and screen readers never come here.
 */

/** How far the pointer may move between press and release and still be a press. */
export const SLOP_PX = 6;
/** A press held longer is no click of ours (and a release the page never saw ends here too). */
export const PRESS_MAX_MS = 15_000;

/** The decision, pure: whether a release that did not land on the control is its click. */
export function releaseIsPress(press: { x: number; y: number }, release: { x: number; y: number; onControl: boolean }): boolean {
  if (release.onControl) return false;
  return Math.abs(release.x - press.x) <= SLOP_PX && Math.abs(release.y - press.y) <= SLOP_PX;
}

/** A control of its own inside a kept control: a press there is never the outer control's. */
const INNER_CONTROL = 'button, a[href], [role="button"]';

/**
 * The control drawn in place of `el` after `el` left the page: the one connected element of the same
 * kind with its data-testid (else its id), and only when the release came up on it. None, more than
 * one, or one elsewhere on the page: null (no guess; the review, 2026-11-29: one testid can name every
 * group head of a list, and a press on a head that went away must not fold another).
 */
export function redrawnOf(el: HTMLElement, at: { x: number; y: number }): HTMLElement | null {
  const tid = el.getAttribute('data-testid');
  const sel = tid ? `[data-testid="${CSS.escape(tid)}"]` : el.id ? `#${CSS.escape(el.id)}` : null;
  if (!sel) return null;
  const found = [...document.querySelectorAll<HTMLElement>(sel)].filter((x) => x.tagName === el.tagName);
  if (found.length !== 1) return null;
  const under = document.elementFromPoint(at.x, at.y);
  return under && found[0].contains(under) ? found[0] : null;
}

/** Controls whose press is being kept (one watch per press, however many handlers asked). */
const keeping = new WeakSet<HTMLElement>();

/** Call from the control's pointerdown. */
export function keepPress(el: HTMLElement, e: { button: number; isPrimary: boolean; clientX: number; clientY: number; pointerId: number; pointerType?: string; target?: EventTarget | null }): void {
  if (e.button !== 0 || !e.isPrimary) return;
  // A mouse or a pen only. A touch's click comes on its own after the release and goes where the finger
  // lifted: kept too, a tap whose control was drawn again would act twice (the review, 2026-11-29).
  if (e.pointerType !== undefined && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
  // A press on a control of its own inside this one (a tab's close x) is that control's, not this one's.
  const inner = e.target instanceof Element ? e.target.closest(INNER_CONTROL) : null;
  if (inner && inner !== el && el.contains(inner)) return;
  if (keeping.has(el)) return;
  keeping.add(el);
  const press = { x: e.clientX, y: e.clientY };
  const id = e.pointerId;
  const end = () => {
    keeping.delete(el);
    window.clearTimeout(timer);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', cancel, true);
    document.removeEventListener('pointerdown', end, true);
    window.removeEventListener('blur', end);
  };
  const cancel = (c: PointerEvent) => { if (c.pointerId === id) end(); };
  const up = (u: PointerEvent) => {
    if (u.pointerId !== id) return;
    end();
    const onControl = u.target instanceof Node && el.contains(u.target);
    if (!releaseIsPress(press, { x: u.clientX, y: u.clientY, onControl })) return;
    // The control, or the one drawn in its place: a pane that swapped during the press (a landing
    // that had already moved when the press went down) draws the same tab bar again, and the tab
    // the press went down on is gone (2026-11-29, Phones & Cloud: "All devices" pressed as the page
    // moved itself to the Cloud tab, and nothing opened).
    const own = el.isConnected ? el : redrawnOf(el, { x: u.clientX, y: u.clientY });
    const fire = () => {
      if (!own || !own.isConnected || (own as HTMLButtonElement).disabled) return;
      own.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1, view: window, clientX: u.clientX, clientY: u.clientY }));
    };
    // The browser's own click for this press goes to what both the press and the release landed on,
    // an element around this control: a clickable row around a small control would act on it too
    // (the review, 2026-11-29: a project header folded and its chevron unfolded it again). That click
    // is this control's, so it is taken and given to the control instead, once.
    let given = false;
    const take = (c: MouseEvent) => {
      window.removeEventListener('click', take, true);
      if (given) return;
      given = true;
      if (own && c.target instanceof Node && (c.target.contains(own) || own.contains(c.target))) { c.stopImmediatePropagation(); c.preventDefault(); }
      fire();
    };
    window.addEventListener('click', take, true);
    // No click from the browser (the release left the page, or the engine sent none): the control's own.
    window.setTimeout(() => {
      window.removeEventListener('click', take, true);
      if (given) return;
      given = true;
      fire();
    }, 0);
  };
  // The press ends with its release, a cancel, the next press (its release went elsewhere: outside
  // the window), the window losing focus, or PRESS_MAX_MS: a release much later is no click.
  const timer = window.setTimeout(end, PRESS_MAX_MS);
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', cancel, true);
  document.addEventListener('pointerdown', end, true);
  window.addEventListener('blur', end);
}
