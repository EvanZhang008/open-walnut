/**
 * A node hands work on, and one of its Threads goes with it, listing the task (thread-follow.ts, rule 3): the hand-off
 * itself, split out of the follow rule. `handOffThread` is called by each route in HANDOFF_ROUTES
 * once the send or start succeeded; `handOne` is the named path for one thread, which stays on the
 * caller's Threads and lists the task (a named thread, hands_on). A task is listed by that path alone:
 * when none is named, `sayAwaiting` tells the sender which threads it may be for, and the sender decides
 * (2026-12-28, the user, of a card listing 12 tasks, most of other work: "is it even right?"). Until
 * then a waiting message, or his words quoted in the text, listed the task by themselves.
 * The outcome and its lines are in thread-handoff.ts.
 */
import { keepsThreads } from './keeps-threads.js';
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { isOpen, threadIdNow, type OrgThread, type ThreadWriter } from './threads-model.js';
import { AWAITING_NAMED_MAX, awaitingThreads, handOffParties } from './thread-handoff.js';
import { handedTaskLine, handOffLine, type HandOffLink, type HandOffResult } from './thread-handoff-line.js';
import { handOffTo, isNode, type FollowTask } from './thread-follow.js';

/** Every route that hands work to another task, and so may hand a thread on with it (guard test). */
export const HANDOFF_ROUTES = [
  { method: 'POST', path: '/messages', file: 'src/web/routes/messages-v1.ts' },
  { method: 'POST', path: '/tasks/:id/start', file: 'src/web/routes/task-v1.ts' },
  { method: 'POST', path: '/tasks', file: 'src/web/routes/api-v1.ts' },
] as const;

/**
 * Every path that delivers a session's send on its host, without the routes above (host_call_entry: a
 * send between two sessions of one host; the daemon's away answer), and the drain that hands its
 * thread on from the record each journals (guard test). Each passes the send's hand-off to the
 * daemon's `delivery` record (send-rules.ts handOffOf, offline-host-core.ts deliverPeer).
 */
export const HOST_HANDOFF_PATHS = {
  /** The host's own Walnut server (follower.peer): its `handOff` goes with the call. */
  replica: 'src/replica/away-sends.ts',
  /** The daemon: handleLocal's localSend, its away answer opTaskSend, and follower.peer's write. */
  daemon: 'src/providers/offline-host-core.ts',
  /** The Mac's drain of the host's records: handOffOfHostDelivery for each delivery that carries one. */
  drain: 'src/core/offline-handover.ts',
} as const;

/**
 * A host's hand-off drained later than this names no thread by time (his waiting words then are not the
 * ones the send answered).
 */
export const HOST_HANDOFF_GUESS_MS = 5 * 60_000;

/**
 * A node handed work to task `target` (a send, a start, a create). With `threadId`, that thread of
 * the caller's goes with it: it stays on the caller's Threads and lists the target (handOne). With
 * `handsOn` (a request handed on), so do the caller's open threads that list the target. `asks`: the send or start asks the target for work (it expects a reply, or
 * starts its session); with no thread named, the threads his waiting messages are on are named in
 * the outcome (sayAwaiting).
 * `atMs`: when the work was handed on, if earlier than
 * now (a host's delivery drained later). `quietIfThere` (the
 * drain's own): a named thread an older version already moved to the target's Threads is no refusal
 * but null, since the hand-off's purpose is met. Null when nothing was asked of a thread. Never throws.
 */
