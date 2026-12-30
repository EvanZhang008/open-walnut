/**
 * What a node holds on its Threads, told to its own AI (2026-11-29, the user, paraphrased: do not
 * decide by matching words whether a new thread repeats one; let it in, and above all let the node
 * know which threads it holds, after a compaction and again every so many turns, with each thread's
 * id and title and how many are done or wait on him, like a todo list it is reminded of; it fetches
 * the rest itself and judges a new subject by itself).
 *
 * Three texts, all pure, all from the same rows:
 *   - the inventory (`threadsHeldText`): counts, then the open threads grouped by the status his page
 *     shows (thread-status5.ts, judged as the page judges it: "answered" is the node's word on one reply,
 *     and told back to him as a thread's status it reads as finished, 2026-12-24), newest first, each `th-... "title"`, another task's (a task
 *     below's, or one handed to it: handedToTask) marked with that task, and its one line
 *     (TL;DR); rides the `threads-held` message hint (hint-registry.ts) whole at session start and after a
 *     compaction (the restatement goes through it). After them the other open threads of the tasks
 *     below (`beneath`): a lead opened a second thread for a matter a task below had one for, which no
 *     list of its had named. Every open thread is named: measured on made-up tasks with 40 open
 *     threads, a list cut at 18 left a second thread for the same matter in 9 of 30 runs, one with
 *     every title in 6, and still 3 of 20 when a hundred messages had come after it;
 *   - what changed (`threadsHeldChangeText`): from then on only the rows that say something else, on
 *     the next message for a change someone else made, else ten messages or HELD_WAKE_MS after the last note;
 *   - the create answer (`createdAnswer`): after thread_create, the node's other open threads, those
 *     of the tasks the new one names and those handed to it, with how to join the new one to one of them.
 * No word comparison picks or orders a line. The readers (threadsHeldFor, createdAnswerFor) never throw.
 */
import { createHash } from 'node:crypto';
import type { Task } from '../types.js';
import { registerMemoryHolder, stringCharsOf } from '../observability/memory-ledger.js';
import { pileOf, type UnreadPile } from './unread-pile.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';
import { STATUS5_WORDS, THREAD_STATUSES5, type ThreadStatus5, type Work5 } from './thread-status5.js';
import { pageStatusOf } from './thread-status5-served.js';
import { followUpJoinsNow, threadsLayersNow } from './thread-layers-switch.js';
import { nodeClosesNow } from './thread-node-close.js';
import { heldAsChat, joinWords } from './thread-agent-files-switch.js';
import { nodeShared } from './thread-view.js';
import { unreadHere } from './unread-here.js';
import { staleLine, stalePileOf, type StalePile } from './thread-tidy-stale.js';
import { tasksDoneLine, tasksDoneOf, type TasksDone } from './thread-tasks-done.js';
import { describeCall, labelGaps, labelMark, shortTldrCall, type LabelGap } from './thread-label-check.js';

/** One open thread as the texts show it; `task`: the task below (or named) that holds it. */
export interface HeldRow { id: string; title: string; /** Its status on his page (thread-status5.ts). */ status: ThreadStatus5; updatedAt: string; task?: { id: string; title: string }; latest?: string; /** His unread replies on it. */ unread?: number; /** What an own thread's label lacks (thread-label-check.ts labelGaps). */ gaps?: LabelGap[] }

/** An open thread of a task below that the node's list does not show (nothing of it waits on him there): the matter may live on it already. */
export type BeneathRow = Pick<HeldRow, 'id' | 'title' | 'updatedAt' | 'latest'> & { task: NonNullable<HeldRow['task']> };

export interface ThreadsHeldState {
  node: string;
  /** The node's own open threads. */
  own: HeldRow[];
  /** The open threads of other tasks on its list: of tasks below (thread-popup.ts poppedThreadsFor), and handed to it (handedToTask). */
  below: HeldRow[];
  /** The other open threads of the tasks below, newest change first: a new one is told with the next note, and is no reason for one. */
  beneath?: readonly BeneathRow[];
  /** Its own threads closed in the last 24 hours (a move to another node is no close). */
  closedDay: number;
  /**
   * Its pile of old answered threads to clear (thread-tidy-stale.ts), where it may close a finished
   * thread itself. Worked out only when the whole inventory is said (one send in ten): the state is
   * built on every send, and the pile of a node with hundreds of threads takes tens of milliseconds.
   */
  stale?: () => StalePile | null;
  /** Its own cards where unread replies pile up (unread-pile.ts), worked out only for the hint that names them. */
  piles?: () => UnreadPile[];
  /** Its own cards whose listed tasks are all complete (thread-tasks-done.ts) and that it was not told of: the whole list says it, once. */
  tasksDone?: readonly TasksDone[];
  /** Each own open thread: who opened it. */
  openedBy: Record<string, ThreadWriter | undefined>;
  /** Each own thread id no longer open: who ended it (its close, or who merged it away) and when. */
  endedBy: Record<string, ThreadWriter | undefined>;
  endedAt: Record<string, string | undefined>;
  /** Each own open thread that was closed and is open again through someone else, with no write of the node's: when. */
  backAt?: Readonly<Record<string, string>>;
}

