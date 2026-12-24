/**
 * How the card a task left its decision to ended, and the words for it: read once here for every text
 * that tells a task so (card-answered.ts a pointer's notes, standing-asks.ts a mark's, and
 * pointerEndLine for a task whose own ask came back on him).
 *
 * 2026-12-24, the user, paraphrased: an open thread was merged into another one, nobody tracked the
 * matter any more, and a colleague waited over two days. A task waiting on a card had the same hole:
 * the card closed, moved or was merged, and nothing told it.
 *
 * The end is read from what the card, its task and the record it left SHOW, never from who wrote it:
 * a new way to close, merge or move a card ends it here too (tests/core/sessions/card-end.test.ts).
 */
import { withoutCredentials } from '../credential-text.js';
import { asksHim } from '../org/ask-alike.js';
import { hisRepliesSince } from '../org/card-pointer.js';
import { closedByHim } from '../org/thread-closed-by.js';
import type { OrgThread } from '../org/threads-model.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';
import { followedPlace } from './standing-follow.js';

export type CardEnd =
  /** Another card, or another task, has it now. `to`: that place by name, only where this task may be told it. `own`: it came to this very task. */
  | { how: 'merged' | 'moved'; to?: string; own?: true }
  | { how: 'closed'; byHim: boolean }
  /** changed: it asks him another decision. gone: not on its task's list, or no such task. */
  | { how: 'changed' | 'gone' }
  /** The card is still open and he may write on it, but nobody asks him there: settled or put aside by its task, or its task is complete. */
  | { how: 'off' | 'done' };

/** The ends after which nothing he writes there is this decision's any more. */
export const endsForGood = (e: CardEnd | null): boolean => !!e && e.how !== 'off' && e.how !== 'done';

/**
 * How a card, read where it was, ended; null: it asks him still, or its task has his words now (`new`,
 * `working`). `holder`: its task. `wentOn`: it asks another decision, which only the reader knows. Pure.
 */
export function cardEnd(card: OrgThread | undefined, holder: Pick<Task, 'phase' | 'status'> | undefined, wentOn: boolean): CardEnd | null {
  if (!card || !holder) return { how: 'gone' };
  if (card.closed) return { how: 'closed', byHim: closedByHim(card) };
  if (wentOn) return { how: 'changed' };
  if (holder.phase === 'COMPLETE' || holder.status === 'done') return { how: 'done' };
  return asksHim(card) || card.state === 'new' || card.state === 'working' ? null : { how: 'off' };
}

/** What happened to the card, after "The card ... " or "That card ". Pure. */
export function endWords(e: CardEnd): string {
  switch (e.how) {
    case 'merged': return `was merged into ${e.to ?? 'a card in another place'}`;
    case 'moved': return `was moved to ${e.to ?? 'another place'}`;
    case 'closed': return e.byHim ? 'was closed by him' : 'was closed';
    case 'changed': return 'went on to another question';
    case 'gone': return 'is no longer there';
    case 'off': return 'asks him nothing any more: its task settled it or put it aside';
    case 'done': return 'asks him nothing any more: its task is complete';
  }
}

