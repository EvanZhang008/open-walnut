/**
 * A node hands work on, and one of its Threads goes with it (thread-follow.ts, rule 3): the hand-off
 * itself, split out of the follow rule. `handOffThread` is called by each route in HANDOFF_ROUTES
 * once the send or start succeeded; `handOne` is the named path for one thread, the one place a
 * hand-off moves a thread (a named thread, hands_on, and a quoted one at its sender's turn end:
 * thread-hand-quote-settle.ts); `linkAwaiting` is the guess for a hand-off that names none; and
 * `listByQuote` lists the task on the threads his quoted words are on (threads_hand_quoted).
 * The outcome and its lines are in thread-handoff.ts.
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { orgDisplayTitle } from './org-tree.js';
import { isOpen, threadIdNow, type OrgThread, type ThreadWriter } from './threads-model.js';
import { AWAITING_NAMED_MAX, HAND_QUOTE_WINDOW_MS, awaitingThreads, handOffParties } from './thread-handoff.js';
import { handedTaskLine, type HandOffResult } from './thread-handoff-line.js';
import { handOffTo, isNode, moveEnd as end, orgNodesAbove, ownersKey, runMove, type FollowTask, type OrgPlaces } from './thread-follow.js';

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
 * A host's hand-off drained later than this guesses nothing by time (his waiting words then are not the
 * ones the send answered). The quote settle's own window (HAND_QUOTE_WINDOW_MS): a quote drained later
 * would be marked already older than the follow pass keeps an unsettled mark.
 */
export const HOST_HANDOFF_GUESS_MS = HAND_QUOTE_WINDOW_MS;

const q = (s: string) => JSON.stringify(s);
const openTask = (t: Pick<Task, 'phase' | 'status'>): boolean => t.phase !== 'COMPLETE' && t.status !== 'done';

/**
 * A node handed work to task `target` (a send, a start, a create). With `threadId`, that thread of
 * the caller's goes with it: to the target's node when that is another node, else it only lists the
 * target. With `handsOn` (a request handed on), the caller's open threads that list the target go to
 * its node when that is another lead. `asks`: the send or start asks the target for work (it expects a reply, or
 * starts its session); with no thread named, the threads his waiting messages are on list the
 * target (linkAwaiting). `text`: the words handed on; with no thread named, each thread of the
 * caller's whose waiting words of his it quotes (experiment threads_hand_quoted,
 * thread-hand-quote.ts) lists the target and is marked, nothing is guessed beside it, and the
 * caller's turn end decides whether it goes on as if named (thread-hand-quote-settle.ts).
 * `atMs`: when the work was handed on, if earlier than
 * now (a host's delivery drained later): the time a quoted thread's mark keeps. `quietIfThere` (the
 * drain's own): a named thread that already sits on the target's Threads is no refusal but null, since
 * the hand-off's purpose is met (a named send repeated, or a drain run again after a stop between its
 * move and its ledger row). Null when nothing was asked of a thread. Never throws.
 */
