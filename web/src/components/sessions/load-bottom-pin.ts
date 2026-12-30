/**
 * The load-window bottom pin (without it a chat opened at its end moves up, then returns
 * to the end during its load). During a chat's first load its content keeps growing after the forced scroll to
 * its end before the first paint (the history's second phase, images, lazy row heights, panels
 * beside it): scrollTop stays where it was (overflow-anchor: none), so the view rides up mid history
 * until the debounced follow catches it. While the load has not settled and
 * nobody has touched the box, the pin puts it at its bottom every frame, and in the frame that draws a
 * row anew (late-rows.ts), so what grew is not painted with the end a frame behind. It stops once the
 * load settles, and for good the moment the reader scrolls (the reader's intent wins).
 *
 * Its frames read the box's height. One read while a page switch is in flight lays the page out
 * before the frame that draws the switch (on a heavy page, Org > Home: the leaving Org
 * chat's pin can read during the switch, in both engines;
 * tests/e2e/browser/home-to-org-commit-reads.ts). So a chat on a page the switch changes
 * (SWITCHED_PAGES) skips its frames meanwhile: from the press's move until the switch commits, and
 * from the commit until its page is drawn, each at most PRESS_HOLD_MAX_MS (press-served.ts
 * switchInFlight). The trade: a chat still loading on the page being left is not pinned while that
 * page stays on screen until the commit (this can be long on a loaded host, so held at most
 * 2 s), and the frame that draws a chat the switch brings is not pinned either (its mount put it at
 * its end in the commit). A chat beside the pages, as the focus dock, keeps pinning through a
 * switch. And no press alone holds it (press-served.ts pressOrSwitchHeld): a key typed while a chat
 * loads would let a frame of its growth show.
 */
import { switchInFlight } from '@/utils/press-served';
import { NO_FRAME_MS, whenRowsChange } from './late-rows';
import { READER_SCROLL_EVENT } from './phone-session-layer';

/** The longest a pin runs: a load that never settles is left to the other follow paths. */
export const PIN_MAX_MS = 15_000;
/** Frames of one height in a row that tell the load settled (about 1 s). */
export const QUIET_FRAMES = 60;
/** Every how many frames the pin looks for an image not decoded yet (a late one can reopen a gap after quiet). */
const IMAGE_CHECK_FRAMES = 15;
/** How long the scroll event of the pin's own write is not taken for the reader's. */
const ECHO_MS = 120;
/** The page roots a switch changes (App.tsx): Home's, kept behind every other page, and the box of
 *  every other page. A box outside both (the focus dock) stays on screen through a switch. */
export const SWITCHED_PAGES = '.main-page-wrapper, .app-routed-page';

export interface BottomPinArgs {
  /** The chat's scroll box, its element now (asked each frame: the input that hands it to the reader is heard on it). */
  box: () => HTMLElement | null;
  /** The pin is over for good: the chat is hidden, or its place is another's (a question page, a stack landing). */
  over: () => boolean;
  /** A kept place holds the box: the pin skips the frame (one that turns out not drawn lets it pin again). */
  held: () => boolean;
  /** The reader is selecting: the box is not moved. */
  selecting: () => boolean;
  /** The load is not complete (the history's second phase is pending, not only the first commit marked). */
  loading: () => boolean;
  /** The pin put the box at its bottom: the chat follows it (at the bottom, the echo of the write ignored until `until`). */
  pinned: (until: number) => void;
  /** Real input: the reader owns the place from now on, for the forced follows too. */
  tookOver: () => void;
}

/**
 * Pins the box to its bottom each frame, and as its rows change, while its load settles; returns the stop.
 *
 * The pin answers to input on the box, not to whether the chat thinks it is at the bottom: during
 * the load that flag is flipped by the echoes of its own writes (a scroll event delivered after
 * content grew reads a gap), and a wheel up flips it off while the same frame's scroll event lands
 * in the near-bottom band and flips it back, so a pin gated on it pinned the next frame again, and
 * on a trackpad the reader could not leave the bottom until the fetch settled, which is long on a
 * slow remote host. Upward input must release the box at once, with no flicker back to the bottom.
 */
export function pinBottomWhileLoading(args: BottomPinArgs): () => void {
  let raf: number | null = null;
  let started = Date.now();
  let framedAt = started;
  let quietFrames = 0;
  let lastHeight = 0;
  let frame = 0;
  let stopped = false;
  // A wheel down at the bottom is not reading intent; only an upward tick is.
  const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) takeOver(); };
  function takeOver() { args.tookOver(); stop(); }
  // The box the reader's input is heard on: the chat's box now (it can be drawn anew).
  let heard: HTMLElement | null = null;
  let rowsEnd = () => {};
  function hear(el: HTMLElement | null) {
    if (el === heard) return;
    if (heard) {
      heard.removeEventListener('wheel', onWheel);
      heard.removeEventListener('touchmove', takeOver);
      heard.removeEventListener('pointerdown', takeOver);
      heard.removeEventListener('keydown', takeOver);
      heard.removeEventListener(READER_SCROLL_EVENT, stop);
    }
    rowsEnd();
    rowsEnd = () => {};
    heard = el;
    if (!el) return;
    rowsEnd = whenRowsChange(el, () => pin(null));
    // A landing the reader owns (the phone's turn start, a restored place).
    el.addEventListener(READER_SCROLL_EVENT, stop);
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchmove', takeOver, { passive: true });
    el.addEventListener('pointerdown', takeOver, { passive: true }); // a scrollbar drag
    el.addEventListener('keydown', takeOver, { passive: true });
  }
  function stop() {
    stopped = true;
    if (raf !== null) { cancelAnimationFrame(raf); raf = null; }
    hear(null);
  }
  /** `at` null: the rows changed, between two frames' callbacks. It asks and writes as a frame does, and counts as none. */
  const pin = (at: number | null) => {
    if (at !== null) {
      raf = null;
      const now = Date.now();
      if (now - framedAt > NO_FRAME_MS) started += now - framedAt;
      framedAt = now;
    }
    if (stopped) return;
    if (args.over() || (at !== null && Date.now() - started > PIN_MAX_MS)) { stop(); return; }
    const el = args.box();
    hear(el);
    // Asked of the box each frame (a walk up the tree, no layout): the chat can draw its box anew,
    // on another page's root.
    if (args.held() || (!!el?.closest(SWITCHED_PAGES) && switchInFlight())) { if (at !== null) raf = requestAnimationFrame(pin); return; }
    if (el && !args.selecting()) {
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (gap > 2) {
        el.scrollTop = el.scrollHeight;
        args.pinned(Date.now() + ECHO_MS);
      }
    }
    if (at === null) return;
    frame++;
    // Over once the load truly completed, its height was quiet about a second and every image is
    // decoded.
    const height = el?.scrollHeight ?? 0;
    quietFrames = height === lastHeight ? quietFrames + 1 : 0;
    lastHeight = height;
    let imagesPending = false;
    if (el && frame % IMAGE_CHECK_FRAMES === 0) {
      for (const img of el.querySelectorAll('img')) {
        if (!(img as HTMLImageElement).complete) { imagesPending = true; break; }
      }
    }
    if ((!args.loading() && quietFrames >= QUIET_FRAMES && !imagesPending) || Date.now() - started > PIN_MAX_MS) { stop(); return; }
    raf = requestAnimationFrame(pin);
  };
  hear(args.box());
  raf = requestAnimationFrame(pin);
  return stop;
}