/**
 * The inventory names EVERY open thread by its title: one it leaves out is one the node opens a second time
 * (a list cut at 18 lines never names most of 40). The first HELD_TLDRS_MAX
 * rows carry their one line too, fewer when the list would pass HELD_TLDRS_BYTES. No title is ever left out: what
 * the node was told is what the next notes are measured by, so one left out here would never be told.
 */
export const HELD_TLDRS_MAX = 18;
export const HELD_TLDRS_BYTES = 5_000;
const LATEST_CUT = 120;
/** The create answer: at most this many lines, and the characters they take together (the receipt is 2,000: answer.ts RECEIPT_MAX_CHARS). */
export const CREATED_LINES_MAX = 12;
export const CREATED_LINES_MAX_CHARS = 1_000;
/** A hint told on one message is not told on the next for a change alone: never twice in a row. */
export const HELD_MIN_GAP = 2;
/** How long after its last note a node is told on any message what changed, so one that gets few messages does not wait for ten; and a change made by someone else wakes it then (threads-held-wake.ts). */
export const HELD_WAKE_MS = 4 * 3600_000;
/** What was told at `toldAt` is HELD_WAKE_MS old. Pure. */
export const heldStale = (toldAt: string | undefined, nowMs: number): boolean => !!toldAt && nowMs - Date.parse(toldAt) >= HELD_WAKE_MS;
const TITLE_CUT = 60;
const TASK_CUT = 30;
const DAY_MS = 24 * 3_600_000;

/** Cut by characters, never inside one (an emoji is two UTF-16 units). Pure. */
const cut = (s: string, n: number): string => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  return chars.length > n ? `${chars.slice(0, n - 1).join('').trimEnd()}\u2026` : chars.join('');
};
const newestFirst = (a: Pick<HeldRow, 'updatedAt'>, b: Pick<HeldRow, 'updatedAt'>): number => b.updatedAt.localeCompare(a.updatedAt);
const onTask = (r: Pick<HeldRow, 'task'>): string => (r.task ? ` (task ${JSON.stringify(cut(r.task.title, TASK_CUT))} ${r.task.id})` : '');
const rowOf = (t: OrgThread, now: number, work: Work5, task?: HeldRow['task']): HeldRow => {
  const unread = unreadHere(t, now).read.length;
  // A thread of a task below is asked for its description on that task's own list, not on this one.
  const gaps = !task ? labelGaps(t) : [];
  return { id: t.id, title: t.title, status: pageStatusOf(t, now, work), updatedAt: t.updatedAt, ...(task ? { task } : {}), ...(t.latest ? { latest: t.latest } : {}), ...(unread ? { unread } : {}), ...(gaps.length ? { gaps } : {}) };
};
/** A row's count of replies he has not read ('' with none). */
const unreadOf = (r: HeldRow): string => (r.unread ? ` [${r.unread} unread by him]` : '');
/** An own row's one mark for what its label lacks; `room`: whether the list still marks one more (LABEL_MARKS_MAX). */
const markOf = (r: HeldRow, room: boolean): string => (r.gaps?.length && room ? ` ${labelMark(r.gaps)}` : '');
/** A row's one line after its title ('' for a task below's with none). */
const tldrOf = (r: Pick<HeldRow, 'latest' | 'task'>): string => (r.latest ? `: ${cut(r.latest, LATEST_CUT)}` : r.task ? '' : `: ${NO_TLDR}`);
/**
 * An own thread with no one line yet (opened before every thread got one at its open, or by his message): the list
 * says so, and its head asks the node to write each (2026-12-18, the user: "is this thread itself not
 * supposed to be updated ... like a task, regularly maintained? This TL;DR, at least?"). A thread of a
 * task below is that task's to keep.
 */
export const NO_TLDR = '(no TL;DR yet)';
/**
 * An own thread whose label lacks a description (opened before thread_create asked for one, or by
 * thread_file or thread_split, which take none) or whose TL;DR was cut to fit his card (2026-12-21: his
 * card showed a sentence ending in an ellipsis): its row carries one mark and a line of the list asks for
 * each, so every thread gets a whole label and keeps it (2026-12-19, #213 and #215 as relayed by ab0151cd).
 */
export const NO_DESCRIPTION = labelMark(['description']);
/**
 * At most this many rows carry the mark; the ask's own line counts the rest (2026-12-21: 16 of 22 open
 * threads had no description on one lead, so a mark on each costs every list): LABEL_ASK_MAX_BYTES caps
 * what the marks and that line add to one list, whatever the count.
 */
