/**
 * Where a stack page lands (spec 5.5; C4, C40, C51). Runs in the timeline, next
 * to the scroll container and the passage locator.
 *
 * Leaving a page records `{scrollTop, sentenceTop}` (the passage the next page
 * hangs off, relative to the scroll box). Coming back, BEFORE PAINT, the page
 * gets its scrollTop, the passage is measured again and corrected once, then
 * flashed. Never a smooth scroll. Only when the row is not loaded or the drift
 * stays over 8px does it fall back to `jumpToPlace(..., { armBack: false })`,
 * which loads the full history first and never arms the outline's Back. A
 * passage that cannot be found (rewritten by /compact) lands on the answer row
 * and says so.
 *
 * Also: the push / pop slide on the SAME scroll box (no DOM copy), first entry
 * at the top, and the page's scroll remembered 300ms after scrolling stops.
 */
import { beforePaint } from '@/utils/before-paint';
import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { SessionPinnedQuote } from '@/types/session';
import type { ThreadStackApi } from '@/contexts/SessionThreadsContext';
import type { ThreadPendingPage, ThreadToastApi } from '@/components/sessions/thread-ui-contract';
import { fileOfParent, type ThreadTree } from '@/utils/thread-tree';
import { isPendingKey, landingCorrection, landingTarget, needsFallbackJump, type PageLanding } from '@/utils/thread-stack-state';
import { flashRange } from '@/utils/pin-highlights';
import { isTypingPlace } from '@/utils/focus-unless-typing';
import { dropFocus } from '@/utils/composer-caret-keep';
import { log } from '@/utils/log';
import { READER_HOLD_INPUTS } from '@/utils/reader-hold-input';
import { passageRectBack } from '@/components/sessions/release-offscreen-layers';

export const PASSAGE_GONE_TEXT = "Couldn't find the exact passage. Showing the answer it came from.";

type Passage = { msgId: string; quote?: SessionPinnedQuote };

export interface UseThreadLandingArgs {
  sessionId: string;
  enabled: boolean;
  /**
   * Conversation Mode: the stack path is the composer's TARGET, not a page, so a
   * navigation (an Ask, a sidebar row, a turn label, a drawer row) must never
   * move the timeline. Without this every push landed "a first entry at the
   * top" and the whole conversation jumped to its first message (2026-09-30).
   */
  targetOnly: boolean;
  /** The timeline holds rows to land on (false while a box waits for its first ones). */
  rowsReady?: boolean;
  /** A landing put the box at a passage: the box's own first-load pin to the bottom stops. */
  ownsPlace?: () => void;
  containerRef: RefObject<HTMLDivElement | null>;
  stack: ThreadStackApi;
  tree: ThreadTree;
  locatePassage: (p: Passage) => Range | null;
  jumpToPlace: (msgId: string, quote: SessionPinnedQuote | undefined, via: string, opts?: { armBack?: boolean }) => void;
  toast: ThreadToastApi;
  isAtBottom: MutableRefObject<boolean>;
  /**
   * Settles whatever of the page's layout follows the box's width a render late
   * (the question map's gutter), called before any landing measures. A landing
   * is exact only against the layout the reader will see: one measured under a
   * gutter that changes a frame later is off by the rewrap (C4).
   */
  settleLayout?: () => void;
  /**
   * When a page's reading place was kept (useReadingPlace), if it has one. Such
   * a page goes back exactly where the reader left it, which that hook restores
   * before this runs; a landing here would move it (2026-11-09, the user: "it
   * shoudl alwys remmebret the location"). Except a pop in this box to a place
   * this box left and nobody moved since: the pop's landing below is that same
   * place, kept at the passage's height on screen (C4), and it flashes.
   */
  placeAt?: (pageKey: string) => number | undefined;
  /** Keep the reading place of the page this box is leaving (useReadingPlace's
   *  `keep`), called from the stack's capture before its rows are swapped. */
  keepPlace?: (pageKey: string) => void;
  /** This hook lands the page itself: the kept place lets go (useReadingPlace's `adopt`). */
  adoptPlace?: () => void;
  /** A kept place holds the box now (a view switch carried the rows on screen). */
  placeHeld?: () => boolean;
}

function prefersReducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** Re-apply `top` every frame until the box can hold it (up to 3s), unless the
 *  reader scrolls first. Returns the cleanup. */
