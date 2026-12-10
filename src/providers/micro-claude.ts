/**
 * Micro Claude — the "minimum Claude Code" pattern (user decision 2026-08-28).
 *
 * When a feature needs a quick model turn, run it on Claude Code itself, NOT
 * a hand-rolled API loop: the CLI already owns credentials (subscription or
 * whatever the user configured), so features built on it need zero extra auth
 * setup. What makes it cheap enough for utility work is stripping everything
 * unnecessary — this wrapper pins that combo so callers can't forget half of
 * it:
 *
 *   - `slim` preset (inline-subagent): REPLACED system prompt, --bare, no
 *     settings/CLAUDE.md chain, neutral tmpdir cwd. Measured: a stock child
 *     carries ~32.5k tokens of prefix into EVERY model round; slim is ~3.6k
 *     with Bash, 133 tokens with no tools.
 *   - tools default to NONE — pass ['Bash'] only if the child genuinely needs
 *     a shell. Every enabled tool adds its manual to the per-round prefix.
 *   - the walnut-utility entrypoint marker rides along automatically, so
 *     these children never appear in the session-import scan.
 *   - `onBlock` exposes the child's stream (text / tool_call) for live
 *     progress UI.
 *
 * First consumer: the ✦ AI task-search lane (core/task-search-agent.ts).
 * The in-process alternative (agent/micro-agent.ts) stays for callers that
 * explicitly want no subprocess, but micro-Claude is the default pattern.
 */

import { randomUUID } from 'node:crypto';
import { runInlineSubagent } from './inline-subagent.js';
import { runWarmMicroClaude, resolvedTmpdir } from './micro-claude-warm.js';
import type { StreamingBlock } from './claude-stream-parser.js';

export interface MicroClaudeOptions {
  /** Small, caller-owned system prompt — REPLACES the CLI's own. */
  system: string;
  prompt: string;
  /** CLI model name (sonnet/haiku/opus or a full id). Default: sonnet. */
  model?: string;
  /** --effort level; unset = the CLI's own default for the model. */
  effort?: string;
  timeoutMs?: number;
  /** CLI tool names to keep. Default NONE — each tool manual costs prefix
   *  tokens in every round. ['Bash'] covers most utility children. */
  tools?: string[];
  /** Extended thinking for the child. Default FALSE — a utility child answers
   *  a fixed contract, and thinking costs 3-6s per model round (profiled on
   *  the search lane). Pass true only when the task genuinely needs it.
   *  Ignored on the warm path (warm children are always thinking-off). */
  thinking?: boolean;
  /** Ride the pre-booted child pool (micro-claude-warm.ts): saves the
   *  ~2-2.5s CLI boot when a pooled child is available (POC: 4.6s → 2.0s
   *  send→result). */
  warm?: boolean;
  /** Warm path: the pool evicts this child last (AI search keeps its slot). */
  keepWarm?: boolean;
  /** Live stream mirror (text / tool_call blocks) for progress UI. */
  onBlock?: (block: StreamingBlock) => void;
  /** Answer text as it is written. Warm path only (it asks the CLI for partial messages). */
  onTextDelta?: (text: string) => void;
  /** For event correlation; defaults to a fresh micro-claude-<uuid>. */
  toolUseId?: string;
  /** The caller gave up: no further model is asked after a refusal. */
  signal?: AbortSignal;
}

export interface MicroClaudeResult {
  response: string;
  costUsd?: number;
  durationMs: number;
  /**
   * The child's own claude session id and the cwd it ran in — a micro-Claude
   * run is a REAL Claude Code session (transcript on disk, `--resume` works
   * from that cwd), so a caller can adopt the finished conversation instead of
   * starting a fresh agent on the same question. Absent when the child died
   * before its init line.
   */
  sessionId?: string;
  cwd?: string;
}

const DEFAULT_MODEL = 'sonnet';
const DEFAULT_TIMEOUT_MS = 60_000;

type OnceResult = MicroClaudeResult & { refused?: 'reply' | 'result' | 'classifier' };

/**
 * Run one slim claude -p turn. Throws on a failed/killed child. A turn the model's safeguards refuse, or
 * whose response the safety classifier stopped part way, is asked again on the next model family of this
 * machine's Claude Code menu, as sendMessage does (model/refusal-fallback.ts; 2026-12-10: Walnut's own
 * calls outside sendMessage had no fallback). Every family refused: ModelRefusedError, or a stopped
 * response's own answer when it had one.
 */
