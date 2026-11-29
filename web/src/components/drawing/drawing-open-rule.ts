/**
 * Which drawing opens when a place names none (a session's Drawing tab without one of its own, the
 * composer's Draw with an empty draft), 2026-11-29, the user: "I want it just default go to last
 * used page for this proejct, if not found, go to last created one for this page, if no, open new",
 * and "the same location of the drawing":
 *  1. the drawing last used in this project, while it still exists;
 *  2. else the project's newest drawing by when it was made;
 *  3. else none: a new drawing.
 * The view each drawing was left at (zoom and scroll) is kept by its path and given back on open.
 */
import type { DrawingListItem } from './drawing-scene';

export function drawingToOpen(lastUsed: string, drawings: readonly DrawingListItem[]): string | null {
  if (lastUsed && drawings.some((d) => d.path === lastUsed)) return lastUsed;
  let best: DrawingListItem | null = null;
  for (const d of drawings) {
    const made = d.createdAt || d.updatedAt;
    if (!best || made > (best.createdAt || best.updatedAt)) best = d;
  }
  return best?.path ?? null;
}

/** A drawing's view: where it was scrolled to and its zoom, kept as "zoom|scrollX|scrollY". */
export interface CanvasView { zoom: number; scrollX: number; scrollY: number }

export function viewText(v: CanvasView): string {
  return `${v.zoom}|${Math.round(v.scrollX)}|${Math.round(v.scrollY)}`;
}

export function parseView(text: string): CanvasView | null {
  const [z, x, y] = text.split('|').map(Number);
  if (![z, x, y].every(Number.isFinite) || z! <= 0 || z! > 30) return null;
  return { zoom: z!, scrollX: x!, scrollY: y! };
}
