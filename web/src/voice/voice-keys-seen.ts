/**
 * Whether the composer's voice control (the keys while voice is open, Talk otherwise) is what the
 * person sees, for the card that says voice is on when it is not (voice-elsewhere.ts).
 *
 * "Seen" is a hit test, as a press would land (`keysInFront`): the control is drawn and on the
 * page, its box has a size, the centre of the box lies inside the window, and the top-most element
 * at that centre is the control or a part of it. Elements of the corner stack are passed over: the
 * card stands there, and a card lying over the keys must never be what keeps itself up.
 *
 * This one test holds every cover and knows none of them: another session's full screen, a file's
 * or a drawing's own, the Scratchpad, a focus cover, a phone's layers and drawer, the notification
 * center, a dialog, a chat hidden beside a file view, a page that is away. Before (2026-12-27) the
 * covers were told from the page's class names and looked for after a press only: three kinds of
 * full screen were missed, and a cover that came with no press was not found until the next one.
 *
 * Layout is read here on purpose: one getBoundingClientRect and one elementsFromPoint for each
 * armed control at a look. A look runs after a press or a key, a change of what is full screen or
 * of the phone's layers, a window resize and the document showing again (once what they did is
 * drawn, and again when its motion has ended), and once a second while the document is visible
 * (the page's second clock, utils/working-clock.ts): voice is hands-free, the next press may never
 * come. Every look waits for a press or a
 * page switch being served (utils/press-served.ts), so none lays a page out before its frame.
 * Nothing is listened to and no timer runs until a conversation opens in a panel (`arm`), nor
 * after the store lets go of it.
 *
 * Steady: "seen" is said at once. "Not seen" is said when two looks at least STEADY_MS apart
 * agree, so a menu passing over the keys brings no card. Two things are said without a look:
 * armed, the keys are seen (the conversation has just opened from them); and when their page shows
 * again (`forget`), they are not seen until a look says so, since what was seen is from before the
 * page left (a sheet that was away then may cover them now).
 *
 * tests/web/voice/voice-keys-seen.test.ts.
 */
import { subscribeFullscreen } from '@/hooks/fullscreen-owner';
import { subscribePhoneOverlays } from '@/hooks/usePhoneOverlayHistory';
import { whenPressServed } from '@/utils/press-served';
import { subscribeWorkingSecond } from '@/utils/working-clock';

/** The notices' own place (components/common/corner-stack.tsx STACK_CLASS), where the card stands. */
const CORNER_STACK = '.corner-stack';
/** Two looks this far apart must agree before the keys are said to be out of sight. */
export const STEADY_MS = 250;
/** The look after the motion of what was just done has ended. */
const SETTLE_MS = 260;

/** Whether a press at the middle of `el` would land on it: drawn, sized, in the window, nothing over it. */
export function keysInFront(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false;
  const box = el.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return false;
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
  for (const hit of el.ownerDocument.elementsFromPoint(x, y)) {
    if (hit.closest(CORNER_STACK)) continue;
    return hit === el || el.contains(hit);
  }
  return false;
}

export interface VoiceKeysWatch {
  /** The ref of the composer's voice control: its element, or null when the composer draws none. */
  ref: (el: HTMLElement | null) => void;
  /** Watching starts (a conversation opened: `report` is told at once, then at each change) or ends. */
  arm: (on: boolean) => void;
  /** The control's page shows again: it is not seen until the next look says it is. */
  forget: () => void;
  /** Puts the focus on the keys' own close key ("Back to the keyboard"), when the keys are drawn. */
  focusClose: () => void;
}

interface Watch {
  el: HTMLElement | null;
  armed: boolean;
  /** What was last said; null before anything was. */
  told: boolean | null;
  /** When the first of the looks that found it out of sight was made; null while it is seen. */
  unseenAt: number | null;
  report: (seen: boolean) => void;
}

const watching = new Set<Watch>();
/** One turn for all of them where a press is being served (press-served.ts: one run per key). */
const TURN = {};
let unlisten: (() => void) | null = null;
let frame = 0;
let settle: ReturnType<typeof setTimeout> | undefined;

function tell(watch: Watch, seen: boolean): void {
  if (watch.told === seen) return;
  watch.told = seen;
  watch.report(seen);
}

function look(watch: Watch): void {
  if (keysInFront(watch.el)) {
    watch.unseenAt = null;
    tell(watch, true);
    return;
  }
  if (watch.told === false) return;
  const now = performance.now();
  // The first look that misses them only asks for another: one that agrees, later, says it.
  if (watch.unseenAt === null) watch.unseenAt = now;
  if (now - watch.unseenAt >= STEADY_MS) tell(watch, false);
  else settleSoon();
}

function lookAll(): void {
  if (document.visibilityState === 'hidden') return;
  for (const watch of [...watching]) look(watch);
}

// Every look below goes through whenPressServed: it runs where reading the layout is safe, not
// while a press or a page switch is being drawn (tests/web/background-pass-waits-ratchet.test.ts).
function settleSoon(): void {
  clearTimeout(settle);
  settle = setTimeout(() => { settle = undefined; whenPressServed('voice keys', TURN, lookAll); }, SETTLE_MS);
}

/** A look once the page has drawn what was just done, and one more when its motion has ended. */
function lookSoon(): void {
  if (!frame && typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(() => { frame = 0; whenPressServed('voice keys', TURN, lookAll); });
  settleSoon();
}

function listen(): () => void {
  const offFullscreen = subscribeFullscreen(lookSoon);
  const offPhone = subscribePhoneOverlays(lookSoon);
  window.addEventListener('pointerup', lookSoon, true);
  window.addEventListener('keyup', lookSoon, true);
  window.addEventListener('resize', lookSoon);
  document.addEventListener('visibilitychange', lookSoon);
  // The look that needs no press: the page's one second clock (a frame of its own, asleep while the
  // document is hidden or a page switch is in flight), never a timer of this file's.
  const offSecond = subscribeWorkingSecond(Date.now(), () => { whenPressServed('voice keys', TURN, lookAll); });
  return () => {
    offFullscreen();
    offPhone();
    window.removeEventListener('pointerup', lookSoon, true);
    window.removeEventListener('keyup', lookSoon, true);
    window.removeEventListener('resize', lookSoon);
    document.removeEventListener('visibilitychange', lookSoon);
    offSecond();
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(settle);
    settle = undefined;
  };
}

/**
 * One composer's voice control. Made with no listener and no timer: those start when it is armed
 * (a conversation opened in its panel) and end when the last one is let go.
 */
export function watchVoiceKeys(report: (seen: boolean) => void): VoiceKeysWatch {
  const watch: Watch = { el: null, armed: false, told: null, unseenAt: null, report };
  return {
    ref(el) {
      if (el === watch.el) return;
      watch.el = el;
      // Never read in the commit that draws it: a composer drawn again in one commit (its element
      // gone, then another) is looked at once, after the frame.
      if (watch.armed) lookSoon();
    },
    arm(on) {
      if (on === watch.armed) return;
      watch.armed = on;
      if (on) {
        watch.told = null;
        watch.unseenAt = null;
        watching.add(watch);
        unlisten ??= listen();
        tell(watch, true);
        lookSoon();
      } else {
        watching.delete(watch);
        if (watching.size === 0) { unlisten?.(); unlisten = null; }
      }
    },
    forget() {
      if (!watch.armed) return;
      watch.unseenAt = null;
      tell(watch, false);
      lookSoon();
    },
    focusClose() {
      watch.el?.querySelector<HTMLElement>('[data-testid="voice-close"]')?.focus({ preventScroll: true });
    },
  };
}
