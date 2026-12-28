/**
 * Model API — thin dispatcher through the provider registry.
 *
 * All public exports maintain backward-compatible signatures.
 * Callers (agent loop, subagent runner, chat history) see zero changes.
 *
 * Resolution: ModelConfig.provider → config.providers[name] → protocol adapter.
 * Falls back to Bedrock (legacy) when no provider is specified.
 */
import type { MessageParam, ContentBlock, Tool, TextBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { getConfig } from '../core/config-manager.js';
import { resolveProvider, buildProviderMap, synthesizeFromLegacy, resetAllAdapters } from './providers/registry.js';
import { resolveMainProviderName } from './providers/default-provider.js';
import { isLocalModelProvider, localModelOrMain } from './providers/local-provider.js';
import {
  DEFAULT_MODEL,
  DEFAULT_MAX_TOKENS,
  CONTEXT_WINDOW_1M,
  CONTEXT_WINDOW_DEFAULT,
  BETA_CONTEXT_1M,
  INTERLEAVED_THINKING_BETA,
} from './providers/defaults.js';
import { MODEL_CATALOG, getModelsForProvider } from './providers/model-catalog.js';
import { askAgainOnRefusal, fallbackRows, isRefusal, refusalAsResult } from './refusal-fallback.js';
import type { UsageStats, ModelResult, ThinkingConfig, ModelEntry, CallPurpose } from './providers/types.js';
import type { UsageSource } from '../core/usage/types.js';
import { log } from '../logging/index.js';

/** The smallest thinking budget the Anthropic API accepts: a call with no more output room than this cannot think. */
const MIN_THINKING_BUDGET = 1024;

// Re-export types for backward compatibility — all callers import from here
export type { MessageParam, ContentBlock, Tool, TextBlockParam };
export type { UsageStats, ModelResult, ThinkingConfig };

export interface ModelConfig {
  model?: string;
  region?: string;
  maxTokens?: number;
  /** Provider name — maps to config.providers[name]. Falls back to 'bedrock'. */
  provider?: string;
  /**
   * The answer is a judgement the model must reason about (a fast background read: fast-model-call.ts):
   * a short call leaves the model's own thinking on. Without it a short call to a model that thinks
   * by default turns thinking off, which is right for a title or a summary and wrong for a judge
   * (2026-11-30: the same cards, the same prompt and model, read wrong 2 times in 130 with thinking
   * and 86 times in 130 without).
   */
  keepThinking?: boolean;
}

export { DEFAULT_MODEL };

// ── Catalog lookup ──

/** Find a model entry in MODEL_CATALOG by model ID across all providers, or for a specific provider. */
function lookupCatalogEntry(modelId: string, providerName?: string): ModelEntry | undefined {
  if (providerName && MODEL_CATALOG[providerName]) {
    const entry = MODEL_CATALOG[providerName].find(m => m.id === modelId);
    if (entry) return entry;
  }
  // Fallback: search all providers
  for (const entries of Object.values(MODEL_CATALOG)) {
    const entry = entries.find(m => m.id === modelId);
    if (entry) return entry;
  }
  return undefined;
}

// ── Context window helpers ──

/**
 * Get the context window size for a model.
 * Uses MODEL_CATALOG to determine size; falls back to 200K for unknown models.
 * When totalInput exceeds the resolved window, auto-upgrades to 1M as a safety net.
 *
 * Observed usage OUTRANKS the catalog label: a prompt can't be larger than the window
 * that accepted it, so totalInput above the catalog size means the real window is bigger
 * (resume dropped the `-1m` variant id, an env clamp raised it, or the string isn't a
 * catalog id at all). Checking the catalog FIRST and returning early — as this did
 * between dd16928 and now — disabled the net for every catalogued model, i.e. almost
 * all of them, silently reinstating the 434%-context bug f686c8d fixed.
 */
export function getContextWindowSize(model?: string, totalInput?: number): number {
  const catalogWindow = model ? lookupCatalogEntry(model)?.context_window : undefined;
  const resolved = catalogWindow ?? CONTEXT_WINDOW_DEFAULT;
  if (totalInput != null && totalInput > resolved) {
    // max() so a >1M catalog window (e.g. gpt-5.4's 1.05M) is never downgraded.
    return Math.max(CONTEXT_WINDOW_1M, resolved);
  }
  return resolved;
}

/**
 * Compute a token threshold as a percentage of the model's context window.
 */
export function getContextThreshold(model: string | undefined, percent: number): number {
  return Math.round(getContextWindowSize(model) * percent);
}

// ── Provider resolution ──

/**
 * Resolve the provider config + adapter for a given ModelConfig.
 * Falls back to Bedrock from legacy config when no explicit provider is set.
 *
 * Automatically determines:
 * - betas: 1M context beta (from catalog context_window) + interleaved thinking beta
 * - thinking: adaptive/enabled based on catalog compat
 * - maxTokens: from catalog max_tokens (not hardcoded 4096)
 */
async function resolveForCall(config?: ModelConfig) {
  const fullConfig = await getConfig();
  const providerName = config?.provider ?? resolveMainProviderName(fullConfig);

  // Build providers map: auto-detected (env) + explicit config.providers overlay
  const hasExplicitProviders = fullConfig.providers && Object.keys(fullConfig.providers).length > 0;
  let providers = hasExplicitProviders
    ? buildProviderMap(fullConfig.providers, fullConfig)
    : synthesizeFromLegacy(fullConfig);

  // Resolve the provider
  const resolved = resolveProvider(providerName, providers);

  // Apply region override from ModelConfig (legacy compat)
  if (config?.region && !resolved.config.region) {
    resolved.config = { ...resolved.config, region: config.region };
  }

  let model = config?.model ?? fullConfig.agent?.main_model ?? DEFAULT_MODEL;
  const mainModel = fullConfig.agent?.main_model;
  if (mainModel && model !== mainModel && isLocalModelProvider(resolved.config)) {
    model = await localModelOrMain(resolved.config, model, mainModel, ({ wanted, main, base }) => {
      log.agent.warn(`model: ${base} has no model "${wanted}", so Walnut's calls for it use the main model "${main}"`
        + (resolved.config.api === 'ollama' && !/claude/i.test(wanted) ? ` until you run \`ollama pull ${wanted}\`` : ''), { provider: providerName });
    });
  }
  const catalogEntry = lookupCatalogEntry(model, providerName);

  // Build betas array from catalog capabilities
  const betas: string[] = [];

  // 1M context beta — driven by catalog context_window, not [1m] suffix.
  // Guard is bedrock/anthropic only: other providers (OpenRouter, Gemini) have native 1M support without beta headers.
  // native_1m models (Opus 5+) get 1M by default with no beta — skip the flag.
  if (catalogEntry?.context_window && catalogEntry.context_window >= 1_000_000
      && !catalogEntry.compat?.native_1m
      && ['bedrock', 'anthropic'].includes(providerName)) {
    betas.push(BETA_CONTEXT_1M);
  }

  // NB: the 1h extended prompt-cache TTL (`cache_control.ttl:'1h'`) is GA on Bedrock
  // and the Claude API — it needs NO beta header. We verified empirically (skill-e2e,
  // real Bedrock) that sending `extended-cache-ttl-2025-04-11` returns
  // `400 invalid beta flag`, so we deliberately do NOT add it. The ttl marker flows
  // through cache_control verbatim. (See EXTENDED_CACHE_TTL_BETA in defaults.ts.)

  // max_tokens: caller override > catalog > default
  const maxTokens = config?.maxTokens ?? catalogEntry?.max_tokens ?? DEFAULT_MAX_TOKENS;

  // Thinking config — from catalog compat.
  let thinking: ThinkingConfig | undefined;
  if (catalogEntry?.compat?.thinks_by_default && maxTokens <= MIN_THINKING_BUDGET && !config?.keepThinking) {
    // A short call has no room to think, and this model thinks unless told not
    // to: it spent a background summary's whole budget thinking and returned no
    // text (2026-10-21, project summaries failed 2 of 3 times on Haiku 5.5).
    // Only for models known to accept `disabled`: Opus 5.5 and Sonnet 5.5 answer 400.
    // A call that says keepThinking sends no thinking field: the model thinks as it does by default.
    thinking = { type: 'disabled' };
  } else if (catalogEntry?.compat?.thinking_format === 'anthropic') {
    if (catalogEntry.compat.supports_adaptive) {
      // display:'summarized' — Opus 4.7/4.8+ default to 'omitted' (empty thinking
      // text, signature only). Requesting summarized restores visible thinking;
      // full thinking tokens are billed either way.
      thinking = { type: 'adaptive', display: 'summarized' };
    } else {
      const budget = Math.min((catalogEntry.max_tokens ?? 64_000) - 1, 64_000);
      thinking = { type: 'enabled', budget_tokens: budget };
    }
    betas.push(INTERLEAVED_THINKING_BETA);
  }

  // Resolve API model ID: catalog model_id (for variants like -1m) or the user-facing ID
  const apiModel = catalogEntry?.model_id ?? model;

  return {
    ...resolved,
    providerName,
    model: apiModel,
    maxTokens,
    ...(betas.length && { betas }),
    ...(thinking && { thinking }),
  };
}

// ── Usage accounting ──

/** Who a call is spent for. Set it only when the caller does not record the
 *  call's usage itself, or the call is counted twice. */
export interface CallUsage {
  source: UsageSource;
  agentId?: string;
  taskId?: string;
  sessionId?: string;
}

/** Record one usage row off the caller's path: never throws, never delays the result. */
function recordCallUsage(usage: CallUsage | undefined, result: ModelResult, model: string, startedAt: number): void {
  if (!usage || !result.usage) return;
  const stats = result.usage;
  const durationMs = Date.now() - startedAt;
  void import('../core/usage/index.js')
    .then(({ usageTracker }) => {
      usageTracker.record({
        source: usage.source,
        model: stats.model ?? model,
        input_tokens: stats.input_tokens,
        output_tokens: stats.output_tokens,
        cache_creation_input_tokens: stats.cache_creation_input_tokens,
        cache_read_input_tokens: stats.cache_read_input_tokens,
        duration_ms: durationMs,
        ...(usage.agentId && { agentId: usage.agentId }),
        ...(usage.taskId && { taskId: usage.taskId }),
        ...(usage.sessionId && { sessionId: usage.sessionId }),
      });
    })
    .catch((err: unknown) => {
      log.usage.debug('model call usage not recorded', {
        source: usage.source, error: err instanceof Error ? err.message : String(err),
      });
    });
}

// ── Public API (unchanged signatures) ──

/**
 * Send a message and return the full response.
 * Dispatches to the appropriate protocol adapter based on provider config.
 */
export async function sendMessage(opts: {
  system: string | TextBlockParam[];
  messages: MessageParam[];
  tools?: Tool[];
  config?: ModelConfig;
  signal?: AbortSignal;
  /** `background` for a helper nobody waits on (AdapterCallOptions.purpose). */
  purpose?: CallPurpose;
  /** `send` to have the model see the messages' pictures on every provider (AdapterCallOptions.images). */
  images?: 'send';
  /** One turn whose prompt holds everything: no memory files, MCP servers or cache write (AdapterCallOptions.selfContained). */
  selfContained?: boolean;
  /** Record the call in the usage table under this feature (CallUsage). */
  usage?: CallUsage;
}): Promise<ModelResult> {
  const callWith = async (r: Awaited<ReturnType<typeof resolveForCall>>, verbatim = false): Promise<ModelResult> => {
    const startedAt = Date.now();
    const result = await refusalAsResult(() => r.adapter.sendMessage({
      providerConfig: r.config, model: r.model, maxTokens: r.maxTokens,
      system: opts.system, messages: opts.messages, tools: opts.tools,
      signal: opts.signal, betas: r.betas, thinking: r.thinking, purpose: opts.purpose,
      ...(opts.images ? { images: opts.images } : {}),
      ...(opts.selfContained ? { selfContained: true } : {}),
      ...(verbatim ? { modelVerbatim: true } : {}),
    }));
    recordCallUsage(opts.usage, result, r.model, startedAt);
    return result;
  };
  const first = await resolveForCall(opts.config);
  const result = await callWith(first);
  if (!isRefusal(result) || result.aborted) return result;
  // Refused by the model's safeguards: the same call on the next model family (refusal-fallback.ts).
  const { rows, verbatim } = await fallbackRows(first.config.api, first.providerName, getModelsForProvider(first.providerName, first.config.models));
  return askAgainOnRefusal(result, first.model, rows, verbatim, async (modelId, asIs) => {
    const next = await resolveForCall({ ...opts.config, model: modelId });
    // A menu value goes as it is, never as a catalog's id for it.
    return callWith(asIs ? { ...next, model: modelId } : next, asIs);
  }, opts.signal);
}

/**
 * Send a message using streaming.
 * Fires onTextDelta with each text chunk as it arrives.
 * Dispatches to the appropriate protocol adapter based on provider config.
 */
export async function sendMessageStream(opts: {
  system: string | TextBlockParam[];
  messages: MessageParam[];
  tools?: Tool[];
  config?: ModelConfig;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  purpose?: CallPurpose;
  /** Record the call in the usage table under this feature (CallUsage). */
  usage?: CallUsage;
}): Promise<ModelResult> {
  const { adapter, config: providerConfig, model, maxTokens, betas, thinking } = await resolveForCall(opts.config);

  const startedAt = Date.now();
  const result = await adapter.sendMessageStream({
    providerConfig, model, maxTokens,
    system: opts.system, messages: opts.messages, tools: opts.tools,
    signal: opts.signal, onTextDelta: opts.onTextDelta, betas, thinking, purpose: opts.purpose,
  });
  recordCallUsage(opts.usage, result, model, startedAt);
  return result;
}

/**
 * Reset all cached adapter clients (useful for testing or config changes).
 */
export function resetClient(): void {
  resetAllAdapters();
}
