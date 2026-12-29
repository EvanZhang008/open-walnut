/**
 * Sizes tried on the page only to be read (a text box set to auto for its text's height, the card above a chat at each room it may
 * take) make the box beside them taller for that read. A chat that stands at its end, or near it, has less to scroll by then: the
 * browser brings it up at once, and leaves it there when the size comes back. 2026-12-29: every change on the card above a chat put
 * the newest lines 26 to 75 px lower, for a quarter of a second or for good; a letter taken back in a long draft did the same.
 */

/** The scroll boxes that change size with `el`: those it is in, and the chats (or, in Threads only, the list) of its session panel. */
export function boxesBeside(el: Element): Element[] {
  const out: Element[] = [];
  for (let e = el.parentElement; e; e = e.parentElement) if (e.scrollTop > 0) out.push(e);
  for (const chat of el.closest('.session-panel')?.querySelectorAll('.session-history, .threads-only-view') ?? []) if (!out.includes(chat)) out.push(chat);
  return out;
}

/** Runs `tries`, which may size `els` as it reads: the boxes beside them stand after it where they stood, as far as their room goes. */
export function tryingSizes(els: readonly Element[], tries: () => void): void {
  const stood = [...new Set(els.flatMap(boxesBeside))].map((box) => [box, box.scrollTop] as const);
  tries();
  for (const [box, top] of stood) if (box.scrollTop !== top) box.scrollTop = top;
}
