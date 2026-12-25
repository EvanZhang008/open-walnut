/**
 * Walnut's one way to the fast model for its reads of thread cards, for each of them:
 *   propose  which of a node's cards may be one matter told in other words (thread-audit-meaning.ts,
 *            read by the Organize key's merge action);
 *   join     at a turn end no Stop check read, whether a thread his message opened for now is the
 *            subject of an open one (thread-for-now.ts, experiment threads_one_matter);
 *   whole    whether a card that asks him carries everything it refers to (card-whole.ts): at a
 *            write it waits on, so it brings its own budget of a few seconds;
 *   confirm  the second read of a gap the whole read named under threads_card_full: does he need it
 *            written out (card-full-confirm.ts), inside what is left of that read's budget;
 *   kind     beside the whole read of a card handed to him with a kind of his named (needs_his_kinds_only): is it
 *            really his, the agent's own, or the agent's own with only his press left (card-kind-read.ts);
 *   words    beside it: does the step send words in his name, and are they on the card with their link (the same);
 *   matter   the judge's own read of a card being made against the open cards of its matter
 *            (thread-one-matter-check.ts, experiment threads_card_check), under a deadline of its own.
 *   file     a thread just opened, read against the node's open threads for the one it came out of
 *            (thread-layers-auto.ts, experiment threads_layers_auto), under a deadline of its own;
 *   group    a node's open threads read once as a set for threads of one matter (the same);
 *   compact  the combined words of several replies he has not read on one thread (thread-compact-run.ts,
 *            experiment threads_compact): with no answer the newest reply's own words stand in;
 *   organize-close  the Organize key's close action: which of the threads the rule may close stay open
 *            (organize/close.action.ts, experiment threads_organize): with no answer the rule alone decides;
 *   organize-merge  the Organize key's merge action: how sure two cards are one subject, why, and what he
 *            keeps (organize/merge.action.ts): with no answer nothing is proposed.
 *   describe  a thread's description, written as a task's (thread-describe.ts): with no answer it stays as it is.
 *   unfinished  whether a merged or closed thread still held something not finished (thread-unfinished.ts): a count,
 *            with no answer the thread is counted unread.
 * Each read has its own test seam; a read with none makes no call under a test run or while
 * background AI is off (callFastModel refuses there too). A call that fails or times out answers
 * null: the check goes on without it. Once a leader switch's stop began (lib/leader-clocks.ts), no
 * read starts, seam or not: every writer that acts on a read's answer finds none and writes nothing
 * more into the switch's final batch (2026-12-02 review: a sweep in flight read node after node).
 */
import crypto from 'node:crypto';
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js';
import type { UsageSource } from '../usage/types.js';

/** The usage source of these reads (an older release also sent the thread check's notes under it). */
const THREAD_AUDIT_SOURCE = 'thread-audit';
/** A read's budget on a direct call (a CLI or a local model gets more: fastCallBudgetMs). */
const DIRECT_MS = 30_000;

export type AuditRead = 'propose' | 'join' | 'whole' | 'confirm' | 'ask' | 'words' | 'matter' | 'file' | 'group' | 'compact' | 'organize-close' | 'organize-merge' | 'describe' | 'unfinished';
/** `call`: what the read asked of the model beside its words (a test reads it to see the read's own cap went out). */
type Seam = (input: string, call?: { maxTokens?: number }) => Promise<string>;
const seams: Partial<Record<AuditRead, Seam>> = {};

/** Test seam: one read's answer, or null to clear it. */
export function setAuditReadOverride(read: AuditRead, fn: Seam | null): void {
  if (fn) seams[read] = fn; else delete seams[read];
}

/**
 * Whether each call of `read` starts a `claude -p` process here (fast-model-call.ts fastReadSpawns):
 * never a test's seam. A read that could ask in several calls side by side makes one then.
 */
export async function auditReadSpawns(read: AuditRead): Promise<boolean> {
  if (seams[read]) return false;
  return (await import('../fast-model-call.js')).fastReadSpawns().catch(() => false);
}

/** A fresh marker line around untrusted card text in one prompt. */
export const newMarker = (): string => `<<${crypto.randomBytes(8).toString('hex')}>>`;

/**
 * One read: its answer's text (null with no answer), whether a call was made, and how long it took.
 * Never throws.
 */
/**
 * Why a read has no answer: a leader switch's stop, a server that may not call a model (a test run,
 * background AI off), no time left before its caller stops waiting, its cap reached, or the call failed.
 */
export type AuditMiss = 'stopped' | 'barred' | 'no_time' | 'timeout' | 'failed';

