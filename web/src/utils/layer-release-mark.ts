/**
 * The mark a session history puts on a row whose content is out of the layout for one frame, so
 * WebKit drops the row's old layer surfaces (components/sessions/release-offscreen-layers.ts).
 *
 * The row and its text stay in the page and come back the next frame, so page find
 * (utils/page-find.ts, components/common/PageFind.tsx) treats that content as shown and does not
 * recount for the row's own height writes: without this, every batch made the bar's count blink
 * ("5 of 40" to "5 of 33" and back) and could move the current match to another one.
 */

export const LAYER_RELEASE_ATTR = 'data-layer-release';

/** How long after a release write a style change on that row is still the release's own. */
const OWN_WRITE_MS = 100;
const writes = new WeakMap<Element, number>();

/** The release is about to write the row's mark or height. */
export function noteLayerReleaseWrite(row: Element): void {
  writes.set(row, performance.now());
}

/** A style change on a row the release itself just wrote: no text came or went. */
export function isLayerReleaseStyleWrite(r: MutationRecord): boolean {
  if (r.type !== 'attributes' || r.attributeName !== 'style') return false;
  const at = writes.get(r.target as Element);
  return at !== undefined && performance.now() - at < OWN_WRITE_MS;
}

/** Inside a row whose content is out for this frame only. */
export function insideLayerRelease(el: Element): boolean {
  return el.closest(`[${LAYER_RELEASE_ATTR}]`) != null;
}

/**
 * A passage (a Range over a chat row's text, or an element in it) inside a row whose content is out
 * for this frame: it reads no rect then, and is where it was. A measure that keeps a place keeps
 * what it had (hooks/useReviewSidebar.ts, hooks/useThreadCardPlace.ts); a one-time move to it
 * brings the row back first (release-offscreen-layers.ts passageRectBack).
 */
export function passageOut(target: Range | Node): boolean {
  const node = 'startContainer' in target ? target.startContainer : target;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return !!el && insideLayerRelease(el);
}
