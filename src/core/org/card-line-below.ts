/**
 * A card line for a thread another node holds, whichever node that is (a task below, a lead above, an
 * unrelated task; a moved copy here names the node it moved to), is written there as thread_update by
 * this task would write it (2026-12-18, the user: "anyone can append to task"; 2026-12-19: "every task
 * can change the thread status"): its state, its words as the thread's answer and its latest= as the
 * TL;DR; a close on his words (state done with words); a merge into another thread of the same holder.
 * His message stays in this task's chat. What stays refused is what the store and the line rules
 * refuse for every writer, the holder too: a closed thread, one that waits on his decision, a TL;DR
 * that is no TL;DR, the store's own refusals. A decision line is not written on another node's
 * thread: a decision needs user_kind, which only thread_update carries. An id no node holds is left
 * for the own-thread write, which refuses it (reply-card-decision.ts notOpenReason).
 */
import { writtenByTurn } from './turn-wrote.js';
import { replyPartText } from './reply-part.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import type { CardTag } from '../../lib/card-tag.js';
import { movedAway, type OrgThread, type ThreadPatch } from './threads-model.js';
import { openNotWaiting } from './thread-view.js';
import { tldrRefusal } from './thread-tldr-check.js';
import { closedWhy, closesNow } from './reply-card-decision.js';
import type { Task } from '../types.js';

/** What a state line writes on another node's thread: its state as a thread's, its words, its TL;DR. Null for a line that is not this kind. */
export function belowPatch(c: CardTag): ThreadPatch | null {
  if (c.merge || !c.state || c.state === 'needs' || c.words) return null;
  const state = c.state === 'waiting' ? 'pending' : c.state === 'done' ? 'answered' : c.state;
  const words = replyPartText(c.part) || c.summary?.trim() || '';
  return { state, ...(words ? { reply: words } : {}), ...(c.latest ? { latest: c.latest } : {}) } as ThreadPatch;
}

/** The node that holds thread `id` now when it is not one of `taskId`'s own (a moved copy here is not), with the thread; null for an id no node holds. */
export async function holderOf(taskId: string, id: string): Promise<{ node: string; thread: OrgThread } | null> {
  const { findThreadHolder } = await import('./thread-holder-find.js');
  return findThreadHolder(id, taskId).catch(() => null);
}

/** What a decision line on another node's thread is told: thread_update puts a decision to him, with user_kind. */
export const NEEDS_ELSEWHERE = (id: string, node: string): string =>
  `${id} is on the Threads of ${node}: a decision line is written only on a thread of this task; to put a decision to him on ${id}, call thread_update {"id":"${id}","state":"needs","reply":"...","user_kind":"...","user_kind_why":"...","options":[...]} (a decision needs user_kind)`;

/**
 * Why a line for `t`, a thread another node holds, is not written there, or null: the rules every
 * writer's line meets (reply-card.ts cardLines, review 2026-12-18): a closed thread takes no line, a
 * decision line goes by thread_update, a card waiting on his decision is not settled by a line, and a
 * TL;DR is checked as every door's (thread-tldr-check.ts). Pure.
 */
export function belowRefusal(t: OrgThread, c: CardTag, node = ''): { kind: 'closed' | 'needs' | 'waits' | 'tldr'; why: string } | null {
  if (t.closed) return { kind: 'closed', why: closedWhy(t) };
  if (c.state === 'needs') return { kind: 'needs', why: NEEDS_ELSEWHERE(t.id, node) };
  if (!openNotWaiting(t)) return { kind: 'waits', why: `${t.id} waits on his decision, and a card line does not settle that: your line was not written there. If he has decided it or it needs him no more, settle it with thread_update {"id":"${t.id}","state":"answered","reply":"<what he decided, or why it needs him no more>"}` };
  const tldr = c.latest && !c.merge ? tldrRefusal(t, c.latest) : null;
  return tldr ? { kind: 'tldr', why: tldr } : null;
}

/**
 * The patch for `t` a state line makes: belowPatch, keeping an answer he has not read in view (a
 * working or waiting line takes no state off an answered card, as the holder's own line keeps it:
 * status-thread-line.ts).
 */
