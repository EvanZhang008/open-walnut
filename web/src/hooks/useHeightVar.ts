import { useLayoutEffect, useRef, type RefObject } from 'react';
import { frameLater } from '@/utils/frame-later';
import { afterCommitFits } from '@/components/common/textarea-fit';
import { keptFitKey, useKeptFit } from '@/components/common/kept-fit';

/**
 * Track an overlay element's height into a CSS custom property on a host
 * element, the mechanism behind the G4 liquid-glass header: the glass header
 * is absolutely positioned OVER the scroll area, and the scroll container pads
 * its top by `var(--x-h)` so content starts clear of the glass while still
 * scrolling UNDER it.
 *
 * Returns a ref to attach to the measured overlay element. Every resize
 * (chip-row wrap, title growth) writes `${varName}: <offsetHeight>px` onto the
 * host element.
 *
 * The session panel measures two: its header (`--sp-header-h`) and its composer
 * (`--sp-composer-h`, session-scroll-glass.css: with the chat_glass_edges
 * experiment on, the transcript runs on under the composer's glass and pads its
 * end by this height). A caller that already holds a ref to the measured element
 * passes it as `existing`, so one element keeps one ref object; `enabled: false`
 * measures nothing and leaves the property unset.
 *
 * `keepAs` (the panel's session and place) keeps the height it had when it went, in the store the
 * header's tool row uses (kept-fit.ts): drawn again (an Org page visited again), it starts from that
 * height and is not measured inside the commit that draws it.
 *
 * `readers` (a selector under the host, a session panel) names the boxes whose own rules read the variable: it is
 * written on each of them instead of on the host, and is registered as not inherited, so a change
 * styles those boxes and nothing else. Written on the panel and inherited, the composer's height
 * styled every element of the panel again, its thread cards included, each time the box gained or
 * lost a line (a line break typed, a long message sent). A reader mounted between two changes takes
 * the value from the box around it by its own rule (`inherit`); a change is still written on every
 * one, for WebKit keeps a non-inherited value taken by `inherit` when the box around changes it.
 */
export function useHeightVar(
  hostRef: RefObject<HTMLElement | null>,
  varName: string,
  existing?: RefObject<HTMLElement | null>,
  enabled = true,
  keepAs?: string,
  readers?: string,
) {
  const ownRef = useRef<HTMLElement | null>(null);
  const targetRef = existing ?? ownRef;
  const keeper = useKeptFit<string>(keptFitKey('height-var', varName, keepAs));
  // Read as the effect runs and as it ends, not a reason to run it again: a session switched in the
  // same panel is measured by its observer, as before.
  const keepAsRef = useRef(keepAs);
  keepAsRef.current = keepAs;

  // Layout effect: the first measurement lands before the first paint. As a
  // plain effect, a new panel painted one frame with the CSS fallback padding
  // and then moved every row by the difference (~10px), which read as the first
  // message jumping as the column opened.
  //
  // Drawn again with a height kept, that height is written here without a read, and the element is
  // measured after the frame's layout (after-layout.ts), where the read costs little: the same height
  // writes nothing, so the transcript it pads is laid out once, at its place. Read here, each panel's
  // height laid out the whole page the commit drew before the frame did (2026-12-12, WebKit: the Org
  // page's panels, on every visit). Read there with nothing written first, the first frame's scroll
  // was placed with no padding, and WebKit reverts a scroll written inside an observer's delivery.
  // A height that moved while the panel was away is written in that delivery, before the paint, but
  // a transcript pinned to its end follows it a frame later (its pin moves on the next frame).
  useLayoutEffect(() => {
    const el = targetRef.current;
    const host = hostRef.current;
    if (!el || !host || !enabled) return;

    /** The height read now; null: the element has no box. */
    const heightNow = (): string | null => {
      // An element with NO BOX measures 0: a session column the mobile layout
      // hides, a panel inside a display:none tab, anything mounted before its
      // container is shown. Writing that 0 is worse than writing nothing — the
      // scroller then pads by ~0 and the overlay covers the rows under it, with
      // no scroll position that can bring them out. Drop the property instead,
      // so the CSS fallback (a real header's height) is what applies until the
      // box is back, and re-measure then.
      if (el.offsetHeight === 0 && el.getClientRects().length === 0) return null;
      return `${el.offsetHeight}px`;
    };
    // This panel's own: a session panel can hold another one (a card's chat in the Board view), whose
    // boxes take the height of the composer beside them.
    const boxes = () => (readers ? [...host.querySelectorAll<HTMLElement>(readers)].filter((box) => box.closest('.session-panel') === host) : [host]);
    const drop = () => { for (const box of boxes()) box.style.removeProperty(varName); };
    const writeHeight = (next: string | null) => {
      if (next === null) { drop(); return; }
      lastHeight = next;
      for (const box of boxes()) if (box.style.getPropertyValue(varName) !== next) box.style.setProperty(varName, next);
    };
    /** The height read now, and its write. */
    const measure = () => { const next = heightNow(); return () => writeHeight(next); };
    const apply = () => writeHeight(heightNow());

    let live = true;
    const was = keepAsRef.current ? keeper.was : undefined;
    /** The last height written: what is kept, even if the element had no box as it went. */
    let lastHeight = '';
    let stopConfirm = () => {};
    if (keeper.takeKeptStart() && was) {
      writeHeight(was.shape);
      stopConfirm = keeper.checkKept(heightNow, writeHeight);
    } else {
      apply();
    }
    // A composer inside fits its text box after this commit (textarea-fit.ts): read again then, with
    // the other boxes, so the first frame pads by the fitted height, not the one-row one. Drawn again
    // too: a box whose text is not the one it was kept with (a draft typed elsewhere) fits after this
    // commit, and the kept height under it left the newest message under the composer for a frame.
    // That fit lays the page out anyway; with no box to fit inside this element nothing is read. What
    // else is new beside an unchanged text (a queued message's bar) is put right by the check.
    afterCommitFits(() => (live ? measure() : undefined), el);
    // A resize is written on the next frame, never inside the observer's callback: the property
    // pads the transcript beside the measured element, and a box outside what this observer
    // watches changing inside its callback is what WebKit reports as 'ResizeObserver loop
    // completed with undelivered notifications' (2026-11-23: 43 in a day in the Mac app, each as
    // a message was sent and the glass composer shrank; as useTitleRowTight.ts).
    const later = frameLater(apply);
    const ro = new ResizeObserver(later);
    ro.observe(el);
    // The HOST as well, not only the measured overlay: a panel revealed by its
    // container (mobile → desktop, a tab switch) is a resize of the host, and
    // relying on the overlay's own resize to notice the reveal is how a panel
    // ends up serving a measurement taken while it had no box.
    if (host !== el) ro.observe(host);
    return () => {
      live = false;
      stopConfirm();
      ro.disconnect();
      later.cancel();
      // Kept as it went: the value it wrote last (no layout read).
      const height = lastHeight;
      if (keepAsRef.current && height) keeper.keep(height, () => ({ shape: height, drawnAs: '', width: 0 }));
      drop();
    };
    // hostRef and targetRef are stable ref objects; varName and readers are constant per call site;
    // the keeper is one handle, and keepAs is read through its ref.
  }, [hostRef, varName, targetRef, enabled, keeper, readers]);

  return targetRef as RefObject<HTMLDivElement | null>;
}

/* A parent-hosted twin lived here for the home page's own `.chat-composer-overlay`,
   which P1 of "remove the main agent" deleted. Removed with it rather than kept
   unused: a second copy of this measurement is a second place to remember the
   no-box guard. */