export async function handOffThread(input: { callerSid?: string; target: string; threadId?: string; handsOn?: boolean; asks?: boolean; requestId?: string; atMs?: number; quietIfThere?: boolean }): Promise<HandOffResult | null> {
  if (!input.threadId && !input.handsOn && !input.asks) return null;
  try {
    const refuse = (why: string): HandOffResult | null => (input.threadId ? { moved: [], linked: [], refused: why } : null);
    const parties = await handOffParties(input.callerSid, input.target);
    if ('refused' in parties) return refuse(parties.refused);
    const { from, target, p } = parties;
    const store = await import('./threads-store.js');
    const mine = (await store.readThreads(from.id)).threads;
    const open = mine.filter(isOpen);
    // The thread the caller named as it is here now: an id a merge put under another thread names that one.
    const now = (id: string) => threadIdNow({ threads: mine }, id);
    const named = input.threadId ? now(input.threadId) : undefined;
    const picked = named
      ? open.filter((t) => t.id === named)
      : input.handsOn ? open.filter((t) => (t.tasks ?? []).includes(target.id)) : [];
    const gone = named && !picked.length ? mine.find((t) => t.id === named)?.movedTo : undefined;
    // "There": an older version moved a thread it handed to the target's Threads, or to the lead of its team (handOffTo).
    if (gone && input.quietIfThere && (gone.task === target.id || gone.task === handOffTo(from, target, p)?.id)) {
      log.task.info('org threads: a drained hand-off named a thread already on its target: nothing to do', { from: from.id, target: target.id, threadId: named });
      return null;
    }
    if (input.threadId && !picked.length) return refuse(gone ? `Thread ${input.threadId} is on ${gone.title}'s Threads already (${gone.task}): it was handed on before, so it stays there.` : `No open thread ${input.threadId} on your Threads: none was handed on.`);
    const writer: ThreadWriter = `task:${from.id}`;
    const out: HandOffResult = { moved: [], linked: [] };
    // A thread named, or listing the task a request was handed on to, was given away on purpose: a
    // reply of this turn filed under his message waiting there is holding words, not his answer
    // (handOne's holdForHandOff).
    // `atMs` (a host's send drained later): his messages waiting then are the ones it handed on, never one he wrote since.
    const at = input.atMs !== undefined ? new Date(input.atMs).toISOString() : undefined;
    for (const t of picked) await handOne({ from, target, writer, ...(input.requestId ? { asks: [input.requestId] } : {}), ...(at ? { at } : {}) }, t, out);
    if (!input.threadId && input.asks) sayAwaiting({ from, target, mine, out, ...(input.atMs !== undefined ? { atMs: input.atMs } : {}) });
    return out.linked.length || out.unnamed ? out : null;
  } catch (err) {
    log.task.warn('org threads: hand-off failed', { target: input.target, threadId: input.threadId, error: err instanceof Error ? err.message : String(err) });
    return input.threadId ? { moved: [], linked: [], refused: `The thread was not handed on: ${err instanceof Error ? err.message : String(err)}` } : null;
  }
}

/**
 * A send its host delivered by itself (HOST_HANDOFF_PATHS) hands the caller's thread on when this
 * server drains its `delivery` record, as the send route would have: once per message (the drain keeps
 * `handoff:<messageId>` in its ledger, offline-handover.ts handOffOfDelivery). The message itself never
 * waited for it. A named thread already on the target's Threads is no refusal (quietIfThere): the
 * thread is where the send meant it to be, which is also what a drain run again after a stop between
 * the move and its ledger row finds. A named thread refused here (closed, moved elsewhere, not on the
 * caller's Threads) is told to the caller's session once, as a note on its next turn that wakes
 * nothing (tellAtDrain), and only while the send is fresh: drained past HOST_HANDOFF_GUESS_MS
 * (a backlog the Mac drained hours later) it is logged only, since a notice then would ask for a new
 * send against threads that moved on. `ageMs`: how
 * long ago the host delivered it; drained later than HOST_HANDOFF_GUESS_MS (the Mac was away), a named
 * thread and a request handed on still go, but nothing is said of his waiting words, which have moved on since.
 * `sentAtMs`: when the host delivered it (this server's clock).
 *
 * Only the leader keeps Threads: a replica never runs it on its copy (a replica never drains a host's
 * journal: the daemon refuses offline.drain on a follower socket, and the companion leads hosts by its
 * bridge, so their records wait for the leader's link).
 */