export async function runMicroClaude(opts: MicroClaudeOptions): Promise<MicroClaudeResult> {
  const first = await runOnce(opts);
  if (!first.refused) return answerOf(first);
  const { fallbackRows, ModelRefusedError } = await import('../model/refusal-fallback.js');
  const { modelFamilyOf, pickFallbackModel } = await import('../core/sessions/safeguard-stop.js');
  const { log } = await import('../logging/index.js');
  const { rows } = await fallbackRows('claude-cli', '', []);
  let ranOn = opts.model ?? DEFAULT_MODEL;
  let family = modelFamilyOf(ranOn);
  const tried = [ranOn];
  const families: string[] = [];
  let last = first;
  for (;;) {
    if (family) families.push(family);
    const next = pickFallbackModel(rows, { id: ranOn, family }, families);
    if (!next) break;
    if (opts.signal?.aborted) throw Object.assign(new Error('micro-claude: stopped by its caller'), { name: 'AbortError' });
    log.agent.info('micro-claude refused by the safeguards: asked again on the next model', { refused: ranOn, how: last.refused, next: next.row.id });
    tried.push(next.row.id);
    ranOn = next.row.id;
    family = next.family;
    let r: OnceResult;
    // A model this account cannot run is skipped, never the end of the chain.
    // No live text from another model: the stopped response's text already went to the listener, and the
    // answer is what this call returns.
    try { r = await runOnce({ ...opts, model: next.row.id, onTextDelta: undefined }); } catch (err) {
      log.agent.warn('micro-claude asked again after a refusal failed: the next model is tried', { model: next.row.id, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (!r.refused) return answerOf(r);
    last = r;
  }
  if (last.refused === 'classifier' && last.response.trim()) return answerOf(last);
  throw new ModelRefusedError(tried);
}

function answerOf(r: OnceResult): MicroClaudeResult {
  const { refused: _r, ...rest } = r;
  return rest;
}

async function runOnce(opts: MicroClaudeOptions): Promise<OnceResult> {
  if (opts.warm) {
    const run = await runWarmMicroClaude({
      system: opts.system,
      model: opts.model ?? DEFAULT_MODEL,
      tools: opts.tools ?? [],
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(opts.keepWarm ? { keepWarm: true } : {}),
      prompt: opts.prompt,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      toolUseId: opts.toolUseId ?? `micro-claude-${randomUUID()}`,
      ...(opts.onBlock ? { onBlock: opts.onBlock } : {}),
      ...(opts.onTextDelta ? { partial: true, onTextDelta: opts.onTextDelta } : {}),
    });
    return {
      response: run.response,
      costUsd: run.costUsd,
      durationMs: run.durationMs,
      ...(run.sessionId ? { sessionId: run.sessionId } : {}),
      ...(run.cwd ? { cwd: run.cwd } : {}),
      ...(run.refused ? { refused: run.refused } : {}),
    };
  }
  const run = await runInlineSubagent({
    prompt: opts.prompt,
    systemPrompt: opts.system,
    model: opts.model ?? DEFAULT_MODEL,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    toolUseId: opts.toolUseId ?? `micro-claude-${randomUUID()}`,
    slim: true,
    thinking: opts.thinking ?? false,
    ...(opts.effort ? { effort: opts.effort } : {}),
    ...(opts.tools && opts.tools.length > 0 ? { tools: opts.tools } : {}),
    ...(opts.onBlock ? { onBlock: opts.onBlock } : {}),
  });
  if (!run.success && !run.refused) throw new Error(run.error ?? 'claude -p exited with an error');
  return {
    // A stopped response's own answer only from a call that ended well: an error text is no answer.
    response: run.refused && (run.refused !== 'classifier' || !run.success) ? '' : run.result,
    ...(run.refused ? { refused: run.refused } : {}),
    costUsd: run.costUsd,
    durationMs: run.durationMs,
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    // `slim: true` above is what puts the child in the neutral tmpdir
    // (inline-subagent's own default), so that is the cwd its transcript is filed
    // under — REALPATH'd, because the CLI resolves the path before encoding it
    // and `/var/folders/…` names a directory it never writes to.
    cwd: resolvedTmpdir(),
  };
}
