/**
 * What the Closed row says for a thread the Organize key closed itself (it did until 2026-12-28; its records stay):
 * the action's name, who ran it, and the one line the close carries. Null for any other close, so the row's own
 * rule (web closed-reason.ts) goes on to its other cases.
 *
 * Pure, no node-only import: the web reads it by relative path.
 */

/** The reason of a close whose record carries none. */
export const CLOSE_WHY = 'Every reply seen; nothing waits on anyone';

/** Who ran the action, as the row says it after the reason: " (you ran it)", " (an agent ran it)"; '' on a close that does not say. Pure. */
function ranBy(pressedBy: string | undefined): string {
  if (!pressedBy) return '';
  return pressedBy === 'human' ? ' (you ran it)' : ' (an agent ran it)';
}

/**
 * "Closed by Organize: Every reply seen; nothing waits on anyone (you ran it)", or null when Organize
 * did not close it. `pressedBy`: who ran the action (the close itself was by rule, `by: 'agent'`). Pure.
 */
export function organizeClosedReason(c: { settled?: string; why?: string; pressedBy?: string } | null | undefined): string | null {
  if (c?.settled !== 'organize') return null;
  return `Closed by Organize: ${c.why?.replace(/\s+/g, ' ').trim() || CLOSE_WHY}${ranBy(c.pressedBy)}`;
}
