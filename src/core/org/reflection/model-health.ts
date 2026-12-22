/**
 * The reflection's model calls, watched: when MODEL_FAILS_TO_RAISE calls in a row fail, ONE Walnut Health item says the
 * reflection cannot reach its model, with the last error; the first call that answers recovers it (2026-12-22 audit:
 * a model switch the installed Claude Code did not support failed every judge and guidance call for about nine hours,
 * and nobody was told). Counted per process: a restart starts the count anew, and a call that answers then still
 * recovers an item kept from before. Nothing here throws, and nothing waits for it.
 */
import type { NewNotification } from '../../notifications/store.js';
import { healthConditions } from '../../notifications/health-items.js';

/** Failed calls in a row before the item is raised: one failure is often a restart or a busy moment. */
export const MODEL_FAILS_TO_RAISE = 3;
export const REFLECTION_MODEL_HEALTH_KEY = 'reflection-model';

const conditions = healthConditions('reflection-model');
let failsInRow = 0;
let firstFailAt: string | null = null;

function itemOf(error: string, fails: number, since: string): NewNotification {
  return {
    kind: 'operation-error',
    severity: 'warning',
    title: 'The reflection cannot reach its model',
    body: `The last ${fails} calls the reflection made to its model failed, since ${since.slice(0, 16).replace('T', ' ')} UTC: no session is judged, no correction goes and no team guidance is written meanwhile. The moments it could not judge wait and are judged again once a call answers. The last error: ${error.slice(0, 300)}`,
    detail: `reflection model calls failing: ${fails} in a row since ${since}; last error: ${error.slice(0, 1000)}`,
    dedupKey: REFLECTION_MODEL_HEALTH_KEY,
    recoveryKey: REFLECTION_MODEL_HEALTH_KEY,
    category: 'agents',
  };
}

/** One model call of the reflection ended: `error` when it failed, null when it answered. */
export function noteReflectionCall(error: string | null, nowMs = Date.now()): void {
  if (error === null) {
    failsInRow = 0;
    firstFailAt = null;
    void conditions.recover(REFLECTION_MODEL_HEALTH_KEY).catch(() => {});
    return;
  }
  failsInRow++;
  firstFailAt ??= new Date(nowMs).toISOString();
  if (failsInRow < MODEL_FAILS_TO_RAISE) return;
  const fails = failsInRow;
  const since = firstFailAt;
  void conditions.raise(REFLECTION_MODEL_HEALTH_KEY, async () => itemOf(error, fails, since)).catch(() => {});
}

/** Every model call of the reflection failed lately, MODEL_FAILS_TO_RAISE in a row or more: the model is down, not one call. */
export const reflectionModelDown = (): boolean => failsInRow >= MODEL_FAILS_TO_RAISE;

/** Tests only: every write queued so far has ended. */
export const reflectionModelHealthSettled = (): Promise<void> => conditions.settled();
/** Tests only. */
export function _resetReflectionModelHealthForTesting(): void {
  failsInRow = 0;
  firstFailAt = null;
  conditions.reset();
}
