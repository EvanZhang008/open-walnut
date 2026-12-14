import { useLayoutEffect, type RefObject } from 'react';
import { holdMotion } from '@/utils/hidden-motion';

/**
 * While `hidden`, the endless animations inside the box `box` holds stay paused
 * (utils/hidden-motion.ts). The hold is taken in the next frame's callbacks, where reading the
 * animations reads the style that frame computes anyway (never an extra style pass in a click's
 * task); it lets go in the commit that shows the box, so its first frame draws them playing.
 */
export function useMotionHeld(box: RefObject<Element | null>, hidden: boolean): void {
  useLayoutEffect(() => {
    const el = box.current;
    if (!hidden || !el) return undefined;
    let release: (() => void) | null = null;
    const frame = requestAnimationFrame(() => { release = holdMotion(el); });
    return () => {
      cancelAnimationFrame(frame);
      release?.();
    };
  }, [box, hidden]);
}