export async function handOffOfHostDelivery(record: { fromSessionId: string; toSessionId: string; toTaskId?: string; requestId?: string; handOff?: { thread?: unknown; handsOn?: unknown; asks?: unknown; by?: unknown } }, target: string, ageMs: number, sentAtMs?: number, ran?: () => void): Promise<HandOffResult | null> {
  const h = record.handOff;
  const caller = record.fromSessionId || (h && typeof h.by === 'string' ? h.by : '');
  if (!h || typeof h !== 'object' || !caller) return null;
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) {
    log.task.warn('org threads: a replica drained a host\'s hand-off and ran none (only the leader keeps Threads)', { from: caller, target, requestId: record.requestId });
    return null;
  }
  const fresh = ageMs < HOST_HANDOFF_GUESS_MS;
  const threadId = typeof h.thread === 'string' && h.thread ? h.thread : undefined;
  const r = await handOffThread({
    callerSid: caller, target, threadId, handsOn: h.handsOn === true,
    asks: fresh && (!!record.requestId || h.asks === true), ...(record.requestId ? { requestId: record.requestId } : {}),
    ...(typeof sentAtMs === 'number' && Number.isFinite(sentAtMs) ? { atMs: Math.min(sentAtMs, Date.now()) } : {}),
    quietIfThere: true,
  });
  // The drain's ledger row first: a stop before the notice below loses it, never sends it twice.
  ran?.();
  // One row per drained hand-off that did something or was refused: ids only, never the words.
  if (r) log.task.info('org threads: a hand-off its host delivered ran at the drain', {
    from: caller, target, threadId, requestId: record.requestId, fresh,
    linked: r.linked.map((x) => x.id), ...(r.refused ? { refused: r.refused } : {}),
  });
  const words = !r ? '' : r.refused ? (threadId && fresh ? `Thread ${threadId} it named was not handed on: ${r.refused} If that work is for another of your threads (walnut tools call thread_list), name it the next time you write to them.` : '')
    : r.unnamed || r.linked.some((l) => l.list) ? handOffLine(r) : '';
  if (words) await tellAtDrain(caller, target, words, r?.refused);
  return r;
}

/**
 * The send's answer said nothing of any thread (its host delivered it, and the hand-off ran at the
 * drain): what the caller has to know of it (a refusal, the tasks its card names now, the threads that
 * may be meant when it named none) goes to its session as a notice, the one place it can read it.
 * It asks nothing: Walnut's own note (buildWalnutNote, outcome `status`) rides the session's next turn
 * and never starts one, like the send route's answer, which carries it with no wake. `status` is on
 * the rider list of every phone app released (since before App Store 1.0.2), so an older app folds it
 * off the message it rides in front of; a new outcome would wrap his next message inside the notice.
 */
async function tellAtDrain(callerSid: string, target: string, words: string, refused?: string): Promise<void> {
  try {
    const [{ tellCallers }, { buildWalnutNote }] = await Promise.all([import('../sessions/caller-notice.js'), import('../peers/walnut-message-tag.js')]);
    await tellCallers([{ callerSid, op: 'task_send', taskId: target, reason: refused ?? words }], () => buildWalnutNote([
      `Your message to ${target} was delivered; nothing to resend. ${words}`,
    ].join('\n')), 'a thread hand-off that ran at the drain');
  } catch (err) {
    log.task.warn('org threads: a drained hand-off was not told to its caller', { from: callerSid, target, error: err instanceof Error ? err.message : String(err) });
  }
}

/** What one thread's hand-off knows: who hands it and to whom. */
export interface HandOneContext {
  from: FollowTask;
  target: FollowTask;
  writer: ThreadWriter;
  /** The reply request the send or start made (rq-...): the holding words keep it (ThreadAnswer.handedAsks). */
  asks?: readonly string[];
  /** When the work was handed on, if before now (a host's send drained later): the time its note keeps. */
  at?: string;
}

/**
 * The one place a hand-off makes the replies under his waiting messages its holding words, never
 * his answer (thread-handed-on.ts; 2026-12-03): noted for a reply still to be filed (noteHandedOn,
 * which the filing door reads). Every
 * hand-off that hands a thread on goes through it: handOne, and a node's own thread_move
 * (thread-follow.ts moveThreadTo; guard: thread-handoff-paths-guard.test.ts). `fromId`: the node
 * handing `t` on, `to`: the tasks or node it goes to.
 */
export async function holdForHandOff(h: { fromId: string; t: OrgThread; to: readonly string[]; asks?: readonly string[]; at?: string }): Promise<void> {
  const { noteHandedOn } = await import('./thread-handed-on.js');
  // A send its host delivered, drained later: noted at the send's time (the caller's turn end reads
  // notes up to its end) and only under his messages that waited then.
  noteHandedOn(h.t, h.to, h.at, h.asks ?? [], h.at);
}

/**
 * A thread lists the task its work went to, but never an Org node: a node never completes, so a
 * thread listing one would never end (thread-ended.ts). A node handed one is told its id all the same
 * (handedTaskLine) and writes it where it lives, as any task may.
 */
