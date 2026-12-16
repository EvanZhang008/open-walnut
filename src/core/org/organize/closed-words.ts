/**
 * What the Closed row says for a thread the Organize key's close action closed (close.action.ts):
 * the action's name, who ran it, and the one line the close carries. Null for any other close, so the row's own
 * rule (web closed-reason.ts) goes on to its other cases.
 *
 * Pure, no node-only import: the web reads it by relative path.
 */

/** The reason every close of the action carries: what the rule checked. */
export const CLOSE_WHY = 'Every reply seen; nothing waits on anyone';

/** Who ran the action, as the row says it after the reason: " (you ran it)", " (an agent ran it)"; '' on a close that does not say. Pure. */
function ranBy(pressedBy: string | undefined): string {
  if (!pressedBy) return '';
  return pressedBy === 'human' ? ' (you ran it)' : ' (an agent ran it)';
}

/**
 * "Closed by Organize: Every reply seen; nothing waits on anyone (you ran it)", or null when Organize
 * did not close it. `pressedBy`: who ran the action (the close itself is by rule, `by: 'agent'`). Pure.
 */
export function organizeClosedReason(c: { settled?: string; why?: string; pressedBy?: string } | null | undefined): string | null {
  if (c?.settled !== 'organize') return null;
  return `Closed by Organize: ${c.why?.replace(/\s+/g, ' ').trim() || CLOSE_WHY}${ranBy(c.pressedBy)}`;
}

/**
 * What a thread is now when it is no longer the close an Organize run made (reopen.ts): open again,
 * closed since by him, by a later Organize run, by Walnut as settled, by its agent (or any other
 * close), merged into another thread, or moved to another task's Threads.
 */
export const NOT_ORGANIZE_NOW = ['open', 'him', 'organize', 'walnut', 'session', 'merged', 'moved'] as const;
export type NotOrganizeNow = typeof NOT_ORGANIZE_NOW[number];

const NOT_ORGANIZE_WORDS: Record<NotOrganizeNow, string> = {
  open: 'It is open already: it was reopened since.',
  him: 'You closed it yourself since, so it stays closed.',
  organize: 'A later run of Organize closed it again, so it stays closed. Reopen it from that run, or on its card.',
  walnut: 'Walnut closed it again since, as settled, so it stays closed.',
  session: 'Its agent closed it since, so it stays closed.',
  merged: 'It was merged into another thread since.',
  moved: 'It was moved to another task\'s Threads since.',
};

/** The sentence a Reopen of an Organize close says when that close is not what stands any more. English UI text. Pure. */
export function notOrganizeCloseWords(now: NotOrganizeNow): string {
  return `Not reopened. ${NOT_ORGANIZE_WORDS[now]}`;
}
