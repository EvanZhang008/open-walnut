/**
 * One short call to the fast model from the server, for a background check that reads a few words
 * and answers a word or a few lines (the thread join check, the thread audit). It is the cheap model
 * of the config (cheap-model.ts fastModelFor), within the budget of the channel it rides
 * (fastCallBudgetMs), `purpose: 'background'`, its usage recorded under the caller's `source`.
 * When the main provider is the Claude Code CLI and a direct API route exists (fastCallRoute), the
 * call takes that route instead of spawning `claude -p` (5 to 9 s before any answer); a direct call
 * that fails or runs out of its own time goes on through the CLI when enough time is left for one
 * (CLI_FALLBACK_MIN_MS), and a route that is broken or keeps hanging is left alone for some minutes.
 * It is never called under a test run or while the machine policy turns background AI off
 * (backgroundAiDisabled): it throws, and the caller keeps its cheap path. A timeout throws too
 * (fastCallText). Returns the answer's text and how long the call took.
 * A read something waits on never outlasts its caller: such a read carries a cap (`capMs`), and
 * inside a request that says when its caller stops waiting (lib/answer-by.ts, the op executor sends
 * it on every call) its budget is cut to what is left of that less the way back; with almost
 * nothing left it throws its timeout at once (fitToCaller). A read with no cap is background work
 * nothing waits on (the thread check, a join check started beside a write): it keeps its budget
 * whichever request it was started in. A capped read built to outlive its request opts out
 * (`outlivesCaller`).
 */
import { ambientAnswerBy } from '../lib/answer-by.js';
import { MODEL_CATALOG } from '../model/providers/model-catalog.js';
import type { UsageSource } from './usage/types.js';

export interface FastModelCall {
  system: string;
  input: string;
  /** The usage source (and agent id) the call is recorded under. */
  source: UsageSource;
  taskId?: string;
  /** Another model than the fast one, by its catalog id: for a read whose words he keeps (thread-describe.ts). A route that does not serve it takes no part. */
  model?: string;
  /** Which read of its source this is (thread-audit-call.ts AuditRead), for the cut log only: one source makes many kinds of read. */
  read?: string;
  /** The budget of a direct API call; a CLI or a local model gets more (fastCallBudgetMs). */
  directMs: number;
  /** A ceiling on what the model writes, its own thinking included (the call keeps thinking on:
   *  keepThinking, since each read was measured with it). Never under FAST_READ_MIN_TOKENS: a smaller
   *  one is raised to it. The Claude Code CLI takes no such cap and uses its own. */
  maxTokens?: number;
  /** A hard cap on every channel, a CLI or a local model included: a check a write waits on
   *  (same-ask-meaning.ts) gives up rather than hold the write for a minute. It also marks the read
   *  as one its caller waits on, so the caller's own deadline cuts it too (fitToCaller). */
  capMs?: number;
  /** The read is built to run past the request it starts in (the Done check's, told at the turn's
   *  end: done-has-result.ts): no caller's deadline cuts it. */
  outlivesCaller?: boolean;
}

/**
 * The fewest tokens a read may write, whatever its caller asked: the fast model thinks before it
 * answers and its thinking counts in the cap, so a small cap is spent before the answer is whole.
 * 2026-12-17, made-up cards, the judge's prompt: 450 to 1,050 tokens for a few lines of answer; at
 * 1,024 a read of ten pairs was cut 6 times in 8 and one of sixteen 8 times in 8 (once with no text),
 * and on production every card check that got no verdict without timing out had read sixteen cards.
 * A cap is a ceiling only: nothing is billed or waited for that the model does not write.
 */
export const FAST_READ_MIN_TOKENS = 2048;
/** The log line of an answer the model stopped writing at its cap (numbers only): real use is watched by this string. */
export const CUT_LOG = 'fast model: the answer was cut at its token cap';

/**
 * Whether a fast read here starts a `claude -p` process: the fast model rides the Claude Code CLI and
 * no direct route stands (none set up, or one found broken). Such a read takes seconds before any
 * answer, so a caller that would split one read into several asks first and makes one.
 */
export async function fastReadSpawns(): Promise<boolean> {
  const [{ fastModelRidesCli, fastCallRoute }, { getConfig }] = await Promise.all([import('./cheap-model.js'), import('./config-manager.js')]);
  const config = await getConfig();
  return fastModelRidesCli(config) && !fastCallRoute(config);
}

/** Left for the answer's way back to the caller after a read ends (the route's reply, the op's return). */
export const ANSWER_RETURN_MS = 1_500;
/** Below this much time left, a read starts nothing: no answer could come back from it. */
export const MIN_READ_MS = 1_000;
/** Below this much time left, a failed direct call does not go on through the CLI: a `claude -p`
 *  turn is a process spawn, 5 s at best before any answer (cheap-model.ts fastCallBudgetMs). */
