/**
 * What ran on the main thread while a measure waited for its frame: the fields a budget's
 * over-budget line carries (`key over budget`, `send over budget`, `click over budget`), so a slow
 * key in real use says what held it instead of only its ms.
 *
 * The same attribution the main-thread tracer gives a block (main-thread-tracer.ts and
 * block-context.ts), read over the measure's own span:
 *  - phases: traced code still running, and traced code that ended since the measure began;
 *  - callbacks: timer, frame, socket and message-port callbacks (React's render work) of 30 ms and
 *    over that ended since then (trace-dispatchers.ts);
 *  - draws: the counted components that drew since the measure began, the most first;
 *  - domMutations: DOM mutation records since then;
 *  - listWrite: a server write of the task list waited to be shown as the measure ended
 *    (`waiting(<ms>)`, how long by then), or was shown during it (`shown`): list-write-waiting.ts;
 *  - page: the page it happened on (page-shape.ts): route, panels, document size, full screen, the
 *    kind of box with the caret and its text's size class, read as the line is written;
 *  - queuedMs (a click's line only): from the click's own time stamp to the document's capture
 *    listener for it, before any of the app's click handlers, which a style recalc or a layout in
 *    the queue also shows in. Chromium stamps a click with the mouseup's input time, so there it
 *    also holds the press's pointerup and mouseup handlers; WebKit stamps it when the click is
 *    made, so there it is the click's queue alone. A key marks on its input event, after its
 *    keydown handlers ran, and a page switch after its commit, so neither carries it (their wait
 *    would be mostly their own handlers' work).
 * Phases and callbacks are kept by time, so they reach back to the measure's start (a key that
 * waited behind a task names it); draws and mutations are counted from the mark, taken when the
 * measure starts. A mark costs a copy of a few dozen counters.
 */
import { describePhases } from './phase-registry';
import { slowCallbacksSince } from './trace-dispatchers';
import { drawTotals } from './render-count';
import { domMutationsTotal } from './block-context';
import { listWriteSince } from './list-write-waiting';
import { pageShape } from './page-shape';

/** A callback this long can hold a key's frame over its 50 ms budget. */
const CAUSE_CALLBACK_MS = 30;
const TOP_DRAWS = 4;

export interface CauseMark { since: number; markedAt: number | null; draws: Record<string, number>; mutations: number }

/**
 * Marks a measure that began at `since` (performance.now()); read it with `frameCause`.
 * `atFirstHandler`: the mark is taken before any of the app's handlers for the event ran.
 */
export function markFrameCause(since: number, atFirstHandler = false): CauseMark {
  return { since, markedAt: atFirstHandler ? performance.now() : null, draws: drawTotals(), mutations: domMutationsTotal() };
}

/** What ran since the mark: only the fields that hold something. */
export function frameCause(mark: CauseMark): Record<string, unknown> {
  const { active, recent } = describePhases(mark.since);
  const callbacks = slowCallbacksSince(mark.since, CAUSE_CALLBACK_MS);
  const now = drawTotals();
  const drew = Object.entries(now)
    .map(([name, n]) => [name, n - (mark.draws[name] ?? 0)] as const)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_DRAWS)
    .map(([name, n]) => `${name}:${n}`)
    .join(' ');
  const mutations = domMutationsTotal() - mark.mutations;
  const queued = mark.markedAt === null ? 0 : Math.round(mark.markedAt - mark.since);
  const listWrite = listWriteSince(mark.since);
  let page: ReturnType<typeof pageShape> | null = null;
  try { if (typeof document !== 'undefined') page = pageShape(); } catch { /* the line goes without it */ }
  return {
    ...(queued >= CAUSE_CALLBACK_MS ? { queuedMs: queued } : {}),
    ...(active.length ? { activePhases: active } : {}),
    ...(recent.length ? { endedPhases: recent } : {}),
    ...(callbacks.length ? { slowCallbacks: callbacks } : {}),
    ...(drew ? { draws: drew } : {}),
    ...(mutations > 0 ? { domMutations: mutations } : {}),
    ...(listWrite ? { listWrite } : {}),
    ...(page ? { page } : {}),
  };
}
