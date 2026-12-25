/**
 * What reading an older release's threads as one record per message (thread-one-record.ts) does to
 * each, before anything is stored: the counts of rowOf, the check's own reading of the outcome
 * (thread-one-record-check.ts), and the group the thread leaves and enters (its group is its status).
 * Ids, numbers and field names, NEVER a word of a thread. one-record-look-run.ts keeps them,
 * GET /api/v1/org/threads-one-record reads them. Nothing else calls this reading yet: his cards and the
 * store are as they were. The release that reads threads so replaces it. Pure.
 */
import { listed, oneRecordSteps } from './thread-one-record.js';
import { notable as rowNotable, rowOf, totalsOf, type OneRecordRow } from './thread-one-record-count.js';
import { checkNode, checkThread, type Checked } from './thread-one-record-check.js';
import { comparing, itemStatus, lineOf, paragraphsOf, threadItems, validReplies } from './one-record-look-parts.js';
import { answeredPostUnread, corrected, drawnThenRead, drawnUnread, inNoBox, LEFT_NEEDS_YOU, READ_FOR, readAtWrite, UNREAD_THEN_READ, type ReadAfter } from './one-record-look-page.js';
import { status5Of, type Status5Thread } from './thread-status5.js';
import { threadGroupWhy, type GroupedThread, type ThreadGroup } from './thread-groups.js';
import { hisOwnAct, isTold, actedOn } from './thread-requests.js';
import type { NumberMarks } from './thread-requests-write.js';
import { sharedAnswers, shownToHim, snoozedNow } from './thread-view.js';
import { REPLY_ID_RE } from './thread-message-fields.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

export interface LookRow extends OneRecordRow {
  /** What must not be, by the check's own reader: none of it, or the thread is not ready. */
  faults?: Record<string, number>;
  /** Texts that are no message of their own after, by what became of each. */
  left?: Record<string, number>;
  /** An open thread in another group after: the one it was in, the one it is in. */
  moved?: [ThreadGroup, ThreadGroup];
  /** Why it stood where it did, and what of it is to read now. */
  movedWhy?: string;
  /** A combined reply made before, whose parts now stand on their own (they name his messages, not the node's). */
  combinedApart?: true;
  /** Words his card draws unread today, and how many of them are read in the thread as it is read now, each by its reason (one-record-look-page.ts READ_FOR). */
  drawn?: number;
  readFor?: Record<string, number>;
  /** Of those his own press read, and those with no reason known: the box, his press, and when. */
  readBy?: ReadAfter[];
  /** By the status his card's head says (thread-status5.ts), when it changes: Needs you is `decide` and `read`. */
  status?: [string, string];
  /** Replies the node corrected since: today's page draws none of them, and each is a message of its own after, read. */
  putRight?: number;
  /** Stored words of the node in no box of today's card, and those no message says after (`hiddenFromHim`). */
  hidden?: [number, number];
  /** Texts with a read mark of the moment they were written, by kind. */
  readAtWrite?: Record<string, number>;
  open?: true;
  /** Its first post is a question he answered, and his card still draws it unread. */
  answeredPost?: true;
  /** It stood under Needs you with nothing unread on its card and no decision, so with no key to press, and stands there no more. */
  nothingToPress?: true;
  /** Unread messages under one of his, of one session, that stand whole in another there: read as two for now. */
  inside?: number;
}

/**
 * The group of an open thread once its status is its group: a decision of his list that stands, then words
 * of it he has not read; else what its state gives it, as today. One put aside, or folded under another's
 * decision, waits. Pure.
 */
function groupAfter(t: OrgThread, now: number, node: string): ThreadGroup {
  if (t.foldedUnder || snoozedNow(t as unknown as GroupedThread, now)) return 'waiting';
  const all = threadItems(t).map((x) => itemStatus(x, now));
  if (all.includes('decide')) return 'needs';
  if (all.includes('read')) return 'read';
  return threadGroupWhy(readThrough(t), false, now, undefined, node).group;
}
/** `t` with nothing of it left for him: its state says where it stands. */
const readThrough = (t: OrgThread): GroupedThread => ({ ...t, ...(t.state === 'needs' ? { state: 'working' } : {}) }) as unknown as GroupedThread;

