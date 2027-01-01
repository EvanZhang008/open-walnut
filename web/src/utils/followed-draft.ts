/**
 * An unsent draft goes along when another session takes the place of the one its box was open on (an engine
 * switch, a move, a provider that could not load its conversation and began a new one): the box shows the new
 * session next, and words typed meanwhile would otherwise stay under a session nobody opens again. The panel
 * says which session replaced which, and the status store when a session gets a new id (followDraft); the box
 * moves the draft in the same commit that turns it to the new key (ChatInput's key change), so no key is
 * pressed between the two.
 *
 * Every window open on the task follows the switch, each at its own time: one nobody types in at once, the
 * one being typed in when the typing lets the page change (utils/typing-now.ts), up to half a minute later.
 * So the first to follow moves the draft as it was last stored, under the box still being typed in. That
 * box writes on, and what it holds as it follows is the same draft grown longer: it takes the place of the
 * copy moved before (drafts.ts takeOvertaken). Anything else the new session holds stays, in front.
 */
import { discardDraft, saveOwedWords, shownDraft, takeOvertaken, writeDraft } from './drafts';

interface Follow { from: string; keys?: CaughtKeys; /** Ends the look for a caret that comes to the old box only now. */ unwatch?: () => void }
/** New draft key -> the one whose draft it takes over, and the keys he presses in that box meanwhile. */
const follows = new Map<string, Follow>();

/** Draft key -> the boxes open on it. One whose session takes over another's while it is open turns to no new key: it is told. */
const openBoxes = new Map<string, Set<() => void>>();
/** Draft key -> what waits for a box to open on it. */
const awaited = new Map<string, () => void>();
/** `then` runs once a box is open on `key`: now, or in the commit that draws it. */
export function whenBoxOpens(key: string, then: () => void): void {
  if (openBoxes.has(key)) { then(); return; }
  awaited.set(key, then);
  if (awaited.size > 20) awaited.delete(awaited.keys().next().value!);
}
export function onDraftFollowed(key: string, cb: () => void): () => void {
  const at = openBoxes.get(key) ?? new Set();
  openBoxes.set(key, at.add(cb));
  const then = awaited.get(key);
  awaited.delete(key);
  then?.();
  return () => { at.delete(cb); if (at.size === 0 && openBoxes.get(key) === at) openBoxes.delete(key); };
}

export function followDraft(from: string, to: string): void {
  if (from === to) return;
  const shown = from;
  const boxAt = (at: Element | null) => (at?.tagName === 'TEXTAREA' && at.getAttribute('data-draft-key') === shown ? at as HTMLTextAreaElement : null);
  const box = typeof document === 'undefined' ? null : boxAt(document.activeElement);
  over(follows.get(to));
  // Replaced again before a box took the words: they are still under the first one's key.
  const first = follows.get(from);
  if (first && first.from !== to && !shownDraft(from).trim()) from = first.from;
  const follow: Follow = { from, ...(box ? { keys: catchKeys(box, from) } : {}) };
  follows.set(to, follow);
  // The new box is drawn a moment later: one who presses into the old box only in that moment types there too, and his
  // words went nowhere once it was gone (seen on a busy machine).
  if (!box && typeof window !== 'undefined') {
    const onFocus = (e: FocusEvent) => {
      const late = boxAt(e.target as Element | null);
      if (late) { follow.unwatch?.(); follow.keys = catchKeys(late, from); }
    };
    window.addEventListener('focusin', onFocus, true);
    follow.unwatch = () => { window.removeEventListener('focusin', onFocus, true); follow.unwatch = undefined; };
  }
  if (follows.size > 20) {
    const oldest = follows.keys().next().value!;
    over(follows.get(oldest));
    follows.delete(oldest);
  }
  const [tell] = openBoxes.get(to) ?? [];
  tell?.();
}

function over(follow: Follow | undefined): void {
  follow?.unwatch?.();
  follow?.keys?.end();
}

