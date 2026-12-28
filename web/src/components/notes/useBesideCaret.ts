import { useLayoutEffect, type CSSProperties, type RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import { useHeldState } from '@/hooks/held-state';
import { frameLater } from '@/utils/frame-later';

const GAP = 4;

interface Place { left: number; top: number; maxHeight?: number }
const keepSame = (held: Place | null, next: Place | null) =>
  (held && next && held.left === next.left && held.top === next.top && held.maxHeight === next.maxHeight ? held : next);

/**
 * Where a list of the editor stands for the words it was opened by (`/`, `[[` or `#`, and what was typed after):
 * above their line when it fits there, else below, else on the side with more room, no higher than that room.
 * Never over the line, never out of the window.
 *
 * By its own height as drawn, before it is seen, and again when what was typed or what it shows does, when the
 * page scrolls or is resized, and a frame after its height changed by itself. A guessed height put the slash
 * menu over the line being typed in (2026-12-27).
 *
 * `range`: null while closed. `shows`: what is in the list, told apart by name (its panel, its number of rows);
 * null when it is not drawn at all.
 */
export function useBesideCaret(editor: Editor, range: { from: number; to: number } | null, panelRef: RefObject<HTMLElement | null>, shows: string | null): CSSProperties {
  const [place, , setPlace] = useHeldState<Place | null>(null, keepSame);
  const [from, to] = [range?.from, range?.to];

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (from === undefined || to === undefined || shows === null || !panel) { setPlace(null); return; }
    const put = () => {
      let line: { left: number; top: number; bottom: number };
      try {
        const [first, last] = [editor.view.coordsAtPos(from), editor.view.coordsAtPos(to)];
        line = { left: first.left, top: Math.min(first.top, last.top), bottom: Math.max(first.bottom, last.bottom) };
      } catch { setPlace(null); return; } // the text went from under it
      // Its full height, without the cap put on it before; that takes its scroll away, which is put back.
      const [cap, scrolled] = [panel.style.maxHeight, panel.scrollTop];
      panel.style.maxHeight = '';
      const [height, width] = [panel.offsetHeight, panel.offsetWidth];
      panel.style.maxHeight = cap;
      if (scrolled) panel.scrollTop = scrolled;
      const [above, below] = [line.top - 2 * GAP, window.innerHeight - line.bottom - 2 * GAP];
      const up = height <= above || (height > below && above > below);
      const room = Math.max(0, up ? above : below);
      setPlace({
        left: Math.max(GAP, Math.min(line.left, window.innerWidth - width - 2 * GAP)),
        top: up ? line.top - GAP - Math.min(height, room) : line.bottom + GAP,
        ...(height > room ? { maxHeight: room } : {}),
      });
    };
    put();
    const onScroll = (e: Event) => { if (!(e.target instanceof Node && panel.contains(e.target))) put(); };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', put);
    const later = frameLater(put); // the cap is a size of the box it watches
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    sized?.observe(panel);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', put);
      sized?.disconnect();
      later.cancel();
    };
  }, [editor, from, to, shows, panelRef, setPlace]);

  // Cut shorter, or grown again: the picked row stays in sight.
  const maxHeight = place?.maxHeight;
  useLayoutEffect(() => { panelRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [maxHeight, panelRef]);

  if (!place) return { position: 'fixed', left: 0, top: 0, visibility: 'hidden' };
  return { position: 'fixed', left: place.left, top: place.top, ...(place.maxHeight !== undefined ? { maxHeight: place.maxHeight, overflowY: 'auto' } : {}) };
}
