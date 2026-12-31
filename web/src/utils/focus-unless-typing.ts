/**
 * A deferred "focus the first field" that never takes the caret back from a field the person already
 * went to.
 *
 * A form that focuses its first field a tick after it mounts races whoever is quicker: on a busy page
 * the timer runs late, the person (or a password manager) is already in the second field, and the
 * caret jumps back to the first one mid-word. In the Mail add-account dialog that put the app password
 * at the end of the address (`alice@example.invalidok`, a disabled Add button), and the address box is
 * kept in the draft store, which a password never is (2026-11-01).
 *
 * Only a TYPING field inside the target's nearest form or dialog counts: focus left behind on a field
 * outside it is still taken, which is what a modal is for.
 */

/** An <input> of one of these types takes no typed text and holds no caret. */
const NOT_TYPING_INPUTS = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden']);

const tagOf = (el: Element): string => String(el.tagName ?? '').toUpperCase();

/**
 * A place the person types text in, with a caret of its own: a text box, an input that takes
 * typed text, an editable region. THE rule for it: what leaves a caret where it is
 * (selection-release.ts), what gives a lost caret back (composer-caret-keep.ts) and what counts a
 * key as typed (typing-integrity.ts) all ask here, so a change to what counts lands on all of them
 * (2026-12-18: there were four copies and they disagreed on reset, image and hidden inputs).
 *
 * Read from the element's own tag and properties, so it answers without a DOM (node-env tests).
 */
export function isTypingPlace(el: Element | null | undefined): boolean {
  if (!el) return false;
  const tag = tagOf(el);
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') return !NOT_TYPING_INPUTS.has(String((el as HTMLInputElement).type || 'text').toLowerCase());
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * A control that takes the person's typing: a typing place, or a <select>, which holds no caret
 * and still takes the keys typed at it (so it is here, and not in the caret's rule above).
 */
export function isTypingField(el: Element | null | undefined): boolean {
  return !!el && (tagOf(el) === 'SELECT' || isTypingPlace(el));
}

/**
 * Focus `target`, unless another typing field inside its nearest form or dialog already has focus.
 * Returns whether it focused. `opts` goes to focus() (a list that holds its own scroll passes
 * preventScroll: the Threads list, tests/web/scroll-jump-guard.test.ts).
 */
export function focusUnlessTyping(target: HTMLElement | null | undefined, opts?: FocusOptions): boolean {
  if (!target || !target.isConnected) return false;
  const active = target.ownerDocument.activeElement;
  if (active && active !== target && isTypingField(active)) {
    const scope = target.closest('[role="dialog"], form');
    if (scope?.contains(active)) return false;
  }
  target.focus(opts);
  return true;
}

/** On an element whose focus means that the keys act on the view it holds. */
export const OWN_KEYS = 'data-own-keys';

/**
 * Whether the person is typing in a field outside `box`: he went on there while something of `box`
 * was on its way (a send that settles later), so `box` takes no focus back from it (2026-12-15: a chat
 * card's refused Reply took the caret from another card's field and from the chat's composer). The same
 * for a view he works by its keys (OWN_KEYS, the Card view): with the focus on it, a field of it that took the
 * caret back would turn his next key into a word.
 */
export function typingOutside(box: Element | null | undefined): boolean {
  const active = box?.ownerDocument.activeElement ?? null;
  return !!active && !box?.contains(active) && (isTypingField(active) || active.hasAttribute(OWN_KEYS));
}
