/**
 * threads_explicit_open: a card line of a lead (any node) for a thread of a task below it, one its open-thread
 * list shows (threads-held.ts belowOf), is written on that task's thread, as the node's own
 * thread_update with `task` would write it: its state, its words as the thread's answer, its latest= as the
 * TL;DR (2026-12-18, the user, after a lead's line for its subtask's thread was refused and its answer went on
 * another thread of its own: "anyone can append to task"). His message stays in the lead's chat. A decision
 * (needs), a merge and a close stay the thread owner's: such a line is refused as before (notOpenReason). The
 * store's own refusals are told as the line's. With the switch off the lines come back as given.
 */
import { explicitOpenNow } from './thread-agent-files-switch.js';
import { writtenByTurn } from './turn-wrote.js';
import { replyPartText } from './reply-part.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { OrgThread, ThreadPatch } from './threads-model.js';
import { openNotWaiting } from './thread-view.js';
import { tldrRefusal } from './thread-tldr-check.js';
import type { Task } from '../types.js';

/** What a line writes on a thread below: its state as a thread's, its words, its TL;DR. Null for a line that is not this kind. */
export function belowPatch(c: CardTag): ThreadPatch | null {
  if (c.merge || !c.state || c.state === 'needs' || c.words) return null;
  const state = c.state === 'waiting' ? 'pending' : c.state === 'done' ? 'answered' : c.state;
  const words = replyPartText(c.part) || c.summary?.trim() || '';
  return { state, ...(words ? { reply: words } : {}), ...(c.latest ? { latest: c.latest } : {}) } as ThreadPatch;
}

/** The open threads of tasks below `taskId` its list shows, by id, with their owners: a line for one is written there (linesForBelow), so the Stop check holds back only one that would be refused there (belowRefusal). Empty with the switch off. */
export async function belowThreads(taskId: string): Promise<Map<string, OrgThread>> {
  if (!explicitOpenNow()) return new Map();
  const below = await (await import('./threads-held.js')).belowOf(taskId).catch(() => []);
  return new Map(below.filter((t) => !t.closed && t.owner).map((t) => [t.id, t] as const));
}

/**
 * Why a line for `t`, a thread of a task below, is not written there, or null: the rules a line of the
 * owner's own meets (reply-card.ts cardLines, review 2026-12-18): a card waiting on his decision is the
 * owner's to settle, and its TL;DR is checked as every door's (thread-tldr-check.ts). Pure but for the switch.
 */
export function belowRefusal(t: OrgThread, c: CardTag): { kind: 'waits' | 'tldr'; why: string } | null {
  if (!openNotWaiting(t)) return { kind: 'waits', why: `${t.id} waits on his decision on its task's card: that task settles it (task_send with its thread); your line was not written there` };
  const tldr = c.latest ? tldrRefusal(t, c.latest) : null;
  return tldr ? { kind: 'tldr', why: tldr } : null;
}

/**
 * The patch for `t` a line makes: belowPatch, keeping an answer he has not read in view (a working or
 * waiting line takes no state off an answered card, as the owner's own line keeps it: status-thread-line.ts).
 */
export function belowPatchOn(t: OrgThread, c: CardTag): ThreadPatch | null {
  const p = belowPatch(c);
  if (!p) return null;
  if (t.state === 'answered' && (p.state === 'working' || p.state === 'pending')) { const { state: _s, ...rest } = p; return rest as ThreadPatch; }
  return p;
}

/** The lines left for this task's own write: each one for a thread below that it took is out; its refusal goes to `refuse`. `at`: the turn's end, which places its mark (turn-wrote.ts). An outrun end writes none there (its lines meet the own write's refusal). */
export async function linesForBelow(task: Pick<Task, 'id'>, sessionId: string, cards: CardTag[], refuse: (...rs: LineRefusal[]) => void, opts: { at?: string; outrun?: boolean } = {}): Promise<CardTag[]> {
  if (!explicitOpenNow() || !cards.length || opts.outrun) return cards;
  const store = await import('./threads-store.js');
  // A thread handed below keeps a moved copy here: it is the task below's now (review 2026-12-18 F4).
  const own = new Set((await store.readThreads(task.id)).threads.filter((t) => !t.movedTo).map((t) => t.id));
  const foreign = cards.filter((c) => !own.has(c.thread) && belowPatch(c));
  if (!foreign.length) return cards;
  const below = await (await import('./threads-held.js')).belowOf(task.id).catch(() => []);
  const { resolveThreadCaller } = await import('./thread-caller.js');
  const { source } = await resolveThreadCaller(sessionId).catch(() => ({ source: undefined }));
  const taken = new Set<CardTag>();
  for (const c of foreign) {
    const row = below.find((x) => x.id === c.thread && !x.closed);
    if (!row?.owner) continue;
    taken.add(c);
    const owner = row.owner;
    const t = (await store.readThreads(owner.task_id)).threads.find((x) => x.id === c.thread) ?? row;
    const no = belowRefusal(t, c);
    const line = no?.kind === 'tldr' ? (({ latest: _l, ...rest }) => rest as CardTag)(c) : c;
    if (no) refuse({ kind: no.kind === 'tldr' ? 'unread' : 'waits', key: `${no.kind}:${c.thread}`, reason: no.why, thread: c.thread } as LineRefusal);
    const patch = no?.kind === 'waits' ? null : belowPatchOn(t, line);
    if (!patch || !Object.keys(patch).length) continue;
    try {
      // The lead hands him that card as its author would (thread_update with task), and its turn wrote it.
      await writtenByTurn({ sid: sessionId, at: opts.at ?? new Date().toISOString() }, () => store.patchThread(owner.task_id, c.thread, patch, `task:${task.id}`, source, { author: true }));
    } catch (err) {
      refuse(refusal.gone(c, `${c.thread} is the thread of ${owner.title} (${owner.task_id}); your line was not written there: ${err instanceof Error ? err.message : String(err)}`, false));
    }
  }
  return taken.size ? cards.filter((c) => !taken.has(c)) : cards;
}
