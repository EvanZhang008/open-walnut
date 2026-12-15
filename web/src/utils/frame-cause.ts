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
 *  - domMutations: DOM mutation records since then.
 * Phases and callbacks are kept by time, so they reach back to the measure's start (a key that
 * waited behind a task names it); draws and mutations are counted from the mark, taken when the
 * measure starts. A mark costs a copy of a few dozen counters.
 */
import { describePhases } from './phase-registry';
import { slowCallbacksSince } from './trace-dispatchers';
import { drawTotals } from './render-count';
import { domMutationsTotal } from './block-context';

/** A callback this long can hold a key's frame over its 50 ms budget. */
const CAUSE_CALLBACK_MS = 30;
const TOP_DRAWS = 4;

export interface CauseMark { since: number; draws: Record<string, number>; mutations: number }

/** Marks a measure that began at `since` (performance.now()); read it with `frameCause`. */
export function markFrameCause(since: number): CauseMark {
  return { since, draws: drawTotals(), mutations: domMutationsTotal() };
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
  return {
    ...(active.length ? { activePhases: active } : {}),
    ...(recent.length ? { endedPhases: recent } : {}),
    ...(callbacks.length ? { slowCallbacks: callbacks } : {}),
    ...(drew ? { draws: drew } : {}),
    ...(mutations > 0 ? { domMutations: mutations } : {}),
  };
}