export async function handOffThread(input: { callerSid?: string; target: string; threadId?: string; handsOn?: boolean; asks?: boolean; requestId?: string; text?: string; atMs?: number; quietIfThere?: boolean }): Promise<HandOffResult | null> {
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
    const to = handOffTo(from, target, p);
    // "There": the target's Threads, or the lead's a worker on another lead's team hands it to (handOffTo).
    if (gone && input.quietIfThere && (gone.task === target.id || gone.task === to?.id)) {
      log.task.info('org threads: a drained hand-off named a thread already on its target: nothing to do', { from: from.id, target: target.id, threadId: named });
      return null;
    }
    if (input.threadId && !picked.length) return refuse(gone ? `Thread ${input.threadId} is on ${gone.title}'s Threads already (${gone.task}): it was handed on before, so it stays there.` : `No open thread ${input.threadId} on your Threads: none was handed on.`);
    const writer: ThreadWriter = `task:${from.id}`;
    const out: HandOffResult = { moved: [], linked: [] };
    // A thread named, or listing the task a request was handed on to, was given away on purpose: a
    // reply of this turn filed under his message waiting there is holding words, not his answer
    // (handOne's holdForHandOff). Never the guessed link below (linkAwaiting), nor a quoted thread
    // before the turn end: each keeps its chip only.
    // `atMs` (a host's send drained later): his messages waiting then are the ones it handed on, never one he wrote since.
    const at = input.atMs !== undefined ? new Date(input.atMs).toISOString() : undefined;
    for (const t of picked) await handOne({ from, target, p, to, writer, named: !!named, ...(input.requestId ? { asks: [input.requestId] } : {}), ...(at ? { at } : {}) }, t, out);
    // threads_hand_quoted: none named, and the send or start hands work on with his words quoted.
    const quoted = !named && (input.asks || input.handsOn) ? await quotedHere(input.text, mine, target.id) : [];
    if (quoted.length) await listByQuote({ from, target, to, writer, sid: input.callerSid, out, ...(input.atMs !== undefined ? { atMs: input.atMs } : {}) }, quoted);
    // His quoted words said which thread the work is for: nothing is guessed beside them.
    if (!input.threadId && input.asks && !quoted.length) await linkAwaiting({ from, target, p, mine, writer, out });
    return out.moved.length || out.linked.length || out.unnamed ? out : null;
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
 * nothing (tellRefusedAtDrain), and only while the send is fresh: drained past HOST_HANDOFF_GUESS_MS
 * (a backlog the Mac drained hours later) it is logged only, since a notice then would ask for a new
 * send against threads that moved on. `ageMs`: how
 * long ago the host delivered it; drained later than HOST_HANDOFF_GUESS_MS (the Mac was away), a named
 * thread and a request handed on still go, but nothing is guessed from his waiting words or quoted
 * ones, which have moved on since.
 * `sentAtMs`: when the host delivered it (this server's clock), the time a quoted thread's mark keeps,
 * so the caller's turn end and its answered check find it as they find an online send's.
 *
 * Only the leader keeps Threads: a replica never runs it on its copy (a replica never drains a host's
 * journal: the daemon refuses offline.drain on a follower socket, and the companion leads hosts by its
 * bridge, so their records wait for the leader's link). A quoted thread marked after the caller's turn
 * already ended (the Mac drained it late) is settled now by the lines the caller spoke since the send
 * (thread-hand-quote-settle.ts settleQuotedAtTurnEnd); one no line spoke for stays listed and the follow
 * pass drops its mark (`unjudged`), as for a turn whose check never ran.
 */
export async function handOffOfHostDelivery(record: { fromSessionId: string; toSessionId: string; toTaskId?: string; requestId?: string; handOff?: { thread?: unknown; handsOn?: unknown; text?: unknown; asks?: unknown; by?: unknown } }, target: string, ageMs: number, sentAtMs?: number, ran?: () => void): Promise<HandOffResult | null> {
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
    ...(fresh && typeof h.text === 'string' && h.text ? { text: h.text } : {}),
    ...(typeof sentAtMs === 'number' && Number.isFinite(sentAtMs) ? { atMs: Math.min(sentAtMs, Date.now()) } : {}),
    quietIfThere: true,
  });
  // The drain's ledger row first: a stop before the notice below loses it, never sends it twice.
  ran?.();
  // One row per drained hand-off that did something or was refused: ids only, never the words.
  if (r) log.task.info('org threads: a hand-off its host delivered ran at the drain', {
    from: caller, target, threadId, requestId: record.requestId, fresh,
    moved: r.moved.map((x) => x.id), linked: r.linked.map((x) => x.id), ...(r.refused ? { refused: r.refused } : {}),
  });
  if (r?.refused && threadId && fresh) await tellRefusedAtDrain(caller, target, threadId, r.refused);
  if (r?.linked.some((x) => x.quoted)) await settleQuotedIfTurnEnded(caller);
  return r;
}

/**
 * The send's answer said nothing of the thread it named (its host delivered it, and the hand-off ran
 * at the drain): its refusal goes to the caller's session as a notice, the one place it can read it.
 * It asks nothing: Walnut's own note (buildWalnutNote, outcome `status`) rides the session's next turn
 * and never starts one, like the send route's answer, which carries it with no wake. `status` is on
 * the rider list of every phone app released (since before App Store 1.0.2), so an older app folds it
 * off the message it rides in front of; a new outcome would wrap his next message inside the notice.
 */
async function tellRefusedAtDrain(callerSid: string, target: string, threadId: string, why: string): Promise<void> {
  try {
    const [{ tellCallers }, { buildWalnutNote }] = await Promise.all([import('../sessions/caller-notice.js'), import('../peers/walnut-message-tag.js')]);
    await tellCallers([{ callerSid, op: 'task_send', taskId: target, reason: why }], () => buildWalnutNote([
      `Your message to ${target} was delivered, but thread ${threadId} it named was not handed on: ${why}`,
      'Nothing more is needed. If that work is for another of your threads (walnut tools call thread_list), name it the next time you write to them.',
    ].join('\n')), 'a thread hand-off refused at the drain');
  } catch (err) {
    log.task.warn('org threads: a refused drained hand-off was not told to its caller', { from: callerSid, target, threadId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The caller's turn that marked a quoted thread already ended: its turn-end settle ran without the mark, so it runs now. */
async function settleQuotedIfTurnEnded(callerSid: string): Promise<void> {
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    if (sessionRunner.isTurnRunning(callerSid)) return;
    const { resolveBoardCaller } = await import('../boards/board-team.js');
    const caller = await resolveBoardCaller(callerSid);
    if (caller.kind !== 'task') return;
    const { settleQuotedAtTurnEnd } = await import('./thread-hand-quote-settle.js');
    await settleQuotedAtTurnEnd({ id: caller.taskId }, callerSid);
  } catch (err) {
    log.task.warn('org threads: a drained quoted hand-off was not settled', { from: callerSid, error: err instanceof Error ? err.message : String(err) });
  }
}

/** What one thread's hand-off knows: who hands it, to whom, where its work is, and whether it was named. */
export interface HandOneContext {
  from: FollowTask;
  target: FollowTask;
  p: OrgPlaces;
  /** The node the target's work is in (handOffTo). */
  to: FollowTask | undefined;
  writer: ThreadWriter;
  /** Named (or settled from his quoted words): it moves wherever its work went; else only to another lead. */
  named: boolean;
  /** Tell the caller too (a hand-off it did not name: the quoted one settled at its turn end). */
  tellFrom?: boolean;
  /** His messages a quoted hand-off quoted (thread-hand-quote-settle.ts): their replies were filed before it was decided. */
  quoted?: readonly string[];
  /** The reply request the send or start made (rq-...): the holding words keep it (ThreadAnswer.handedAsks). */
  asks?: readonly string[];
  /** When the work was handed on, if before now (a host's send drained later): the time its note keeps. */
  at?: string;
}

/**
 * The one place a hand-off makes the replies under his waiting messages its holding words, never
 * his answer (thread-handed-on.ts; 2026-12-03): noted for a reply still to be filed (noteHandedOn,
 * which the filing door reads), and held now for a reply already filed under a message a quoted
 * hand-off quoted (heldAfterHandOff: its turn's reply was read before the settle decided). Every
 * hand-off that hands a thread on goes through it: handOne, and a node's own thread_move
 * (thread-follow.ts moveThreadTo; guard: thread-handoff-paths-guard.test.ts). `fromId`: the node
 * handing `t` on, `to`: the tasks or node it goes to.
 */
export async function holdForHandOff(h: { fromId: string; t: OrgThread; to: readonly string[]; quoted?: readonly string[]; asks?: readonly string[]; at?: string }): Promise<void> {
  const { noteHandedOn } = await import('./thread-handed-on.js');
  // A send its host delivered, drained later: noted at the send's time (the caller's turn end reads
  // notes up to its end) and only under his messages that waited then.
  noteHandedOn(h.t, h.to, h.at, h.asks ?? [], h.at);
  if (h.quoted?.length) await (await import('./threads-store.js')).holdHandedAnswers(h.fromId, h.t.id, h.quoted, h.to, h.asks ?? []).catch(() => false);
}

/**
 * The named path for one thread: listed on the target, and moved to the target's node when that is
 * another node. The one place a hand-off moves a thread: handOffThread for a named thread or hands_on, and the turn end of a
 * quoted one (thread-hand-quote-settle.ts).
 */
export async function handOne(c: HandOneContext, t: OrgThread, out: HandOffResult): Promise<void> {
  const { from, target, p, to, writer } = c;
  const store = await import('./threads-store.js');
  // Before any move: the copy the target gets carries the replies held as this hand-off's words.
  await holdForHandOff({ fromId: c.from.id, t, to: [c.target.id], quoted: c.quoted, ...(c.asks?.length ? { asks: c.asks } : {}), ...(c.at ? { at: c.at } : {}) });
  const why = `${orgDisplayTitle(from as Task)} handed it to ${q(target.title)}`;
  const tellFrom = c.tellFrom === true;
  const link = () => { out.linked.push({ id: t.id, title: t.title }); };
  // The thread lists the task it went to (a node needs no chip of itself).
  if (to?.id !== target.id && !(t.tasks ?? []).includes(target.id)) {
    await store.patchThread(from.id, t.id, { add_tasks: [target.id] }, writer).catch(() => {});
    // The task's own list shows it from its next message, not after its 30 s read (threads-held.ts handedToTask).
    (await import('./threads-held.js')).forgetOthersOf(target.id);
  }
  const dest = movesTo(c);
  if (!dest) { link(); return; }
  const tasks = (t.tasks ?? []).includes(target.id) || dest.id === target.id ? t.tasks : [...(t.tasks ?? []), target.id];
  const moved = await runMove({ from, to: dest, threadId: t.id, title: t.title, why }, writer, { tellFrom, owners: ownersKey(tasks, p) }, 'hand');
  if (moved) out.moved.push({ id: t.id, title: t.title, to: end(dest) });
}

/**
 * The node a thread handed on moves to, or undefined when it stays on the caller's Threads and only
 * lists the task (a task of the caller's own team, a caller that is no node). hands_on alone moves it
 * only to another lead's team; a thread named moves wherever its work went. Pure.
 */
function movesTo(c: Pick<HandOneContext, 'from' | 'to' | 'named'>): FollowTask | undefined {
  const { from, to } = c;
  if (!to || to.id === from.id || !openTask(to)) return undefined;
  return c.named || to.org_role === 'lead' ? to : undefined;
}

/**
 * The line the handing message ends with when it names `threadId` (thread-handoff-line.ts
 * handedTaskLine): read before the send, as handOne will place the thread, so the task that gets the
 * work reads which thread is its and where it lives in the very message that hands it over. '' when
 * no thread would go (not the caller's open thread, a caller with no Threads, an unknown task).
 * Never throws.
 */
export async function handedLineBeforeSend(input: { callerSid?: string; target: string; threadId?: string }): Promise<string> {
  if (!input.threadId) return '';
  try {
    const parties = await handOffParties(input.callerSid, input.target);
    if ('refused' in parties) return '';
    const { from, target, p } = parties;
    const mine = (await (await import('./threads-store.js')).readThreads(from.id)).threads;
    const id = threadIdNow({ threads: mine }, input.threadId);
    const t = mine.find((x) => x.id === id && isOpen(x));
    if (!t) return '';
    const to = movesTo({ from, to: handOffTo(from, target, p), named: true });
    return handedTaskLine(t, !to ? 'mine' : to.id === target.id ? 'yours' : end(to));
  } catch {
    return '';
  }
}

/** What a start with no message sends (sessions/task-start.ts), for a start whose thread line goes after it. Pure. */
export const defaultStartText = (task: Pick<Task, 'title' | 'description'>): string => task.description || `Working on task: ${task.title}`;

/** The handing text with its thread's line after it (nothing added when there is no line). Pure. */
export const withHandedLine = <T extends string | undefined>(text: T, line: string): T => (line && text ? `${text}\n\n${line}` : text) as T;

/** The caller's open threads the handed text quotes his waiting words from. */
async function quotedHere(text: string | undefined, mine: readonly OrgThread[], target: string): Promise<Array<{ thread: OrgThread; messages: string[] }>> {
  return text ? (await import('./thread-hand-quote.js')).quotedNow(mine, text, target) : [];
}

/**
 * threads_hand_quoted at the send: each thread his quoted words are on lists the target (a node
 * needs no chip of itself) and is marked, so the caller's turn end settles it
 * (thread-hand-quote-settle.ts). Nothing moves here: the caller's own reply of this turn is read first.
 */
async function listByQuote(c: { from: FollowTask; target: FollowTask; to: FollowTask | undefined; writer: ThreadWriter; sid?: string; out: HandOffResult; atMs?: number }, quoted: ReadonlyArray<{ thread: OrgThread; messages: string[] }>): Promise<void> {
  const store = await import('./threads-store.js');
  const at = new Date(c.atMs ?? Date.now()).toISOString();
  for (const { thread: t, messages } of quoted) {
    if (c.to?.id !== c.target.id) await store.patchThread(c.from.id, t.id, { add_tasks: [c.target.id] }, c.writer).catch(() => {});
    await store.noteHandQuoted(c.from.id, t.id, { task: c.target.id, at, messages, ...(c.sid ? { sid: c.sid } : {}) }).catch(() => {});
    c.out.linked.push({ id: t.id, title: t.title, quoted: true });
  }
  // One row per hand-off that listed a thread by his quoted words: ids only, never the words.
  log.task.info('org threads: work handed on, thread listed from his quoted words', { taskId: c.from.id, target: c.target.id, taken: quoted.map((x) => x.thread.id), byQuote: true });
}

/**
 * Work handed on with no thread named: the thread the node is answering him on now (awaitingThreads)
 * lists the task it went to, so his card carries who has it. Only the plain case is listed by
 * itself: one thread waiting (with two, each would list the other's task), a task that is no Org
 * node (a node never completes, so a thread listing one would never end: thread-ended.ts; a thread
 * goes to a node whole), and, for a lead, a task of its own team (a lead's thread goes where its
 * listed tasks work, planThreadFollows: listing one moves nothing then). Anything else is named in
 * the outcome with the call that does it (`unnamed`).
 */
async function linkAwaiting(input: { from: FollowTask; target: FollowTask; p: OrgPlaces; mine: readonly OrgThread[]; writer: ThreadWriter; out: HandOffResult }): Promise<void> {
  const { from, target, p, out } = input;
  const done = new Set([...out.moved, ...out.linked].map((x) => x.id));
  const awaiting = awaitingThreads(input.mine, Date.now()).filter((t) => !done.has(t.id) && !(t.tasks ?? []).includes(target.id));
  if (!awaiting.length) return;
  const ownTeam = from.org_role !== 'lead' || orgNodesAbove(target, p).has(from.id);
  const why = isNode(target) ? 'node' : awaiting.length > 1 ? 'several' : ownTeam ? '' : 'other_team';
  if (why) {
    const shown = awaiting.slice(0, AWAITING_NAMED_MAX);
    out.unnamed = {
      task: target.id, threads: shown.map((t) => ({ id: t.id, title: t.title })),
      ...(awaiting.length > shown.length ? { more: awaiting.length - shown.length } : {}), ...(why === 'node' ? { node: true as const } : {}),
    };
    log.task.info('org threads: work handed on, no thread named, none listed', { taskId: from.id, target: target.id, awaiting: awaiting.map((t) => t.id), why });
    return;
  }
  const [t] = awaiting;
  const store = await import('./threads-store.js');
  const listed = await store.patchThread(from.id, t.id, { add_tasks: [target.id] }, input.writer).then(() => true).catch(() => false);
  if (!listed) return;
  out.linked.push({ id: t.id, title: t.title, guessed: { was: t.tasks ?? [] } });
  log.task.info('org threads: work handed on, no thread named, listed', { taskId: from.id, target: target.id, thread: t.id });
}
