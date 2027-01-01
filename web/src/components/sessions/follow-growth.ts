/**
 * Keeps a chat's box at its end as what is in it grows, while the reader follows the live end
 * (SessionChatHistory, which says above its effect what is followed and what is left alone).
 *
 * At module level on purpose. V8 and JavaScriptCore give every closure of one render ONE shared
 * scope (useLeanCallback.ts), and a follower lives from one change of `isStreaming` to the next:
 * made inside the component it kept the render it began in for all that time. For a turn that ended
 * while the chat's page was away that is the render with the turn's every block and row in it:
 * about 1 MB after thirty turns, kept until somebody spoke again. What it needs is named here.
 */
import { whileShown, type RouteShownSignal } from '@/contexts/RouteShownContext';

/** How long after real input inside the transcript its growth still counts as the
 *  reader's own doing (see `followGrowth`). A click's layout lands within a
 *  frame or two, so this only has to cover a gesture, not a thought. */
const FOLLOW_INPUT_QUIET_MS = 700;
/** Frames the transcript must hold its height before the streaming follower stops its frame loop. */
const FOLLOW_STILL_FRAMES = 30;

/** What the follower last saw of the box. Outlives each follower (see the caller). */
export interface FollowLook { el: HTMLElement | null; sh: number; top: number; owed: boolean }

export interface FollowGrowthArgs {
  /** The page the box is on. Hidden: no follow ticks. The last look is kept, so growth while away
   *  is followed on the first tick back. */
  shown: RouteShownSignal | null;
  look: FollowLook;
  isAtBottom: { readonly current: boolean };
  /** When the reader last touched the box (ms). */
  lastUserInput: { readonly current: number };
  selectionActive: () => boolean;
  /** A follow was held back by a selection. */
  onHeld: () => void;
  /** Names the chat in the log. */
  name: string;
  isStreaming: boolean;
}

/** Follows until the stop it returns. */
export function followGrowth(el: HTMLElement, { shown, look, isAtBottom, lastUserInput, selectionActive, onHeld, name, isStreaming }: FollowGrowthArgs): () => void {
  return whileShown(shown, () => {
    if (look.el !== el) { look.el = el; look.sh = el.scrollHeight; look.top = el.scrollTop; look.owed = false; }
    let prevSh = look.sh;
    let prevTop = look.top;
    let owed = look.owed;
    // Aggregate log (one line per 2s at most): a per-frame line during streaming
    // would be its own main-thread problem, and the useful signal is "how much
    // did the follower have to close, how often".
    let closes = 0;
    let maxGap = 0;
    let lastLog = 0;
    const step = () => {
      const sh = el.scrollHeight;
      const top = el.scrollTop;
      const grew = sh > prevSh + 0.5;
      const readerMoved = top < prevTop - 0.5;
      prevSh = sh;
      prevTop = top;
      look.sh = sh;
      look.top = top;
      if (readerMoved) owed = false;
      if (grew && isAtBottom.current) {
        // Who grew it: the reader's own click/key (leave it, the arrow answers) or
        // the app writing output (follow it).
        owed = Date.now() - lastUserInput.current >= FOLLOW_INPUT_QUIET_MS;
      }
      if (!owed) return;
      // Intent lost (wheel-up, a drag away, the arrow's own hide) ends it.
      if (!isAtBottom.current) { owed = false; return; }
      // Mid-gesture: let the fingers finish before touching scrollTop, or the
      // write lands inside their scroll and reads as the box fighting back.
      if (Date.now() - lastUserInput.current < FOLLOW_INPUT_QUIET_MS) return;
      if (selectionActive()) { onHeld(); return; }
      const gap = sh - top - el.clientHeight;
      if (gap <= 2) { owed = false; return; }
      el.scrollTop = sh;
      prevTop = el.scrollTop;
      owed = false;
      closes++;
      if (gap > maxGap) maxGap = gap;
      const now = Date.now();
      if (now - lastLog > 2000) {
        lastLog = now;
        console.log(`[scroll-follow:${name}] closed n=${closes} maxGap=${Math.round(maxGap)} sh=${Math.round(sh)} streaming=${isStreaming}`);
        closes = 0; maxGap = 0;
      }
    };
    const tick = () => { step(); look.owed = owed; look.top = el.scrollTop; };
    // Per-frame while streaming text grows the transcript: text arrives every ~150ms, and half a
    // second of lag behind live output is visible as the view trailing the words. Only while it
    // grows: the frames stop once the transcript held its height for FOLLOW_STILL_FRAMES frames, and the
    // next growth (seen by the content observer, or the 2Hz tick) starts them again. A frame loop
    // for the whole turn read scrollHeight at every frame of a turn that wrote nothing for minutes
    // (a tool running), forcing a style and layout of the page per frame per streaming column
    // (tests/e2e/browser/idle-frame-loops.spec.ts).
    let raf = 0;
    let still = 0;
    const loop = () => {
      raf = 0;
      const was = prevSh;
      tick();
      // A follow held by fresh input acts within the input-quiet window, so it keeps the frames; one
      // held by a selection may wait for minutes, and the 2Hz tick closes it once the selection ends.
      const actsSoon = owed && Date.now() - lastUserInput.current < FOLLOW_INPUT_QUIET_MS;
      if (Math.abs(prevSh - was) > 0.5 || actsSoon) still = 0; else still++;
      if (still < FOLLOW_STILL_FRAMES) raf = requestAnimationFrame(loop);
    };
    const burst = () => { still = 0; if (isStreaming && !raf) raf = requestAnimationFrame(loop); };
    // 2Hz always: the post-turn shapes (scrollbar track, font swap, decoded
    // image) each open the gap once, and one tick closes it.
    const timer = setInterval(() => { const was = prevSh; tick(); if (Math.abs(prevSh - was) > 0.5) burst(); }, 500);
    // A row that grows or a row that arrives wakes the frames; only while streaming, the frames' one use.
    const content = isStreaming && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(burst) : null;
    let rows: MutationObserver | null = null;
    if (content) {
      for (const child of el.children) content.observe(child);
      rows = new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.removedNodes) if (n instanceof Element) content.unobserve(n);
          for (const n of r.addedNodes) if (n instanceof Element) content.observe(n);
        }
      });
      rows.observe(el, { childList: true });
    }
    burst();
    return () => {
      clearInterval(timer);
      if (raf) cancelAnimationFrame(raf);
      content?.disconnect();
      rows?.disconnect();
    };
  });
}
