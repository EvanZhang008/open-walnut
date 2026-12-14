/**
 * One subject is one thread, kept by one task (2026-11-23, the user, after one issue got three
 * threads in a row on his task tree: "one thread is one issue, why does it repeat"; "it should be
 * maintained by a single task ... so that it wouldn't cause a single thread to appear in all
 * different places, like in VP, in leaders, and in the subtask"). This file is the telling-word
 * index of the threads around a task (`sameSubjectCandidates`, `strongMatch`, `treeOpenThreads`), read by:
 *   - a status line's new subject (FOR_USER_THREAD_NEW, `newSubjectsOnly`): it cannot be asked back,
 *     so one that repeats an open title opens nothing;
 *   - a thread_update that hands him a decision a task around already asks (`refuseSameSubjectAsk`,
 *     409 `same_subject` unless `separate_reason`): one decision, one card;
 *   - the thread check's candidate pairs and the related threads (thread-audit-rules.ts, thread-related.ts).
 * thread_create is never refused for resembling another thread (2026-11-29, the user, paraphrased:
 * refusing by matching words feels wrong and keeps getting more complicated; let it in, then have a
 * small model look). On his threads the copy rule refused 20 and 9 wrongly, the title rule refused 17
 * with 2 wrong and missed most real repeats. Its answer lists the node's other open threads instead
 * (threads-held.ts createdAnswer), and the thread check reads new threads soon (thread-audit-buffer.ts).
 */
import type { Task } from '../types.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';

/** `of`: the telling words of the new title; `theirs`: of the open thread's title. */
export interface SubjectCandidate { id: string; title: string; taskId: string; taskTitle: string; shared: number; of: number; theirs: number; updatedAt: string; /** The two share only the words both open with (sharesOnlyOpening). */ openingOnly?: true }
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
  // One pass, so the places come in the order they stand in the title (sharesOnlyOpening reads it).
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

/**
 * The open threads of the tree that share a telling word with `title`, most shared first, then the
 * newest. `of`: how many telling words the title has. Pure.
 */
export function sameSubjectCandidates(title: string, tree: readonly TreeThreads[], now: number): SubjectCandidate[] {
  return candidatesIn(subjectIndex(tree, now), title);
}

/** The open threads of a tree with their telling words, read once for many titles (candidatesIn). */
export interface SubjectIndex {
  rows: ReadonlyArray<{ t: OrgThread; task: TreeThreads['task']; places: string[][]; words: Set<string>; theirs: number; head: string[] }>;
  seenIn: ReadonlyMap<string, number>;
  everywhere: number;
}

/**
 * Which threads an index holds and the text each is compared by. Default: the open ones changed in
 * the last two weeks, by title. Related threads (thread-related.ts) also take recently closed ones,
 * by title, ask and summary.
 */
export interface SubjectIndexOptions {
  keep?: (t: OrgThread, now: number) => boolean;
  textOf?: (t: OrgThread) => string;
}

export const openAndRecent = (t: OrgThread, now: number): boolean => !t.closed && now - Date.parse(t.updatedAt) <= RECENT_MS;