/** The keys he presses while one box gives way to the other. */
export interface CaughtKeys {
  /** How far before the end of the words his caret was in the old box. */
  readonly beforeEnd: number;
  /** Whether the caret may go to the new box: he has not put it anywhere else since. */
  free(): boolean;
  /** The draft is under `key` from now on. */
  moved(key: string): void;
  /** The new box has the caret, or he went elsewhere. */
  end(): void;
}

/** With the old box gone and no new one, keys this long after the last one in the old box are the page's again (the panel closed). */
const CATCH_MS = 5_000;

/**
 * Until the new box has the caret, each key he presses is written at once, whole, so none is lost and none opens a
 * shortcut: into the old box while it has the caret (it can go in the middle of a key press, which then types
 * nowhere: keydown there, its input on the page), onto the stored draft once it is gone. Nothing is held back here.
 */
export function catchKeys(box: HTMLTextAreaElement, from: string): CaughtKeys {
  let key = from;
  let last = performance.now();
  const inBox = () => document.activeElement === box && box.getAttribute('data-draft-key') === from;
  const free = () => { const at = document.activeElement; return !at || at === document.body || at === box; };
  const onKey = (e: KeyboardEvent) => {
    const old = inBox();
    // Another field he went to, or this box under its new key: those keys land where they are.
    if (!old && (!free() || document.activeElement === box)) return;
    if (!old && performance.now() - last > CATCH_MS) { end(); return; }
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const back = e.key === 'Backspace';
    if (!back && e.key.length !== 1) return;
    if (old) {
      last = performance.now();
      // As typed there: the box's own change handler runs, and undo takes it back.
      if (document.execCommand?.(back ? 'delete' : 'insertText', false, back ? undefined : e.key)) e.preventDefault();
      return;
    }
    last = performance.now();
    const words = shownDraft(key);
    writeDraft(key, back ? Array.from(words).slice(0, -1).join('') : words + e.key);
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const end = () => window.removeEventListener('keydown', onKey, true);
  window.addEventListener('keydown', onKey, true);
  return {
    get beforeEnd() { return Math.max(0, box.value.length - (box.selectionEnd ?? box.value.length)); },
    free,
    moved: (to) => { key = to; },
    end,
  };
}

/**
 * Move the draft `key` takes over, once. Words of its own that `key` holds stay, in front of those that come; words
 * that could not be stored under `key` (storage full) are never taken from where they are.
 * `pictures`: the key whose pictures may follow; `keys`: he was typing there, so the new box takes the caret, and ends
 * them once it has it.
 */
export function takeFollowedDraft(key: string | null | undefined): { followed: boolean; pictures?: string; keys?: CaughtKeys } {
  const was = key ? follows.get(key) : undefined;
  if (!key || !was) return { followed: false };
  follows.delete(key);
  was.unwatch?.();
  const { from, keys } = was;
  // A box holds its last letters a moment before it writes them, while he types without a pause for as long as he does.
  saveOwedWords();
  const words = shownDraft(from), there = shownDraft(key);
  // An earlier stage of the very words that come is that copy too, where the store told this window too late that they were moved.
  const text = joined(less(less(there, takeOvertaken(from)), words), words);
  if (text !== there) writeDraft(key, text);
  if (shownDraft(key) !== text) return { followed: true, keys };
  // The pictures are the box's to move (ChatInput).
  if (words) discardDraft(from, { keepPictures: true });
  keys?.moved(key);
  return { followed: true, pictures: from, keys };
}

/**
 * What `there` holds of its own, without `copy`: the same draft as another window moved it there before, at its end.
 * That window may have read it a few letters before this box's last save, so an earlier stage of the copy is the copy too.
 */
function less(there: string, copy: string): string {
  if (!copy.trim()) return there;
  for (let at = 0; at >= 0; at = there.indexOf('\n', at) + 1 || -1) {
    const tail = there.slice(at);
    if (tail.trim() && copy.startsWith(tail)) return there.slice(0, at).trimEnd();
  }
  return there;
}
function joined(own: string, words: string): string {
  if (!own.trim() || own.trim() === words.trim()) return words;
  return words.trim() ? `${own.trimEnd()}\n${words}` : own;
}