export async function auditRead(read: AuditRead, c: { system: string; input: string; taskId: string; maxTokens?: number; directMs?: number; capMs?: number; source?: UsageSource; model?: string }): Promise<{ text: string | null; called: boolean; ms: number; miss?: AuditMiss }> {
  if (homeWritesStopped()) return { text: null, called: false, ms: 0, miss: 'stopped' };
  const seam = seams[read];
  if (!seam) {
    const [{ ambientTestRun }, { backgroundAiDisabled }] = await Promise.all([import('../test-run.js'), import('../cheap-model.js')]);
    if (ambientTestRun() || backgroundAiDisabled()) return { text: null, called: false, ms: 0, miss: 'barred' };
  }
  const { callFastModel, fitToCaller } = await import('../fast-model-call.js');
  // A read a write waits on (it carries a cap) never outlasts its caller (fitToCaller): with no time
  // left for an answer it makes no call. A read with no cap is background work and keeps its budget.
  const cap = c.capMs ? fitToCaller(c.capMs) : Infinity;
  if (cap === null) {
    log.task.debug('thread audit: no time left before the caller stops waiting, the check goes on without the read', { taskId: c.taskId, read });
    return { text: null, called: false, ms: 0, miss: 'no_time' };
  }
  const started = Date.now();
  let timer: AwakeTimer | undefined;
  try {
    const call = seam ? seam(c.input, { ...(c.maxTokens ? { maxTokens: c.maxTokens } : {}) }) : (async () => (await callFastModel({
      system: c.system, input: c.input, source: c.source ?? THREAD_AUDIT_SOURCE, read, taskId: c.taskId, directMs: c.directMs ?? DIRECT_MS, ...(c.maxTokens ? { maxTokens: c.maxTokens } : {}),
      ...(c.capMs ? { capMs: c.capMs } : {}), ...(c.model ? { model: c.model } : {}),
    })).text)();
    // A read a write waits on gives up at its cap (or its caller's deadline) on every channel, a test's seam included.
    const text = Number.isFinite(cap) ? await Promise.race([call, new Promise<never>((_, reject) => { timer = setAwakeTimeout(() => reject(new Error('the read timed out')), cap).unref(); })]) : await call;
    return { text, called: true, ms: Date.now() - started };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.task.debug('thread audit: no answer from the model, the check goes on without it', { taskId: c.taskId, read, error });
    return { text: null, called: true, ms: Date.now() - started, miss: /timeout/i.test(err instanceof Error ? err.name : '') || /timed out|in time|within \d|timeout|abort/i.test(error) ? 'timeout' : 'failed' };
  } finally {
    timer?.clear();
  }
}

/** No third read starts with less than this left of the deadline: no answer could come back in time. */
const THIRD_MIN_MS = 1_000;

/**
 * A unanimous read (2026-12-02, the coordinator after the measurement: a wrong placement must not
 * happen in any run), for what Walnut does to his threads by itself, grouping and merging: the model
 * asked twice at once, and only when those two agree on a change a third time, inside what is left of
 * the same deadline; only what all three agree on stands (`agree`). The third call is paid only for a
 * candidate (`none`: the two agree on no change). `agreed` is null when any answer needed was missing
 * (failed, late, unreadable): nothing is changed. `input` gets a fresh marker for each read.
 */
export async function unanimousRead<A>(read: AuditRead, input: (marker: string) => string, parse: (text: string | null) => A | null | undefined, agree: (x: A, y: A) => A, none: (a: A) => boolean, c: { system: string; taskId: string; maxTokens?: number; capMs: number }): Promise<{ agreed: A | null; ms: number; called: boolean; calls: number }> {
  const started = Date.now();
  const ask = (capMs: number) => auditRead(read, { ...c, input: input(newMarker()), capMs });
  const two = await Promise.all([ask(c.capMs), ask(c.capMs)]);
  const called = two.some((r) => r.called);
  const [a, b] = two.map((r) => parse(r.text));
  if (a == null || b == null) return { agreed: null, ms: Date.now() - started, called, calls: 2 };
  const ab = agree(a, b);
  if (none(ab)) return { agreed: ab, ms: Date.now() - started, called, calls: 2 };
  const left = c.capMs - (Date.now() - started);
  if (left < THIRD_MIN_MS) return { agreed: null, ms: Date.now() - started, called, calls: 2 };
  const third = parse((await ask(left)).text);
  return { agreed: third == null ? null : agree(ab, third), ms: Date.now() - started, called, calls: 3 };
}