export const LABEL_MARKS_MAX = 5;
export const LABEL_ASK_MAX_BYTES = 500;
/** The list's line that asks for the missing pieces: how many rows lack each, how many are marked, and the call for each; '' for none. Pure. */
export function labelAsk(rows: readonly HeldRow[], marked: number): string {
  const n = rows.filter((r) => r.gaps?.length).length;
  if (!n) return '';
  const d = rows.filter((r) => r.gaps?.includes('description')).length;
  const t = rows.filter((r) => r.gaps?.includes('tldr')).length;
  const where = marked >= n ? 'each marked [fix: ...]' : marked ? `${marked} marked [fix: ...], ${n - marked} more after them` : 'none marked here';
  const parts = [...(d ? [`${d} with no description: ${describeCall()}`] : []), ...(t ? [`${t} with a tldr cut to fit his card: ${shortTldrCall()}`] : [])];
  return `${n} of yours to fix now (${where}): ${parts.join('; ')}.`;
}
/** The head's ask for the own threads with no one line, or ''. Pure. */
const tldrAsk = (rows: readonly HeldRow[]): string => {
  if (!rows.length) return '';
  const n = rows.filter((r) => !r.latest).length;
  // A line written before (an old status line, a line from before a combine) can say where it stood then:
  // the node reads each and rewrites what no longer holds (QA 2026-12-18: three cards kept "not started yet" after the work).
  // QA cw7 2026-12-18: rewrites at the list tied facts the replies only listed into a cause ("slugs holing the lettuce after rain").
  const stale = ' The line after each title of yours is its TL;DR: rewrite any that no longer says what it is and where it stands now, giving no cause the replies did not give.';
  return (n ? `${stale} ${n} of yours ${n === 1 ? 'has' : 'have'} no TL;DR: write each now in your own words, never a reply's sentence nor a cause no reply gave, thread_update {"id":"<id>","tldr":"<what it is and where it stands>"}.` : `${stale} Rewrite one by thread_update {"id":"<id>","tldr":"..."}.`);
};

/** The list's groups, one per word of the page, most urgent first. Done here is one he read whose thread is still open. */
const GROUPS = [...new Set(THREAD_STATUSES5.map((status) => STATUS5_WORDS[status]))].map((word) => ({ of: THREAD_STATUSES5.filter((s) => STATUS5_WORDS[s] === word), head: word === STATUS5_WORDS.done ? `${word} (still open)` : word,
  // 2026-12-25: a card nobody worked on any more still said WIP, and he waited for nothing.
  ...(word === STATUS5_WORDS.wip ? { say: ' (he reads it as "wait for it": go on with each, or say it done or snoozed)' } : {}) }));

/** The node's own rows, below rows and counts from its threads file and the threads shown on it from below. Pure. */
export function heldStateOf(node: string, threads: readonly OrgThread[], below: ReadonlyArray<OrgThread & { owner?: { task_id: string; title: string } }>, now: number, tidy = false, held: (t: OrgThread) => boolean = heldAsChat, work: Work5 = {}): ThreadsHeldState {
  // `held` (heldAsChat): his chat message Walnut holds on its own while the turn
  // runs is no thread yet: never listed, never news (QA 2026-12-18: 2 to 5 such rows a list).
  const own = threads.filter((t) => !t.closed && !t.movedTo && !held(t));
  let pile: StalePile | null | undefined, piles: UnreadPile[] | undefined;
  const stale = tidy ? () => (pile === undefined ? (pile = stalePileOf({ taskId: node, threads: threads as OrgThread[] }, now)) : pile) : undefined;
  const openedBy: ThreadsHeldState['openedBy'] = {};
  const endedBy: ThreadsHeldState['endedBy'] = {};
  const endedAt: ThreadsHeldState['endedAt'] = {};
  // A thread a node opened for his chat by thread_create holds no opener: who did is kept on it (chatOpenedBy).
  for (const t of own) openedBy[t.id] = t.opener?.by ?? t.chatOpenedBy;
  // He opened it again (reopenedByHim), or news for him did (news-opens-card.ts).
  const backAt = Object.fromEntries(own.flatMap((t) => { const at = [t.reopenedByHim ?? '', t.openedAgain?.at ?? ''].sort().pop(); return at ? [[t.id, at]] : []; }));
  for (const t of threads) {
    if (t.closed) { endedBy[t.id] = t.closed.by; endedAt[t.id] = t.closed.at; }
    // Who merged it away: recorded with the merge (wasBy); an older merge has no writer (unknown, never the target's last one).
    for (const was of t.was ?? []) if (!(was in endedBy)) { endedBy[was] = t.wasBy?.[was]?.by; endedAt[was] = t.wasBy?.[was]?.at; }
  }
  const mine = new Set(own.map((t) => t.id));
  return {
    node,
    own: own.map((t) => rowOf(t, now, work)).sort(newestFirst),
    below: below.filter((t) => !t.closed && !mine.has(t.id) && t.owner && t.owner.task_id !== node)
      .map((t) => rowOf(t, now, work, { id: t.owner!.task_id, title: t.owner!.title })).sort(newestFirst),
    closedDay: threads.filter((t) => t.closed && !t.movedTo && now - Date.parse(t.closed.at) <= DAY_MS).length,
    ...(stale ? { stale } : {}),
    piles: () => (piles ??= own.flatMap((t) => pileOf(t, now) ?? [])),
    openedBy, endedBy, endedAt, backAt,
  };
}

