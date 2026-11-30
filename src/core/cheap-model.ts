import { MODEL_CATALOG } from '../model/providers/model-catalog.js';
import { CLAUDE_CLI_PROVIDER, LEGACY_DEFAULT_PROVIDER, resolveMainProviderName } from '../model/providers/default-provider.js';
import { isLocalModelProvider } from '../model/providers/local-provider.js';
import type { ProviderConfig } from '../model/providers/types.js';
import type { Config } from './types.js';
import { replyText } from '../model/reply-text.js';

/**
 * Resolve the model used for cheap background work. Providers without a Haiku
 * catalog entry fall back to the main model through sendMessage unless
 * agent.fast_model is configured explicitly.
 */
export function fastModelFor(config: Config): string | undefined {
  if (config.agent?.fast_model) return config.agent.fast_model;
  const providerName = resolveMainProviderName(config);
  return MODEL_CATALOG[providerName]?.find((model) =>
    model.id.toLowerCase().includes('haiku')
  )?.id;
}

/**
 * True when a fast-model call would run through the Claude Code CLI, i.e.
 * spawn a whole `claude -p` process (measured ~5s before any prompt; see
 * agent.quick_parse in types.ts). Call sites with a faster structured-decision
 * backend (Jev) use this to skip the hopeless spawn instead of letting it blow
 * its timeout. The predicate is the PROVIDER NAME alone: sendMessage picks its
 * adapter from `config.provider ?? resolveMainProviderName(...)` and never
 * from the model id, so any agent.fast_model value under a claude_cli main
 * provider still spawns the CLI. (An earlier version of this function asked
 * the catalog whether the model id "was a CLI model", which wrongly reported
 * an escape for direct-API ids that sendMessage would still route to the CLI.)
 */
export function fastModelRidesCli(config: Config): boolean {
  return resolveMainProviderName(config) === CLAUDE_CLI_PROVIDER;
}

/** A fast-model call that rides the CLI gets at least this long (titleBudgetMs's value). */
export const CLI_FAST_CALL_BUDGET_MS = 60_000;

/**
 * How long one fast-model call may take, fitted to the CHANNEL it rides:
 * `directMs` for a direct API call, at least CLI_FAST_CALL_BUDGET_MS when it
 * spawns `claude -p` (provider, else the main provider, is the CLI). A CLI turn
 * is a process spawn (5 to 9 s warm on an idle Mac), it waits for one of the
 * adapter's slots, and a background one runs in the utility band when the
 * deploy raised the server: measured 2026-10-04 at load ~375, a stand-in turn
 * with fixed CPU work took 4.4 to 6.9 s there against 1.6 s at the server's
 * priority. The 10 and 15 s budgets of the background helpers expired on that
 * path before any answer; session titles moved to 60 s for the same reason
 * (titleBudgetMs, 2026-09-04).
 */
export function fastCallBudgetMs(config: Config, directMs: number, provider?: string): number {
  const name = provider ?? resolveMainProviderName(config);
  if (name === CLAUDE_CLI_PROVIDER) return Math.max(directMs, CLI_FAST_CALL_BUDGET_MS);
  if (isLocalModelProvider(config.providers?.[name] as ProviderConfig | undefined)) {
    return Math.max(directMs, LOCAL_FAST_CALL_BUDGET_MS);
  }
  return directMs;
}

/**
 * A fast-model call to a model server the user hosts (Ollama, LM Studio, vLLM)
 * gets at least this long. Such a server answers one request at a time by
 * default, so a background call waits behind the session turn it is serving:
 * on a 30B coding model those turns took 99 to 190 s. 2026-10-30: host-learning
 * failed on every run on a local model, cut off at 15 s while Ollama was busy.
 */
export const LOCAL_FAST_CALL_BUDGET_MS = 180_000;

/** A fast-model call cut off by its own deadline (see fastCallText). */
export class FastCallTimeoutError extends Error {
  constructor(budgetMs?: number) {
    super(budgetMs ? `the model did not answer within ${Math.round(budgetMs / 1000)} s` : 'the model did not answer in time');
    this.name = 'FastCallTimeoutError';
  }
}

/**
 * The text of a fast-model answer. An aborted sendMessage returns
 * `{ content: [], aborted: true }` instead of throwing, so a caller that parses
 * the text read a timeout as an empty answer ("JSON Parse error: Unexpected
 * EOF"); this names it. Every background caller that parses its answer reads it
 * through here (ratchet: tests/core/cheap-model-local-budget.test.ts).
 */
export function fastCallText(
  result: { content?: ReadonlyArray<{ type: string }>; aborted?: boolean }, budgetMs?: number,
): string {
  if (result.aborted) throw new FastCallTimeoutError(budgetMs);
  return replyText(result);
}

/**
 * A direct-API route for cheap background GENERATION when the main provider
 * rides the CLI (fastModelRidesCli). Decisions have Jev; generation (project
 * summaries) still needs a chat model, and spawning `claude -p` per background
 * call is never the right vehicle — it burned the 15s budget often enough that
 * most projects simply had no summary. Picks the first configured non-CLI
 * provider that has a haiku catalog entry; with no explicit providers map,
 * falls back to the legacy-synthesized bedrock (sendMessage always resolves
 * it; missing credentials surface as a throw the caller treats as "route
 * unavailable"). Returns undefined when every configured provider is the CLI —
 * callers keep the CLI path rather than losing the feature.
 */
