/**
 * Replies the turn-end reply-language check sent back to be written again
 * (src/core/sessions/reply-sent-back.ts), per session, by message id. The reply
 * streamed while it was written; once `session:reply-sent-back` names it, no
 * chat draws it again: the render filter hides its text blocks
 * (render-filter.ts `sentBackMsgIds`), the rewrite streams as a new message, and
 * the saved history has no row for it (its words sit only in the developer's
 * fold of the rewrite). 2026-12-02, CEO for the user: when the reply is held, he
 * sees nothing of it.
 *
 * One browser-wide copy, fed by ONE subscription (session-cache.ts
 * registerGlobalListeners), so an offscreen session's column hides it too when
 * it opens. Streaming blocks stay append-only: nothing is deleted here.
 */
import { useSyncExternalStore } from 'react';
import type { StreamingBlock } from '@/stream/stream-reducer';
import { judgeAgainAt, liveReplyVerdict, stepMissesScript, type LiveVerdict } from '../../../src/lib/reply-language-live';
import type { Script } from '../../../src/lib/reply-language';
import { stepTranslation } from './step-translate';

/** Sessions remembered; a held reply only matters while its turn's blocks are held. */
const MAX_SESSIONS = 200;
/** Ids per session: a turn holds a reply at most twice (STOP_MAX_HOLDS). */
const MAX_IDS = 50;
const EMPTY: ReadonlySet<string> = new Set();

const bySession = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();

/** `session:reply-sent-back` → remember its message ids. */
export function noteSentBack(data: unknown): void {
  const d = data as { sessionId?: unknown; msgIds?: unknown } | null;
  if (!d || typeof d.sessionId !== 'string' || !d.sessionId || !Array.isArray(d.msgIds)) return;
  const ids = d.msgIds.filter((id): id is string => typeof id === 'string' && !!id);
  if (ids.length === 0) return;
  const prev = bySession.get(d.sessionId) ?? EMPTY;
  if (ids.every((id) => prev.has(id))) return;
  const next = [...prev, ...ids];
  bySession.delete(d.sessionId);
  bySession.set(d.sessionId, new Set(next.slice(-MAX_IDS)));
  while (bySession.size > MAX_SESSIONS) bySession.delete(bySession.keys().next().value as string);
  for (const fn of listeners) fn();
}