/** What a node's card line does to a thread of a task below, as to any node's (card-line-below.ts; 2026-12-19: any task writes any thread). */
export const BELOW_WRITES = 'write there only a result or a decision; progress: its tldr (thread_update)';

/** The head over the open threads of tasks below that wait on nothing of his. */
export const BENEATH_HEAD = 'On tasks below, a new subject may be one of these:';

/** What the list asks of the node: the labels to fix (`marked` rows carry the mark), the cards whose tasks are all complete, the old ones. */
function asksOf(s: ThreadsHeldState, marked: number): string[] {
  const label = labelAsk(s.own, marked), ended = tasksDoneLine(s.tasksDone ?? []), pile = s.stale?.() ?? null;
  return [...(label ? [label] : []), ...(ended ? [ended] : []), ...(pile ? [staleLine(pile)] : [])];
}

/** The other open threads of tasks below: each task once, its threads under it, the task that changed last first. */
function beneathLines(rows: readonly BeneathRow[], line: (r: BeneathRow) => string): string[] {
  const by = new Map<string, BeneathRow[]>();
  for (const r of rows) by.set(r.task.id, [...(by.get(r.task.id) ?? []), r]);
  return rows.length ? [BENEATH_HEAD, ...[...by.values()].flatMap((of) => [`${JSON.stringify(cut(of[0]!.task.title, TASK_CUT))} ${of[0]!.task.id}:`, ...of.map(line)])] : [];
}

/** The inventory text: every open thread's title, the first ones with their one line; null for a node with none. Pure. */
export function threadsHeldText(s: ThreadsHeldState): string | null {
  const all = [...s.own, ...s.below], beneath = s.beneath ?? [];
  if (!all.length && !beneath.length) return null;
  const counts = GROUPS.map((g) => ({ ...g, n: all.filter((r) => g.of.includes(r.status)).length })).filter((g) => g.n);
  const head = !all.length ? 'You hold no open thread. Check a new subject against these:' : `Your ${all.length} open threads by the status his page shows (thread_get reads one): ${counts.map((g) => `${g.n} ${g.head}`).join(', ')}`
    + `${s.below.length ? ` (${s.below.length} held by other tasks, each marked with its task: ${BELOW_WRITES})` : ''}; ${s.closedDay} closed in the last 24 hours. Check a new subject against them.${tldrAsk(s.own)}`;
  // `tldrs`: how many rows still carry their one line.
  const render = (tldrs: number): string => {
    let shown = 0, marked = 0;
    const said = (r: Pick<HeldRow, 'latest' | 'task'>) => (++shown <= tldrs ? tldrOf(r) : '');
    const line = (r: HeldRow): string => {
      const mark = markOf(r, marked < LABEL_MARKS_MAX);
      if (mark) marked++;
      return `- ${r.id} ${JSON.stringify(cut(r.title, TITLE_CUT))}${said(r)}${unreadOf(r)}${mark}${onTask(r)}`;
    };
    const own = GROUPS.flatMap((g) => {
      // A decision before what he only reads, under the one word.
      const rows = g.of.flatMap((s) => all.filter((r) => r.status === s).sort(newestFirst));
      return rows.length ? [`${g.head}${g.say ?? ''}:`, ...rows.map(line)] : [];
    });
    // The node's own first, then those of tasks below.
    const theirs = beneathLines(beneath, (r) => `- ${r.id} ${JSON.stringify(cut(r.title, TITLE_CUT))}${said(r)}`);
    return [head, ...own, ...theirs, ...asksOf(s, marked)].join('\n');
  };
  let tldrs = Math.min(all.length + beneath.length, HELD_TLDRS_MAX);
  while (tldrs > 0 && Buffer.byteLength(render(tldrs), 'utf8') > HELD_TLDRS_BYTES) tldrs--;
  return render(tldrs);
}

/**
 * What a row says, in a few letters: the key a node was told holds it, so the next note is the rows that say
 * something else now. A row of its own counts by its title and status (it writes its own line itself).
 */
const markOfRow = (r: HeldRow): string => shortHash([r.title, r.status, ...(r.task ? [r.latest ?? ''] : [])].join('\n'));
const beneathMark = (r: BeneathRow): string => shortHash(r.title);
const shortHash = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 5);

/**
 * What the node holds after a note, as the hint's identity: each row's id and mark, its own, those shown from
 * below, the other open ones of tasks below. `held2`: a key of before 2026-12-30 (ids alone, of a list cut at
 * 18 lines) is not read, so such a node gets the whole list once.
 */
