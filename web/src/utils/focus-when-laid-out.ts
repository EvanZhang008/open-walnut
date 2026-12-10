/**
 * Focus an element once it is on the page with a box, within `maxMs` from now.
 *
 * Why (2026-12-10): a new note's editor was focused a tick after it mounted (tiptap's own
 * `autofocus`), and in 3 of 4 Chromium runs that one call came while the editor had no layout box
 * yet (getClientRects() empty). A focus() then lands nowhere: the caret stayed on the New note
 * button (quick-question-names.spec.ts). Which frame the box arrives on depends on how much else
 * the page lays out, so a change elsewhere (hidden Home skipping its layout) moved it.
 *
 * It waits frame by frame for the element to be on the page with a box (tiptap makes its editor's
 * element off the page and EditorContent moves it in later), then focuses once. It gives up when
 * the person put the focus somewhere else meanwhile (anything but where it was when this started,
 * or the page itself), or after `maxMs`. Returns a cancel.
 */
export function focusWhenLaidOut(el: HTMLElement, focus: () => void, maxMs = 3_000): () => void {
  const startedOn = document.activeElement;
  const until = performance.now() + maxMs;
  let id = 0;
  let done = false;
  const step = () => {
    if (done) return;
    const now = document.activeElement;
    if (now === el || el.contains(now)) { done = true; return; }
    if (now !== startedOn && now !== document.body && now !== null) { done = true; return; }
    if (el.isConnected && el.getClientRects().length > 0) { done = true; focus(); return; }
    if (performance.now() >= until) { done = true; return; }
    id = requestAnimationFrame(step);
  };
  step();
  return () => { done = true; cancelAnimationFrame(id); };
}
