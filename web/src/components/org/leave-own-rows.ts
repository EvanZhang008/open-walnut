/**
 * What React draws, or takes away, because of his own leave while its copy still holds its room
 * (experiment threads_close_motion; leave-motion.ts). From his click until the copy leaves the flow,
 * nothing below it moves: a row his action adds waits unseen, a row it takes away stays as it stood
 * (inert, out of every query), and both change in the commit in which the copy leaves the flow,
 * where the glide of the rows below already covers the change (leave-motion-run.ts closeUp), or at
 * once when the close ends any other way (a cancel, an undo, a cut-short: finish).
 *
 * Which rows, by where they are, not by what they are (tests/web/thread-ack-rows.ts lists every
 * row the cards and the list draw on a condition, and the guard fails on a new one):
 *  - one answer he acknowledged alone: any row added or taken away inside its own card, above or
 *    below it (the card's "Earlier" line and its count, "You asked", the other answers' own
 *    Acknowledge that gives way to the card's: 2026-12-05, a live recording, 21 to 51 px);
 *  - his card, or his answer: any row added or taken away after it in the list, in no other card (a
 *    group that did not exist before, its head and count: 30 px about 0.8 s into the hold; a row
 *    React draws anew in place of another, so the one waiting never leaves a gap behind the other).
 * A card drawn in the list (news, or a look of the thread: drawnAs), a row inside another card, and a
 * row above the copy are not his action's to hold: they change as they did before. Nor is a row
 * past where the close is seen (nearView, as its glide reads it): it moves nothing he sees, and
 * held it would keep the copy in the flow to the cover, the cards below then laid out in the glide's
 * first frame (65 to 100 ms in a list of 44 long cards at 4x CPU, density spec), not in the hold.
 */
import { CARD_ROWS, ENTRY_ROWS, LEAVING_ATTR, cardsIn, hideAround, nearView, reinsert, type Removed } from './leave-motion-parts';
import type { Ghost } from './leave-motion-run';

/** Where `top` (a row's, or the row before a row taken away) is past what the close of `g` shows moving. */
const pastView = (g: Ghost, top: number): boolean => top >= nearView((g.wrap ?? g.el).getBoundingClientRect().height).bottom;

/** His own leave whose copy still holds its room (not yet out of the flow, not a swap over another card). */
const holdsForHim = (g: Ghost): boolean => g.own && !g.swap && (g.state === 'new' || g.state === 'fade');

/** The live card an answer's copy stands in; null for a card's copy. */
const cardOf = (g: Ghost): HTMLElement | null => (g.entry ? g.el.parentElement?.closest<HTMLElement>(CARD_ROWS) ?? null : null);

/** `n` (no card in it) was drawn by his leave `g`: inside its answer's card, or after it in the list in no other card. */
export function drawnByHisLeave(g: Ghost, n: HTMLElement, root: HTMLElement): boolean {
  if (!holdsForHim(g) || !n.isConnected || !root.contains(n) || n.closest(`[${LEAVING_ATTR}]`)) return false;
  if (g.hid.some((h) => h.el === n || h.el.contains(n))) return false;
  const card = n.closest<HTMLElement>(CARD_ROWS);
  const his = card ? card === cardOf(g) : !!((g.wrap ?? g.el).compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
  return his && !pastView(g, n.getBoundingClientRect().top);
}

/** The holding leave of his a row React took away belongs to (drawnByHisLeave's rule, read from where it stood). */
function takenFrom(ghosts: Iterable<Ghost>, r: Removed, root: HTMLElement): Ghost | null {
  const { parent } = r;
  if (!(parent instanceof HTMLElement) || !(parent === root || root.contains(parent)) || parent.closest(`[${LEAVING_ATTR}]`)) return null;
  const card = parent.closest<HTMLElement>(CARD_ROWS);
  for (const g of ghosts) {
    if (!holdsForHim(g)) continue;
    // Where it stood: after the row before it, else at its box's top.
    const prev = r.prev && r.prev.parentNode === parent ? r.prev : null;
    const at = prev instanceof Element ? prev.getBoundingClientRect().bottom : parent.getBoundingClientRect().top;
    if (card) { if (card === cardOf(g) && !pastView(g, at)) return g; continue; }
    // After the copy: the row it followed is the copy, holds it or comes after it; else its box comes after it.
    const out = g.wrap ?? g.el;
    const after = prev
      ? prev === out || prev.contains(out) || !!(out.compareDocumentPosition(prev) & Node.DOCUMENT_POSITION_FOLLOWING)
      : !parent.contains(out) && !!(out.compareDocumentPosition(parent) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (after && !pastView(g, at)) return g;
  }
  return null;
}

/**
 * Rows React took away where his leave holds them (in the card of an answer he read alone, or after
 * his copy in no other card) stay as they stood until the copy leaves the flow: put back inert, out
 * of every query (hideAround), taken out then (showAgain).
 * Never a card, an answer (its own close, or no leave of his) or what holds one, nor a node still in
 * the page (a move). The leaves it kept rows for, so the box's keeper hears of the put-back.
 */
export function keepTaken(ghosts: Iterable<Ghost>, removed: readonly Removed[], root: HTMLElement): Ghost[] {
  const kept = new Set<Ghost>();
  for (const r of removed) {
    const { node } = r;
    if (node.isConnected || cardsIn(node).length || node.matches(ENTRY_ROWS) || node.querySelector(ENTRY_ROWS)) continue;
    const g = takenFrom(ghosts, r, root);
    if (!g) continue;
    // A row of his it held unseen, taken away again: nothing to show.
    const held = g.hid.findIndex((h) => h.el === node);
    if (held >= 0) { g.hid.splice(held, 1); continue; }
    if (!reinsert(r, root)) continue;
    hideAround(node);
    g.hid.push({ el: node, display: null });
    kept.add(g);
  }
  // Put back in place: told to the box's scroll keeper with the rest of the commit (putBackTold).
  return [...kept];
}
