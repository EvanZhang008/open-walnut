/**
 * One subject is one thread, kept by one task (2026-11-23, the user, after one issue got three
 * threads in a row on his task tree: "one thread is one issue, why does it repeat"; "it should be
 * maintained by a single task ... so that it wouldn't cause a single thread to appear in all
 * different places, like in VP, in leaders, and in the subtask"). This file is the telling-word
 * index of the threads around a task (`subjectIndex`, `candidatesIn`, `treeOpenThreads`): it picks which
 * threads the readers look at (thread-audit-rules.ts, thread-subject-pairs.ts, the card check's model
 * thread-one-matter-check.ts), and refuses nothing. No thread is refused for resembling another by its
 * words, neither opened (2026-11-29, the user, paraphrased: refusing by matching words feels wrong and
 * keeps getting more complicated; let it in, then have a small model look) nor put before him
 * (2026-12-23). thread_create's answer lists the node's other open threads instead (threads-held.ts).
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';

/** `of`: the telling words of the new title; `theirs`: of the open thread's title. */
export interface SubjectCandidate { id: string; title: string; taskId: string; taskTitle: string; shared: number; of: number; theirs: number; updatedAt: string }
/** `below`: a task under the one asking (its subtask, however deep). */
export interface TreeThreads { task: Pick<Task, 'id' | 'title'>; threads: readonly OrgThread[]; below?: boolean }

/** At most this many tasks around it are read. */
const TREE_TASKS_MAX = 40;
/** An open thread older than this is not asked about. */
const RECENT_MS = 14 * 24 * 3_600_000;

const COMMON = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'this', 'that', 'what', 'when', 'where', 'which', 'your', 'you', 'his', 'her', 'are', 'was', 'has', 'have', 'not', 'need', 'needs', 'about', 'after', 'before', 'still', 'now', 'new', 'one', 'all', 'can', 'should', 'will']);
/** CJK pairs that say nothing about a subject (need, problem, task, this, today ...). */
const COMMON_PAIRS = new Set(['\u9700\u8981', '\u95ee\u9898', '\u4efb\u52a1', '\u4e00\u4e2a', '\u8fd9\u4e2a', '\u90a3\u4e2a', '\u6ca1\u6709', '\u5df2\u7ecf', '\u53ef\u4ee5', '\u4ec0\u4e48', '\u8fdb\u884c', '\u73b0\u5728', '\u4eca\u5929', '\u6628\u5929', '\u5b8c\u6210', '\u6211\u4eec', '\u4f60\u7684', '\u5904\u7406', '\u4e00\u4e0b', '\u8fd8\u662f', '\u662f\u5426', '\u8981\u4e0d', '\u4e0d\u8981']);

/**
 * The telling words of a title, by the place they stand in: each Latin word of 3+ letters (common
 * ones out), number or id is a place of its own, and a run of CJK characters is one place holding
 * its pairs of characters. Pure.
 */
function subjectPlaces(text: string): string[][] {
  const out: string[][] = [];
  for (const part of text.toLowerCase().match(/[a-z0-9][a-z0-9_\-.]*[a-z0-9]|[0-9]{2,}|[\u3400-\u9fff\uf900-\ufaff]+/g) ?? []) {
    if (/^[\u3400-\u9fff\uf900-\ufaff]/.test(part)) {
      const pairs: string[] = [];
      for (let i = 0; i + 1 < part.length; i++) if (!COMMON_PAIRS.has(part.slice(i, i + 2))) pairs.push(part.slice(i, i + 2));
      if (pairs.length) out.push(pairs);
    } else if (/^[0-9.\-]+$/.test(part) ? part.replace(/\D/g, '').length >= 2 : part.length >= 3 && !COMMON.has(part)) {
      out.push([part]);
    }
  }
  return out;
}

/** The words a title is compared by: Latin words of 3+ letters (common ones out), numbers and ids, pairs of CJK characters. Pure. */
export function subjectWords(text: string): Set<string> {
  return new Set(subjectPlaces(text).flat());
}

