/**
 * A one-shot model call the model's safeguards refuse is asked again on the next model family, as a
 * refused session moves (2026-12-07 audit: five reflection judge calls on Opus 5.5 were refused by the
 * cyber safeguards, none tried another model, and two of the user's angry messages went unjudged).
 *
 *   refused (stopReason 'refusal') ──► next family the engine serves (safeguard-stop.ts
 *   pickFallbackModel: Opus, Fable, Sonnet, then another maker's; never one already refused)
 *   ──► the same call on it ──► answered: that answer; refused again: the next family;
 *   none left: ModelRefusedError (an empty refusal is never an answer), or the last refusal's
 *   own text when it had some. A fully refused call costs up to one call per family (six at most),
 *   each bounded by its adapter's own deadline and the caller's signal.
 *
 * A refusal is a result whose stopReason is 'refusal' (the API adapters), or a RefusedCallError (claude-cli).
 * Which models: the claude-cli engine's own menu on this machine (host-model-catalog.ts: its values
 * go to --model as they are, `modelVerbatim`), else the provider's catalog (model-catalog.ts).
 */
import type { ModelResult } from './providers/types.js';
import { log } from '../logging/index.js';
import { modelFamilyOf, pickFallbackModel, type ModelRow } from '../core/sessions/safeguard-stop.js';

/** Every model tried refused the call (or there was no other model to try). */
export class ModelRefusedError extends Error {
  constructor(readonly tried: readonly string[]) {
    super(tried.length > 1
      ? `the model's safeguards refused this call on every model tried (${tried.join(', ')})`
      : `the model's safeguards refused this call on ${tried[0] ?? 'its model'}, and no other model was known to try`);
    this.name = 'ModelRefusedError';
  }
}

/** An adapter's call the safeguards refused (claude-cli: Claude Code's own error reply), thrown as its failure always was. */
export class RefusedCallError extends Error {
  /**
   * `said`: the engine's own words for the refusal, when it gave some. `answer`: what the model wrote after
   * the classifier stopped it part way and Claude Code had it go on: handed back only when no other model answers.
   */
  constructor(message: string, readonly model?: string, readonly said?: string, readonly answer?: string) {
    super(message);
    this.name = 'RefusedCallError';
  }
}

export const isRefusal = (r: ModelResult): boolean => r.stopReason === 'refusal';

/** The call's result, a refusal thrown by the adapter read as a refused result. */
export async function refusalAsResult(call: () => Promise<ModelResult>): Promise<ModelResult> {
  try { return await call(); } catch (err) {
    // No usage: Claude Code reports none for a refused turn, and a row of zero tokens would read as a call.
    if (err instanceof RefusedCallError) {
      const content = err.answer?.trim() ? [{ type: 'text', text: err.answer }] : [];
      return { content, stopReason: 'refusal', ...(err.model ? { refusedOn: err.model } : {}) } as ModelResult;
    }
    throw err;
  }
}

/** One call on the given model: `verbatim` when the id is a row of the engine's own menu. */
export type CallOn = (modelId: string, verbatim: boolean) => Promise<ModelResult>;

/** The models the engine serves, as menu rows, and whether their ids go to it as they are. */
export async function fallbackRows(protocol: string, providerName: string, catalog: ReadonlyArray<{ id: string; label?: string }>): Promise<{ rows: ModelRow[]; verbatim: boolean }> {
  if (protocol === 'claude-cli') {
    // The one-shot CLI runs on this machine (its local daemon): this machine's menu.
    const { getHostModelCatalog } = await import('../core/host-model-catalog.js');
    const menu = await getHostModelCatalog(null).catch(() => null);
    const rows = (menu?.models ?? []).filter((m) => !m.disabled)
      .map((m) => ({ id: m.value, label: m.displayName, ...(m.resolvedModel ? { resolvedModel: m.resolvedModel } : {}) }));
    return { rows, verbatim: true };
  }
  return { rows: catalog.map((m) => ({ id: m.id, ...(m.label ? { label: m.label } : {}) })), verbatim: false };
}

/**
 * After a refused first call: the same call on the next families until one answers. `firstModel` is the
 * model the first call ran on. Throws ModelRefusedError when every one refused and none said anything.
 */
export async function askAgainOnRefusal(first: ModelResult, firstModel: string, rows: ReadonlyArray<ModelRow>, verbatim: boolean, callOn: CallOn, signal?: AbortSignal): Promise<ModelResult> {
  const ranOn = (first as { refusedOn?: string }).refusedOn ?? first.usage?.model ?? firstModel;
  const tried: string[] = [ranOn];
  const families: string[] = [];
  let family = modelFamilyOf(ranOn);
  let last = first;
  for (;;) {
    if (family) families.push(family);
    const next = pickFallbackModel(rows, { id: ranOn, family }, families);
    if (!next) break;
    log.agent.info('model call refused by the safeguards: asked again on the next model', { refused: tried[tried.length - 1], next: next.row.id });
    tried.push(next.row.id);
    family = next.family;
    let r: ModelResult;
    // A model this account cannot run (not enabled, a value the CLI rejects, a timeout) is skipped, never the end
    // of the chain (review of the fallback); a stop by the caller ends it.
    try { r = await callOn(next.row.id, verbatim); } catch (err) {
      if (signal?.aborted || (err as Error)?.name === 'AbortError') throw err;
      log.agent.warn('model call asked again after a refusal failed: the next model is tried', { model: next.row.id, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (!isRefusal(r)) return r;
    last = r;
  }
  log.agent.warn('model call refused by the safeguards on every model tried', { tried });
  const hasText = last.content.some((b) => b.type === 'text' && 'text' in b && (b as { text: string }).text.trim());
  if (hasText) return last;
  throw new ModelRefusedError(tried);
}