/** `part` stands in `whole` word for word as whole sentences, and is not all of it. Pure. */
export function standsInside(part: string, whole: string): boolean {
  const [p, w] = [part, whole].map((x) => paragraphsOf(x).map(lineOf).join('\n')) as [string, string];
  if (!p || p.length >= w.length) return false;
  const ends = (x: string) => /[.!?\u2026\u3002\uFF01\uFF1F]["')\]*_]*$/.test(x);
  for (let i = w.indexOf(p); i >= 0; i = w.indexOf(p, i + 1)) {
    const [before, after] = [w.slice(0, i), w.slice(i + p.length)];
    if ((!before || before.endsWith('\n') || (/\s$/.test(before) && ends(before.trimEnd()))) && (!after || after.startsWith('\n') || (/^\s/.test(after) && ends(p)))) return true;
  }
  return false;
}
/** Under one message of his, of one session, both unread: how many stand whole in another. Pure. */
const insideAnother = (t: OrgThread): number => [t.opener, ...t.messages].reduce((n, h) => {
  const rs = validReplies((h as { replies?: unknown } | undefined)?.replies).filter((r) => !actedOn(r) && r.kind !== 'ask' && !isTold(r));
  return n + rs.filter((r) => rs.some((o) => o !== r && o.sid === r.sid && standsInside(r.text, o.text))).length;
}, 0);

const NEEDS_HIM: ReadonlySet<string> = new Set(['decide', 'read']);
const NEEDS_YOU: ReadonlySet<ThreadGroup> = new Set(['needs', 'read']);
/** A decision on it that he answered himself. */
const settledByHim = (t: OrgThread): boolean => threadItems(t).some((x) => x.reply?.kind === 'ask' && hisOwnAct(x.reply.acted?.how));

/** The letter or the Board choice it waits on is over. */
const heldOver = (t: OrgThread): boolean => !t.ask && !t.options?.length && [t.letter, t.choice].some((h) => !!(h as { done?: unknown; off?: unknown } | undefined)?.done || !!(h as { off?: unknown } | undefined)?.off);

/** One of its messages is snoozed now. */
const putAside = (t: OrgThread, now: number): boolean => threadItems(t).some((x) => itemStatus(x, now) === 'wait');

const partsApart = (t: OrgThread): boolean => !!t.compact && !t.compact.undone && (t.compact.parts as ReadonlyArray<{ id?: string }>).some((p) => !!p.id && !REPLY_ID_RE.test(p.id));

/** Which part of a thread's look a step was: the reading itself, which a later release does, or the look's own check and counts. */
export type LookStage = 'reading' | 'check';

/**
 * A node's threads as stored (`file`), each looked at: the caller sets the pace between its reading, the
 * check and the counts (a stage: that part of it, not done with that thread yet), so a long thread is no one step.
 * The last holds what is wrong with the node itself, under no thread's id. Pure.
 */
export function* lookAtNode(file: ThreadsFile, marks: NumberMarks, at: string, steps: typeof oneRecordSteps = oneRecordSteps): Generator<LookRow | null | LookStage> {
  const now = Date.parse(at);
  const shared = sharedAnswers(file.threads);
  const threads: OrgThread[] = [];
  for (const x of steps(file, marks)) {
    if (!x) { yield 'reading'; continue; }
    const { was, thread, made, failed } = x;
    threads.push(thread);
    if (failed) { yield { ...rowOfNode(file.taskId), thread: was.id, faults: { 'could not be read as one record per message': 1 } }; continue; }
    if (made) yield 'reading';
    // His page's own rule beside the reading's: not pressed means not read.
    const drawn = drawnUnread(was, shared, now);
    const { faults, left, why }: Checked = thread === was ? { faults: {}, left: {}, why: {} } : checkThread(was as unknown as Record<string, unknown>, thread as unknown as Record<string, unknown>, drawn.map((u) => u.text));
    if (!made) { yield Object.keys(faults).length ? { ...rowOfNode(file.taskId), thread: was.id, faults } : null; continue; }
    yield 'check';
    const row: LookRow = comparing(() => rowOf(was, { ...made, thread }, { node: file.taskId, at, shared }));
    const read = comparing(() => drawnThenRead(drawn, thread, was));
    const readFor: Record<string, number> = {};
    for (const x of read) readFor[x.why] = (readFor[x.why] ?? 0) + 1;
    const told = read.filter((x) => x.why === READ_FOR.pressed || x.why === UNREAD_THEN_READ);
    if (told.length) row.readBy = told;
    const hidden: [number, number] = [comparing(() => inNoBox(was, shared, now)), row.lost];
    const putRight = corrected(thread);
    if (putRight) row.putRight = putRight;
    if (hidden[0] || hidden[1]) row.hidden = hidden;
    if (answeredPostUnread(was, drawn)) row.answeredPost = true;
    const atWrite = readAtWrite(was);
    if (Object.keys(atWrite).length) row.readAtWrite = atWrite;
    if (drawn.length) row.drawn = drawn.length;
    if (readFor[UNREAD_THEN_READ]) faults[UNREAD_THEN_READ] = readFor[UNREAD_THEN_READ];
    if (Object.keys(readFor).length) row.readFor = readFor;
    if (Object.keys(left).length) row.left = left;
    if (Object.keys(why).length) row.why = { ...row.why, ...why };
    if (partsApart(thread)) row.combinedApart = true;
    const inside = comparing(() => insideAnother(thread));
    if (inside) row.inside = inside;
    if (!was.closed) {
      row.open = true;
      const [from, all] = [status5Of(was as unknown as Status5Thread, now).thread as string, threadItems(thread).map((x) => itemStatus(x, now))];
      const to = all.includes('decide') ? 'decide' : all.includes('read') ? 'read' : NEEDS_HIM.has(from) ? 'other' : from;
      if (from !== to) row.status = [from, to];
      const now5 = threadGroupWhy(was as unknown as GroupedThread, shownToHim(was, shared, now), now, undefined, file.taskId, shared) as { group: ThreadGroup; why?: string };
      const after = groupAfter(thread, now, file.taskId);
      if (now5.group !== after) {
        row.moved = [now5.group, after];
        // By the others alone it would have stayed where it was.
        if (row.byChoice && after === 'read' && now5.group !== 'needs' && row.byChoice.replies >= row.unread[1]) row.byChoice.newUnder = true;
        // Out of what waits on him, only by what he did himself or put aside. With nothing unread on its card and no decision, or one held in a letter or a Board choice that is over, it stood there with no key to press: told apart, by id.
        if (NEEDS_YOU.has(now5.group) && !NEEDS_YOU.has(after) && !readFor[READ_FOR.pressed] && !readFor[READ_FOR.working] && !putAside(thread, now) && !settledByHim(thread)) {
          if ((now5.group === 'read' || heldOver(was)) && !drawn.length) row.nothingToPress = true; else faults[LEFT_NEEDS_YOU] = 1;
        }
        row.movedWhy = `${now5.group}${now5.why ? ` (${now5.why})` : ''} > ${after}: ${after !== 'read' ? 'nothing to read' : row.fresh < row.unread[1] ? 'his card shows it unread today' : 'new to him: no card shows it today'}${putAside(thread, now) ? ', and one message is snoozed' : ''}`;
      }
    }
    if (Object.keys(faults).length) row.faults = faults;
    yield row;
  }
  const node = checkNode(file, { ...file, threads });
  if (Object.keys(node).length) yield { ...rowOfNode(file.taskId), faults: node };
}
const rowOfNode = (node: string): LookRow => ({ thread: '', node, messages: [0, 0], unread: [0, 0], decisions: [0, 0], gone: 0, back: 0, twice: [0, 0], again: 0, joined: 0, joinedUnread: 0, added: 0, readAtClose: 0, marked: 0, postMarks: 0, handedKept: 0, inTwo: 0, fresh: 0, under: 0, unnamed: 0, lost: 0, extra: 0 });
/** The threads of a node still as an older release stored them. */
export const oldThreads = (file: ThreadsFile): number => file.threads.filter((t) => !listed(t)).length;

/** What of a row keeps the reading from going live: a text gone, an older note's head still in one, words read he never read or back that he had read, one thing twice, a decision lost, or a fault of the check's own reader. Pure. */
export const bad = (r: LookRow): boolean => !!r.label || !!r.lost || !!r.gone || !!r.back || !!r.twice[1] || r.decisions[0] !== r.decisions[1] || !!r.faults;
/** What of a row is worth a look. Pure. */
export const notable = (r: LookRow): boolean => bad(r) || rowNotable(r);

/** The sums of `rows`, with the threads that move to another group (`from > to`, how many, and those that come to For your information by id). Pure. */
export function lookTotals(rows: readonly LookRow[]): Record<string, unknown> {
  const add = (pick: (r: LookRow) => Record<string, number> | undefined) => { const out: Record<string, number> = {}; for (const r of rows) for (const [k, n] of Object.entries(pick(r) ?? {})) out[k] = (out[k] ?? 0) + n; return out; };
  const come = rows.filter((r) => r.moved && (r.moved[0] === 'working' || r.moved[0] === 'waiting') && (r.moved[1] === 'read' || r.moved[1] === 'needs'));
  return {
    ...totalsOf(rows), bad: rows.filter(bad).length, faults: add((r) => r.faults), left: add((r) => r.left),
    moved: add((r) => (r.moved ? { [`${r.moved[0]} > ${r.moved[1]}`]: 1 } : undefined)),
    movedWhy: add((r) => (r.movedWhy ? { [r.movedWhy]: 1 } : undefined)),
    // Open threads that worked or waited, and stand under Needs you after, by node.
    toNeedsYou: { count: come.length, nodes: come.reduce<Record<string, number>>((n, r) => ({ ...n, [r.node]: (n[r.node] ?? 0) + 1 }), {}) },
    // What his cards draw unread today, and of that what is read after, by its reason.
    drawn: rows.reduce((n, r) => n + (r.drawn ?? 0), 0), readFor: add((r) => r.readFor),
    unreadThenRead: rows.filter((r) => r.faults?.[UNREAD_THEN_READ]).map((r) => r.thread), leftNeedsYou: rows.filter((r) => r.faults?.[LEFT_NEEDS_YOU]).map((r) => r.thread),
    leftByMark: rows.filter((r) => r.moved && NEEDS_YOU.has(r.moved[0]) && !NEEDS_YOU.has(r.moved[1]) && r.readFor?.[READ_FOR.working]).map((r) => r.thread),
    leftByPress: rows.filter((r) => r.moved && NEEDS_YOU.has(r.moved[0]) && !NEEDS_YOU.has(r.moved[1]) && r.readFor?.[READ_FOR.pressed]).map((r) => r.thread),
    // The same by the word his card's head says, which his List groups by: what comes under Needs you and what leaves it, of his open threads.
    byStatus: { open: rows.filter((r) => r.open).length, in: rows.filter((r) => r.status && !NEEDS_HIM.has(r.status[0]) && NEEDS_HIM.has(r.status[1])).length, out: rows.filter((r) => r.status && NEEDS_HIM.has(r.status[0]) && !NEEDS_HIM.has(r.status[1])).length },
    hiddenFromHim: [0, 1].map((i) => rows.reduce((n, r) => n + (r.hidden?.[i] ?? 0), 0)), hiddenAfter: rows.filter((r) => r.hidden?.[1]).map((r) => r.thread),
    answeredPost: rows.filter((r) => r.answeredPost).map((r) => r.thread),
    putRight: { replies: rows.reduce((n, r) => n + (r.putRight ?? 0), 0), threads: rows.filter((r) => r.putRight).length },
    readAtWrite: { ...add((r) => r.readAtWrite), threads: rows.filter((r) => r.readAtWrite).length, openThreads: rows.filter((r) => r.readAtWrite && r.open).length },
    nothingToPress: rows.filter((r) => r.nothingToPress).map((r) => r.thread),
    inside: rows.reduce((n, r) => n + (r.inside ?? 0), 0),
    toRead: { count: rows.filter((r) => r.moved?.[1] === 'read').length, threads: rows.filter((r) => r.moved?.[1] === 'read').map((r) => r.thread) },
    combinedApart: rows.filter((r) => r.combinedApart).length,
  };
}
