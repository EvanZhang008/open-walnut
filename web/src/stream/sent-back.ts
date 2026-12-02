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

/**
 * History rows without a sent-back reply: a history read that came after the CLI wrote the reply and
 * before it wrote the note (the hook runs between them) has the reply as a row of its own. A row with
 * steps keeps them, its words gone. The same array when nothing matches.
 */
export function withoutSentBackRows<T extends { role: string; msgId?: string; text?: string; tools?: readonly unknown[] }>(rows: T[], msgIds: ReadonlySet<string>): T[] {
  if (msgIds.size === 0 || !rows.some((r) => r.role === 'assistant' && !!r.msgId && msgIds.has(r.msgId))) return rows;
  const out: T[] = [];
  for (const r of rows) {
    if (r.role !== 'assistant' || !r.msgId || !msgIds.has(r.msgId)) { out.push(r); continue; }
    if (r.tools?.length) out.push({ ...r, text: '' });
  }
  return out;
}
