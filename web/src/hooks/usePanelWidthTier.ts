import { useEffect, useRef, useState, type RefObject } from 'react';
import { keptFitKey, useKeptFit } from '@/components/common/kept-fit';
import { widthTier } from '@/utils/thread-stack-state';

/** The widths a thread stack's `panelWidth` is compared against (the drawer toggle's narrow form, 560). */
export const PANEL_WIDTH_TIERS = [560, 600, 720] as const;

/**
 * A session panel's width TIER (widthTier over PANEL_WIDTH_TIERS: 0 unmeasured), observed only while
 * `observe` holds (the session has questions): a resize of a session without them never re-renders
 * the panel, and one with them only when a tier is crossed.
 *
 * The tier is kept as it is set, per session, place and page (kept-fit.ts; `place`, the panel's place
 * as its other kept values have it: the same session drawn in two places is drawn at two widths). A
 * panel drawn again (an Org page visited again) starts at the tier it was left at and is not read in
 * its effect, but once the frame has laid it out (kept-fit.ts checkKept), as its observer's first
 * delivery reads it too. That effect can run before the frame (a switch's commit), and its read laid
 * out the whole page the commit drew (2026-12-13: an Org page visited again, every switch). A panel
 * drawn the first time is read in its effect, as before.
 */
export function usePanelWidthTier(panelRef: RefObject<HTMLElement | null>, sessionId: string, observe: boolean, place: string | undefined): number {
  const kept = useKeptFit<number>(keptFitKey('thread-tier', sessionId, place));
  const [tier, setTier] = useState(() => kept.was?.shape ?? 0);
  // The tier last set: a set of the same value right after an update draws the whole panel again
  // (React skips its same-value check while the last update is still on the fiber), one empty draw
  // on every open (the observer's first delivery reads the width the effect just read).
  const tierSet = useRef(tier);
  useEffect(() => {
    const el = panelRef.current;
    if (!observe || !el || typeof ResizeObserver === 'undefined') return;
    const at = (width: number) => {
      const next = widthTier(width, PANEL_WIDTH_TIERS);
      if (next > 0) kept.keep(String(next), () => ({ shape: next, drawnAs: '', width }));
      if (next === tierSet.current) return;
      tierSet.current = next;
      setTier(next);
    };
    // Hidden (no box): the tier stays for when it shows. An engine reports a box drawn hidden once at
    // 0 by 0.
    const read = () => {
      const width = el.getBoundingClientRect().width;
      if (width > 0) at(width);
    };
    let stopConfirm = () => {};
    /** The confirm step read the layout its first delivery reports (it is delivered first). */
    let confirmed = false;
    let delivered = false;
    if (kept.takeKeptStart()) {
      // A panel with no box (drawn again hidden) reads 0 and keeps its tier: its observer's first
      // delivery, once it is shown, decides.
      stopConfirm = kept.checkKept(() => {
        const width = el.getBoundingClientRect().width;
        if (!(width > 0)) return undefined;
        confirmed = true;
        return width;
      }, at);
    } else {
      read();
    }
    const ro = new ResizeObserver(() => {
      if (!delivered) {
        delivered = true;
        if (confirmed) return;
      }
      read();
    });
    ro.observe(el);
    return () => { stopConfirm(); ro.disconnect(); };
  }, [panelRef, observe, kept]);
  return tier;
}
