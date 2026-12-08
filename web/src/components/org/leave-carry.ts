/**
 * A copy is never carried by another close's motion. 2026-12-08, thread-close-keeps-copies (g): his
 * Acknowledge of a card 100 ms after his Acknowledge of the card below it, while that first close was
 * bringing the rows above down into its place (the scroll took its gap): the new copy, its fade held at
 * its start for the page's work (leave-motion-settle.ts), came down 120 px with those rows. Until the
 * one fade (2026-12-07) the first close's 3 s hold kept every row still until both copies were out of
 * the flow (holdAbove). Now a card that leaves while it is one of the rows another close moves (held
 * for its glide or gliding: `slides`, on it or on a box around it) pauses that close's motion where it
 * is drawn, its copy with it, until the copy leaves the flow: its own close then takes those rows on
 * from where they are drawn (closeUp), and what of that motion it did not take plays on from there. Its
 * end, however it comes, lets go the same way.
 */
import { slides } from './leave-motion-parts';
import type { Ghost } from './leave-motion-run';

const paused = new WeakMap<Ghost, Animation[]>();

/** The other close whose motion carries `el` (the row itself, or a box around it inside `root`), or null. Pure over the DOM. */
export function carrierOf(el: HTMLElement, root: HTMLElement, others: Iterable<Ghost>): Ghost | null {
  for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
    const a = slides.get(n);
    if (!a) continue;
    for (const o of others) if (o.state !== 'done' && o.slides.includes(a)) return o;
  }
  return null;
}

/** `g` begins to leave: the close carrying it (carrierOf) stands where it is drawn until `g` leaves the flow. */
export function holdCarrier(g: Ghost, root: HTMLElement, others: Iterable<Ghost>): void {
  const by = carrierOf(g.wrap ?? g.el, root, [...others].filter((o) => o !== g));
  if (!by) return;
  const now = by.slides.filter((a) => a.playState === 'running');
  for (const a of now) a.pause();
  paused.set(g, [...(paused.get(g) ?? []), ...now]);
}

/** `g` left the flow or ended: what it paused plays on, unless a close since took it on (cancelled). */
export function letCarrierGo(g: Ghost): void {
  const was = paused.get(g);
  if (!was) return;
  paused.delete(g);
  for (const a of was) if (a.playState === 'paused') a.play();
}