export const heldKeyOf = (s: ThreadsHeldState): string => {
  const part = (rows: ReadonlyArray<{ id: string }>, mark: (r: never) => string) => rows.map((r) => `${r.id}.${mark(r as never)}`).sort().join(',');
  return `held2:${part(s.own, markOfRow)}|${part(s.below, markOfRow)}|${part(s.beneath ?? [], beneathMark)}`;
};

function parseKey(key: string | undefined): Told | null {
  // A fourth part (`|~ids`, heldIdentity) names threads that ended outside the list: no part of the list.
  const m = /^held2:([^|]*)\|([^|]*)\|([^|]*)(?:\|.*)?$/.exec(key ?? '');
  if (!m) return null;
  const rows = (x: string) => new Map(x.split(',').filter(Boolean).map((r) => { const dot = r.lastIndexOf('.'); return [r.slice(0, dot), r.slice(dot + 1)] as const; }));
  return { own: rows(m[1]!), below: rows(m[2]!), beneath: rows(m[3]!) };
}

type Rows = ReadonlyMap<string, string>;
interface Told { own: Rows; below: Rows; beneath: Rows }
/** `back`: those of `added` that were closed and are open again. */
export interface HeldChanges { added: HeldRow[]; removed: string[]; back: ReadonlySet<string> }

/**
 * What changed on its open threads since `told` (the list told at `toldAt`) through someone else: a
 * thread below that came or went, one of its own opened, closed or merged away by another writer (the
 * user, Walnut, a task below), one it opened after that list that another then closed or merged, and one
 * that was closed and is open again: by its time, for the list it was told may name it (a close of the
 * node's own is no news), or not name it, and who first opened it says nothing of either.
 * What the node did itself is no news to it. Pure.
 */
export function foreignChanges(told: Told, s: ThreadsHeldState, toldAt?: string): HeldChanges {
  const me: ThreadWriter = `task:${s.node}`;
  const below = new Set(s.below.map((r) => r.id));
  const own = new Set(s.own.map((r) => r.id));
  const back = new Set(Object.entries(s.backAt ?? {}).filter(([, at]) => !!toldAt && at > toldAt).map(([id]) => id));
  const added = [...s.below.filter((r) => !told.below.has(r.id)), ...s.own.filter((r) => back.has(r.id) || (!told.own.has(r.id) && s.openedBy[r.id] !== me))];
  const removed = [...told.below.keys()].filter((id) => !below.has(id));
  for (const id of told.own.keys()) if (!own.has(id) && s.endedBy[id] !== me) removed.push(id);
  // Opened after the list (so not in it) and ended since by another: the node never heard it went.
  if (toldAt) {
    for (const [id, at] of Object.entries(s.endedAt)) {
      if (at && at > toldAt && !told.own.has(id) && !told.below.has(id) && s.endedBy[id] !== me) removed.push(id);
    }
  }
  return { added: added.sort(newestFirst), removed: [...new Set(removed)], back };
}

/** Whether anything changed through someone else (foreignChanges). Pure. */
export function changedByOthers(told: Told, s: ThreadsHeldState, toldAt?: string): boolean {
  const c = foreignChanges(told, s, toldAt);
  return c.added.length + c.removed.length > 0;
}

/**
 * Whether the list told as `toldHash` at `toldAt` changed through someone else since (changedByOthers):
 * false when that hash cannot be read, so an old or odd hash never wakes a node (threads-held-wake.ts). Pure.
 */
export function heldChangedSince(s: ThreadsHeldState, toldHash: string | undefined, toldAt?: string): boolean {
  const told = parseKey(toldHash);
  return !!told && changedByOthers(told, s, toldAt);
}

/**
 * The hint's identity (its `on_change` compares it): what it holds now when that changed through someone
 * else since it was told, at least HELD_MIN_GAP messages ago; else what it was told, so its own writes and
 * a change right after a note say nothing. HELD_WAKE_MS after a note it is due on any message, however few
 * came since. Null with no open thread. `sinceTold`: messages since it was last told (none: never);
 * `toldAt`: when. Pure.
 */
export function heldIdentity(s: ThreadsHeldState | null | undefined, toldHash: string | undefined, sinceTold: number | undefined, toldAt?: string, nowMs: number = Date.now()): string | null {
  if (!s || (!s.own.length && !s.below.length && !s.beneath?.length)) return null;
  const now = heldKeyOf(s);
  const told = parseKey(toldHash);
  if (!told || toldHash === undefined) return now;
  if (heldStale(toldAt, nowMs)) return `${now}|@${toldAt}`;
  if (sinceTold !== undefined && sinceTold < HELD_MIN_GAP) return toldHash;
  const { added, removed, back } = foreignChanges(told, s, toldAt);
  if (!added.length && !removed.length) return toldHash;
  // A thread it opened after that list and another then ended, or one closed and open again since, leaves
  // the open ids as they were told: name it in the identity, or the change would compare equal and never be told.
  const outside = [...removed.filter((id) => !told.own.has(id) && !told.below.has(id)), ...back].sort();
  return outside.length ? `${now}|~${outside.join(',')}` : now;
}