/**
 * In how many places of `title` a telling word of `other` stands. A name of four CJK characters is
 * three pairs in ONE place: two titles that share only their area's name ("the model proxy: ...")
 * share one place, however many pairs that is (review 2026-11-24). Pure.
 */
export function sharedPlaces(title: string, other: string): number {
  const theirs = subjectWords(other);
  return subjectPlaces(title).filter((place) => place.some((w) => theirs.has(w))).length;
}

function sharedCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

/** A word in this many of the tree's open threads (or a sixth of them) says nothing about one subject there: a date, the product's name. */
const EVERYWHERE_MIN = 4;

/** The open threads of a tree with their telling words, read once for many titles (candidatesIn). */
export interface SubjectIndex {
  rows: ReadonlyArray<{ t: OrgThread; task: TreeThreads['task']; words: Set<string>; theirs: number; head: string[] }>;
  seenIn: ReadonlyMap<string, number>;
  everywhere: number;
}

/**
 * Which threads an index holds and the text each is compared by. Default: the open ones changed in
 * the last two weeks, by title.
 */
export interface SubjectIndexOptions {
  keep?: (t: OrgThread, now: number) => boolean;
}

export const openAndRecent = (t: OrgThread, now: number): boolean => !t.closed && now - Date.parse(t.updatedAt) <= RECENT_MS;

/** The index candidatesIn reads, built once (a node comparing many titles with its own threads). Pure. */
export function subjectIndex(tree: readonly TreeThreads[], now: number, opts: SubjectIndexOptions = {}): SubjectIndex {
  const keep = opts.keep ?? openAndRecent;
  const rows: Array<{ t: OrgThread; task: TreeThreads['task']; words: Set<string> }> = [];
  for (const { task, threads } of tree) {
    for (const t of threads) {
      if (!keep(t, now)) continue;
      rows.push({ t, task, words: subjectWords(t.title) });
    }
  }
  const seenIn = new Map<string, number>();
  for (const r of rows) for (const w of r.words) seenIn.set(w, (seenIn.get(w) ?? 0) + 1);
  const everywhere = Math.max(EVERYWHERE_MIN, Math.ceil(rows.length / 6));
  const telling = (w: string) => (seenIn.get(w) ?? 0) < everywhere;
  return { rows: rows.map((r) => ({ ...r, theirs: [...r.words].filter(telling).length, head: headWords(r.t.title).filter(telling) })), seenIn, everywhere };
}

/** A word that names one item: a ticket or review id ("pr-4821", "tkt-100234"), a long number. */
const ITEM_ID = /^(?:[a-z]{1,12}-\d{3,}|\d{6,})$/;
/** A date written as one number (20261124): a day, never an item. */
const DATE_LIKE = /^20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
const itemIds = (words: ReadonlySet<string>): string[] => [...words].filter((w) => ITEM_ID.test(w) && !DATE_LIKE.test(w));

/**
 * Both name items and no item is the same: two matters, however many other words they share
 * (2026-11-24, the thread monitor's [dup]: two code reviews waiting on him in one area, each
 * named by its own review id, read as one repeat). Pure.
 */
function otherItems(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const mine = itemIds(a);
  const theirs = itemIds(b);
  return mine.length > 0 && theirs.length > 0 && !mine.some((w) => b.has(w));
}

/**
 * The subject a title names before its colon ("<subject>: <where it stands>"), as telling words;
 * none when it has no such head. A colon inside a time ("11:30") or a link ("https://") is no head. Pure.
 */
export function headWords(title: string): string[] {
  const at = title.search(/\uff1a|:(?!\/\/|\d)/);
  return at > 0 && title.slice(at + 1).trim() ? [...subjectWords(title.slice(0, at))] : [];
}

/**
 * One title names its subject before a colon and none of those words stand in the other title: two
 * matters, however much of where they stand they share (2026-11-25, the thread monitor's [dup]: two
 * reports whose comments went to two design docs of one person, "<report>: comments posted to <name>'s
 * design doc" and "<name>'s <design>: your two comments are posted to the doc", read as one repeat;
 * his data held four more such pairs, each sharing a state such as "fixed and live" or one finding
 * in two regions). Pure.
 */
