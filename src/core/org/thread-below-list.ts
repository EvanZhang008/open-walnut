/**
 * Every open thread of the tasks below a leader (experiment threads_below): what the leader's
 * Threads list behind its "below" filter (`GET /api/v1/tasks/:id/threads?below=all`, field
 * `below_threads`). The threads listed above it already (thread-popup.ts poppedIndex: those waiting
 * on him) stay where they are; this is the rest, so the leader sees all its tasks' threads, a done
 * task's open ones too. Each row is a summary (its words stay in the thread, which `GET
 * .../threads/:thread` reads whole), so a busy tree stays a small read (review of stage 1b, finding 4).
 * Read only: a moved-away pointer and a closed thread are left out.
 */
import type { Task } from '../types.js';
import { movedAway, type OrgThread } from './threads-model.js';
import { canAnswerNow, viewersOf } from './thread-popup.js';
import { keepsThreads } from './keeps-threads.js';
import { orgDisplayTitle } from './org-tree.js';

/** At most this many rows a read sends (newest change first); `more` says how many were left out. */
export const BELOW_LIST_MAX = 200;
/** The words of a row's newest message, cut to this many characters. */
export const BELOW_PREVIEW_MAX = 160;

/** One open thread of a task below, as the leader's below filter lists it. */
export interface BelowRow {
  id: string;
  title: string;
  state: OrgThread['state'];
  createdAt: string;
  updatedAt: string;
  owner: { task_id: string; title: string; done?: true };
  message_count: number;
  /** The thread's newest message: when, and its first words. */
  last?: { at: string; text: string };
  /** Its owner takes his reply now (a session, its host reachable); else it is kept until it is back. */
  can_answer_now?: boolean;
  tno?: number;
}

export interface BelowList { rows: BelowRow[]; more: number }

const preview = (s: string) => {
  const points = Array.from(s.replace(/\s+/g, ' ').trim());
  return points.length > BELOW_PREVIEW_MAX ? `${points.slice(0, BELOW_PREVIEW_MAX).join('')}…` : points.join('');
};

export function belowRow(t: OrgThread, owner: Task, answerable: boolean | undefined): BelowRow {
  const m = t.messages[t.messages.length - 1];
  return {
    id: t.id, title: t.title, state: t.state, createdAt: t.createdAt, updatedAt: t.updatedAt,
    owner: { task_id: owner.id, title: orgDisplayTitle(owner), ...(owner.phase === 'COMPLETE' ? { done: true as const } : {}) },
    message_count: t.messages.length,
    ...(m ? { last: { at: m.at, text: preview(m.text) } } : {}),
    ...(answerable !== undefined ? { can_answer_now: answerable } : {}),
    ...(t.tno !== undefined ? { tno: t.tno } : {}),
  };
}

/** The open threads of the tasks below `viewerId` (open or done, keeping Threads), minus `skip` (ids its list holds already). */
export async function belowThreads(viewerId: string, skip: ReadonlySet<string>, opts: { all?: readonly Task[]; max?: number; answerable?: boolean } = {}): Promise<BelowList> {
  const tasks = opts.all ?? await (await import('./org-store.js')).orgTaskView();
  const { isOrgEnabled } = await import('./org-enabled.js');
  const { orgPlaces } = await import('./thread-follow.js');
  const places = (await isOrgEnabled()) ? orgPlaces(tasks) : null;
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const store = await import('./threads-store.js');
  const rows: BelowRow[] = [];
  for (const id of await store.threadTaskIds()) {
    const owner = byId.get(id);
    if (!owner || id === viewerId || !keepsThreads(owner) || !viewersOf(owner, byId, places).has(viewerId)) continue;
    const open = (await store.readThreads(id)).threads.filter((t) => !t.closed && !movedAway(t) && !skip.has(t.id));
    if (!open.length) continue;
    const answerable = opts.answerable && owner.phase !== 'COMPLETE' ? await canAnswerNow(owner) : undefined;
    for (const t of open) rows.push(belowRow(t, owner, answerable));
  }
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const max = opts.max ?? BELOW_LIST_MAX;
  return { rows: rows.slice(0, max), more: Math.max(0, rows.length - max) };
}
