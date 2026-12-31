/**
 * The thread Walnut opened for his chat message, still unplaced
 * (thread-one-matter.ts), is placed by the turn that answers it, and only by the session's own word
 * (2026-12-19: the agent alone files his messages; once a Stop hold and a model judge placed such a
 * thread when the session did not, and both are gone):
 *
 *   A. Filing marks the new thread `forNow` and `chatOnly` (threads-model.ts hisMessageThread; optional
 *      fields an older version reads and keeps) when its session ends its replies with card lines. The
 *      mark lives for the turn that made it only: every turn end that read his message clears it (a
 *      cut-off one too; one that ends while a helper still runs too: 2026-12-09, production), and so
 *      does a message of his he files into that thread by name (he chose it: that places it).
 *   B. At the turn end (settleForNow) the session's lines alone place it: its line with a reason to keep
 *      it apart (apart="<why>", any reason it gives), or the turn's lines
 *      open it, join it to the one thread they write, or leave his message as chat and remove the thread
 *      (thread-chat-first.ts). One whose messages the end never read keeps its mark for the turn that does.
 *   C. The candidate threads are one function (joinCandidates), so a thread Walnut closed as settled
 *      can join them later.
 *   D. Another read of Walnut's that a thread of his is an open thread's subject (the status answer) is
 *      only a proposal to the session (proposeRead, thread-for-now-propose.ts), never a merge.
 *
 * A thread placed apart keeps its reason (`apart`), and no duplicate check flags it with the threads
 * it was placed apart from (keptApartPair). No model call
 * runs here.
 */
import { log } from '../../logging/index.js';
import { keptApartPair, waitsOnHisDecision } from './thread-one-matter.js';
export { forNowMark, keptApartPair } from './thread-one-matter.js';
import { cardReadNow } from './card-read-now.js';
import { proposalOf, proposeJoin, settleProposals } from './thread-for-now-propose.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { Said } from './thread-chat-first.js';
import type { ReplyTurn } from './thread-question.js';
import type { OrgThread, ThreadApart, ThreadsFile } from './threads-model.js';
import { closedToday, settledByWalnut } from './thread-closed-by.js';
import { lateEndsReading } from './turn-end-late.js';
import { cardWriteWaits } from '../sessions/status-thread-carded.js';

/**
 * C: the threads `t` could belong to, newest first: open on this node, not `t`, not one waiting on
 * his decision. The one place the list is made: a thread Walnut closed as settled joins it here,
 * within the day of its close (thread-closed-by.ts closedToday: no card from
 * Archived), or at any age when the line names it (`named`: his follow-up a session joins to it,
 * thread-followup-joins.ts; his message on it opens it at any age). Pure.
 */