export function belowPatchOn(t: OrgThread, c: CardTag): ThreadPatch | null {
  const p = belowPatch(c);
  if (!p) return null;
  if (t.state === 'answered' && (p.state === 'working' || p.state === 'pending')) { const { state: _s, ...rest } = p; return rest as ThreadPatch; }
  return p;
}

/**
 * The lines left for this task's own write: each one for a thread another node holds is out, written
 * there, its refusal to `refuse`. `at`: the turn's end, which places its mark (turn-wrote.ts). An
 * outrun end (a newer one was read first) writes none there and says so.
 */
export async function linesForBelow(task: Pick<Task, 'id'>, sessionId: string, cards: CardTag[], refuse: (...rs: LineRefusal[]) => void, opts: { at?: string; outrun?: boolean } = {}): Promise<CardTag[]> {
  if (!cards.length) return cards;
  const store = await import('./threads-store.js');
  // A thread handed on keeps a moved copy here: it is written where it lives now (review 2026-12-18 F4).
  const own = new Set((await store.readThreads(task.id)).threads.filter((t) => !t.movedTo).map((t) => t.id));
  const foreign = cards.filter((c) => !own.has(c.thread));
  if (!foreign.length) return cards;
  const { resolveThreadCaller } = await import('./thread-caller.js');
  const { source } = await resolveThreadCaller(sessionId).catch(() => ({ source: undefined }));
  const by = `task:${task.id}` as const;
  const mark = { sid: sessionId, at: opts.at ?? new Date().toISOString() };
  const taken = new Set<CardTag>();
  for (const c of foreign) {
    const hit = await holderOf(task.id, c.thread);
    if (!hit) continue;
    taken.add(c);
    const { node } = hit;
    if (opts.outrun) { refuse(refusal.gone(c, `${c.thread} is on the Threads of ${node}, and this turn's end was read after a newer one: its line was not written there; give it again in your next reply if it still stands`, false)); continue; }
    const t = hit.thread;
    const no = belowRefusal(t, c, node);
    if (no?.kind === 'closed' || no?.kind === 'needs') { refuse(refusal.gone(c, no.why, no.kind === 'closed')); continue; }
    if (no?.kind === 'waits') { refuse({ kind: 'waits', key: `waits:${c.thread}`, reason: no.why, thread: c.thread } as LineRefusal); continue; }
    if (no) refuse({ kind: 'unread', key: `tldr:${c.thread}`, reason: no.why, thread: c.thread } as LineRefusal);
    const line = no?.kind === 'tldr' ? (({ latest: _l, ...rest }) => rest as CardTag)(c) : c;
    // Each write is this task's, as its thread_update on that thread would be, and its turn wrote it.
    try {
      if (c.merge) {
        const into = (await store.readThreads(node)).threads.find((x) => x.id === c.merge && !movedAway(x));
        if (!into) throw new Error(`${c.merge} is not on the Threads of ${node}, which hold ${c.thread}: a merge line joins two threads one node holds`);
        await writtenByTurn(mark, () => store.mergeThread(node, c.thread, c.merge!, by, c.words ? { userWords: c.words } : {}));
      } else if (closesNow(c)) {
        await writtenByTurn(mark, () => store.patchThread(node, c.thread, { close: 'acked', user_words: c.words, ...(c.summary?.trim() ? { reply: c.summary } : {}) }, by, source));
      } else {
        const patch = belowPatchOn(t, line);
        if (patch && Object.keys(patch).length) await writtenByTurn(mark, () => store.patchThread(node, c.thread, patch, by, source, { author: true }));
      }
    } catch (err) {
      if (c.merge) refuse(refusal.merge(c, err));
      else if (closesNow(c)) refuse(refusal.close(c, err));
      else refuse(refusal.gone(c, `${c.thread} is on the Threads of ${node}; your line was not written there: ${err instanceof Error ? err.message : String(err)}`, false));
    }
  }
  return taken.size ? cards.filter((c) => !taken.has(c)) : cards;
}
