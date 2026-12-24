/**
 * How Home's session columns move (auto-animate on `.main-page-sessions-area`, MainPage; a change
 * of sides with nothing opened or closed changes no child of the strip, so auto-animate sees
 * nothing and `slideReorderedColumns` plays the same slide).
 *
 * A column that opens is whole in its first frame, and one that closes is gone in the next:
 * only a column that stays where it was sized before slides (a lock or unlock reorder), and
 * it slides by transform alone. auto-animate's own defaults did the opposite (2026-11-04, the
 * user: "I click new task the quick action etc show really slow ... it should instantly show,
 * no delay"): a new column was held at opacity 0 for the first half of 480 ms and faded in over
 * the second, so the New task draft's cards and composer were in the DOM in a frame and on screen
 * half a second later; and every other column animated its WIDTH, which lays the whole page out
 * again on every frame of the slide (90 ms a frame in WebKit with four chat columns open).
 *
 * Ratchet: tests/web/session-columns-motion.test.ts.
 */
import type { AutoAnimationPlugin } from '@formkit/auto-animate';

/** The reorder slide: long enough to read as a move, iOS "standard" easing. */
export const COLUMN_SLIDE_MS = 320;
export const COLUMN_SLIDE_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';

interface Box { top: number; left: number; width: number; height: number }

/** An effect that does nothing and ends at once: auto-animate still gets its `finish`. */
function none(el: Element): KeyframeEffect {
  return new KeyframeEffect(el, [], { duration: 0 });
}

/**
 * The keyframes for one column, or null for "no motion". Pure, so the rule is tested without a
 * browser. A column whose size changed (a column opened or closed beside it) snaps: a slide of a
 * column at its new width would also cover the one that just opened while it moves.
 */
export function columnKeyframes(action: 'add' | 'remove' | 'remain', isColumn: boolean, before?: Box, after?: Box): Keyframe[] | null {
  // Only a column slides: a resize handle between two columns sits where its index puts it.
  if (action !== 'remain' || !isColumn || !before || !after) return null;
  if (Math.round(before.width) !== Math.round(after.width) || Math.round(before.height) !== Math.round(after.height)) return null;
  const dx = Math.round(before.left - after.left);
  const dy = Math.round(before.top - after.top);
  if (!dx && !dy) return null;
  return [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }];
}

export const columnMotion: AutoAnimationPlugin = (el, action, first, second) => {
  // auto-animate calls a plugin's "remain" with the OLD box first and the new one second
  // (index.mjs remain(): pluginOrOptions(el, "remain", oldCoords, newCoords)), whatever its
  // declared parameter names say.
  const frames = columnKeyframes(action, el.classList.contains('main-page-session-column'), first, second);
  // No motion: an effect that ends at once. A removal keeps auto-animate's own handling around it
  // (the node lifted out of the flow, absolutely placed, until the effect's finish removes it), so
  // the columns around it lay out as if it were already gone; and it is hidden meanwhile, so no
  // paint (a forced one included) ever shows it over the columns that took its room. auto-animate
  // only calls "remove" for a node that left the document, which React never puts back.
  if (!frames) {
    if (action === 'remove' && el instanceof HTMLElement) el.style.visibility = 'hidden';
    return none(el);
  }
  return new KeyframeEffect(el, frames, { duration: COLUMN_SLIDE_MS, easing: COLUMN_SLIDE_EASING });
};

/**
 * Where each column stood before, when the strip only changed its order: for every key of `after`
 * (left to right) its index in `before`. Null when a column opened or closed (auto-animate sees
 * that change and plays it) or when nothing moved.
 */
export function reorderOf(before: readonly string[], after: readonly string[]): number[] | null {
  if (before.length !== after.length) return null;
  const from = after.map((key) => before.indexOf(key));
  if (from.some((i) => i === -1) || from.every((i, at) => i === at)) return null;
  return from;
}

/**
 * The slide of columns that changed sides in place. The columns are placed by layout and keep their
 * order in the document (sessionColumns.ts columnDomOrder), so there is no child change for
 * auto-animate to play. A place on the strip has its width by its index, so the box a column had
 * before is the box of the column standing at its old index now: one read, after the layout.
 * `columns` are the column elements left to right as they stand now, `from` is reorderOf's answer.
 */
const sliding = new WeakMap<HTMLElement, Animation>();
export function slideReorderedColumns(columns: ReadonlyArray<HTMLElement | null>, from: readonly number[]): void {
  // A slide still running (a second change of sides inside the first one's time) is ended first:
  // a box read in the middle of it is where the slide has the column, not its place.
  for (const el of columns) {
    if (!el) continue;
    sliding.get(el)?.cancel();
    sliding.delete(el);
  }
  const boxes = columns.map((el) => el?.getBoundingClientRect());
  columns.forEach((el, at) => {
    const frames = el && from[at] !== at ? columnKeyframes('remain', true, boxes[from[at]], boxes[at]) : null;
    if (frames) sliding.set(el!, el!.animate(frames, { duration: COLUMN_SLIDE_MS, easing: COLUMN_SLIDE_EASING }));
  });
}