export function joinCandidates(threads: readonly OrgThread[], t: Pick<OrgThread, 'id'>, now: number = Date.now(), named = false): OrgThread[] {
  return threads
    .filter((x) => x.id !== t.id && (!x.closed || (named ? settledByWalnut(x) : closedToday(x, now))) && !x.movedTo && !x.mergedInto && !waitsOnHisDecision(x))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * The open thread `t` may be proposed to join (Walnut's read of it as `intoId`'s subject): `t` is still its own card
 * and no decision of his, and `intoId` is still one of its candidates (open, not waiting on his
 * decision) and not a thread it was kept apart from. Pure but for the clock.
 */
export function proposable(file: Pick<ThreadsFile, 'threads'>, t: OrgThread, intoId: string): OrgThread | undefined {
  if (t.closed || t.mergedInto || t.movedTo || t.apart || t.branchOf || waitsOnHisDecision(t)) return undefined;
  const into = joinCandidates(file.threads, t).find((c) => c.id === intoId);
  return into && !keptApartPair(t, into) ? into : undefined;
}

/**
 * Another read of Walnut's that a thread of his is an open thread's subject (the status side
 * question's FOR_USER_THREAD_MERGE: sessions/status-thread-title.ts settleHeldTitles) is
 * a proposal to the session, never a merge (2026-12-16, a walk with a real session:
 * that answer merged three new questions of his into one open thread, one after the check had kept
 * the pair apart). Each pair rides the session's next message once: only while still proposable (its
 * own card, no apart of anyone's, the target open and not waiting on his decision), not while this
 * turn's mark is on (the turn's own lines place it), and not when proposed
 * already. Answers the threads told. Never throws.
 */
export async function proposeRead(taskId: string, sessionId: string, pairs: ReadonlyArray<{ from: string; into: string }>, why: string, source: string): Promise<string[]> {
  try {
    const file = await (await import('./threads-store.js')).readThreads(taskId);
    const told: string[] = [];
    for (const p of pairs) {
      const t = file.threads.find((x) => x.id === p.from);
      const into = t && !t.forNow && !proposalOf(taskId, t.id) ? proposable(file, t, p.into) : undefined;
      const ok = into ? await proposeJoin(taskId, sessionId, t!, into, why) : false;
      log.task.info('one matter: placed', { taskId, provisional: p.from, by: 'walnut', source, how: into ? (ok ? 'proposed' : 'not_told') : 'refused', kept: p.from, ...(into ? { proposed: into.id } : {}) });
      if (ok) told.push(p.from);
    }
    return told;
  } catch (err) {
    log.task.warn('one matter: a read of Walnut\'s was not proposed', { taskId, source, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

/** A mark set inside this turn (`after`: the last turn's end, unknown after a restart). Pure. */
const markedInTurn = (t: Pick<OrgThread, 'forNow'>, after?: string): boolean => !!t.forNow && (!after || t.forNow > after);
/** A thread holding a message of his from this session. Pure. */
const hisIn = (t: Pick<OrgThread, 'messages'>, sid: string): boolean => t.messages.some((m) => m.sid === sid);

/**
 * A line's reason for keeping its thread apart: giving one is the session's word, however short or
 * plain. Null when it gives none, or left the form's own placeholder (apart="<why>") in place. Pure.
 */
export function apartOf(c: Pick<CardTag, 'apart'> | undefined): string | null {
  const why = c?.apart?.trim() ?? '';
  return why && why !== '<why>' ? why : null;
}

/**
 * `reply`, `replies`: the turn's words, its messages oldest first and the reply last (a Stop check's
 * hold is answered in a message after the one it held: 2026-12-09, production). `turn`: the turn the
 * end read (fenced: his lines still queued named), so a thread of his it never read is left for the
 * turn that does. `held`: the lines the turn's Stop check held, which the end's write took and wrote
 * (reply-card.ts applyReplyCards), read as the turn's oldest: words the end holds may lack them.
 */
export interface ForNowTurn {
  taskId: string; sessionId: string; reply: string | undefined; replies?: readonly string[]; stopRan: boolean; after?: string; turn: ReplyTurn;
  /** A newer end was written before this one: it settles only what the newer end left to it (outrunSettles); every other mark is that one's. */
  outrun?: boolean;
  /** The end was not cut off (reply-card.ts sets it); read by nothing since the turn end's judge went (2026-12-19). */
  judge: boolean;
  held?: readonly CardTag[];
  /** His words this end joined to a thread before its lines were written (thread-chat-first.ts joinBeforeLines), by thread: the reminder names them. */
  put?: Map<string, Said[]>;
}

/**
 * The line placing `id` apart, the newest of the turn's lines for it that gives a reason: a later
 * plain line never takes back a reason the turn gave. A newer line that joins it or puts it under
 * another (one the store refused, since it is still marked) ends the walk: an older reason never
 * wins over the session's newer word. Pure.
 */
export const apartIn = (lines: readonly CardTag[], id: string): string | null => {
  for (let i = lines.length - 1; i >= 0; i--) {
    const c = lines[i]!;
    if (c.thread !== id) continue;
    if (c.merge || c.under) return null;
    const why = apartOf(c);
    if (why) return why;
  }
  return null;
};

/** The end keeps `id`'s mark: its messages were never read by this end (`unread`). */
function keepUnread(input: ForNowTurn, id: string): void {
  log.task.info('one matter: placed', { taskId: input.taskId, provisional: id, stopRan: input.stopRan, by: 'none', how: 'unread', kept: id });
}

/** No message of his there was read by the turn that ended: each one is still in the session's queue, or came after the end. The next turn's to place. Pure. */
export function unreadByTurn(t: Pick<OrgThread, 'messages'>, turn: Pick<ReplyTurn, 'sid' | 'upTo' | 'queued' | 'queuedAll'>): boolean {
  const his = t.messages.filter((m) => m.sid === turn.sid);
  return his.length > 0 && his.every((m) => !!turn.queuedAll || m.at > turn.upTo || !!turn.queued?.includes(m.id));
}

/** The turn names what it read (ReplyTurn.read), and no message of his there is one: another turn's end places it. Pure. */
export function otherTurns(t: Pick<OrgThread, 'messages'>, turn: Pick<ReplyTurn, 'read'> | undefined): boolean {
  return !!turn?.read && !t.messages.some((m) => turn.read!.includes(m.id));
}
/** His held chat this very turn read, by name. Pure. */
export const ownRead = (t: Pick<OrgThread, 'messages'>, turn: Pick<ReplyTurn, 'read'>): boolean => !!turn.read?.length && !otherTurns(t, turn);
/**
 * Every message there is of a turn over and filed (at or before what the last end read), and no other end of the session is
 * being read or waits for its write: no end to come places it, so it is chat with no answer.
 */
export const leftBehind = (t: Pick<OrgThread, 'messages'>, input: Pick<ForNowTurn, 'sessionId' | 'turn' | 'after'>): boolean =>
  !lateEndsReading(input.sessionId) && !cardWriteWaits(input.sessionId) && t.messages.every((m) => m.at <= (input.turn.after ?? input.after ?? ''));
/** What an end behind a newer one settles: his held chat it read itself, by name, and, once it is the last late one, what no end is left to place. */
const outrunSettles = (t: OrgThread, input: ForNowTurn): boolean => !!t.chatOnly && (ownRead(t, input.turn) || leftBehind(t, input));

/**
 * At every turn end, after the reply's lines are written (reply-card.ts turnEndedWith: a follow-up
 * or withheld end while a helper still runs too, and a cut-off or failed one;
 * tests/core/org/for-now-settle-guard.test.ts lists every way an end skips it): each unplaced
 * thread of this session is settled, and each decision is one log row `one matter: placed` (the
 * thread, who placed it, how, the thread kept). The session kept it apart saying why (`apart`, with
 * the threads it was kept from), in any message of the turn: placed, whatever else this end reads of
 * the mark. A chat-only thread is the turn's lines' to open, join or leave as chat (thread-chat-first.ts).
 * A mark from an earlier turn goes. One whose messages this end never read (still queued, or filed
 * after it) keeps its mark for the turn that reads them. Any other is a card already (a write of the
 * node's made it one: thread-chat-only-write.ts): its mark goes. No judge reads any. Never throws.
 */
export async function settleForNow(input: ForNowTurn): Promise<void> {
  try {
    const [store, { turnLinesNow }, { turnReplyTexts }, { readTurnBlocks }] = await Promise.all([import('./threads-store.js'), import('./reply-card-decision.js'), import('../../lib/card-turn.js'), import('../../lib/card-turn-blocks.js')]);
    const file = await store.readThreads(input.taskId);
    // Every message of the turn, oldest first: the reply a Stop check held, then its answer. Each message's
    // lines name their threads as they are now (a merged id names the thread it is under), message by
    // message: one list over the whole turn would keep only the last line per thread and lose an earlier reason.
    // Read as the turn end's write reads them (reply-card.ts applyReplyCards: a line counts
    // wherever it stands, by pairs), and the Stop check's lines that write took (`held`) first: never fewer lines than
    // the store wrote (2026-12-17 QA: a line with words after it was written, read here by the tail rule as none, and his follow-up was kept as chat).
    const reads = [...(input.held?.length ? [{ cards: [...input.held] }] : []), ...readTurnBlocks(turnReplyTexts(input), cardReadNow()).reads];
    const now = turnLinesNow(file, reads).flatMap((r) => r.cards);
    const row = (provisional: string, more: Record<string, unknown>) => log.task.info('one matter: placed', { taskId: input.taskId, provisional, stopRan: input.stopRan, ...more });
    // The node's apart on a thread Walnut placed under a parent once its mark had gone takes that placement off too,
    // and its apart on a thread Walnut proposed joining another is recorded; a line that places a proposed thread answers it.
    if (!input.outrun) await apartOverWalnut(input.taskId, file, now, `task:${input.taskId}`);
    if (!input.outrun) await settleProposals(input.taskId, now, file.threads, (c) => !!(c.merge || c.under || apartOf(c)));
    // The session's own joins and branches are logged by the store's write that makes them (threads-store.ts mergeThread, patchThread).
    const marked = file.threads.filter((t) => t.forNow && (hisIn(t, input.sessionId) || !t.messages.some((m) => m.sid)) && (!input.outrun || outrunSettles(t, input)));
    if (!marked.length) return;
    const at = new Date().toISOString();
    const clear: string[] = [];
    const apart = new Map<string, ThreadApart>();
    // The chat-only threads, settled by the turn's lines alone after the marks below are written (thread-chat-first.ts).
    const chatTurn: OrgThread[] = [];
    // One branch per line, each taking the mark off with its row, or keeping the mark (keepUnread).
    for (const t of marked) {
      const why = apartIn(now, t.id);
      const placedHere = !t.closed && !t.movedTo && !t.mergedInto;
      const apartFor = (reason: string): ThreadApart => ({ reason: reason.slice(0, 300), at, by: `task:${input.taskId}`, from: joinCandidates(file.threads, t).map((c) => c.id) });
      if (!placedHere) { clear.push(t.id); row(t.id, { by: 'none', how: 'stale', kept: t.id }); }
      // The session's own word places it, whatever else this end reads of the mark (an earlier turn's, a message still counted as queued).
      else if (why) { clear.push(t.id); apart.set(t.id, apartFor(why)); row(t.id, { by: 'session', how: 'apart', kept: t.id }); }
      else if (t.chatOnly) chatTurn.push(t);
      else if (!markedInTurn(t, input.after)) { clear.push(t.id); row(t.id, { by: 'none', how: 'stale', kept: t.id }); }
      else if (unreadByTurn(t, input.turn)) keepUnread(input, t.id);
      // A thread a write of the node's made a card (thread-chat-only-write.ts), or one filed so by an older release, is a card: its mark goes.
      else { clear.push(t.id); row(t.id, { by: 'none', how: 'card', kept: t.id }); }
    }
    if (clear.length) await writeMarks(input.taskId, clear, apart);
    // Its placement reads the turn's lines with the merges the store already made in them (thread-chat-first.ts placementLines).
    if (chatTurn.length) await (await import('./thread-chat-first.js')).settleChatFirst(input, file.threads, reads, chatTurn, (ids) => writeMarks(input.taskId, ids, new Map()));
  } catch (err) {
    log.task.warn('one matter: threads Walnut opened for his messages were not settled', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  } finally {
    // Said once the lines are written: his words they put on a card, with the Request each is in.
    await (await import('./thread-chat-first.js')).tellPlaced(input);
  }
}

/**
 * One locked write: the marks of `ids` go, and a reason to keep one apart stays on it. `when`: only a
 * thread that still reads so (else its mark alone goes). Answers the ids written as asked. The node's
 * word on a thread outranks a parent Walnut gave it (it did until 2026-12-28): one kept apart loses
 * that parent in the same write (which records the no: thread-layers.ts hisNo). `read`: called with
 * the store as the write found it, inside the lock, before anything changes.
 */
async function writeMarks(taskId: string, ids: readonly string[], apart: ReadonlyMap<string, ThreadApart>, when?: (t: OrgThread) => boolean, read?: (cur: ThreadsFile) => void): Promise<string[]> {
  const store = await import('./threads-store.js');
  const { withBranch, branchViaOf, walnutPlacementsUndone, WALNUT_UNDONE_LOG } = await import('./thread-layers.js');
  const undone: Array<ReturnType<typeof walnutPlacementsUndone>[number] & { by: string }> = [];
  const written = await store.writeThreadsFor(taskId, (cur) => {
    // What the write found, before it changes anything, for a caller deciding inside the lock (the SAME proposal).
    read?.(cur);
    const asked: string[] = [];
    const wrote: string[] = [];
    const threads = cur.threads.map((t) => {
      if (!ids.includes(t.id) || (!t.forNow && !apart.has(t.id))) return t;
      // threads_chat_first's mark goes with it: a placed thread is a card (thread-chat-first.ts).
      const { forNow: _f, chatOnly: _c, ...rest } = t;
      if (!apart.has(t.id) || (when && !when(t))) {
        if (t.forNow) wrote.push(t.id);
        return rest;
      }
      wrote.push(t.id);
      asked.push(t.id);
      return { ...rest, apart: apart.get(t.id)! };
    });
    let file: ThreadsFile = { ...cur, threads };
    for (const id of asked) {
      const t = file.threads.find((x) => x.id === id);
      if (t?.branchOf && branchViaOf(t.branchOf.via, t.branchOf.by) === 'walnut') file = withBranch(file, id, null, { by: apart.get(id)!.by, at: apart.get(id)!.at });
    }
    undone.push(...walnutPlacementsUndone(cur.threads, file.threads).map((u) => ({ ...u, by: apart.get(u.threadId)?.by ?? 'agent' })));
    // The pages hear it (org-threads:changed): a thread placed leaves Pending triage at once, not at their next read (2026-12-01).
    const changed = wrote.length === 1 ? { kind: 'updated' as const, threadId: wrote[0]! } : wrote.length ? { kind: 'swept' as const } : undefined;
    return { file, out: asked, ...(changed ? { changed } : {}) };
  });
  for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId, ...u, why: 'kept apart by the node' });
  return written;
}

/** An open thread Walnut placed under a parent by its own read (`via` walnut), its mark gone. Pure. */
const walnutPlacedUnmarked = (t: OrgThread | undefined, branchViaOf: (via: unknown, by?: unknown) => string | undefined): t is OrgThread =>
  !!t && !t.forNow && !t.closed && !t.mergedInto && !t.movedTo && !!t.branchOf && branchViaOf(t.branchOf.via, t.branchOf.by) === 'walnut';
/** An open thread of its own, its mark gone, no reason kept yet, that Walnut proposed joining an open thread (thread-for-now-propose.ts): that thread. */
const proposedUnmarked = (taskId: string, t: OrgThread | undefined): string | undefined =>
  t && !t.forNow && !t.closed && !t.mergedInto && !t.movedTo && !t.apart && !t.branchOf ? proposalOf(taskId, t.id) : undefined;

/**
 * The node's word wins over Walnut's placing at any turn, not only the one his message was filed in:
 * a line of this turn keeping a thread apart (apartIn: its newest line for it gives a reason, no
 * under= or merge= after it) that Walnut put under a parent after the turn that answered it (the
 * BRANCH verdict, Walnut's file or group read) takes that placement off and keeps the reason, with
 * the no recorded, as writeMarks does for a thread still marked (2026-12-15: the node's later apart
 * left Walnut's placement standing). The same line on a thread Walnut proposed joining another (the
 * status answer's read) keeps its reason, from that thread: the node's answer to the proposal. One locked
 * write, checked again inside it. Never throws.
 */
async function apartOverWalnut(taskId: string, file: ThreadsFile, lines: readonly CardTag[], by: `task:${string}`): Promise<void> {
  try {
    const { withBranch, branchViaOf, walnutPlacementsUndone, WALNUT_UNDONE_LOG } = await import('./thread-layers.js');
    const why = new Map(file.threads.filter((t) => walnutPlacedUnmarked(t, branchViaOf) || proposedUnmarked(taskId, t)).flatMap((t) => { const w = apartIn(lines, t.id); return w ? [[t.id, w] as const] : []; }));
    if (!why.size) return;
    const store = await import('./threads-store.js');
    const at = new Date().toISOString();
    const undone: ReturnType<typeof walnutPlacementsUndone> = [];
    await store.writeThreadsFor(taskId, (cur) => {
      let next: ThreadsFile = cur;
      const wrote: string[] = [];
      for (const [id, reason] of why) {
        const t = next.threads.find((x) => x.id === id);
        const into = proposedUnmarked(taskId, t);
        if (into) {
          next = { ...next, threads: next.threads.map((x) => (x.id === id ? { ...x, apart: { reason: reason.slice(0, 300), at, by, from: [into] } } : x)) };
          wrote.push(id);
          continue;
        }
        if (!walnutPlacedUnmarked(t, branchViaOf)) continue;
        const parent = t.branchOf!.id;
        next = withBranch(next, id, null, { by, at });
        next = { ...next, threads: next.threads.map((x) => (x.id === id ? { ...x, apart: { reason: reason.slice(0, 300), at, by, from: [parent] } } : x)) };
        wrote.push(id);
      }
      undone.push(...walnutPlacementsUndone(cur.threads, next.threads));
      const changed = wrote.length === 1 ? { kind: 'updated' as const, threadId: wrote[0]! } : wrote.length ? { kind: 'swept' as const } : undefined;
      return { file: next, out: null, ...(changed ? { changed } : {}) };
    });
    for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId, ...u, by, why: 'kept apart by the node' });
  } catch (err) {
    log.task.warn('one matter: the node\'s apart was not read over Walnut\'s placement', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}