function otherHead(head: readonly string[], theirs: ReadonlySet<string>): boolean {
  return head.length > 0 && !head.some((w) => theirs.has(w));
}

/**
 * The open threads of the tree that share a telling word with `title`, most shared first, then the
 * newest. `of`: how many telling words the title has. `head: false` for a text that is no title (his message: a colon there names no subject). Pure.
 */
export function candidatesIn(index: SubjectIndex, title: string, opts: { head?: boolean; only?: { has(id: string): boolean } } = {}): SubjectCandidate[] {
  const { rows, seenIn, everywhere } = index;
  const all = subjectWords(title);
  const telling = (w: string) => (seenIn.get(w) ?? 0) < everywhere;
  const mine = new Set([...all].filter(telling));
  const head = opts.head === false ? [] : headWords(title).filter((w) => mine.has(w));
  const out: SubjectCandidate[] = [];
  for (const r of rows) {
    if (opts.only && !opts.only.has(r.t.id)) continue;
    if (otherItems(all, r.words) || otherHead(head, r.words) || otherHead(r.head, all)) continue;
    const shared = sharedCount(mine, r.words);
    if (!shared) continue;
    out.push({ id: r.t.id, title: r.t.title, taskId: r.task.id, taskTitle: r.task.title, shared, of: mine.size, theirs: r.theirs, updatedAt: r.t.updatedAt });
  }
  return out.sort((a, b) => b.shared - a.shared || b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * The task's own threads and those of the tasks above, below and beside it (its team) that keep
 * threads: the ones `named` (a thread's tasks) always, then up to TREE_TASKS_MAX by relation and newest
 * change. 2026-11-24, the thread monitor's [copy]: his VP has 59 open tasks below it, and the one its
 * thread named came 47th in tree order, past the cap, so the copy rule never read it.
 */
export async function treeOpenThreads(taskId: string, named: readonly string[] = []): Promise<TreeThreads[]> {
  const { listTasks } = await import('../task-manager.js');
  const { treeAround } = await import('../same-ask-tree.js');
  const { keepsThreads, leaderThreadsOff } = await import('./keeps-threads.js');
  const { readThreads } = await import('./threads-store.js');
  const everything = await listTasks();
  const self = everything.find((t) => t.id === taskId);
  if (!self) return [];
  // Above and below it first, then its team (a lead's team, a task's teammates): one subject may be
  // opened by the lead, a task and its subtask (2026-11-23, the user: "it should be maintained by a
  // single task ... it wouldn't cause a single thread to appear in all different places").
  const rank = { ancestor: 0, descendant: 1, team: 2 } as Record<string, number>;
  // A finished task's leftover threads hold no subject open any more (review 2026-11-23).
  const wanted = new Set(named);
  const live = treeAround(taskId, everything).filter((a) => a.task.phase !== 'COMPLETE' && (keepsThreads(a.task) || (!!a.task.org_role && !leaderThreadsOff(a.task))));
  const around = [
    ...live.filter((a) => wanted.has(a.task.id)),
    ...live.filter((a) => !wanted.has(a.task.id))
      .sort((a, b) => (rank[a.relation] ?? 3) - (rank[b.relation] ?? 3) || (b.task.updated_at ?? '').localeCompare(a.task.updated_at ?? ''))
      .slice(0, TREE_TASKS_MAX),
  ];
  // Below it: its subtasks, and for Main or a lead the tasks of its team.
  const isBelow = (relation: string) => relation === 'descendant' || (relation === 'team' && !!self.org_role);
  const out: TreeThreads[] = [];
  for (const { task, below } of [{ task: self, below: false }, ...around.map((a) => ({ task: a.task, below: isBelow(a.relation) }))]) {
    const threads = (await readThreads(task.id).catch(() => null))?.threads ?? [];
    if (threads.some((t) => !t.closed)) out.push({ task: { id: task.id, title: task.title }, threads, ...(below ? { below } : {}) });
  }
  return out;
}
