/**
 * One short call to the fast model from the server, for a background check that reads a few words
 * and answers a word or a few lines (the thread join check, the thread audit). It is the cheap model
 * of the config (cheap-model.ts fastModelFor), within the budget of the channel it rides
 * (fastCallBudgetMs), `purpose: 'background'`, its usage recorded under the caller's `source`.
 * When the main provider is the Claude Code CLI and a direct API route exists (fastCallRoute), the
 * call takes that route instead of spawning `claude -p` (5 to 9 s before any answer); a direct call
 * that fails for another reason than its own timeout goes on through the CLI with the time left.
 * It is never called under a test run or while the machine policy turns background AI off
 * (backgroundAiDisabled): it throws, and the caller keeps its cheap path. A timeout throws too
 * (fastCallText). Returns the answer's text and how long the call took.
 * A read never outlasts its caller: inside a request that says when its caller stops waiting
 * (lib/answer-by.ts, the op executor sends it on every call), the budget is cut to what is left of
 * it less the way back, and with almost nothing left the read throws its timeout at once
 * (fitToCaller). Only a read built to outlive its request opts out (`outlivesCaller`).
 */
import { ambientAnswerBy } from '../lib/answer-by.js';
import type { UsageSource } from './usage/types.js';

export interface FastModelCall {
  system: string;
  input: string;
  /** The usage source (and agent id) the call is recorded under. */
  source: UsageSource;
  taskId?: string;
  /** The budget of a direct API call; a CLI or a local model gets more (fastCallBudgetMs). */
  directMs: number;
  /** Room for the model's own thinking before its answer (a 5-token cap answered nothing). */
  maxTokens?: number;
  /** A hard cap on every channel, a CLI or a local model included: a check a write waits on
   *  (same-ask-meaning.ts) gives up rather than hold the write for a minute. */
  capMs?: number;
  /** The read is built to run past the request it starts in (the Done check's, told at the turn's
   *  end: done-has-result.ts): no caller's deadline cuts it. */
  outlivesCaller?: boolean;
}

/** Left for the answer's way back to the caller after a read ends (the route's reply, the op's return). */
export const ANSWER_RETURN_MS = 1_500;
/** Below this much time left, a read starts nothing: no answer could come back from it. */
export const MIN_READ_MS = 1_000;

/**
 * `budget` cut to what the caller of this request still waits, less ANSWER_RETURN_MS; `budget`
 * itself outside any such request; null when less than MIN_READ_MS would be left.
 */
export function fitToCaller(budget: number, now = Date.now()): number | null {
  const by = ambientAnswerBy();
  if (by === undefined) return budget;
  const left = by - now - ANSWER_RETURN_MS;
  return left < MIN_READ_MS ? null : Math.min(budget, left);
}

export async function callFastModel(c: FastModelCall): Promise<{ text: string; ms: number }> {
  const [{ ambientTestRun }, cheap] = await Promise.all([import('./test-run.js'), import('./cheap-model.js')]);
  const { backgroundAiDisabled, fastModelFor, fastCallBudgetMs, fastCallText, fastCallRoute, noteDirectRouteFailed, FastCallTimeoutError } = cheap;
  if (ambientTestRun() || backgroundAiDisabled()) throw new Error('the fast model is not available here');
  const [{ sendMessage }, { getConfig }] = await Promise.all([import('../model/model.js'), import('./config-manager.js')]);
  const config = await getConfig();
  const model = fastModelFor(config);
  const channel = Math.min(fastCallBudgetMs(config, c.directMs), c.capMs ?? Infinity);
  const budget = c.outlivesCaller ? channel : fitToCaller(channel);
  if (budget === null) throw new FastCallTimeoutError();
  const started = Date.now();
  const attempt = async (ms: number, route?: { provider: string; model: string }): Promise<string> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const pick = route ? { provider: route.provider, model: route.model } : model ? { model } : {};
      const result = await sendMessage({
        system: c.system,
        messages: [{ role: 'user', content: c.input }],
        config: { maxTokens: c.maxTokens ?? 1024, ...pick },
        signal: controller.signal,
        purpose: 'background',
        usage: { source: c.source, agentId: c.source, ...(c.taskId ? { taskId: c.taskId } : {}) },
      });
      return fastCallText(result, ms);
    } finally { clearTimeout(timer); }
  };
  const direct = fastCallRoute(config);
  if (!direct) return { text: await attempt(budget), ms: Date.now() - started };
  try {
    return { text: await attempt(Math.min(budget, fastCallBudgetMs(config, c.directMs, direct.provider)), direct), ms: Date.now() - started };
  } catch (err) {
    // Out of its own time: the CLI could not answer in what is left either.
    if (err instanceof FastCallTimeoutError) throw err;
    noteDirectRouteFailed(direct.provider);
    const { log } = await import('../logging/index.js');
    log.task.info('fast model: the direct route failed, this call and the next minutes ride the CLI', {
      source: c.source, provider: direct.provider, error: err instanceof Error ? err.message : String(err),
    });
    const left = budget - (Date.now() - started);
    if (left < MIN_READ_MS) throw new FastCallTimeoutError(budget);
    return { text: await attempt(left), ms: Date.now() - started };
  }
}