/**
 * What the node's list says now that it did not when it was told `toldHash`: the rows that are new or say
 * something else, as the list writes them, and the ids that left it. `asks`: with what the list asks of the
 * node. '' when there is nothing to say; null when the whole list is due instead (nothing told to compare
 * with, or a change as long as the list). Pure.
 */
export function threadsHeldChangeText(s: ThreadsHeldState, toldHash: string | undefined, toldAt?: string, asks = false): string | null {
  const told = parseKey(toldHash);
  if (!told) return null;
  const { added, removed, back } = foreignChanges(told, s, toldAt);
  const isNew = new Set(added.map((r) => r.id));
  const says = (was: Rows, r: HeldRow) => was.has(r.id) && !isNew.has(r.id) && was.get(r.id) !== markOfRow(r);
  const rows = [...added, ...[...s.own.filter((r) => says(told.own, r)), ...s.below.filter((r) => says(told.below, r))].sort(newestFirst)];
  const beneath = (s.beneath ?? []).filter((r) => told.beneath.get(r.id) !== beneathMark(r));
  // One that moved between the node and a task below, or that waits on him no more there, is open still: not gone.
  const open = new Set((s.beneath ?? []).map((r) => r.id)), here = new Set([...s.own, ...s.below].map((r) => r.id));
  const left = [...removed, ...[...told.beneath.keys()].filter((id) => !here.has(id))].filter((id) => !isNew.has(id) && !open.has(id));
  // The ones it is asked to label are named too, changed or not: the list that marked them may be long ago.
  const toFix = asks ? s.own.filter((r) => r.gaps?.length).slice(0, LABEL_MARKS_MAX) : [], fixes = new Set(toFix.map((r) => r.id)), listed = new Set(rows.map((r) => r.id));
  const more = asks ? asksOf(s, toFix.length) : [];
  const line = (r: HeldRow): string => `- ${r.id} [${STATUS5_WORDS[r.status]}] ${JSON.stringify(cut(r.title, TITLE_CUT))}${tldrOf(r)}${back.has(r.id) ? ' (closed before, open again)' : ''}${unreadOf(r)}${markOf(r, fixes.has(r.id))}${onTask(r)}`;
  const changed = rows.length + beneath.length + left.length > 0;
  if (!changed && !more.length) return '';
  const text = [
    changed ? `Your list of open threads changed since you last read it (${s.own.length + s.below.length} on it now; thread_list reads them all):` : `Your ${s.own.length + s.below.length} open threads (thread_list reads them all):`,
    ...(rows.length ? ['New or changed on it:', ...rows.map(line)] : []),
    ...beneathLines(beneath, (r) => `- ${r.id} ${JSON.stringify(cut(r.title, TITLE_CUT))}${tldrOf(r)}`),
    ...(left.length ? [`Open no more, or on no task of yours (thread_get says which): ${left.join(', ')}.`] : []),
    ...toFix.filter((r) => !listed.has(r.id)).map(line), ...more,
  ].join('\n');
  return text.length < (threadsHeldText(s)?.length ?? 0) ? text : null;
}

/** A row of the create answer. Pure. */
const createdLine = (r: HeldRow): string => `${r.id} [${STATUS5_WORDS[r.status]}] ${JSON.stringify(cut(r.title, TITLE_CUT))}${r.task ? ` on task ${r.task.id}` : ''}`;

/**
 * The create answer: the node's other open threads and the open threads of the tasks the new one
 * names, newest first, at most CREATED_LINES_MAX lines in CREATED_LINES_MAX_CHARS, the rest as a
 * count; and one sentence on joining the new one to one of them (a call: a card line's merge= merges
 * nothing, thread-agent-files-switch.ts mergeLineRefused). Null when there is none. Pure.
 */
export function createdAnswer(newId: string, rows: readonly HeldRow[]): { open_threads: string[]; same_matter: string } | null {
  const seen = new Set([newId]);
  const all = [...rows].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))).sort(newestFirst);
  if (!all.length) return null;
  const out: string[] = [];
  let used = 0;
  for (const r of all) {
    const l = createdLine(r);
    if (out.length >= CREATED_LINES_MAX || used + l.length > CREATED_LINES_MAX_CHARS) break;
    out.push(l);
    used += l.length;
  }
  if (all.length > out.length) out.push(`and ${all.length - out.length} more: thread_list`);
  const join = joinWords(newId, '<that id>', true);
  // threads_layers: another question of one's matter hangs under it, never merged (thread-under.ts; a branch is node-local).
  // threads_followup_joins: a bare branch_of of his message's thread joins it, so only a separate piece of work named goes under (thread-followup-joins.ts).
  const under = followUpJoinsNow() ? `a separate piece of work of one: thread_update {"id":"${newId}","branch_of":"<that id>","separate_reason":"<why>"}` : `a separate question of one: thread_update {"id":"${newId}","branch_of":"<that id>"}`;
  if (threadsLayersNow()) return { open_threads: out, same_matter: `If the new thread serves the work of one of your open threads, join them: ${join}. If it is ${under}.` };
  return { open_threads: out, same_matter: `If the new thread is the same matter as one of these open threads, join them: ${join}.` };
}

