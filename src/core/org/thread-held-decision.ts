/**
 * A decision a needs thread of a task carries is that task's to hold, for every teammate whose
 * same ask folds under it (reviews 2026-11-25). A card line puts a
 * decision on a thread (reply-card-decision.ts applyNeedsCard), and a report's ask that is that decision
 * moves there (thread-report-ask.ts askNowOnThread, askOnNeedsThread). A teammate folded under it
 * (same-ask.ts, a decision_owner pointer or the words) then lost its holder and showed the decision
 * again, and his answer on the thread reached only the first task.
 *
 * The decision is known by its id: the thread stores the decision id it carries (OrgThread.askId,
 * a report's `ask-...` id: the task's own when the line asked it, a new one otherwise;
 * card-decision.ts cardDecision, thread-report-ask.ts markThreadDecision), and a fold keeps the id of the
 * decision it folded under (SameAskFold.decision). With no id on one side (a thread an older build
 * wrote, a fold made before), only the same question word for word counts (same-ask.ts askedInWords),
 * never close words: two decisions on one subject stay two. The rules, read by every fold:
 *  - the holder still holds the decision while an open needs thread of its own carries it
 *    (decision-owner.ts holds and resolveDecisionOwner, user-status-sync.ts stillAsksOf), whether or
 *    not its report ever asked it or asks another decision now;
 *  - that thread's decision is a fold target for a teammate's same ask, as a shown ask is
 *    (threadRelatives, same-ask-tree.ts relativeAsksIndex);
 *  - his message on THAT thread is his word on it (repliedOnThread), so the fold reads answered
 *    once the thread carries it no more; a message on another thread of the holder is not.
 * Off with the experiment: nothing is read and every fold is as before, but for the one card a
 * pointer names (card-pointer.ts).
 */
import { isDecisionId, memoryOf } from '../ask-decision.js';
import { askedInWords, type RelativeAsk } from '../same-ask.js';
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';

/**
 * One decision a thread of the task carries: the thread, its question, the decision id it stores
 * (absent on one an older build wrote), whether it waits on him for it now, and his newest message
 * of his own there.
 */
export interface ThreadDecision {
  thread: string; ask: string; id?: string; open: boolean; heAt?: string;
  /** When it was put before him, where the card says so. */
  since?: string;
}

/** What a fold reads of a holder's threads: the decisions they carry, and the rows a pointer to a card reads (card-pointer.ts). */
export interface HolderThreads { decisions: ThreadDecision[]; threads: readonly OrgThread[] }

/** A decision as a fold or a pointer names it: its id, its words, or the words a pointer keeps and when that was set (`at`). */
export interface DecisionRef { id?: string; ask?: string; key?: string; at?: string }

type HolderTask = Pick<Task, 'id' | 'status_report' | 'phase' | 'status'>;

const closed = (t: Pick<Task, 'phase' | 'status'>) => t.phase === 'COMPLETE' || t.status === 'done';

/** Whether this thread decision is the one named: by id when both have one, else its very words (askedInWords). */
function carries(d: ThreadDecision, want: DecisionRef): boolean {
  if (d.id && isDecisionId(want.id)) return d.id.toLowerCase() === want.id.toLowerCase();
  return askedInWords(d.ask, want.ask ?? want.key);
}

/** The id of the holder's own decision in these words (its report's ask, or the one it remembers), if any. */
function reportIdOf(task: HolderTask, ask: string): string | undefined {
  const mem = memoryOf(task.status_report);
  return mem && isDecisionId(mem.id) && askedInWords(mem.ask, ask) ? mem.id : undefined;
}

/**
 * What a pointer an older Walnut set at `at` was made for, where its cut words name none: the one question of `list` that has waited since before then, or
 * none where several have. Pure.
 */
export function oneWaitingAt<T>(list: readonly T[], at: string, since: (q: T) => string | undefined): T | undefined {
  const before = list.filter((q) => { const s = since(q); return !!s && s <= at; });
  return before.length === 1 ? before[0] : undefined;
}