/** The index sameSubjectCandidates reads, built once (a node comparing many titles with its own threads). Pure. */
export function subjectIndex(tree: readonly TreeThreads[], now: number, opts: SubjectIndexOptions = {}): SubjectIndex {
  const keep = opts.keep ?? openAndRecent;
  const textOf = opts.textOf ?? ((t: OrgThread) => t.title);
  const rows: Array<{ t: OrgThread; task: TreeThreads['task']; places: string[][]; words: Set<string> }> = [];
  for (const { task, threads } of tree) {
    for (const t of threads) {
      if (!keep(t, now)) continue;
      const places = subjectPlaces(textOf(t));
      rows.push({ t, task, places, words: new Set(places.flat()) });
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

/** A title that goes on for this many places of its own after the shared opening names another thing there. */
const OWN_PLACES_MIN = 2;

/**
 * Both titles open with the words they share (the screen, the area) and each then goes on, for at
 * least as long, with words the other has none of: two matters in one place, however many words name
 * that place (2026-11-25, the thread monitor's [dup]: "<a list>: one row looks bad" and "<the same
 * list>: other rows' names are too long" shared the list's three words and read as one repeat). Still
 * a repeat: a title that only adds to the other, one that shares a word after a word of its own, and
 * two that share the larger part and differ only in where the matter stands (his data held one:
 * "<place> <stage>: <the switch> stays off, open it?" beside "<place> <stage> <the switch> (same
 * matter in <thread>)"). Never asked of two titles that name the same subject before their colon
 * (sameHead): there the opening is the subject, not a place. Pure.
 */
function sharesOnlyOpening(mine: readonly string[][], theirs: readonly string[][], telling: (w: string) => boolean): boolean {
  const goesOn = (places: readonly string[][], other: ReadonlySet<string>): boolean => {
    const shared = places.map((place) => place.some((w) => telling(w) && other.has(w)));
    const opening = shared.indexOf(false);
    return opening > 0 && !shared.includes(true, opening) && places.length - opening >= Math.max(OWN_PLACES_MIN, opening);
  };
  return goesOn(mine, new Set(theirs.flat())) && goesOn(theirs, new Set(mine.flat()));
}

/**
 * Both titles name their subject before a colon and each one's subject stands in the other title:
 * one subject by the titles' own form ("<subject>: <where it stands>"), whatever follows the colon
 * (review 2026-11-25: "<a screen> does not show: after a restart, still blank" and "<the same> does
 * not show: after a refresh, still nothing" shared only their opening and read as two matters). Pure.
 */
function sameHead(mine: readonly string[], theirs: readonly string[], myWords: ReadonlySet<string>, theirWords: ReadonlySet<string>): boolean {
  return mine.length > 0 && theirs.length > 0 && mine.every((w) => theirWords.has(w)) && theirs.every((w) => myWords.has(w));
}

/** sameSubjectCandidates over an index. `head: false` for a text that is no title (his message: a colon there names no subject). Pure. */
export function candidatesIn(index: SubjectIndex, title: string, opts: { head?: boolean } = {}): SubjectCandidate[] {
  const { rows, seenIn, everywhere } = index;
  const places = subjectPlaces(title);
  const all = new Set(places.flat());
  const telling = (w: string) => (seenIn.get(w) ?? 0) < everywhere;
  const mine = new Set([...all].filter(telling));
  const head = opts.head === false ? [] : headWords(title).filter((w) => mine.has(w));
  const out: SubjectCandidate[] = [];
  for (const r of rows) {
    if (otherItems(all, r.words) || otherHead(head, r.words) || otherHead(r.head, all)) continue;
    const shared = sharedCount(mine, r.words);
    if (!shared) continue;
    out.push({ id: r.t.id, title: r.t.title, taskId: r.task.id, taskTitle: r.task.title, shared, of: mine.size, theirs: r.theirs, updatedAt: r.t.updatedAt, ...(!sameHead(head, r.head, all, r.words) && sharesOnlyOpening(places, r.places, telling) ? { openingOnly: true as const } : {}) });
  }
  return out.sort((a, b) => b.shared - a.shared || b.updatedAt.localeCompare(a.updatedAt));
}

/** A title of this many telling words or fewer needs one more shared word: "Mac app build fails" is not "iOS app build fails". */
const SHORT_TITLE = 5;

/**
 * The open thread a new title clearly repeats: three telling words shared (four when either title is
 * short), and half of its own (review 2026-11-23: three shared words called "Mac app build icon
 * missing" the same as "Mac app build fails"). Not half of the other's too: that lost a true repeat in
 * one error told once by a place name and once by its short code in a longer title. Never one that
 * shares only the opening both titles have (sharesOnlyOpening). Pure.
 */
export function strongMatch(candidates: readonly SubjectCandidate[]): SubjectCandidate | undefined {
  return candidates.find((c) => !c.openingOnly && c.shared >= (Math.min(c.of, c.theirs) <= SHORT_TITLE ? 4 : 3) && c.shared * 2 >= c.of);
}

/**
 * The task's own threads and those of the tasks above, below and beside it (its team) that keep
 * threads: the ones `named` (a thread's tasks) always, then up to TREE_TASKS_MAX by relation and newest
 * change. 2026-11-24, the thread monitor's [copy]: his VP has 59 open tasks below it, and the one its
 * thread named came 47th in tree order, past the cap, so the copy rule never read it.
 * `closedWithinMs`: a task whose threads are all closed is read too when one closed that recently.
 */
export async function treeOpenThreads(taskId: string, named: readonly string[] = [], opts: { closedWithinMs?: number; now?: number } = {}): Promise<TreeThreads[]> {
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
  // With closedWithinMs (related threads), a task finished that recently is read for its closed threads too.
  const finishedWithin = (t: Task) => opts.closedWithinMs !== undefined && !!t.completed_at && (opts.now ?? Date.now()) - Date.parse(t.completed_at) <= opts.closedWithinMs;
  const live = treeAround(taskId, everything, opts.closedWithinMs !== undefined ? { allOpen: true } : {}).filter((a) => (a.task.phase !== 'COMPLETE' || finishedWithin(a.task)) && (keepsThreads(a.task) || (!!a.task.org_role && !leaderThreadsOff(a.task))));
  const around = [
    ...live.filter((a) => wanted.has(a.task.id)),
    ...live.filter((a) => !wanted.has(a.task.id))
      .sort((a, b) => (rank[a.relation] ?? 3) - (rank[b.relation] ?? 3) || (b.task.updated_at ?? '').localeCompare(a.task.updated_at ?? ''))
      .slice(0, TREE_TASKS_MAX),
  ];
  // Below it: its subtasks, and for Main or a lead the tasks of its team.
  const isBelow = (relation: string) => relation === 'descendant' || (relation === 'team' && !!self.org_role);
  const out: TreeThreads[] = [];
  const now = opts.now ?? Date.now();
  const within = opts.closedWithinMs;
  const holds = (t: OrgThread) => !t.closed || (within !== undefined && now - Date.parse(t.closed.at) <= within);
  for (const { task, below } of [{ task: self, below: false }, ...around.map((a) => ({ task: a.task, below: isBelow(a.relation) }))]) {
    const read = (await readThreads(task.id).catch(() => null))?.threads ?? [];
    // A finished task's leftover open threads hold no subject open: only its closed ones.
    const threads = within !== undefined && task.id !== taskId && task.phase === 'COMPLETE' ? read.filter((t) => t.closed) : read;
    if (threads.some(holds)) out.push({ task: { id: task.id, title: task.title }, threads, ...(below ? { below } : {}) });
  }
  return out;
}

/**
 * The new subjects of a status answer, sorted: `fresh` repeat no open thread of the tree (they open
 * one), `own` repeat an open thread of the task itself (the line is that thread's), `elsewhere` one
 * of another task (it keeps it; the line opens nothing). Never throws.
 */
export async function newSubjectsOnly<T extends { title: string }>(taskId: string, opened: readonly T[]): Promise<{ fresh: T[]; own: Array<{ item: T; id: string }>; elsewhere: Array<{ item: T; id: string; taskId: string }> }> {
  const out = { fresh: [] as T[], own: [] as Array<{ item: T; id: string }>, elsewhere: [] as Array<{ item: T; id: string; taskId: string }> };
  const tree = await treeOpenThreads(taskId).catch(() => [] as TreeThreads[]);
  const now = Date.now();
  for (const item of opened) {
    const match = tree.length ? strongMatch(sameSubjectCandidates(item.title, tree, now)) : undefined;
    if (!match) out.fresh.push(item);
    else if (match.taskId === taskId) out.own.push({ item, id: match.id });
    else out.elsewhere.push({ item, id: match.id, taskId: match.taskId });
  }
  return out;
}

/** Why handing him a thread was refused: a task around already asks its subject. Pure. */
export function sameSubjectAskRefusal(c: SubjectCandidate): string {
  return `Not handed to the user: "${c.taskTitle}" (${c.taskId}) already asks him this subject on its thread ${c.id} "${c.title}", and he sees `
    + 'that card on every node above it. One decision is asked in one place: write your thread without asking (state answered or working, '
    + `with your own result), or have that task take its ask off (task_send ${c.taskId}). When yours replaces a card that names your task, `
    + `send this again with supersedes ["${c.id}"]: it steps aside there. If yours is another decision, send it again with separate_reason `
    + 'saying how it differs.';
}

/**
 * A node handing him a thread (thread_update to needs) while a task around it already asks him on a
 * thread of its own that this one clearly repeats (strongMatch): 409 `same_subject`, unless
 * `separate_reason` says how it differs. Two cards asking one decision are never hidden behind one
 * another at the read (a pointer could hide an ask he never answered); the second ask is refused at
 * the write, where its writer can say it is another one. The user's own writes are never asked.
 */
export async function refuseSameSubjectAsk(taskId: string, title: string, tasks: readonly string[], by: ThreadWriter, input: { separate_reason?: unknown; supersedes?: readonly string[] }): Promise<void> {
  if (by === 'human' || (typeof input.separate_reason === 'string' && input.separate_reason.trim().length >= 10)) return;
  // A card it names as replaced steps aside with this write (thread-supersede.ts namedElsewhere), or the write is refused there.
  const replaced = new Set(input.supersedes ?? []);
  const asking = (await treeOpenThreads(taskId, tasks))
    .filter((b) => b.task.id !== taskId)
    .map((b) => ({ ...b, threads: b.threads.filter((t) => t.state === 'needs' && !replaced.has(t.id)) }));
  const hit = strongMatch(sameSubjectCandidates(title, asking, Date.now()));
  if (!hit) return;
  const { ThreadError } = await import('./threads-model.js');
  throw new ThreadError('same_subject', 409, sameSubjectAskRefusal(hit));
}