/** The threads of other tasks a node hears of: those its list shows (`rows`), and the other open ones of the tasks below it. */
interface Others { rows: ReadonlyArray<OwnedThread>; beneath: readonly BeneathRow[] }
/** The threads below shown on a node, read at most once per this long (a send to a busy node reads them on every message). */
const BELOW_TTL_MS = 30_000;
const belowCache = new Map<string, Others & { at: number; chars: number }>();
/** Lets go of every read older than its 30 s: a node that stopped getting messages holds nothing. */
function dropStaleBelow(now: number): void {
  for (const [id, hit] of belowCache) if (now - hit.at >= BELOW_TTL_MS) belowCache.delete(id);
}
registerMemoryHolder({
  name: 'threads-held.below',
  // At most 200 nodes' threads below, each kept 30 s; their texts at two bytes a char.
  budgetBytes: 8 * 1024 * 1024,
  read: () => {
    dropStaleBelow(Date.now());
    let chars = 0;
    for (const hit of belowCache.values()) chars += hit.chars;
    return { entries: belowCache.size, chars };
  },
});

type OwnedThread = OrgThread & { owner?: { task_id: string; title: string } };

/**
 * The threads of other tasks that the node's list shows, with their owners (card-line-below.ts
 * writes a line for one there): those of tasks below as its Threads list them for him (those that
 * wait on him, and the results its own threads carry: the route's read), and those handed to it
 * (handedToTask).
 */
export const belowOf = async (nodeId: string, now: number = Date.now()): Promise<ReadonlyArray<OwnedThread>> => (await othersOf(nodeId, now)).rows;

/** belowOf's threads, and the other open ones of the tasks below (BeneathRow), one read for both. */
async function othersOf(nodeId: string, now: number): Promise<Others> {
  const hit = belowCache.get(nodeId);
  if (hit && now - hit.at < BELOW_TTL_MS) return hit;
  const popup = await import('./thread-popup.js');
  const open: OwnedThread[] = await popup.openBelow(nodeId);
  let rows: OwnedThread[] = [];
  if (await popup.threadsPopUpOn()) {
    const popped = await popup.poppedThreadsFor(nodeId, { reader: 'above-held' });
    const view = await (await import('./node-view.js')).nodeThreadsView(nodeId, { reader: 'held' });
    rows = view.carried.length ? [...popped, ...await popup.carriedRows(view.carried, popped)] : popped;
  }
  // His page lists what a task kept local asks him; its agent above is told none of it (thread-popup.ts keptFrom). A hand-off is the task's own word.
  const kept = await popup.keptFromViewer(nodeId);
  rows = rows.filter((t) => !t.owner || !kept(t.owner.task_id));
  const listed = new Set(rows.map((t) => t.id));
  rows = [...rows, ...(await handedToTask(nodeId)).filter((t) => !listed.has(t.id))];
  const shown = new Set(rows.map((t) => t.id));
  const beneath = open.filter((t) => !shown.has(t.id) && !heldAsChat(t)).sort(newestFirst)
    .map((t): BeneathRow => ({ id: t.id, title: t.title, updatedAt: t.updatedAt, ...(t.latest ? { latest: t.latest } : {}), task: { id: t.owner!.task_id, title: t.owner!.title } }));
  dropStaleBelow(now);
  const made = { at: now, chars: stringCharsOf(rows) + stringCharsOf(beneath), rows, beneath };
  belowCache.set(nodeId, made);
  if (belowCache.size > 200) belowCache.delete(belowCache.keys().next().value as string);
  return made;
}

/** The open threads of other tasks a new one of `nodeId` may be about, newest change first: for the answer of its open. Empty on any error. */
export async function othersToJoin(nodeId: string): Promise<BeneathRow[]> {
  try {
    const { rows, beneath } = await othersOf(nodeId, Date.now());
    return [...rows.flatMap((t) => (t.owner && t.owner.task_id !== nodeId ? [{ id: t.id, title: t.title, updatedAt: t.updatedAt, ...(t.latest ? { latest: t.latest } : {}), task: { id: t.owner.task_id, title: t.owner.title } }] : [])), ...beneath].sort(newestFirst);
  } catch { return []; }
}

/** How far up a parent chain the handed threads are looked for (a loop in the chain ends there too). */
const HANDED_DEPTH_MAX = 20;

/**
 * The open threads handed to `taskId` that list it, on the tasks that hand work on: its parent chain
 * and every open Org node (Main and the leads, of any team: a hand-off from another team stays on its
 * sender too). Work handed to it stays where it lives (thread-handoff-run.ts handOne; 2026-12-22, the
 * user: hand the thread over and the task updates it, no move). On the task's own list, so its lines
 * go there and a new subject is checked against them. Never throws.
 */
