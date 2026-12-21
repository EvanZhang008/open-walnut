/**
 * The reader's own input that ends a hold at once: his wheel, his finger, his press and his keys.
 *
 * A hold keeps a box or a passage where the page put it while the layout settles (a landing, a
 * kept reading place, a line anchor, an open card's passage). Any of these four inside the box is
 * the reader moving on, and the hold gives way: PageDown, the arrows, Space, Home and End scroll the
 * box as surely as his wheel does. An open file card's passage hold listened for the wheel and the
 * press only, so a key that scrolled the file inside the hold was put back (2026-12-20).
 * tests/web/hold-ends-on-reader-keys-guard.test.ts finds a new hold that leaves the keys out.
 */
export const READER_HOLD_INPUTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export interface ReaderInputOptions {
  /** Listen in the capture phase (a hold on an ancestor of the box hears its inner scrollers). */
  capture?: boolean;
  /** Input that is not the reader moving the box (a card's own field and buttons over it). */
  ignore?: (target: EventTarget | null) => boolean;
}

/** Call `stop` on the reader's input under `box` until the returned function runs. */
export function onReaderInput(box: EventTarget, stop: (e: Event) => void, opts: ReaderInputOptions = {}): () => void {
  const capture = !!opts.capture;
  const ignore = opts.ignore;
  const listener = (e: Event) => { if (!ignore?.(e.target)) stop(e); };
  for (const t of READER_HOLD_INPUTS) box.addEventListener(t, listener, { passive: true, capture });
  return () => { for (const t of READER_HOLD_INPUTS) box.removeEventListener(t, listener, { capture }); };
}
