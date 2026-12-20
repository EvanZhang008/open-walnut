import { useLayoutEffect, useState, type RefObject } from 'react';
import { insideLayerRelease } from '@/utils/layer-release-mark';

/** Gap between the chip's flex items (keep in step with `.bg-tasks-chip` in CSS). */
const CHIP_GAP_PX = 6;

/** True when the title cannot share the chip's first line with the pills and the
 *  status, measured, not guessed: a narrow column full of pills left the title
 *  as a few clipped characters. The row 1 items (icon, label, type and model pills,
 *  status, tool count) are the same width in either layout, so the answer is stable
 *  across the switch; the ResizeObserver re-measures on every width change.
 *
 *  Not measured while the chip's chat row is out of the layout (WebKit's layer release,
 *  release-offscreen-layers.ts): every width there is 0, which reads as no room for the
 *  title, and the row would come back stacked and taller until the next measure. The
 *  answer it had stands; the size the observer reports when the row is back measures it. */
export function useStackedTitle(ref: RefObject<HTMLElement | null>, deps: unknown[]): boolean {
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (insideLayerRelease(el)) return;
      const desc = el.querySelector<HTMLElement>('.bg-tasks-chip-desc');
      // The inline text span keeps its full width under the clipping box, so this
      // is the title's natural width in either layout (scrollWidth would report
      // the box, which in the stacked layout is always the whole line).
      const text = desc?.firstElementChild;
      if (!desc || !text) return;
      let others = 0;
      let count = 0;
      for (const child of Array.from(el.children)) {
        count++;
        if (child !== desc) others += child.getBoundingClientRect().width;
      }
      const style = getComputedStyle(el);
      const inner = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const available = inner - others - CHIP_GAP_PX * (count - 1);
      setStacked(text.getBoundingClientRect().width > available + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return stacked;
}