/**
 * The decision an open needs thread of the task carries now: the one named, or with none named its
 * only one. Null otherwise, and with the experiment off. Pure.
 */
export function decisionOnThread(task: HolderTask | null | undefined, held: HolderThreads | null | undefined, want: DecisionRef | null): ThreadDecision | null {
  if (!task || !held || closed(task)) return null;
  const open = held.decisions.filter((d) => d.open);
  if (!want) return open.length === 1 ? open[0]! : null;
  const its = open.find((d) => carries(d, want));
  if (its || want.id || !want.at) return its ?? null;
  return oneWaitingAt(open, want.at, (d) => d.since) ?? null;
}

/** Whether the holder still holds a fold's `ask` (`decision`: the id the fold keeps) on such a thread. Pure. */
export function holdsOnThread(task: HolderTask | null | undefined, held: HolderThreads | null | undefined, ask: string, decision?: string): boolean {
  if (!task) return false;
  const id = decision ?? reportIdOf(task, ask);
  return !!decisionOnThread(task, held, { ...(id ? { id } : {}), ask });
}

/** His newest message of his own on the thread of the holder that carries (or carried) this decision; none on any other thread. Pure. */
export function repliedOnThread(task: HolderTask | null | undefined, held: HolderThreads | null | undefined, ask: string, decision?: string): string | undefined {
  if (!task || !held) return undefined;
  const id = decision ?? reportIdOf(task, ask);
  let at: string | undefined;
  for (const d of held.decisions) if (d.heAt && (!at || d.heAt > at) && carries(d, { ...(id ? { id } : {}), ask })) at = d.heAt;
  return at;
}

/** The decisions its open needs threads carry, as a teammate's fold reads a shown ask (same-ask-tree.ts relativeAsksIndex). Pure. */
export function threadRelatives(task: Pick<Task, 'id' | 'title' | 'created_at' | 'phase' | 'status'>, held: HolderThreads | null | undefined): RelativeAsk[] {
  if (!held || closed(task)) return [];
  return held.decisions.filter((d) => d.open).map((d) => ({
    id: task.id, title: task.title, ask: d.ask, ...(task.created_at ? { createdAt: task.created_at } : {}),
    ...(d.id ? { decision: { id: d.id, key: d.id } } : {}),
  }));
}

/** How a fold's read gets a task's threads: the status sync's kept copy, or the store. */
export type ThreadRows = (task: Task) => Promise<readonly OrgThread[] | null>;

/**
 * Per task, what a fold reads of its threads: each open task whose threads take its asks
 * (sessions/status-threads.ts placesAskOnThread), none with the experiment off; and each task in
 * `pointed`, which a pointer to a card names (an Org node or a finished task too). Never throws.
 */
export async function holderThreadsOf(tasks: ReadonlyArray<Task | undefined>, rows?: ThreadRows, pointed?: ReadonlySet<string>): Promise<Map<string, HolderThreads>> {
  const out = new Map<string, HolderThreads>();
  try {
    const [{ placesAskOnThread }, { threadDecisionsOf }] = await Promise.all([import('../sessions/status-threads.js'), import('./card-decision.js')]);
    const hasDecisions = (t: Task) => !closed(t) && placesAskOnThread(t);
    const asking = tasks.filter((t): t is Task => !!t && (hasDecisions(t) || !!pointed?.has(t.id)));
    if (!asking.length) return out;
    const read: ThreadRows = rows ?? (async (t) => (await (await import('./threads-store.js')).readThreads(t.id)).threads);
    for (const t of asking) {
      const threads = await read(t).catch(() => null);
      if (threads) out.set(t.id, { decisions: hasDecisions(t) ? threadDecisionsOf(t, threads) : [], threads });
    }
  } catch { /* unread: no fold reads a thread */ }
  return out;
}
