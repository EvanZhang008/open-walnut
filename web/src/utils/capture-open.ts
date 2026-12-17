/**
 * The one way the page opens a microphone or a camera: after what the press changed has been drawn.
 *
 * Why (2026-12-17, the Mac app): the first frame after a press on the mic came only once
 * getUserMedia had answered, so the press missed its 100 ms first frame. WKWebView stops drawing the
 * page from just after the call until the device is open (its timers have been seen to stand still
 * too, not only its frames). Chrome takes about as long to open the same microphone and draws at
 * once. What holds the page inside WebKit is not known, so the order is ours: the look the press
 * asked for (the mic's starting ring, the camera's panel) is drawn first, and the device is asked for
 * after it. A caller sets its "starting" state before it calls this.
 *
 * "Drawn" is the page's shared definition (client-budgets.ts afterPaint: a frame, then a task), taken
 * from the same queue a click's measure reads it from, so by then that measure has read the frame as
 * drawn too. The frame after is not enough by itself: Chromium can start the next frame before that
 * task has run (measured 2026-12-17 on a test host with a stub microphone that held the page 250 ms:
 * 4 of 5 presses read their first frame after the hold).
 *
 * The press's user gesture comes along. WebKit hands the gesture of the task that asked for a frame
 * callback on to that callback, for one second (ScriptedAnimationController::registerCallback; a timer
 * the same, DOMTimer), and a getUserMedia call without one is treated worse: refused without asking
 * once the page was refused before, and asked about again after a quiet spell
 * (UserMediaPermissionRequestManagerProxy getRequestAction and hasGrantedRequest). So getUserMedia is
 * called inside a frame's own callback (or the timer's), where WebKit's source hands the gesture on,
 * never from the task that marks the frame drawn, where it does not. Chromium asks for no gesture here.
 *
 * A hidden page draws no frame: it is asked at once. A shown page that draws none is asked after
 * NO_FRAME_MS, and one whose frame is never read as drawn after GIVE_UP_MS. Every caller of
 * getUserMedia goes through here (tests/web/capture-open.test.ts fails on one that does not).
 */
import { clientBudgets } from './client-budgets';

/** A shown page that has drawn no frame by then is asked anyway (a window nobody sees draws none). */
const NO_FRAME_MS = 250;
/** While a frame is on its way out, the timer looks again this often instead of asking under it. */
const FRAME_UNDERWAY_MS = 16;
/** A frame not read as drawn this long after the press: asked anyway. A stuck page must not keep the
 *  mic shut for good, and WebKit hands the press's gesture on for a second. */
const GIVE_UP_MS = 1000;

/**
 * `ask` in the first frame callback after the frame about to be drawn has been drawn (see above), or
 * from the timer when no frame comes. Always inside a frame callback or a timer, for the gesture.
 */
function afterDrawn(ask: () => void): void {
  let done = false;
  let sawFrame = false;
  let drawn = false;
  const once = () => { if (!done) { done = true; ask(); } };
  clientBudgets().afterPaint(() => { drawn = true; });
  const frame = () => {
    if (done) return;
    sawFrame = true;
    if (drawn) once();
    else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // No frame at all: asked. A frame that has started and is not out yet (a slow redraw): after it.
  let waitedMs = NO_FRAME_MS;
  const soon = () => {
    if (done) return;
    if (sawFrame && !drawn && waitedMs < GIVE_UP_MS) {
      waitedMs += FRAME_UNDERWAY_MS;
      setTimeout(soon, FRAME_UNDERWAY_MS);
    } else once();
  };
  setTimeout(soon, NO_FRAME_MS);
}

/**
 * Opens what `constraints` ask for, once the frame about to be drawn has been. `wanted` is asked just before
 * the device is: false (the press was taken back meanwhile, its owner is gone) and the device is never
 * opened, and the answer is null.
 */
export function openCapture(constraints: MediaStreamConstraints): Promise<MediaStream>;
export function openCapture(constraints: MediaStreamConstraints, wanted: () => boolean): Promise<MediaStream | null>;
export function openCapture(constraints: MediaStreamConstraints, wanted?: () => boolean): Promise<MediaStream | null> {
  return new Promise((resolve, reject) => {
    const ask = () => {
      try {
        if (wanted && !wanted()) { resolve(null); return; }
        navigator.mediaDevices.getUserMedia(constraints).then(resolve, reject);
      } catch (err) {
        reject(err);
      }
    };
    // No frame to wait for (a hidden page, or no page at all): asked at once.
    const draws = typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && document.visibilityState !== 'hidden';
    if (draws) afterDrawn(ask);
    else ask();
  });
}
