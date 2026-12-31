/**
 * An unsent draft goes along when another session takes the place of the one its box was open on (an engine
 * switch, a move): the box shows the new session next, and words typed while a summary was written would
 * otherwise stay under a session nobody opens again. The panel says which session replaced which
 * (followDraft); the box moves the draft as it turns to the new key, after it saved its last keystrokes
 * under the old one (ChatInput's key change).
 */
import { discardDraft, shownDraft, writeDraft } from './drafts';

/** New draft key -> the one whose draft it takes over. */
const follows = new Map<string, string>();

export function followDraft(from: string, to: string): void {
  if (from === to) return;
  follows.set(to, from);
  if (follows.size > 20) follows.delete(follows.keys().next().value!);
}

/** Move the draft `key` takes over, once; a draft `key` already holds is never written over. The key it came from, if any. */
export function takeFollowedDraft(key: string | null | undefined): string | undefined {
  const from = key ? follows.get(key) : undefined;
  if (!key || !from) return undefined;
  follows.delete(key);
  const words = shownDraft(from);
  if (words.trim() && !shownDraft(key).trim()) { writeDraft(key, words); discardDraft(from); }
  return from;
}
