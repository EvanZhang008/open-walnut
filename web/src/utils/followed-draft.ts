/**
 * An unsent draft goes along when another session takes the place of the one its box was open on (an engine
 * switch, a move): the box shows the new session next, and words typed while a summary was written would
 * otherwise stay under a session nobody opens again. The panel says which session replaced which
 * (followDraft); the box moves the draft as it turns to the new key, after it saved its last keystrokes
 * under the old one (ChatInput's key change).
 */
import { discardDraft, shownDraft, writeDraft } from './drafts';

/** New draft key -> the one whose draft it takes over, and whether he was typing in that box. */
const follows = new Map<string, { from: string; typing: boolean }>();

export function followDraft(from: string, to: string): void {
  if (from === to) return;
  const at = document.activeElement;
  follows.set(to, { from, typing: at?.tagName === 'TEXTAREA' && at.getAttribute('data-draft-key') === from });
  if (follows.size > 20) follows.delete(follows.keys().next().value!);
}

/**
 * Move the draft `key` takes over, once. A draft `key` already holds stays as it is, and so does the old one, its
 * pictures too; words that could not be stored under `key` (storage full) are never taken from where they are.
 * `pictures`: the key whose pictures may follow; `typing`: he was typing there, so the new box takes the caret.
 */
export function takeFollowedDraft(key: string | null | undefined): { pictures?: string; typing: boolean } {
  const was = key ? follows.get(key) : undefined;
  if (!key || !was) return { typing: false };
  follows.delete(key);
  const { from, typing } = was;
  if (shownDraft(key).trim()) return { typing };
  const words = shownDraft(from);
  if (!words.trim()) return { pictures: from, typing };
  writeDraft(key, words);
  if (shownDraft(key) !== words) return { typing };
  discardDraft(from);
  return { pictures: from, typing };
}