export function directFastRoute(config: Config): { provider: string; model: string } | undefined {
  // An explicit agent.fast_model is the user's deliberate cheap-model choice —
  // honor it on the direct route too, but only when the chosen provider's
  // catalog actually serves that id (a CLI alias won't resolve on Bedrock).
  const pick = (name: string): { provider: string; model: string } | undefined => {
    const catalog = MODEL_CATALOG[name];
    if (!catalog) return undefined;
    const preferred = config.agent?.fast_model;
    if (preferred && catalog.some((m) => m.id === preferred)) return { provider: name, model: preferred };
    const haiku = catalog.find((m) => m.id.toLowerCase().includes('haiku'))?.id;
    return haiku ? { provider: name, model: haiku } : undefined;
  };
  const explicit = Object.keys(config.providers ?? {});
  for (const name of explicit) {
    if (name === CLAUDE_CLI_PROVIDER) continue;
    const route = pick(name);
    if (route) return route;
  }
  if (explicit.length === 0) return pick(LEGACY_DEFAULT_PROVIDER);
  return undefined;
}

/**
 * How long a direct route that failed (no cloud credentials, a provider not set up) is left alone.
 * Without it a CLI-only install with a synthesized direct route paid one failed attempt on every
 * background call before its CLI answer.
 */
export const DIRECT_ROUTE_RETRY_MS = 5 * 60_000;
/** This many direct calls in a row out of their own time, and the route is left alone too: one slow
 *  answer says nothing, a route that hangs costs every read its whole budget. */
export const DIRECT_TIMEOUTS_TO_SKIP = 2;
/**
 * How long a route that only timed out is left alone: shorter than a broken one. A provider's
 * adapter retries a throttle inside the call until the call's time runs out, so a throttled route
 * reads as a hanging one here; it is tried again after a minute, not five.
 */
export const DIRECT_TIMEOUT_SKIP_MS = 60_000;
/** The direct route's last failure: one provider name, a time and how long it holds, never more. */
let directFailed: { provider: string; at: number; forMs: number } | undefined;
/** The timeouts in a row of one provider's direct calls, and when the last one ended. */
let directTimeouts: { provider: string; count: number; lastAt: number } | undefined;

/**
 * A direct call's failure that says the ROUTE does not work here: no credentials, a provider not
 * set up, no way to reach it, a refused login. An answer of the API itself (a throttle, an
 * overload, a request it refused: any status but 401 and 403) is that one call's, and the route
 * stays: leaving it for minutes over one 429 sent every read back to the slow CLI.
 */
export function directRouteBroken(err: unknown): boolean {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  return typeof status !== 'number' || status === 401 || status === 403;
}

/** A call on `provider`'s direct route failed in a way that says the route is broken (directRouteBroken). */
export function noteDirectRouteFailed(provider: string, now = Date.now(), forMs = DIRECT_ROUTE_RETRY_MS): void {
  directTimeouts = undefined;
  directFailed = { provider, at: now, forMs };
}

/**
 * A direct call of `provider`, started at `startedAt`, ran out of its own time; true when that made
 * the route skipped (DIRECT_TIMEOUTS_TO_SKIP in a row, for DIRECT_TIMEOUT_SKIP_MS). A call already
 * in flight when the last one timed out is the same slow moment, not a second one.
 */
export function noteDirectRouteTimedOut(provider: string, startedAt: number, now = Date.now()): boolean {
  const mine = directTimeouts?.provider === provider ? directTimeouts : undefined;
  if (mine && startedAt < mine.lastAt) return false;
  const count = (mine?.count ?? 0) + 1;
  if (count < DIRECT_TIMEOUTS_TO_SKIP) { directTimeouts = { provider, count, lastAt: now }; return false; }
  noteDirectRouteFailed(provider, now, DIRECT_TIMEOUT_SKIP_MS);
  return true;
}

/** A direct call of `provider` answered: its timeouts so far were not a hanging route. */
export function noteDirectRouteAnswered(provider: string): void {
  if (directTimeouts?.provider === provider) directTimeouts = undefined;
}

/** Test seam: forget the direct route's last failure. */
export function resetDirectRouteMemory(): void {
  directFailed = undefined;
  directTimeouts = undefined;
}

/**
 * The route of a cheap background call: the direct-API route (directFastRoute) when the main
 * provider rides the CLI and one exists, so the call never spawns `claude -p` first; undefined
 * means the main provider's own path (a direct API or a local model server already is one, and a
 * CLI-only setup keeps the CLI). A direct route that failed within DIRECT_ROUTE_RETRY_MS, or kept
 * timing out within DIRECT_TIMEOUT_SKIP_MS, is skipped. The caller keeps the CLI as its fallback when the direct call throws.
 */
export function fastCallRoute(config: Config, now = Date.now()): { provider: string; model: string } | undefined {
  if (!fastModelRidesCli(config)) return undefined;
  const route = directFastRoute(config);
  if (route && directFailed?.provider === route.provider && now - directFailed.at < directFailed.forMs) return undefined;
  return route;
}

/**
 * True when UNPROMPTED background model calls (session auto-organize, project
 * summaries) must not fire. Test servers (vitest e2e, the Playwright fixture)
 * are real servers with the host's real ~/.aws — without this gate every
 * quick-start POST in a test would hit live Bedrock: cost + nondeterminism
 * (a "successful" categorization moving a task mid-assertion is a flake).
 * Unit tests that mock sendMessage call the workers DIRECTLY, bypassing the
 * gated call sites, so they stay testable. WALNUT_DISABLE_BACKGROUND_AI=1
 * forces the gate outside test env (e.g. a constrained deployment).
 */
export function backgroundAiDisabled(): boolean {
  return !!(
    process.env.VITEST
    || process.env.VITEST_WORKER_ID
    || process.env.NODE_ENV === 'test'
    || process.env.WALNUT_DISABLE_BACKGROUND_AI === '1'
  );
}
