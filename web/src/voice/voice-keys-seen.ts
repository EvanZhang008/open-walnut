/**
 * Whether the composer's voice control (the keys while voice is open, Talk otherwise) is what the
 * person sees, for the card that says voice is on when it is not (voice-elsewhere.ts).
 *
 * "Seen" is a hit test, as a press would land (`keysInFront`): the control is drawn and on the
 * page, its box has a size, the centre of the box lies inside the window, and the top-most element
 * at that centre is the control or a part of it. The voice card itself is passed over: a card lying
 * over the keys must never be what keeps itself up. So are the notice stack's and a slot's own
 * boxes, which draw nothing. Every other notice of the stack is a cover like any other: an approval
 * card or a toast over the keys puts them out of sight (2026-12-27: the whole stack was passed
 * over, and an approval card lying over the keys brought no card).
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
 * A notice that lay over the keys keeps them out of sight for as long as its kind still shows and
 * the keys stand where they stood (`stillUnder`). The card's coming moves the other notices: a
 * toast rises to make room under it, a crowded stack takes its short forms. The keys showing
 * through for that reason must not send the card away, or the notice would drop back over them
 * and bring it again, and so on. Once that kind has left, or the keys have moved, a look decides.
 *
 * tests/web/voice/voice-keys-seen.test.ts.
 */
import { subscribeFullscreen } from '@/hooks/fullscreen-owner';
import { subscribePhoneOverlays } from '@/hooks/usePhoneOverlayHistory';
import { whenPressServed } from '@/utils/press-served';
import { subscribeWorkingSecond } from '@/utils/working-clock';

/** The notice stack's and a slot's own boxes (components/common/corner-stack.tsx): they hold the notices and draw nothing. */
const STACK_BOXES = '.corner-stack, .corner-slot';
/** The voice card's own slot in the stack (components/sessions/VoiceElsewhereCard.tsx). */
const VOICE_SLOT = '.corner-slot-voice';
/** One kind of notice in the stack. */
const SLOT = '.corner-slot';
/** Two looks this far apart must agree before the keys are said to be out of sight. */
export const STEADY_MS = 250;
/** The look after the motion of what was just done has ended. */
const SETTLE_MS = 260;

/** What a look finds at the middle of the keys. */
interface Front {
  /** A press there would land on the keys: drawn, sized, in the window, nothing over them but the voice card. */
  seen: boolean;
  /** The slot of the stack's notice that lies over them, when one does. */
  slot: Element | null;
  /** Where the keys' box starts, in whole pixels. */
  left: number;
  top: number;
}

/** Not on the page, no box, or outside the window. */
const NOWHERE: Front = { seen: false, slot: null, left: NaN, top: NaN };

function frontOf(el: HTMLElement | null): Front {
  if (!el || !el.isConnected) return NOWHERE;
  const box = el.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return NOWHERE;
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return NOWHERE;
  const at = { left: Math.round(box.left), top: Math.round(box.top) };
  for (const hit of el.ownerDocument.elementsFromPoint(x, y)) {
    if (hit.closest(VOICE_SLOT) || hit.matches(STACK_BOXES)) continue;
    if (hit === el || el.contains(hit)) return { seen: true, slot: null, ...at };
    return { seen: false, slot: hit.closest(SLOT), ...at };
  }
  return { seen: false, slot: null, ...at };
}

/** Whether a press at the middle of `el` would land on it: drawn, sized, in the window, nothing over it. */
export function keysInFront(el: HTMLElement | null): boolean {
  return frontOf(el).seen;
}

/** The kind of notice that lay over the keys still shows, and the keys stand where they stood then. */
function stillUnder(under: Front | null, now: Front): boolean {
  const slot = under?.slot as HTMLElement | null | undefined;
  return !!slot && slot.isConnected && slot.offsetHeight > 0 && under!.left === now.left && under!.top === now.top;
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
  /** The last look that found a notice of the stack over the keys; null once they were seen again. */
  under: Front | null;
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
  const front = frontOf(watch.el);
  if (front.slot) watch.under = front;
  // The card is up and the notice that brought it still stands: the keys show only because the
  // card's coming moved it.
  const held = front.seen && watch.told === false && stillUnder(watch.under, front);
  if (front.seen && !held) {
    watch.under = null;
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
  const watch: Watch = { el: null, armed: false, told: null, unseenAt: null, under: null, report };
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
        watch.under = null;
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
      watch.under = null;
      tell(watch, false);
      lookSoon();
    },
    focusClose() {
      watch.el?.querySelector<HTMLElement>('[data-testid="voice-close"]')?.focus({ preventScroll: true });
    },
  };
}
