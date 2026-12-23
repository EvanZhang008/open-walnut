/**
 * The top of a chat keeps its height while he pages through its cards (2026-12-23, his walk: the first
 * eight cards stood 390, 613, 557, 483, 596, 407, 375 and 375 px tall, and the chat below moved at each).
 * From his first step on, the top's box keeps the height it had: a shorter card leaves the rest of it
 * empty, a taller one lies over the chat's first rows (data-over, top-thread.css). It takes each card's
 * own height again once he turns to the chat (a wheel or a finger moving there), its size changes, or
 * the top shows no card.
 */
const held = new WeakMap<HTMLElement, number>();

/** Keep `top` as tall as it stands now; a height held already stays. */
export function holdHeight(top: HTMLElement): void {
  if (!held.has(top) && cardIn(top)) held.set(top, top.offsetHeight);
}

const cardIn = (top: HTMLElement): HTMLElement | null => top.querySelector<HTMLElement>(':scope > .top-thread[data-form="card"]');

/** Before a fit: the top free, so its card is measured at its own height. */
export function freeHeld(top: HTMLElement): void {
  if (!held.has(top)) return;
  top.style.height = top.style.maxHeight = '';
  delete top.dataset.over;
  cardIn(top)?.style.removeProperty('height');
}

/** After a fit: the held height back on the top, its card whole over the chat where it is taller. */
export function keepHeld(top: HTMLElement): void {
  const height = held.get(top);
  if (height === undefined) return;
  const card = cardIn(top);
  if (!card) { held.delete(top); return; }
  const over = top.offsetHeight > height;
  const own = card.offsetHeight;
  top.style.height = `${height}px`;
  top.style.maxHeight = 'none';
  if (!over) return;
  top.dataset.over = '';
  card.style.height = `${own}px`;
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
  return () => {
    sized.disconnect();
    body.removeEventListener('wheel', turned);
    body.removeEventListener('touchmove', turned);
  };
}
