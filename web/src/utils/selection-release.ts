/**
 * The one place the page's selection is removed.
 *
 * 2026-12-18: in WebKit (the Mac app) the caret of a focused text box is part of the page's one
 * selection. Removing every range took the caret out of the box: the box stayed focused, keys
 * still reached it, and nothing typed entered it until it was clicked again. The mic removed the
 * selection when a recording ended without words (a refused microphone, no sound, an empty or
 * failed transcription), so words typed into the composer after that were lost. The same bare
 * `removeAllRanges()` was written in nine files.
 *
 * So a clear goes through releasePageSelection, which leaves the selection alone while the focus
 * is in a place the person types in, and a `removeAllRanges()` (or any other call that leaves no
 * selection) anywhere else is refused by tests/web/selection-release.test.ts.
 *
 * A module of its own, with no scrolling and no React in it: the hooks of the Threads list call
 * it, and what they reach is read by tests/web/scroll-jump-guard.test.ts.
 */
import { isTypingPlace } from './focus-unless-typing';

/**
 * Remove the page's selection (a passage picked in a reply, a file, a diff), unless the focus is
 * in a place the person types in.
 *
 * With the focus in a typing place there is no passage to give back: the engines this app runs in
 * keep one selection for the page, and it went into the box when the box took the focus.
 *
 * Returns whether the selection was removed.
 */
export function releasePageSelection(
  sel: Pick<Selection, 'removeAllRanges'> | null | undefined = typeof window === 'undefined' ? null : window.getSelection(),
  focused: Element | null | undefined = typeof document === 'undefined' ? null : document.activeElement,
): boolean {
  if (!sel || isTypingPlace(focused)) return false;
  sel.removeAllRanges();
  return true;
}

/** What the press-time clear reads of the selection: where it is, and how to remove it. */
type PressedSelection = Pick<Selection, 'removeAllRanges' | 'isCollapsed' | 'anchorNode' | 'anchorOffset' | 'focusNode' | 'focusOffset'>;

/**
 * The press-time clear (main.tsx): the mouse went down outside the selection, so the selection
 * goes at once and is never drawn in the colour of a selection without the focus.
 *
 * When the selection is in the place being typed in (words picked in the notes editor, a title
 * being edited), the press decides, and only the engine knows what the press does to the focus,
 * after every listener has run. A press that leaves the focus there (a format key, which prevents
 * its mousedown) keeps the selection it is about to act on, and the place its caret. A press that
 * takes the focus away would leave those words in the inactive colour until the next press: they
 * go in the press's own frame, before it is drawn, unless the press itself began another selection
 * (then it is no longer the one the press found).
 */
export function releaseSelectionAtPress(
  sel: PressedSelection,
  inPressFrame: (run: () => void) => void = (run) => { requestAnimationFrame(run); },
  focused: () => Element | null | undefined = () => (typeof document === 'undefined' ? null : document.activeElement),
): void {
  if (releasePageSelection(sel, focused())) return;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = sel;
  inPressFrame(() => {
    if (sel.isCollapsed) return;
    if (sel.anchorNode !== anchorNode || sel.anchorOffset !== anchorOffset || sel.focusNode !== focusNode || sel.focusOffset !== focusOffset) return;
    releasePageSelection(sel, focused());
  });
}
