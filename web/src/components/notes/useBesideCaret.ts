import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import type { Editor } from '@tiptap/core';

const GAP = 4;

/**
 * Where a list of the editor stands for the words it was opened by (`/`, `[[` or `#`, and what was typed after):
 * above their line when it fits there, else below, else on the side with more room, no higher than that room.
 * Never over the line, never out of the window.
 *
 * By its own height as drawn, before it is seen, and again when that changes (other rows, another panel in
 * it), when what was typed does, and when the page scrolls or is resized. A guessed height put the slash menu
 * over the line being typed in (2026-12-27).
 *
 * `range`: null while closed. `shown`: whether the list is drawn at all (one with no rows is not).
 */
export function useBesideCaret(editor: Editor, range: { from: number; to: number } | null, panelRef: RefObject<HTMLElement | null>, shown = true): CSSProperties {
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number } | null>(null);
  const [from, to] = [range?.from, range?.to];

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (from === undefined || to === undefined || !shown || !panel) { setPlace(null); return; }
    const put = () => {
      let line: { left: number; top: number; bottom: number };
      try {
        const [first, last] = [editor.view.coordsAtPos(from), editor.view.coordsAtPos(to)];
        line = { left: first.left, top: Math.min(first.top, last.top), bottom: Math.max(first.bottom, last.bottom) };
      } catch { setPlace(null); return; } // the text went from under it
      // Its full height, without the cap put on it before.
      const cap = panel.style.maxHeight;
      panel.style.maxHeight = '';
      const [height, width] = [panel.offsetHeight, panel.offsetWidth];
      panel.style.maxHeight = cap;
      const [above, below] = [line.top - 2 * GAP, window.innerHeight - line.bottom - 2 * GAP];
      const up = height <= above || (height > below && above > below);
      const room = Math.max(0, up ? above : below);
      const next = {
        left: Math.max(GAP, Math.min(line.left, window.innerWidth - width - 2 * GAP)),
        top: up ? line.top - GAP - Math.min(height, room) : line.bottom + GAP,
        ...(height > room ? { maxHeight: room } : {}),
      };
      setPlace((now) => (now && now.left === next.left && now.top === next.top && now.maxHeight === next.maxHeight ? now : next));
    };
    put();
    const onScroll = (e: Event) => { if (!(e.target instanceof Node && panel.contains(e.target))) put(); };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', put);
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(put);
    sized?.observe(panel);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', put);
      sized?.disconnect();
    };
  }, [editor, from, to, shown, panelRef]);

  if (!place) return { position: 'fixed', left: 0, top: 0, visibility: 'hidden' };
  return { position: 'fixed', left: place.left, top: place.top, ...(place.maxHeight !== undefined ? { maxHeight: place.maxHeight, overflowY: 'auto' } : {}) };
}