const listsTask = (target: FollowTask): boolean => !isNode(target);

/** Walnut reads no card line of such a task, so the thread it is handed is written by the tool alone. */
const byToolOnly = (target: FollowTask): { byTool?: true } => (keepsThreads(target) ? {} : { byTool: true });

/**
 * The named path for one thread: it stays on the caller's Threads and lists the target, whatever
 * team the target works in (2026-12-22, the user: a thread is global, anyone may look it up and
 * write it; handing it over is no transfer of ownership, so nothing moves). handOffThread for a
 * named thread or hands_on.
 */
export async function handOne(c: HandOneContext, t: OrgThread, out: HandOffResult): Promise<void> {
  const { from, target, writer } = c;
  await holdForHandOff({ fromId: c.from.id, t, to: [c.target.id], ...(c.asks?.length ? { asks: c.asks } : {}), ...(c.at ? { at: c.at } : {}) });
  let list: HandOffLink['list'];
  if (listsTask(target) && !(t.tasks ?? []).includes(target.id)) {
    const now = await (await import('./threads-store.js')).patchThread(from.id, t.id, { add_tasks: [target.id] }, writer).catch(() => null);
    list = now ? await (await import('./thread-listed.js')).cardListOf(t, now) : { failed: true };
    // The task's own list shows it from its next message, not after its 30 s read (threads-held.ts handedToTask).
    (await import('./threads-held.js')).forgetOthersOf(target.id);
  }
  out.linked.push({ id: t.id, title: t.title, ...byToolOnly(target), ...(list ? { list } : {}) });
}

/**
 * The line the handing message ends with when it names `threadId` (thread-handoff-line.ts
 * handedTaskLine), read before the send, so the task that gets the work reads which thread is its in
 * the very message that hands it over. '' when no thread would go (not the caller's open thread, a
 * caller with no Threads, an unknown task). Never throws.
 */
export async function handedLineBeforeSend(input: { callerSid?: string; target: string; threadId?: string }): Promise<string> {
  if (!input.threadId) return '';
  try {
    const parties = await handOffParties(input.callerSid, input.target);
    if ('refused' in parties) return '';
    const mine = (await (await import('./threads-store.js')).readThreads(parties.from.id)).threads;
    const id = threadIdNow({ threads: mine }, input.threadId);
    const t = mine.find((x) => x.id === id && isOpen(x));
    return t ? handedTaskLine({ id: t.id, title: t.title, ...byToolOnly(parties.target) }) : '';
  } catch {
    return '';
  }
}

/** What a start with no message sends (sessions/task-start.ts), for a start whose thread line goes after it. Pure. */
export const defaultStartText = (task: Pick<Task, 'title' | 'description'>): string => task.description || `Working on task: ${task.title}`;

/** The handing text with its thread's line after it (nothing added when there is no line). Pure. */
export const withHandedLine = <T extends string | undefined>(text: T, line: string): T => (line && text ? `${text}\n\n${line}` : text) as T;

/**
 * Work handed on with no thread named while messages of his wait (awaitingThreads): the outcome names
 * their threads and the call that lists the task (`unnamed`), and the sender, who knows what the work
 * is for, decides. One waiting alone was listed by itself until 2026-12-28: work for something else,
 * sent while he waited, landed on his card and never left it.
 */
function sayAwaiting(input: { from: FollowTask; target: FollowTask; mine: readonly OrgThread[]; out: HandOffResult; atMs?: number }): void {
  const { from, target, out } = input;
  const done = new Set(out.linked.map((x) => x.id));
  // Drained later: his messages that waited at the send, never one he wrote since.
  const awaiting = awaitingThreads(input.mine, input.atMs ?? Date.now()).filter((t) => !done.has(t.id) && !(t.tasks ?? []).includes(target.id));
  if (!awaiting.length) return;
  const shown = awaiting.slice(0, AWAITING_NAMED_MAX);
  out.unnamed = {
    task: target.id, threads: shown.map((t) => ({ id: t.id, title: t.title })),
    ...(awaiting.length > shown.length ? { more: awaiting.length - shown.length } : {}), ...(isNode(target) ? { node: true as const } : {}),
  };
  log.task.info('org threads: work handed on, no thread named, none listed', { taskId: from.id, target: target.id, awaiting: awaiting.map((t) => t.id) });
}
