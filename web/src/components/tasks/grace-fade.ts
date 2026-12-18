/**
 * How a batch of rows leaves the task list once its grace window is over (TodoPanel.tsx, the
 * completion grace period): the fade begins, and the rows leave when it has played.
 *
 * Both steps draw the list, so both land only when he is not typing (utils/typing-now.ts). The
 * second is timed from the moment the first really landed, not from the clock that armed them.
 * Armed side by side, two steps that came due inside one burst of typing both landed with the
 * news of his pause, React made one draw of the two, and the rows were gone with no fade at all
 * (review r4 B2: he completes a task, goes back to a chat box and types for three seconds; and
 * with only the fade held back, the rows were cut out partway through it).
 *
 * With nobody typing the times are the ones they always were: the fade begins `fadeMs` before the
 * rows are due to leave (at once when less than that is left), and they leave when they are due.
 */
import { laterWhenNotTyping } from '@/utils/typing-now';

/**
 * `fade` when `fadeMs` is left of `untilLeaveMs` (now, when less is), then `leave` once the fade
 * has had its time: `fadeMs` after it began, or what was left of the window when that was less.
 * A fade that waited for his typing begins when the typing ends, and its time counts from there;
 * should he type again before it is over, the rows leave when he next stops (a faded row takes
 * no room: `.todo-card-vanishing` ends at no height and stays there).
 * Returns the way to drop both, whichever is waiting.
 */
export function fadeThenLeave(untilLeaveMs: number, fadeMs: number, fade: () => void, leave: () => void): () => void {
  const left = Math.max(0, untilLeaveMs);
  const lasts = Math.min(left, fadeMs);
  let dropped = false;
  let dropLeave: (() => void) | null = null;
  const dropFade = laterWhenNotTyping(() => {
    fade();
    if (!dropped) dropLeave = laterWhenNotTyping(leave, lasts);
  }, left - lasts);
  return () => { dropped = true; dropFade(); dropLeave?.(); };
}
