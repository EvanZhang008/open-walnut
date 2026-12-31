/**
 * The node that holds a thread hears when another node writes it (any task writes any thread,
 * 2026-12-19; review round 1: "the holder is never told"): one line riding its next message, never a
 * wake, one per thread (a newer write replaces a line not read yet). It says who wrote, which thread,
 * and what changed: its state, a close with its reason, a merge, its words. The card line door
 * (card-line-below.ts) and the thread_update door (routes/org-threads-v1.ts, thread-elsewhere.ts)
 * call it after their write; nothing here writes a thread.
 */
import { log } from '../../logging/index.js';
import type { OrgThread } from './threads-model.js';
import { clipTo } from './thread-answer-max.js';
import { cardSays } from './thread-said.js';

/** Each of the notice's words on one line, cut as the store cuts a question it quotes. */
const WORDS_MAX = 120;
const cut = (s: string): string => clipTo(s.replace(/\s+/g, ' '), WORDS_MAX);

/** The ride's key: one item per thread of the holder. */
export const holderToldKey = (threadId: string): string => `thread-written:${threadId}`;

/**
 * The line the holder reads, or null when the write changed nothing it would see. `merged`: the
 * thread went into that one. Pure.
 */
export function holderToldWords(writer: { id: string; title?: string }, before: Pick<OrgThread, 'id' | 'title' | 'state' | 'reply' | 'latest' | 'closed'>, after: Pick<OrgThread, 'state' | 'reply' | 'latest' | 'closed'> | undefined, merged?: string): string | null {
  const what: string[] = [];
  if (merged) what.push(`merged it into ${merged}`);
  else if (after?.closed && !before.closed) what.push(`closed it${after.closed.why ? `: ${cut(after.closed.why)}` : after.closed.quoted ? ' on his own words' : ''}`);
  else if (after && after.state !== before.state) what.push(`set it ${after.state === 'pending' ? 'waiting' : after.state}`);
  const says = after && cardSays(after)?.text;
  if (!merged && says?.trim() && says !== cardSays(before)?.text) what.push(`its summary now: "${cut(says)}"`);
  if (after && !merged && after.latest !== before.latest && after.latest?.trim()) what.push(`its TL;DR now: "${cut(after.latest)}"`);
  if (!what.length) return null;
  const who = writer.title ? `Task "${cut(writer.title)}" (${writer.id})` : `Task ${writer.id}`;
  return `- ${who} wrote your thread ${before.id} "${cut(before.title)}": ${what.join('; ')}. Read it with thread_get {"id":"${before.id}"} before your next line on it.`;
}

/** Tell `node` that task `writer` wrote its thread (see the header). Never throws; false when nothing was told. */
export async function tellHolder(node: string, writer: string, before: OrgThread | undefined, after: OrgThread | undefined, merged?: string): Promise<boolean> {
  if (!before || node === writer) return false;
  try {
    const [{ leadSession }, { rideLine }, { listTasksByIds }] = await Promise.all([import('./org-store.js'), import('../sessions/status-riding.js'), import('../task-manager.js')]);
    const title = (await listTasksByIds([writer]).catch(() => []))[0]?.title;
    const line = holderToldWords({ id: writer, ...(title ? { title } : {}) }, before, after, merged);
    if (!line) return false;
    const s = await leadSession(node);
    if (!s) return false;
    // It asks a step: read the card before the next line on it.
    return rideLine(s.claudeSessionId, holderToldKey(before.id), line, undefined, undefined, undefined, undefined, true);
  } catch (err) {
    log.task.warn('org threads: the holder of a thread another task wrote was not told', { node, writer, threadId: before.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