/** The session's sent-back message ids (the same Set until one is added). */
export function sentBackMsgIdsOf(sessionId: string | null | undefined): ReadonlySet<string> {
  return (sessionId && bySession.get(sessionId)) || EMPTY;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The session's sent-back message ids, live. */
export function useSentBackMsgIds(sessionId: string | null | undefined): ReadonlySet<string> {
  const get = () => sentBackMsgIdsOf(sessionId);
  return useSyncExternalStore(subscribe, get, get);
}

/** Indices of the main-lane text blocks of a sent-back reply. */
export function sentBackBlockIndices(blocks: readonly StreamingBlock[], msgIds: ReadonlySet<string>): Set<number> {
  const out = new Set<number>();
  if (msgIds.size === 0) return out;
  blocks.forEach((b, i) => {
    if (b.type === 'text' && !b.parentToolUseId && b.msgId && msgIds.has(b.msgId)) out.add(i);
  });
  return out;
}

/** `hidden` with every sent-back text block added; the same Set when none is missing. */
export function withSentBackHidden(hidden: Set<number>, blocks: readonly StreamingBlock[], msgIds: ReadonlySet<string>): Set<number> {
  const add = [...sentBackBlockIndices(blocks, msgIds)].filter((i) => !hidden.has(i));
  if (add.length === 0) return hidden;
  const out = new Set(hidden);
  for (const i of add) out.add(i);
  return out;
}

/** Test seam: forget every held reply. */
export function resetSentBack(): void {
  bySession.clear();
  for (const fn of listeners) fn();
}

/** Whether a history row is a progress line in another language: its message goes on to tool calls, its words miss `script`. */
function offLanguageStepRow(r: { role: string; text?: string; tools?: readonly unknown[] }, script: Script | null | undefined): boolean {
  return r.role === 'assistant' && !!r.tools?.length && !!r.text && stepMissesScript(r.text, script);
}

/**
 * History rows without a sent-back reply: a history read that came after the CLI wrote the reply and
 * before it wrote the note (the hook runs between them) has the reply as a row of its own. A row with
 * steps keeps them, its words gone. With `script`, a progress line in another language (the words of
 * a message that goes on to tool calls, stepMissesScript) loses its words the same way: the user's
 * Reply language setting names the progress lines too. The same array when nothing matches.
 */
export function withoutSentBackRows<T extends { role: string; msgId?: string; text?: string; tools?: readonly unknown[] }>(rows: T[], msgIds: ReadonlySet<string>, script?: Script | null): T[] {
  const sent = (r: T) => r.role === 'assistant' && !!r.msgId && msgIds.has(r.msgId);
  if (!rows.some((r) => sent(r) || offLanguageStepRow(r, script))) return rows;
  const out: T[] = [];
  for (const r of rows) {
    if (sent(r)) { if (r.tools?.length) out.push({ ...r, text: '' }); continue; }
    // Drawn translated once its translation is here (stream/step-translate.ts), '' until then.
    out.push(offLanguageStepRow(r, script) ? { ...r, text: stepTranslation(r.text!) ?? '' } : r);
  }
  return out;
}

/** The last verdicts by message id, so a long reply is not counted again on every increment. */
const verdicts = new Map<string, { len: number; verdict: LiveVerdict }>();

function verdictOf(msgId: string | undefined, content: string, script: Script): LiveVerdict {
  const seen = msgId ? verdicts.get(msgId) : undefined;
  if (seen && seen.verdict !== 'wait' && content.length < judgeAgainAt(seen.len)) return seen.verdict;
  const verdict = liveReplyVerdict(content, script);
  if (msgId) {
    verdicts.delete(msgId);
    verdicts.set(msgId, { len: content.length, verdict });
    while (verdicts.size > MAX_IDS) verdicts.delete(verdicts.keys().next().value as string);
  }
  return verdict;
}

/** Progress lines judged, by message id and length: a turn's earlier steps are not counted again on every increment. */
const steps = new Map<string, { len: number; miss: boolean }>();

function stepMisses(msgId: string | undefined, content: string, script: Script): boolean {
  const seen = msgId ? steps.get(msgId) : undefined;
  if (seen && seen.len === content.length) return seen.miss;
  const miss = stepMissesScript(content, script);
  if (msgId) {
    steps.delete(msgId);
    steps.set(msgId, { len: content.length, miss });
    while (steps.size > MAX_IDS * 4) steps.delete(steps.keys().next().value as string);
  }
  return miss;
}

/** Blocks that say nothing about the reply before them: a notice, thinking. */
const PASS_OVER = new Set(['system', 'thinking']);

/**
 * The replies held for their language (src/lib/reply-language-live.ts), as main-lane text blocks:
 *   - the last one while the turn streams (a line the person sent since may follow it), when its
 *     words are not known to read in the user's language yet: the turn-end check may send it back,
 *     so it is not drawn until a tool follows it or the turn ends (then it stays);
 *   - one that does not read in his language followed by another message with no tool and no line
 *     of his between: the turn went on after it, which only a Stop hold does (it was sent back even
 *     when the `session:reply-sent-back` event did not reach this page);
 *   - a progress line a tool call follows, in another language (stepMissesScript): no check
 *     rewrites it, and his setting names the progress lines too.
 * Their indices and message ids.
 */
export function heldReplies(blocks: readonly StreamingBlock[], isStreaming: boolean, script: Script | null): Array<{ index: number; msgId?: string }> {
  const out: Array<{ index: number; msgId?: string }> = [];
  if (!script) return out;
  const main: number[] = [];
  blocks.forEach((b, i) => { if (!(b as { parentToolUseId?: string }).parentToolUseId && !PASS_OVER.has(b.type)) main.push(i); });
  // From the end: whether only the person's lines come after, and the next block.
  let tail = true;
  for (let k = main.length - 1; k >= 0; k--) {
    const b = blocks[main[k]!]!;
    const next = k + 1 < main.length ? blocks[main[k + 1]!]! : null;
    // The step a progress line leads to: a line the person sent mid-turn is passed over.
    let s = k + 1;
    while (s < main.length && blocks[main[s]!]!.type === 'user_line') s++;
    const step = s < main.length ? blocks[main[s]!]!.type : null;
    if (b.type === 'text') {
      const held = tail
        ? isStreaming && verdictOf(b.msgId, b.content, script) !== 'show'
        // A progress line (a tool follows it) in another language: never drawn (stepMissesScript).
        : (step === 'tool_call' || step === 'permission')
          ? stepMisses(b.msgId, b.content, script)
          : next!.type === 'text' && next!.msgId !== b.msgId && verdictOf(b.msgId, b.content, script) === 'hold';
      if (held) out.unshift({ index: main[k]!, ...(b.msgId ? { msgId: b.msgId } : {}) });
    }
    if (b.type !== 'user_line') tail = false;
  }
  return out;
}

/** `ids` with the held replies' message ids added; the same Set when none is new. */
export function withHeldTailId(ids: ReadonlySet<string>, held: ReadonlyArray<{ msgId?: string }>): ReadonlySet<string> {
  const add = held.map((h) => h.msgId).filter((id): id is string => !!id && !ids.has(id));
  if (add.length === 0) return ids;
  return new Set([...ids, ...add]);
}

/** `hidden` with the held replies' blocks added; the same Set when none is new. */
export function withHeldTailHidden(hidden: Set<number>, held: ReadonlyArray<{ index: number }>): Set<number> {
  const add = held.filter((h) => !hidden.has(h.index));
  if (add.length === 0) return hidden;
  const out = new Set(hidden);
  for (const h of add) out.add(h.index);
  return out;
}
