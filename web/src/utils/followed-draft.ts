/**
 * An unsent draft goes along when another session takes the place of the one its box was open on (an engine
 * switch, a move): the box shows the new session next, and words typed while a summary was written would
 * otherwise stay under a session nobody opens again. The panel says which session replaced which
 * (followDraft); the box moves the draft as it turns to the new key, after it saved its last keystrokes
 * under the old one (ChatInput's key change).
 */
import { discardDraft, shownDraft, writeDraft } from './drafts';

/** New draft key -> the one whose draft it takes over, and whether he was typing in that box. */
const follows = new Map<string, { from: string; typing: boolean; keys?: CaughtKeys }>();

export function followDraft(from: string, to: string): void {
  if (from === to) return;
  const at = document.activeElement;
  const typing = at?.tagName === 'TEXTAREA' && at.getAttribute('data-draft-key') === from;
  follows.set(to, { from, typing, ...(typing ? { keys: catchKeys(from, to) } : {}) });
  if (follows.size > 20) follows.delete(follows.keys().next().value!);
}

/** What he types between the old box's end and the new one's caret. `land`: into `el` when it has the caret, else onto the draft. */
export interface CaughtKeys { land(el: HTMLTextAreaElement | null): void }

const CATCH_MS = 5_000;

/**
 * From here until the new box has the caret, his keys are kept for it: none is lost, none opens a shortcut. Those pressed
 * in the old box too: it can go in the middle of a key press, which then types nowhere (keydown there, its input on the page).
 */
function catchKeys(from: string, key: string): CaughtKeys {
  let words = '';
  /** Backspaces with nothing kept to take back: they take from the end of the draft. */
  let erase = 0;
  const onKey = (e: KeyboardEvent) => {
    const at = document.activeElement;
    const old = at?.getAttribute('data-draft-key') === from ? at as HTMLTextAreaElement : null;
    // Not another field he went to, nor the middle of the old text: those keys land where they are.
    if ((at && at !== document.body && !old) || (old && old.selectionStart < old.value.length)) return;
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Backspace') { if (words) words = Array.from(words).slice(0, -1).join(''); else erase++; }
    else if (e.key.length === 1) words += e.key;
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', onKey, true);
  const land = (el: HTMLTextAreaElement | null) => {
    clearTimeout(timer);
    window.removeEventListener('keydown', onKey, true);
    const typed = words, cut = erase;
    words = '';
    erase = 0;
    if (!typed && !cut) return;
    const shorter = (text: string) => (cut ? Array.from(text).slice(0, -cut).join('') : text);
    // As typed there: the box's own change handler runs, and undo takes it back.
    if (el && document.activeElement === el) {
      if (cut) el.setSelectionRange(shorter(el.value).length, el.value.length);
      if (document.execCommand(typed ? 'insertText' : 'delete', false, typed)) return;
    }
    // The old draft is still to be moved (no box came yet): onto that, so it moves whole.
    const at = follows.get(key)?.from ?? key;
    writeDraft(at, shorter(shownDraft(at)) + typed);
  };
  // No box came for it (the panel closed): kept with the draft.
  const timer = setTimeout(() => land(null), CATCH_MS);
  return { land };
}

/**
 * Move the draft `key` takes over, once. A draft `key` already holds stays as it is, and so does the old one, its
 * pictures too; words that could not be stored under `key` (storage full) are never taken from where they are.
 * `pictures`: the key whose pictures may follow; `typing`: he was typing there, so the new box takes the caret, and `keys` what he typed meanwhile.
 */
export function takeFollowedDraft(key: string | null | undefined): { pictures?: string; typing: boolean; keys?: CaughtKeys } {
  const was = key ? follows.get(key) : undefined;
  if (!key || !was) return { typing: false };
  follows.delete(key);
  const { from, typing, keys } = was;
  if (shownDraft(key).trim()) return { typing, keys };
  const words = shownDraft(from);
  if (!words.trim()) return { pictures: from, typing, keys };
  writeDraft(key, words);
  if (shownDraft(key) !== words) return { typing, keys };
  discardDraft(from);
  return { pictures: from, typing, keys };
}
