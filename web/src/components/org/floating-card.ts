/**
 * Which threads have their card floating over the page now (ThreadFloat.tsx: a watched one, a thread link's, the row above a chat).
 * What he presses there is about the card in front of him, never a press in the list under it.
 */
import { useLayoutEffect } from 'react';

const floating = new Map<string, number>();
/** The card of thread `id` floats over the page. */
export const isFloating = (id: string): boolean => floating.has(id);
/** Says so while it is drawn. */
export function useFloating(id: string): void {
  useLayoutEffect(() => {
    floating.set(id, (floating.get(id) ?? 0) + 1);
    return () => { const n = floating.get(id)! - 1; if (n) floating.set(id, n); else floating.delete(id); };
  }, [id]);
}