export const CLI_FALLBACK_MIN_MS = 5_000;
/** A direct call that ran out of less than this was cut short by its caller or its cap: its
 *  timeout says nothing about the route. */
export const FAIR_DIRECT_TRY_MS = 5_000;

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

const logger = async () => (await import('../logging/index.js')).log;

export async function callFastModel(c: FastModelCall): Promise<{ text: string; ms: number }> {
  const [{ ambientTestRun }, cheap] = await Promise.all([import('./test-run.js'), import('./cheap-model.js')]);
  const { backgroundAiDisabled, fastModelFor, fastCallBudgetMs, fastCallText, fastCallRoute, directFastRoute, fastModelRidesCli, directRouteBroken, noteDirectRouteFailed, noteDirectRouteTimedOut, noteDirectRouteAnswered, FastCallTimeoutError } = cheap;
  if (ambientTestRun() || backgroundAiDisabled()) throw new Error('the fast model is not available here');
  const [{ sendMessage }, { getConfig }] = await Promise.all([import('../model/model.js'), import('./config-manager.js')]);
  const config = await getConfig();
  const model = c.model ?? fastModelFor(config);
  const channel = Math.min(fastCallBudgetMs(config, c.directMs), c.capMs ?? Infinity);
  const budget = c.capMs && !c.outlivesCaller ? fitToCaller(channel) : channel;
  if (budget === null) throw new FastCallTimeoutError();
  const started = Date.now();
  const maxTokens = Math.max(c.maxTokens ?? 0, FAST_READ_MIN_TOKENS);
  const attempt = async (ms: number, route?: { provider: string; model: string }): Promise<string> => {
    const tried = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const pick = route ? { provider: route.provider, model: route.model } : model ? { model } : {};
      const result = await sendMessage({
        system: c.system,
        messages: [{ role: 'user', content: c.input }],
        // A read judges: the model keeps its own thinking on every route (model.ts keepThinking). Without it
        // the direct route turned thinking off for every read of 1024 tokens or fewer, and the judges read wrong.
        config: { maxTokens, keepThinking: true, ...pick },
        signal: controller.signal,
        purpose: 'background',
        usage: { source: c.source, agentId: c.source, ...(c.taskId ? { taskId: c.taskId } : {}) },
      });
      const text = fastCallText(result, ms);
      // Cut at the cap: what came back is the start of an answer, or nothing. Its caller reads what it can; the log says it happened.
      // (Seen on a route that reports why it stopped; the Claude Code CLI always reports a whole answer.)
      if ((result as { stopReason?: string | null }).stopReason === 'max_tokens') {
        (await logger()).task.info(CUT_LOG, { source: c.source, ...(c.read ? { read: c.read } : {}), ...(c.taskId ? { taskId: c.taskId } : {}), provider: route?.provider ?? 'main', maxTokens, textChars: text.length, ms: Date.now() - tried });
      }
      return text;
    } finally { clearTimeout(timer); }
  };
  if (c.model) {
    // A model someone chose is the one that answers, or none does: the CLI would answer with its own
    // default. What this call meets says nothing about the fast model's route, so nothing is noted on it.
    if (!fastModelRidesCli(config)) return { text: await attempt(budget), ms: Date.now() - started };
    const route = directFastRoute(config);
    if (!route || !MODEL_CATALOG[route.provider]?.some((m) => m.id === c.model)) throw new Error(`no route here serves the model ${c.model}`);
    return { text: await attempt(Math.min(budget, fastCallBudgetMs(config, c.directMs, route.provider)), { provider: route.provider, model: c.model }), ms: Date.now() - started };
  }
  const direct = fastCallRoute(config);
  if (!direct) return { text: await attempt(budget), ms: Date.now() - started };
  const directMs = Math.min(budget, fastCallBudgetMs(config, c.directMs, direct.provider));
  try {
    const text = await attempt(directMs, direct);
    noteDirectRouteAnswered(direct.provider);
    return { text, ms: Date.now() - started };
  } catch (err) {
    const timedOut = err instanceof FastCallTimeoutError;
    // What the failure says about the route: broken (no credentials, not set up), hanging (out of a
    // fair budget, twice in a row), or nothing (the API's own refusal of this one call, a cut-short try).
    const skipped = timedOut
      ? directMs >= FAIR_DIRECT_TRY_MS && noteDirectRouteTimedOut(direct.provider, started)
      : directRouteBroken(err) && (noteDirectRouteFailed(direct.provider), true);
    const left = budget - (Date.now() - started);
    (await logger()).task.info('fast model: the direct route gave no answer', {
      source: c.source, provider: direct.provider, timedOut, routeSkipped: skipped, leftMs: left,
      error: err instanceof Error ? err.message : String(err),
    });
    // The CLI only with time for one of its turns; else the direct call's own failure stands.
    if (left < CLI_FALLBACK_MIN_MS) throw err;
    return { text: await attempt(left), ms: Date.now() - started };
  }
}