export async function handedToTask(taskId: string): Promise<OwnedThread[]> {
  try {
    const [{ orgTasks }, { orgPlaces }, { readThreads }, { keepsThreads, threadsLeader }, { orgDisplayTitle }] = await Promise.all([
      import('./org-store.js'), import('./thread-follow.js'), import('./threads-store.js'), import('./keeps-threads.js'), import('./org-tree.js'),
    ]);
    const p = orgPlaces(await orgTasks());
    const me = p.byId.get(taskId);
    if (!me) return [];
    const above: string[] = [];
    for (let up = me.parent_task_id; up && up !== taskId && !above.includes(up) && above.length < HANDED_DEPTH_MAX; up = p.byId.get(up)?.parent_task_id) above.push(up);
    for (const t of p.all) if (threadsLeader(t) && t.phase !== 'COMPLETE' && t.status !== 'done' && t.id !== taskId && !above.includes(t.id)) above.push(t.id);
    const out: OwnedThread[] = [];
    for (const id of above) {
      const holder = p.byId.get(id);
      if (!holder || !keepsThreads(holder)) continue;
      const owner = { task_id: id, title: orgDisplayTitle(holder as Task) };
      for (const t of (await readThreads(id)).threads) if (!t.closed && !t.movedTo && !heldAsChat(t) && (t.tasks ?? []).includes(taskId)) out.push({ ...t, owner });
    }
    return out;
  } catch {
    return [];
  }
}

/** Forget one node's cached threads of other tasks: one was just handed to it. */
export function forgetOthersOf(nodeId: string): void { belowCache.delete(nodeId); }

/** Tests: forget the cached threads below. */
export function resetThreadsHeldCacheForTests(): void { belowCache.clear(); }

/** Who works now for the threads of `taskId`, as the page's read of it takes them (org-threads-v1.ts shapeAnswer). */
const workOn = async (taskId: string): Promise<Work5> => (await import('./thread-group-fields.js')).entryInputsFor(taskId);

/** The inventory's state for a task that keeps Threads, or null (none, no open thread, any error). Never throws. */
export async function threadsHeldFor(task: Pick<Task, 'id' | 'org_role' | 'threads_on' | 'phase'> | null | undefined, now = Date.now()): Promise<ThreadsHeldState | null> {
  try {
    const { keepsThreads } = await import('./keeps-threads.js');
    if (!task || !keepsThreads(task) || task.phase === 'COMPLETE') return null;
    const { readThreads } = await import('./threads-store.js');
    const threads = (await readThreads(task.id)).threads;
    const { rows, beneath } = await othersOf(task.id, now);
    const s: ThreadsHeldState = { ...heldStateOf(task.id, threads, rows, now, nodeClosesNow(), heldAsChat, await workOn(task.id)), ...(beneath.length ? { beneath } : {}) };
    if (!s.own.length && !s.below.length && !beneath.length) return null;
    const done = await tasksDoneOf(task.id, threads.filter((t) => !heldAsChat(t)), now);
    return done.length ? { ...s, tasksDone: done } : s;
  } catch {
    return null;
  }
}

/** The create answer for a thread a node just opened (`named`: its tasks). Null for none or on any error. Never throws. */
export async function createdAnswerFor(taskId: string, thread: Pick<OrgThread, 'id'>, named: readonly string[] = []): Promise<{ open_threads: string[]; same_matter: string } | null> {
  try {
    const [{ readThreads }, { listTasksByIds }] = await Promise.all([import('./threads-store.js'), import('../task-manager.js')]);
    const tasks = await listTasksByIds([taskId, ...named.filter((id) => id !== taskId)]);
    // His chat Walnut holds while a turn runs is no open thread to join, here or on a task named (heldAsChat).
    const now = Date.now();
    const mine = await workOn(taskId);
    const rows: HeldRow[] = (await readThreads(taskId)).threads.filter((t) => !t.closed && !t.movedTo && !heldAsChat(t)).map((t) => rowOf(t, now, mine));
    const kept = await (await import('./thread-popup.js')).keptFromViewer(taskId);
    for (const t of tasks) {
      if (t.id === taskId || kept(t.id)) continue;
      const theirs = (await readThreads(t.id).catch(() => null))?.threads ?? [];
      const work = await workOn(t.id);
      for (const x of theirs) if (!x.closed && !x.movedTo && !heldAsChat(x)) rows.push(rowOf(x, now, work, { id: t.id, title: t.title }));
    }
    // The threads handed to it: one may be where this matter already lives.
    for (const x of await handedToTask(taskId)) rows.push(rowOf(x, now, mine, { id: x.owner!.task_id, title: x.owner!.title }));
    return createdAnswer(thread.id, rows);
  } catch {
    return null;
  }
}