export function holdScroll(el: HTMLElement, top: number, ms = 3000): () => void {
  let raf = 0;
  let stopped = false;
  const until = performance.now() + ms;
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(raf);
    for (const t of READER_HOLD_INPUTS) el.removeEventListener(t, stop);
  };
  for (const t of READER_HOLD_INPUTS) el.addEventListener(t, stop, { passive: true });
  const tick = () => {
    if (stopped) return;
    el.scrollTop = top;
    if (Math.abs(el.scrollTop - top) <= 1 || performance.now() > until) { stop(); return; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return stop;
}

/** The page slide (C44): push 220ms from the right, pop 180ms from the left,
 *  reduced motion a 120ms fade. Web Animations on the scroll box itself. */
function slide(el: HTMLElement, direction: 'push' | 'pop') {
  if (typeof el.animate !== 'function') return;
  if (prefersReducedMotion()) {
    el.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 120, easing: 'linear' });
    return;
  }
  if (direction === 'push') {
    el.animate(
      [{ transform: 'translateX(24px)', opacity: 0.6 }, { transform: 'translateX(0)', opacity: 1 }],
      { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  } else {
    el.animate([{ transform: 'translateX(-16px)' }, { transform: 'translateX(0)' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

/** Where the reader's view starts inside the scroll box: 8px down, or just
 *  under the panel's glass header on the root page, where the transcript runs
 *  under it and the box's top padding is the header's room. */
export function visibleTopOf(el: HTMLElement): number {
  const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
  return Math.max(8, pad - 4);
}

function rowOf(el: HTMLElement, msgId: string): HTMLElement | null {
  return el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(msgId)}"]`);
}

function rangeTop(el: HTMLElement, range: Range | null): number | undefined {
  // A row WebKit's layer release has out comes back first: read empty, the passage counted as gone.
  const rect = passageRectBack(el, range);
  if (!rect || (!rect.width && !rect.height)) return undefined;
  return rect.top - el.getBoundingClientRect().top;
}

/** What a page takes with it when it leaves the box. */
const LEAVING_ROWS = '[data-message-id], .thread-asked-from';

/** The events React commits a state change of before it lets the browser paint. */
const PRESS_EVENTS: ReadonlySet<string> = new Set(['click', 'keydown', 'pointerup', 'mouseup']);

export function useThreadLanding(args: UseThreadLandingArgs): void {
  const { enabled, containerRef, stack } = args;
  const argsRef = useRef(args);
  argsRef.current = args;
  /** The passage each page was left for (the pending page's lives only here). */
  /** When this box last left each page with the passage it opened on screen (the stack's capture). */
  const leftAt = useRef(new Map<string, number>());
  /** The page the capture took this box to the top for, until its rows are in. */
  const toppedFor = useRef<string | null>(null);
  const passages = useRef(new Map<string, Passage>());

  const passageOf = useCallback((childKey: string, pending?: ThreadPendingPage): Passage | undefined => {
    // A page not in the tree yet (an Ask not sent: the stack's pending page or a
    // draft) still knows its passage. Tree Mode's split left half mounts with a
    // pop from such a page, and without it landed nowhere: at the bottom.
    const s = argsRef.current.stack;
    const page = [pending, s.pending, ...s.draftPages].find((p) => p?.pageKey === childKey);
    if (page) return { msgId: page.parentMsgId, ...(page.quote ? { quote: page.quote } : {}) };
    const node = argsRef.current.tree.byKey.get(childKey);
    if (node?.parent) return { msgId: node.parent, ...(node.quote ? { quote: node.quote } : {}) };
    return undefined;
  }, []);

  // Capture: the page being left, right before its rows are swapped out.
  // Registered whether or not the stack is on: the very first Ask in a session
  // without questions (or an Ask from Conversation Mode) leaves root while the
  // stack is still off, and the way back needs root's place.
  useEffect(() => {
    stack.setCapture((from, to, pending, opens) => {
      const el = containerRef.current;
      if (!el) return;
      argsRef.current.keepPlace?.(from);
      const rec: PageLanding = { scrollTop: el.scrollTop, boxTop: el.getBoundingClientRect().top };
      const passage = passageOf(to, pending);
      let seen = false;
      if (passage && rowOf(el, passage.msgId)) {
        const top = rangeTop(el, argsRef.current.locatePassage(passage));
        if (top !== undefined) rec.sentenceTop = top;
        // On screen, or gone from the answer (the pop lands on the answer and says why).
        seen = top === undefined || (top >= 0 && top <= el.clientHeight);
        passages.current.set(from, passage);
      }
      // A pop back lands on the passage only where the reader left with it on screen.
      if (seen) { const at = Date.now(); leftAt.current.set(from, at); rec.seenAt = at; }
      else leftAt.current.delete(from);
      argsRef.current.stack.landings.set(from, rec);
      // A page never seen opens at its top. Set here, where the box is laid out: after the rows
      // changed the same write lays the whole new page out inside the commit. Only for a press or
      // a key, whose render React commits before anything is painted (it reads the same event).
      toppedFor.current = null;
      if (opens && PRESS_EVENTS.has(window.event?.type ?? '') && !argsRef.current.targetOnly
        && !argsRef.current.stack.landings.has(to) && argsRef.current.placeAt?.(to) === undefined) {
        el.scrollTop = 0;
        toppedFor.current = to;
      }
      // The control that asked for the page (a question's row in the answer) holds the focus and
      // leaves with these rows. Chromium answers the removal of the focused element with a style
      // and layout pass of its own, inside React's commit, on a page half swapped (C38): the
      // focus is let go here, where nothing is dirty yet, to the body it would fall to anyway. The
      // question map and the outline sit in this box too and stay: theirs is kept.
      const focused = document.activeElement;
      if (!argsRef.current.targetOnly && focused instanceof HTMLElement && el.contains(focused)
        && focused.closest(LEAVING_ROWS) && !isTypingPlace(focused)) dropFocus(focused);
    });
    return () => stack.setCapture(null);
  }, [stack, containerRef, passageOf]);

  /** Coming back to `to` from `child`: restore, measure, correct once, flash. */
  const landPop = useCallback((el: HTMLElement, to: string, child: string) => {
    const a = argsRef.current;
    const rec = a.stack.landings.get(to);
    const passage = passageOf(child) ?? passages.current.get(to);
    if (rec) el.scrollTop = rec.scrollTop;
    if (!passage) return;
    const row = rowOf(el, passage.msgId);
    const via = `stack-pop:${to || 'root'}`;
    // A FILE question's passage is in the Files tab, not in any row: nothing to land on.
    if (!row) { if (!fileOfParent(passage.msgId)) a.jumpToPlace(passage.msgId, passage.quote, via, { armBack: false }); return; }
    let range = a.locatePassage(passage);
    let top = rangeTop(el, range);
    if (top === undefined && passage.quote) {
      // Passage gone (a rewrite): the answer it came from, flashed, and a word why.
      a.ownsPlace?.();
      el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - visibleTopOf(el);
      row.classList.add('user-messages-highlight');
      setTimeout(() => row.classList.remove('user-messages-highlight'), 1500);
      a.toast.show({ text: PASSAGE_GONE_TEXT, toastReason: 'failure', ms: 4000 });
      log.info('threads', 'pop landing: passage not found, landed on the answer', { sessionId: a.sessionId, msgId: passage.msgId });
      return;
    }
    if (top === undefined) return;
    // The passage is the reader's place now: a box still pinning its first load
    // to the bottom (a left half that just mounted) stands down.
    a.ownsPlace?.();
    const target = (rec ? landingTarget(rec, el.getBoundingClientRect().top, el.clientHeight) : undefined) ?? Math.max(0, el.clientHeight / 3);
    const want = { scrollTop: el.scrollTop, sentenceTop: target };
    const delta = landingCorrection(want, top) ?? 0;
    if (Math.abs(delta) > 0.5) el.scrollTop += delta;
    range = a.locatePassage(passage);
    top = rangeTop(el, range);
    // Only when the position would otherwise stay off, or the passage cannot be
    // measured any more (and there was a place to go back to): the full jump,
    // Back unarmed. The same rule the unit tier pins (needsFallbackJump).
    const measured = top !== undefined;
    if (rec?.sentenceTop !== undefined && needsFallbackJump(measured ? landingCorrection(want, top) : null, measured)) {
      a.jumpToPlace(passage.msgId, passage.quote, via, { armBack: false });
      return;
    }
    if (range) flashRange(range);
  }, [passageOf]);

  // Land before paint on every navigation, and on the way back from Show all in
  // order (the page he left, at the scroll he left it: no slide, no flash).
  // A fresh navigation lands even when the stack is off in this commit: Esc out
  // of the first Ask's pending page pops to root AND ends the stack at once.
  // Mounted with the stack off, an old navigation is not fresh (a remount must
  // not replay it over the usual scroll to the bottom).
  const wasEnabled = useRef(enabled);
  const handledSeq = useRef<number | undefined>(enabled ? undefined : stack.nav?.seq);
  const targetOnly = args.targetOnly;
  const rowsReady = args.rowsReady !== false;
  useLayoutEffect(() => {
    const nav = stack.nav;
    const el = containerRef.current;
    const reenabled = enabled && !wasEnabled.current;
    wasEnabled.current = enabled;
    if (!el) return;
    // Tree Mode's split left half lands on a passage in rows it reads from the
    // panel's history, which come a commit after it mounts: it lands when they
    // come, not on an empty box.
    if (nav?.via === 'split-left' && !rowsReady && !targetOnly) return;
    const fresh = !!nav && nav.seq !== handledSeq.current;
    if (nav) handledSeq.current = nav.seq;
    // A target change is not a page change: consumed (so a later switch to Tree
    // Mode does not replay it) and otherwise ignored.
    if (targetOnly) return;
    if (!enabled && !fresh) return;
    // Every landing below measures or restores against the final layout. Only a
    // path that lands settles it: one that returns leaves a gutter change to the
    // map's own hold, which keeps the reading position.
    const settle = () => argsRef.current.settleLayout?.();
    const placeAt = argsRef.current.placeAt;
    if (!fresh || !nav) {
      if (reenabled && (placeAt?.(stack.currentKey) !== undefined || argsRef.current.placeHeld?.())) return;
      const rec = reenabled ? stack.landings.get(stack.currentKey) : undefined;
      if (!rec) return;
      settle();
      argsRef.current.isAtBottom.current = false;
      el.scrollTop = rec.scrollTop;
      return holdScroll(el, rec.scrollTop);
    }
    if (toppedFor.current === nav.to && nav.direction === 'push' && nav.firstEntry) {
      // The capture took the box to its top already, before the rows changed. What is left to
      // measure is read in the frame that shows the page, which lays it out once (C38): the gutter
      // of a box this push made narrower (Tree Mode's split), and the top again, where rows that
      // came in the same commit took the box to its end.
      toppedFor.current = null;
      argsRef.current.isAtBottom.current = false;
      slide(el, 'push');
      beforePaint(() => {
        if (!el.isConnected || argsRef.current.stack.nav?.seq !== nav.seq) return;
        settle();
        if (el.scrollTop === 0) return;
        el.scrollTop = 0;
      });
      return;
    }
    toppedFor.current = null;
    settle();
    const keptAt = placeAt?.(nav.to);
    // This box's own leaving, else another box's (the stack's landing record):
    // Tree Mode's split puts the page the reader asked from into a new box, the
    // left half, which lands on the passage the same way (it showed the page
    // whole, or at its end in a wider box, and went to that end in the narrow
    // half: the passage out of view).
    const left = leftAt.current.get(nav.to) ?? stack.landings.get(nav.to)?.seenAt;
    // A pop to the place this box left with its passage on screen (kept then,
    // untouched since) lands as a pop: the passage where it was, flashed.
    const ownPop = nav.direction === 'pop' && left !== undefined && (keptAt === undefined || keptAt <= left);
    if (ownPop) argsRef.current.adoptPlace?.();
    if (keptAt !== undefined && !ownPop) {
      // Back to the reader's own place (already restored); the passage a pop
      // comes back to only flashes, and only where it is on screen once the
      // place settled (the chrome above the box can still be leaving now).
      const child = nav.direction === 'pop' ? nav.popped[nav.popped.length - 1] : undefined;
      const passage = child ? passageOf(child) : undefined;
      if (!passage) return;
      let raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => {
          const range = rowOf(el, passage.msgId) ? argsRef.current.locatePassage(passage) : null;
          const top = rangeTop(el, range);
          if (range && top !== undefined && top >= 0 && top <= el.clientHeight) flashRange(range);
        });
      });
      return () => cancelAnimationFrame(raf);
    }
    argsRef.current.isAtBottom.current = false;
    if (nav.direction !== 'none') slide(el, nav.direction);
    if (nav.direction === 'pop') {
      const child = nav.popped[nav.popped.length - 1];
      if (child) landPop(el, nav.to, child);
      return;
    }
    const rec = stack.landings.get(nav.to);
    if (nav.firstEntry || !rec) {
      el.scrollTop = 0;
      return;
    }
    el.scrollTop = rec.scrollTop;
    // The page's rows can arrive a commit later (a reload restore, or rows revealed
    // into the render window): hold the position until the box is tall enough.
    if (Math.abs(el.scrollTop - rec.scrollTop) > 1) return holdScroll(el, rec.scrollTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per navigation
  }, [stack.nav?.seq, enabled, targetOnly, rowsReady]);

  // Scroll memory: 300ms after scrolling stops, this page's scrollTop is saved
  // (and the stack persisted, so a reload lands here).
  const currentKey = stack.currentKey;
  useEffect(() => {
    const el = containerRef.current;
    if (!enabled || !el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const s = argsRef.current.stack;
        if (isPendingKey(currentKey) && currentKey !== s.currentKey) return;
        s.landings.set(currentKey, { scrollTop: el.scrollTop });
        s.persist();
      }, 300);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { clearTimeout(timer); el.removeEventListener('scroll', onScroll); };
  }, [enabled, containerRef, currentKey]);

  useEffect(() => { passages.current.clear(); leftAt.current.clear(); }, [args.sessionId]);
}
