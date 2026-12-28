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
 * agree, so a menu passing over the keys brings no card. Three things are said without a look:
 * armed, the keys are seen (the conversation has just opened from them); when their page shows
 * again (`forget`), they are not seen until a look says so, since what was seen is from before the
 * page left (a sheet that was away then may cover them now); and, on the phone, a layer or a dialog
 * opening over them or closing (`coversChanged`): there each covers the whole screen for certain.
 * That one is said in the task that draws the cover: on the phone the card is a row the page and
 * every cover start under, and a row that came two looks later pushed the drawer, or a dialog's
 * title, down under the finger (2026-12-28).
 *
 * A notice that lay over the keys keeps them out of sight for as long as its kind still shows and
 * the keys stand where they stood (`stillUnder`). The card's coming moves the other notices: a
 * toast rises to make room under it, a crowded stack takes its short forms. The keys showing
 * through for that reason must not send the card away, or the notice would drop back over them
 * and bring it again, and so on. Once that kind has left, the keys have moved, or the person has
 * pressed one of that notice's keys (put aside, it may cover them no longer), a look decides. What is
 * said with "not seen" is whether a notice alone covers them: the card then has nowhere to go
 * back to, and draws no key for it.
 *
 * tests/web/voice/voice-keys-seen.test.ts, tests/web/voice/voice-keys-under.test.ts.
 */
import { subscribeFullscreen } from '@/hooks/fullscreen-owner';
import { modalOverlayCount, subscribeModalOverlays } from '@/hooks/useModalOverlay';
import { phoneOverlayIds, subscribePhoneOverlays, topPhoneOverlayElement } from '@/hooks/usePhoneOverlayHistory';
import { isPhoneLayout } from '@/hooks/usePhoneLayout';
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

/** What stands over the whole screen for certain on the phone: its open layers (bottom first, as one word to compare) and how many dialogs and viewers are open. */
interface Covers { layers: string; modals: number }
const coversNow = (): Covers => ({ layers: phoneOverlayIds().join('\n'), modals: isPhoneLayout() ? modalOverlayCount() : 0 });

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
  /** What was last said with "not seen": a notice of the stack alone lies over the keys. */
  toldUnderNotice: boolean;
  /** The phone's layers and dialogs when the keys were last seen. */
  covers: Covers;
  /** "Not seen" was said for a layer or a dialog of the phone, with no look. */
  byCover: boolean;
  report: (seen: boolean, underNotice: boolean) => void;
}

const watching = new Set<Watch>();
/** One turn for all of them where a press is being served (press-served.ts: one run per key). */
const TURN = {};
let unlisten: (() => void) | null = null;
let frame = 0;
let settle: ReturnType<typeof setTimeout> | undefined;

function tell(watch: Watch, seen: boolean, underNotice = false): void {
  // Seen: with the phone's layers and dialogs as they are now (coversChanged compares with them).
  if (seen) { watch.covers = coversNow(); watch.byCover = false; }
  if (watch.told === seen && watch.toldUnderNotice === underNotice) return;
  watch.told = seen;
  watch.toldUnderNotice = underNotice;
  watch.report(seen, underNotice);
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
  const underNotice = held || !!front.slot;
  // Said already: only what covers them may have changed (a dialog opened over the notice).
  if (watch.told === false) { tell(watch, false, underNotice); return; }
  const now = performance.now();
  // The first look that misses them only asks for another: one that agrees, later, says it.
  if (watch.unseenAt === null) watch.unseenAt = now;
  if (now - watch.unseenAt >= STEADY_MS) tell(watch, false, underNotice);
  else settleSoon();
}

/**
 * On the phone: a dialog or a viewer opened since the keys were last seen (its mask is the whole
 * screen there), or the layers are not the ones they were seen under and the top one does not
 * hold the keys.
 */
function underCover(watch: Watch): boolean {
  const now = coversNow();
  if (now.modals > watch.covers.modals) return true;
  if (now.layers === watch.covers.layers) return false;
  const top = topPhoneOverlayElement();
  return !(top && watch.el && top.contains(watch.el));
}

/**
 * A layer of the phone, or a dialog, opened or closed. On the phone one over the keys (the drawer,
 * the notification center, a page's own layer, a dialog, a picture shown large, or the keys' own
 * layer closing) covers the whole screen for certain: "not seen" is said here, in the task that
 * draws it, and "seen" when the covers are back as they were. Nothing is read from the layout; the
 * looks that follow still decide everything else, and on a desktop they alone decide.
 */
function coversChanged(): void {
  for (const watch of [...watching]) {
    if (watch.told === true && underCover(watch)) {
      tell(watch, false);
      watch.byCover = true;
    } else if (watch.told === false && watch.byCover && !underCover(watch)) {
      watch.unseenAt = null;
      tell(watch, true);
    }
  }
  lookSoon();
}

/** What a click can put a notice aside or answer it with: a key of its own, however it was pressed. */
const NOTICE_KEY = 'button, a[href], summary, [role="button"]';

/**
 * A key of the notice that lay over the keys was pressed (a click: a pointer's, or Enter or Space
 * on the key): put aside or answered, it may cover them no longer. Words typed into its field are
 * no such press: each letter let the card go and come back (2026-12-28, a note typed in a toast).
 */
function noticeKeyPressed(event: Event): void {
  const at = event.target as Element | null;
  const key = typeof at?.closest === 'function' ? at.closest(NOTICE_KEY) : null;
  for (const watch of watching) {
    if (key && watch.under?.slot?.contains(key)) watch.under = null;
  }
  lookSoon();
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
  const offPhone = subscribePhoneOverlays(coversChanged);
  const offModals = subscribeModalOverlays(coversChanged);
  window.addEventListener('pointerup', lookSoon, true);
  window.addEventListener('keyup', lookSoon, true);
  window.addEventListener('click', noticeKeyPressed, true);
  window.addEventListener('resize', lookSoon);
  document.addEventListener('visibilitychange', lookSoon);
  // The look that needs no press: the page's one second clock (a frame of its own, asleep while the
  // document is hidden or a page switch is in flight), never a timer of this file's.
  const offSecond = subscribeWorkingSecond(Date.now(), () => { whenPressServed('voice keys', TURN, lookAll); });
  return () => {
    offFullscreen();
    offPhone();
    offModals();
    window.removeEventListener('pointerup', lookSoon, true);
    window.removeEventListener('keyup', lookSoon, true);
    window.removeEventListener('click', noticeKeyPressed, true);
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
export function watchVoiceKeys(report: (seen: boolean, underNotice: boolean) => void): VoiceKeysWatch {
  const watch: Watch = { el: null, armed: false, told: null, unseenAt: null, under: null, toldUnderNotice: false, covers: { layers: '', modals: 0 }, byCover: false, report };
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