/** Words in a note, masked before the cut so no part of a value survives it. */
const quoted = (s: string, max: number): string => {
  const chars = Array.from(withoutCredentials(s).replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join('');
};
const taskName = (node: string, all: readonly Task[]): string => `"${quoted(all.find((t) => t.id === node)?.title ?? node, 80)}" (${node})`;

/** The card by its id, its title when known, and its task. */
export const cardName = (card: Pick<OrgThread, 'id' | 'title'>, node: string, all: readonly Task[]): string =>
  `card ${card.id}${card.title ? ` "${quoted(card.title, 80)}"` : ''} of ${taskName(node, all)}`;

/**
 * A card that moved or was merged, as its old place knew it (`left`, the record it left there): its
 * title there and the words on it from before it left. Another holder has it now, maybe a private
 * one: none of what is there is this reader's. A merge whose record is gone is still known by the
 * card it went into (OrgThread.wasBy); with no time it left at, no word is certain.
 */
function asLeft(now: OrgThread | undefined, threadId: string, left: OrgThread | undefined): OrgThread {
  const was = now?.wasBy?.[threadId];
  const at = [left?.movedTo?.at, left?.mergedInto?.at].filter((x): x is string => !!x).sort()[0] ?? was?.at ?? '';
  const its = !now ? left?.messages ?? [] : now.id === threadId ? now.messages : now.messages.filter((m) => m.mergedFrom === threadId);
  return { ...(now ?? left), id: threadId, title: left?.title ?? was?.title ?? '', messages: its.filter((m) => m.at < at) } as OrgThread;
}

/** The place a card went to: by name, or nothing where `task` may not be told it (ask-repeat.ts privacyAllows), and the note then says "another place". */
async function placeFor(task: Task, node: string, now: OrgThread | undefined, merged: boolean, all: readonly Task[]): Promise<{ to?: string; own?: true }> {
  if (node === task.id) return { to: merged && now ? `your own card ${now.id}` : 'your own Threads', own: true };
  const [{ privacyAllows }, { getStoreProjects }] = await Promise.all([import('../ask-repeat.js'), import('../task-manager.js')]);
  if (!privacyAllows(task, { tasks: [...new Set([node, ...(now?.tasks ?? [])])] }, tasksByIdOf(all), await getStoreProjects())) return {};
  return { to: merged && now ? cardName(now, node, all) : taskName(node, all) };
}

export type ThreadsOf = (node: string) => Promise<readonly OrgThread[] | undefined>;

/** Each node's Threads read once; undefined: the read failed. */
export function threadsReader(readThreads: (node: string) => Promise<{ threads: readonly OrgThread[] }>): ThreadsOf {
  const read = new Map<string, Promise<readonly OrgThread[] | undefined>>();
  return (node) => read.get(node) ?? read.set(node, readThreads(node).then((file) => file.threads, () => undefined)).get(node)!;
}

/**
 * The card `at` as `task`, which points at it, may read it: with only what was on it before it left,
 * when it moved or was merged, and how it ended (null: it has not). Null: nothing certain is known
 * (a read failed; an empty list may be one, utils/fs.ts).
 */
export async function pointedCard(
  task: Task, at: { node: string; threadId: string }, all: readonly Task[], threadsOf: ThreadsOf, wentOn: (card: OrgThread) => boolean,
): Promise<{ card: OrgThread; end: CardEnd | null } | null> {
  const { mark: there, threads } = await followedPlace({ ask: '', with: '', at: '', node: at.node, threadId: at.threadId }, threadsOf);
  if (!threads) return null;
  const now = threads.find((t) => t.id === there.threadId);
  const node = there.node!;
  const holder = all.find((t) => t.id === node);
  if (!now && !threads.length && holder) return null;
  const merged = there.threadId !== at.threadId;
  if (!merged && node === at.node) return { card: now ?? { id: at.threadId, title: '', messages: [] as OrgThread['messages'] } as OrgThread, end: cardEnd(now, holder, !!now && wentOn(now)) };
  const left = (await threadsOf(at.node))?.find((t) => t.id === at.threadId);
  const place = await placeFor(task, node, now, merged, all);
  return { card: asLeft(now, at.threadId, left), end: { how: merged ? 'merged' : 'moved', ...place } };
}

/**
 * For a task whose pointer to a card holds nothing any more with no word of his there: its own ask is
 * back on him by itself, so no note wakes it. What reaches its session anyway (the re-check of that
 * ask, the question at its next turn end) says why with this line; the report written then drops the
 * dead pointer, and the line with it. '' otherwise.
 */
export async function pointerEndLine(task: Task | null | undefined): Promise<string> {
  const ref = task?.status_report?.state === 'needs' ? task.status_report.decision_owner : undefined;
  if (!task || !ref?.thread || ref.told_at) return '';
  const [{ taskStoreSnapshot }, { readThreads }, { goneOn }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js'), import('../org/card-pointer.js')]);
  const all = await taskStoreSnapshot();
  const read = await pointedCard(task, { node: ref.taskId, threadId: ref.thread }, all, threadsReader(readThreads), (card) => goneOn(card, ref));
  // He wrote there: the pointer's own note brings that (card-answered.ts).
  if (!read || hisRepliesSince(read.card, ref).length) return '';
  const end = read.end ?? (asksHim(read.card) ? null : { how: 'off' as const });
  return end ? `You had left this decision to ${cardName(read.card, ref.taskId, all)}. That card ${endWords(end)}, and he wrote nothing there to it, so your own ask is before him again: keep it only if you still need it, and do not point at that card.` : '';
}
