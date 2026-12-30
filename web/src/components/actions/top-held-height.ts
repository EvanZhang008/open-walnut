/**
 * The top of a chat keeps its height while he pages through its cards (2026-12-23, his walk: the first
 * eight cards stood 390, 613, 557, 483, 596, 407, 375 and 375 px tall, and the chat below moved at each).
 * From his first step on, the top's box keeps the height it had: a shorter card leaves the rest of it
 * empty, a taller one lies over the chat's first rows (data-held, top-thread.css). The same from his
 * caret in the card's field on (SessionActionStrip useTopRoom): his lines make a card with room to grow
 * taller, over the chat, whose words stand (2026-12-27: his first line pushed a short chat down by it, and
 * sent a chat left above its end back there, 44 to 113 px under his eyes). It takes each card's
 * own height again once he turns to the chat (a wheel, a finger moving there or a key that scrolls it), its size changes, or
 * the top shows no card.
 */
const SCROLL_KEYS: ReadonlySet<string> = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);
const held = new WeakMap<HTMLElement, number>();

/** Keep `top` as tall as it stands now, or `height`; a height held already stays. */
export function holdHeight(top: HTMLElement, height = top.offsetHeight): void {
  if (!held.has(top) && cardIn(top)) held.set(top, height);
}

/** The top's own element, whatever its form: one element from a card to its one line, so its height is let go in any. */
const topIn = (top: HTMLElement): HTMLElement | null => top.querySelector<HTMLElement>(':scope > .top-thread');
const cardIn = (top: HTMLElement): HTMLElement | null => { const el = topIn(top); return el?.dataset.form === 'card' ? el : null; };

/** Before a fit: the top free, so its card is measured at its own height. */
export function freeHeld(top: HTMLElement): void {
  if (!held.has(top)) return;
  top.style.height = top.style.maxHeight = '';
  delete top.dataset.held;
  topIn(top)?.style.removeProperty('height');
}

/** After a fit: the held height back on the top, its card as it was fitted (left to
 * fill the box, a card cut short stood whole, its bar changed, and the fit ran again without end). */
export function keepHeld(top: HTMLElement): void {
  const height = held.get(top);
  if (height === undefined) return;
  const card = cardIn(top);
  if (!card) { held.delete(top); return; }
  card.style.height = `${card.offsetHeight}px`;
  top.style.height = `${height}px`;
  top.style.maxHeight = 'none';
  top.dataset.held = '';
}

/** Let the held height go when he turns to the chat or its room changes, then `fit` again. Answers its stop. */
export function releaseHeld(top: HTMLElement, body: HTMLElement, fit: () => void): () => void {
  const release = () => {
    if (!held.has(top)) return;
    freeHeld(top);
    held.delete(top);
    fit();
  };
  const turned = (e: Event) => { if (!(e.target instanceof Node && top.contains(e.target))) release(); };
  const keyed = (e: KeyboardEvent) => { if (SCROLL_KEYS.has(e.key) && !(e.target as Element | null)?.closest?.('input, textarea, [contenteditable]')) turned(e); };
  let size = `${body.clientWidth}x${body.clientHeight}`;
  const sized = new ResizeObserver(() => {
    const next = `${body.clientWidth}x${body.clientHeight}`;
    if (next === size) return;
    size = next;
    requestAnimationFrame(release);
  });
  sized.observe(body);
  body.addEventListener('wheel', turned, { passive: true });
  body.addEventListener('touchmove', turned, { passive: true });
  body.addEventListener('keydown', keyed);
  return () => {
    sized.disconnect();
    body.removeEventListener('keydown', keyed);
    body.removeEventListener('wheel', turned);
    body.removeEventListener('touchmove', turned);
  };
}
