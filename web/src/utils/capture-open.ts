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
 * Why the next frame's callback and not a 0 ms timer set in the first one, which would ask a frame
 * sooner: nothing orders that timer after the measure's task. On a test host (2026-12-18) WebKit
 * ran it first on 22 of 35 presses, and with a stub microphone that held the page 250 ms the
 * first frame read 282 ms (median of 5 presses) against 25 ms this way. A timer that waits for
 * "drawn" kept the order there and asked a frame sooner. It is not used: it leaves no frame
 * between the look and the device, and whether the Mac app needs that frame for the look to reach
 * the screen cannot be measured on a test host. To be read from real use (the click's first frame,
 * and `askedMs` in the mic's "delivered sound" log line).
 *
 * The press's user gesture comes along. WebKit hands the gesture of the task that asked for a frame
 * callback on to that callback (ScriptedAnimationController::registerCallback), and to a timer the
 * same way (DOMTimer), until one second after the press (UserGestureIndicator). A getUserMedia call
 * without it is treated worse: refused without asking once the page was refused before, and asked
 * about again after a quiet spell (UserMediaPermissionRequestManagerProxy getRequestAction and
 * hasGrantedRequest). So getUserMedia is called inside a frame's own callback, or inside the timer
 * below, never from the task that marks the frame drawn, where no gesture is handed on. Chromium
 * asks for no gesture here.
 *
 * How long it waits. A shown page is asked once its frame is drawn, however late that frame comes: a
 * press that also starts a heavy redraw gets its look first, like any other. The one limit is
 * GIVE_UP_MS, read from the clock: then the device is asked for, drawn or not. It counts from the
 * time of the event being handled when this is called, which for a press is the press's own time.
 * A stuck page must not keep the mic shut, and after WebKit's second the call would no longer be
 * the press's. A page whose thread is held past that second is asked without the gesture, and
 * nothing done here can change that. A hidden page draws no frame: it is asked at once.
 *
 * Nothing else is asked at once: a call that comes after a wait of its own (the voice
 * conversation's first open, behind its warm-up) waits for a frame like a press, because that wait
 * may be over before the press's first frame is out (the warm-up is answered by this machine). No
 * event is being handled at such a call, so its limit counts from the call: the conversation's
 * first microphone is asked for a frame or two after the warm-up answers, and on a shown page that
 * draws no frame then, GIVE_UP_MS after that answer, however long ago Talk was pressed. No gesture
 * is at stake on that path: it had none before either.
 *
 * Known limits. A page hidden during the wait is not asked at the moment it hides: its frames stop
 * and it is asked at the limit, later still where a hidden page's timers are slowed. Asking as it
 * hides would race the owner's own answer to hiding (the camera panel closes itself then), and the
 * camera would open for a moment on a page nobody sees. And a press that waited for a busy page
 * loses that wait from its chance to draw first, since the limit counts from the event's time.
 *
 * Every caller of getUserMedia goes through here (tests/web/capture-open.test.ts fails on one that
 * does not).
 */
import { clientBudgets, eventStart } from './client-budgets';

/**
 * The device is asked for this long after the press at the latest, drawn or not (after the call,
 * when no event is being handled then): inside the second WebKit keeps a press's gesture for, with
 * room for a timer that fires late.
 */
export const GIVE_UP_MS = 800;

/**
 * `ask` in the first frame callback after the frame about to be drawn has been drawn (see above), or
 * from the timer GIVE_UP_MS after the press (eventStart: the event being handled, else now). Always
 * inside a frame callback or a timer, for the gesture.
 */
function afterDrawn(ask: () => void): void {
  const pressedAt = eventStart();
  let done = false;
  let drawn = false;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const once = () => {
    if (done) return;
    done = true;
    clearTimeout(giveUp);
    ask();
  };
  clientBudgets().afterPaint(() => { drawn = true; });
  const frame = () => {
    if (done) return;
    if (drawn) once();
    else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  giveUp = setTimeout(once, Math.max(0, pressedAt + GIVE_UP_MS - performance.now()));
}

/**
 * Opens what `constraints` ask for, once the frame about to be drawn has been. `wanted` is asked just
 * before the device is: false (the press was taken back meanwhile, its owner is gone) and the device
 * is never opened, and the answer is null.
 */
export function openCapture(constraints: MediaStreamConstraints, wanted: () => boolean): Promise<MediaStream | null> {
  return new Promise((resolve, reject) => {
    const ask = () => {
      try {
        if (!wanted()) { resolve(null); return; }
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
