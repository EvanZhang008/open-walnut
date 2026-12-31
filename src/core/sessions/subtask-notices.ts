/**
 * Subtask notices: a parent task's session hears about its direct subtasks by
 * their STATE, not by who talked to them.
 *
 * Before this, a parent heard from a child only while it held a pending
 * expect_reply request to it (session-request-watch). The request is settled by
 * the child's first reply, so a child that kept working, was driven by the
 * human, got blocked on a prompt, or completed a day later told the parent
 * nothing; on 2026-09-30 a parent lost a subtask that way and treated the work
 * as nobody's. The lead/worker model this follows: every worker turn end while
 * the task is open, every completion and every failure reaches the lead, and
 * the lead never polls.
 *
 * One notice per edge of the child (core/session-hooks/builtins.ts decides the
 * kind): `completed`, `error`, `stopped` (turn ended, task still open),
 * `blocked` (a permission prompt or question the user must answer), `waiting`
 * (the child parked itself). The notice is a `kind="notification"` envelope
 * (envelope-kit.ts buildSubtaskNotification) delivered through the same path a
 * reply takes: a busy parent gets it mid-turn. A parent that is NOT mid-turn
 * (its turn ended, so its task sits in NEED_ACTION, or its process stopped) is
 * woken only for what it can act on: a worker that `completed` or hit an
 * `error`. `stopped`, `blocked` and `waiting` ride only a turn already running:
 * 2026-10-01, a task that had finished its own work was woken (and billed)
 * every time the daily digest it had once filed ended a trigger turn, and a
 * blocked worker needs the user, not its leader. A stopped session is never
 * woken at all (resolveParentDestination). What it did not hear it reads when
 * it next runs (open_items, task_get, its Board's live chips).
 *
 * Bounded by construction:
 *  - direct parent only; a grandparent hears through its own child;
 *  - a COMPLETE parent, or one that never had a session, gets nothing (the
 *    board shows it), also when it completed inside the coalesce window; the
 *    send source `walnut-notify` never reopens a finished task (phase.ts
 *    REOPENING_SEND_SOURCES). A parent may complete with subtasks still open
 *    (2026-10-04): its asks to them are withdrawn and the notices about them
 *    still queued for it are dropped (quietCompletedParent), and their own
 *    sends to it are refused (session-send-core.ts), so a closed leader stays
 *    closed until someone reopens it (restoreWithdrawnAsks);
 *  - the child hears nothing back, so there is no loop;
 *  - edges for one parent within COALESCE_MS go out as ONE message of several
 *    envelopes (the web card renders each), and while the parent is busy a
 *    newer `stopped` / `blocked` / `waiting` notice for the same child replaces
 *    the pending one instead of stacking (a stable coalescing key per child and kind).
 *
 * The notices are built whole. What the parent's conversation has already (a fixed sentence, how-to
 * commands, a park's last message, the same park) is taken out as the message is composed
 * (hints/envelope-once.ts, notice-content-once.ts); what a park waits on: subtask-waits.ts.
 */

import { watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { isSupersededSession } from './engine-switch-marker.js';
import { eventRowId, queuedEventRow } from './event-rows.js';
import { log } from '../../logging/index.js';
import { refNamesId } from '../../lib/id-ref.js';
import { lastTaskInputAt } from './task-input-clock.js';
import { awakeBetween } from '../../lib/sleep-ledger.js';
import type { SessionRecord, Task } from '../types.js';
import type { NoticeLastMessage } from '../session-requests.js';
import type { EnvelopeWordsUnread, SubtaskNoticeKind, TurnStarter } from '../peers/envelope-kit.js';
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import { addToEnvelopeBody, parseWalnutMessage } from '../peers/walnut-message-tag.js';
// The edges worth a new turn for a parent whose own turn is over (completed, error) are the wake policy's.
import { noticeWakes } from './wake-policy.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { withWaitingOn } from './subtask-waits.js';
import { noticeContentOnce, turnMark } from './notice-content-once.js';

const kit = createEnvelopeKit();

export type { SubtaskNoticeKind, TurnStarter };

/** Edges for one parent inside this window go out as one message. */
export const COALESCE_MS = 3_000;
/** A child that answered its parent this recently is not reported "stopped" (the reply was the update). */
export const RECENT_REPLY_MS = 10 * 60_000;
/**
 * A reply this close before the completion carried its result: the completion is one line naming it.
 * Shorter than RECENT_REPLY_MS, so an interim answer ("on it") ten minutes before the end never
 * stands in for the result (2026-11-12: the replies that a completion repeated came 23 to 32 s before it).
 */
export const REPLY_COVERS_MS = 3 * 60_000;

/** The reply time a completion may name: only one close enough before it to hold its result. */
export function coveringReplyAt(repliedAt: string | undefined, now = Date.now()): string | undefined {
  const ms = repliedAt ? Date.parse(repliedAt) : NaN;
  return Number.isFinite(ms) && now - ms <= REPLY_COVERS_MS ? repliedAt : undefined;
}
/** The bus source: a Walnut notice, never a human or a peer (phase.ts keeps it from reopening a task). */
export const NOTICE_SOURCE = 'walnut-notify';

/** The kinds a newer notice for the same child replaces while the older one still waits in the queue. */
const REPLACEABLE: ReadonlySet<SubtaskNoticeKind> = new Set(['stopped', 'blocked', 'waiting']);

export interface SubtaskNotice {
  parentTaskId: string;
  child: Pick<Task, 'id' | 'title'> & { sessionId?: string };
  kind: SubtaskNoticeKind;
  lastWords?: NoticeLastMessage;
  startedBy?: TurnStarter;
  error?: string;
  blockedOn?: string;
  waitUntil?: string;
  /** waiting: what it waits on, by its status when the notice goes (subtask-waits.ts). */
  waitingOn?: string;
  repliedRecently?: boolean;
  /** completed: when the child's answer reached the parent (ISO, session-requests.ts lastReplyAt).
   *  The notice is then one line pointing at that reply, and it wakes no idle parent. */
  repliedAt?: string;
  /** completed: the completion it reports (the task's completed_at): one notice per completion. */
  completedAt?: string;
  /** No lastWords because the transcript read timed out or failed (readLastTurn's `unread`). */
  wordsUnread?: EnvelopeWordsUnread;
  /** When the child's last transcript row was written, as this edge read it: what tells one stop from the next. */
  lastRowAt?: string;
  /** G19: where the child's card sits on its parent's Board (stopped / completed, only when the parent has one). */
  cardLine?: string;
  /** A completion: how many of the parent's subtasks are still open, and which (subtask-batch.ts). */
  remaining?: string;
  /** completed: what the child's result left not done (peers/structured-reply.ts), when Partial. */
  partial?: string;
  /** completed: the person closed the task by hand (the task's completed_by_person). */
  byPerson?: boolean;
  /** When it was queued (ms): a stop is undone only by a turn that started after it. */
  queuedAt?: number;
  /** A stop past STOPS_MAX, held on disk (subtask-batch.ts): when it may go out on its own (ms). */
  notBefore?: number;
}

/**
 * A `stopped` edge whose turn was only an agent-ack sends no notice, to a leader or to the VP or
 * Main that follows the task (2026-11-09, the org reflection: 8 of 10 VP status notices Main read
 * overnight were such turns, each saying its last message "could not be read in time (or it wrote
 * none)"). The ack line is the session saying nothing needs telling. Pure.
 */
export function ackOnlyStop(kind: SubtaskNoticeKind, words: NoticeLastMessage | undefined): boolean {
  return kind === 'stopped' && !!words?.ack && !words.text.trim() && !words.actions?.length;
}

/** A stopped / completed notice names the child's card when the parent has a Board (plain text, no wakeup). */
export async function attachCardLine(n: SubtaskNotice): Promise<SubtaskNotice> {
  if (n.kind === 'completed' && n.partial === undefined) n = { ...n, ...(await recordOf(n.child.id)) };
  if (!CARD_KINDS.has(n.kind) || n.cardLine !== undefined) return n;
  const cardLine = await boardCardLine(n.parentTaskId, n.child.id);
  return cardLine ? { ...n, cardLine } : n;
}

/** What the child's record says of a completion: who closed it, and what its result left not done. */
async function recordOf(childId: string): Promise<Pick<SubtaskNotice, 'partial' | 'byPerson'>> {
  try {
    const { getTask } = await import('../task-manager.js');
    const child = await getTask(childId);
    return { partial: await partialOf(child), byPerson: child?.completed_by_person === true };
  } catch {
    return { partial: '' };
  }
}

/** "PARTIAL: it says these are not done: …" when the child's latest result left things not done. */
async function partialOf(child: Task): Promise<string> {
  const { isPartial } = await import('../peers/structured-reply.js');
  const r = child.result_report;
  if (!isPartial(r)) return '';
  return `PARTIAL: its result says these are not done:\n${r!.not_done!.map((x) => `- ${x}`).join('\n')}\n`
    + `Take them up or settle them: task_not_done_settle {"id":"${child.id}","how":"taken"|"dropped"}.`;
}

/** A completion whose result already reached the parent in the child's reply: a one-line notice. */
export function replyCovered(n: Pick<SubtaskNotice, 'kind' | 'repliedAt'>): boolean {
  return n.kind === 'completed' && !!n.repliedAt;
}

/**
 * The completions each parent was told or holds, child id → that completion (the task's
 * completed_at): a second turn end of a task still COMPLETE is not a second completion
 * (2026-11-12, the org reflection: a worker's two turn ends after task_complete sent its lead two
 * "completed" notices 23 s apart). A reopened task completes again with a new completed_at, which
 * is news. In memory: a restart forgets, and at worst one notice repeats.
 */
const completionsTold = new Map<string, { completedAt: string; at: number }>();

function completionTold(n: SubtaskNotice, now: number): boolean {
  for (const [k, v] of completionsTold) if (now - v.at > 24 * 60 * 60_000) completionsTold.delete(k);
  return !!n.completedAt && completionsTold.get(`${n.parentTaskId}/${n.child.id}`)?.completedAt === n.completedAt;
}

/**
 * Parent/child → the stops of that child its parent was told: when each was queued, and the last row the
 * child had written then. A second `stopped` with nothing written since is the same stop told again;
 * a new row is a new stop, whatever its words ("Done" twice is two results).
 * A child that keeps waking itself is held by the count: past STOPS_MAX in STOPS_WINDOW_MS with nothing
 * sent into it since (sessions/task-input-clock.ts) its newest stop waits on disk and goes out when the
 * window opens (holdStop): late, never lost. Any other notice about the child clears the count.
 */
const stopsTold = new Map<string, { at: number[]; lastRowAt?: string }>();
export const STOPS_MAX = 5;
export const STOPS_WINDOW_MS = 10 * 60_000;

/** 'told': the stop its parent already heard. A number: past the limit, and when the window opens again. */
function stopLimit(n: SubtaskNotice): 'told' | number | undefined {
  if (n.kind !== 'stopped') return undefined;
  const told = stopsTold.get(`${n.parentTaskId}/${n.child.id}`);
  if (!told) return undefined;
  const input = lastTaskInputAt(n.child.id) ?? 0;
  if (n.lastRowAt && n.lastRowAt === told.lastRowAt && input < told.at.at(-1)!) return 'told';
  const lately = told.at.filter((at) => at > Math.max(input, Date.now() - STOPS_WINDOW_MS));
  return lately.length >= STOPS_MAX ? lately[0] + STOPS_WINDOW_MS : undefined;
}

function noteStopsTold(notices: readonly SubtaskNotice[]): void {
  if (stopsTold.size > 5000) stopsTold.clear();
  for (const n of notices) {
    const key = `${n.parentTaskId}/${n.child.id}`;
    // Queued, not delivered: a message into the child between the two is what made the next stop news.
    if (n.kind === 'stopped') stopsTold.set(key, { at: [...(stopsTold.get(key)?.at ?? []), n.queuedAt ?? Date.now()].slice(-STOPS_MAX), ...(n.lastRowAt ? { lastRowAt: n.lastRowAt } : {}) });
    else stopsTold.delete(key);
  }
}

/**
 * The completions a flush is sending now, child key → its completed_at: the told mark comes only
 * after the send, so a second edge of the same completion queued meanwhile went out on its own
 * 3 s later (2026-11-13, the org reflection: ab0208cd's close and its turn end, 4 s apart, sent
 * its lead the same completion at 10:46:13 and 10:46:16). Kept until that flush ends.
 */
const completionsSending = new Map<string, string>();

function completionSending(n: SubtaskNotice): boolean {
  const sending = completionsSending.get(`${n.parentTaskId}/${n.child.id}`);
  return sending !== undefined && (!n.completedAt || !sending || sending === n.completedAt);
}

/** Once a completion is on its way (delivered, or held for the parent), the next turn end is no news. */
function noteCompletionsTold(notices: readonly SubtaskNotice[], now = Date.now()): void {
  for (const n of notices) {
    if (n.kind === 'completed' && n.completedAt) completionsTold.set(`${n.parentTaskId}/${n.child.id}`, { completedAt: n.completedAt, at: now });
  }
}

/** Test seam. */
export function _resetSubtaskNoticeMemory(): void {
  completionsTold.clear();
  completionsSending.clear();
  siblingsTold.clear();
  stopsTold.clear();
}

/**
 * What each parent was last told of its open subtasks (parent task id → sibling id → its
 * fingerprint, subtask-batch.ts siblingFingerprint): the next "Still open" line names only what
 * changed since (2026-11-12, the org reflection: every completion a VP read listed "Still open: 42
 * of your subtasks" with the same eight names, about 900 chars each).
 */
const siblingsTold = new Map<string, { at: number; seen: Map<string, string> }>();
/** After this long the parent's own context may not hold the list any more: it is shown whole again. */
const SIBLINGS_TOLD_MS = 6 * 60 * 60_000;

/** What the parent was shown, still recent enough to count. */
function siblingsSeen(parentTaskId: string, now = Date.now()): Map<string, string> | undefined {
  const told = siblingsTold.get(parentTaskId);
  if (told && now - told.at > SIBLINGS_TOLD_MS) siblingsTold.delete(parentTaskId);
  return siblingsTold.get(parentTaskId)?.seen;
}

/**
 * A delivered "Still open" line told the parent where its team stood: every open subtask, named
 * or counted, is its state then (the count covers the rest, and task_list lists them). The next
 * line names only one that changed since. Recorded after the delivery: a failed one is retried.
 */
function noteSiblingsShown(parentTaskId: string, open: readonly import('./subtask-batch.js').OpenSibling[], fp: (s: import('./subtask-batch.js').OpenSibling) => string): void {
  siblingsTold.set(parentTaskId, { at: Date.now(), seen: new Map(open.map((s) => [s.id, fp(s)])) });
}

/** The kinds whose notice names the child's kanban card. */
const CARD_KINDS: ReadonlySet<SubtaskNoticeKind> = new Set<SubtaskNoticeKind>(['stopped', 'completed']);

/**
 * "Card: Investigating. Update it with board_card_set if the ticket moved or its
 * summary changed." when the parent has a Board; '' otherwise or on any failure.
 */
export async function boardCardLine(parentTaskId: string, childId: string): Promise<string> {
  try {
    const { getBoard, hasBoard } = await import('../boards/board-store.js');
    if (!(await hasBoard(parentTaskId))) return '';
    const { teamSnapshot, teamTags } = await import('../boards/board-team.js');
    const { placeTask } = await import('../boards/board-kanban.js');
    const { effectiveLanes, laneById, placeCard } = await import('../boards/board-lanes.js');
    const [board, snap] = await Promise.all([getBoard(parentTaskId), teamSnapshot(parentTaskId)]);
    const child = snap.byId.get(childId);
    if (!board || !child) return '';
    const lanes = effectiveLanes(board.lanes, teamTags(snap), board.lanes_template).lanes;
    const lane = laneById(lanes, placeCard(board.cards[childId], placeTask(child), lanes).lane);
    return lane ? `Card: ${lane.name}. Update it with board_card_set if the ticket moved or its summary changed.` : '';
  } catch {
    return '';
  }
}

/** The coalescing key, not the delivery id: each new edge needs its own CLI uuid. */
export function noticeQueueId(n: Pick<SubtaskNotice, 'child' | 'kind'>): string | undefined {
  return REPLACEABLE.has(n.kind) ? `sn-${n.child.id}-${n.kind}` : undefined;
}

/** The envelope text of one notice. */
export function buildSubtaskNoticeText(n: SubtaskNotice): string {
  const text = kit.buildSubtaskNotification({
    child: { title: n.child.title, sessionId: n.child.sessionId, taskId: n.child.id },
    kind: n.kind,
    lastMessage: n.lastWords,
    startedBy: n.startedBy,
    error: n.error,
    blockedOn: n.blockedOn,
    waitUntil: n.waitUntil,
    waitingOn: n.waitingOn,
    turn: turnMark(n.lastRowAt, n.queuedAt),
    repliedRecently: n.repliedRecently,
    ...(n.kind === 'completed' && n.byPerson ? { byPerson: true } : {}),
    ...(n.kind === 'completed' && n.repliedAt ? { repliedAt: n.repliedAt } : {}),
    wordsUnread: n.lastWords ? undefined : n.wordsUnread,
  });
  if (replyCovered(n)) {
    // One line: the reply carried the result and its not-done list. Only a card left behind is news.
    const card = n.cardLine && !/^Card: Done\b/.test(n.cardLine) ? n.cardLine : '';
    return card ? addToEnvelopeBody(text, card) ?? text : text;
  }
  const extra = [n.partial, n.remaining, n.cardLine].filter(Boolean).join('\n\n');
  if (!extra) return text;
  // Inside the envelope, before its closing "Next:" list when it has one (the last one: a quote may hold the word).
  return addToEnvelopeBody(text, extra) ?? text;
}

/**
 * Where a parent task hears: its LIVE session (running or idle), else nowhere.
 * A stopped session is never woken for a status notice (2026-10-01: a one-off
 * task that had filed a daily digest trigger was resumed, and billed, every
 * time the digest's turn ended, with nothing to do about it); the parent reads
 * its workers' state from `open_items` and `task_get` when it next runs, and a
 * reply it is actually waiting for still arrives through the request fallback
 * (session-request-watch), which has its own routing. A COMPLETE parent hears
 * nothing (a deleted one has no row to look up).
 */
export async function resolveParentDestination(parent: Task): Promise<SessionRecord | null> {
  if (parent.phase === 'COMPLETE') return null;
  // The org is off (org/org-enabled.ts): a VP or Main hears nothing of the tasks under it.
  if (parent.org_role === 'main' || parent.org_role === 'lead') {
    const { isOrgEnabled } = await import('../org/org-enabled.js');
    if (!(await isOrgEnabled())) return null;
  }
  const { getSessionsForTask, isListableSession } = await import('../session-tracker.js');
  const { addressable, bestFirst, isLive } = await import('./reply-routing.js');
  const rows = (await getSessionsForTask(parent.id)).filter((s) => addressable(s, isListableSession) && isLive(s));
  return rows.sort(bestFirst)[0] ?? null;
}

/** Whether a parent task can hear at all (the hook asks before it pays for a transcript read). */
export async function parentCanHear(parentTaskId: string): Promise<boolean> {
  try {
    const { getTask } = await import('../task-manager.js');
    const parent = await getTask(parentTaskId).catch(() => null);
    return !!parent && (await resolveParentDestination(parent)) !== null;
  } catch {
    return false;
  }
}

/**
 * `task` names `parentId` as its parent; a stored parent id may be a legacy short prefix.
 * `exactExists`: some task's id is the stored parent id itself, so it is no prefix (src/lib/id-ref.ts).
 */
export function isSubtaskOf(task: (Pick<Task, 'parent_task_id'> & { id?: string }) | null | undefined, parentId: string, exactExists = false): boolean {
  return refNamesId(task?.parent_task_id, parentId, exactExists, task?.id);
}

/** Which of `ids` are tasks that are direct subtasks of `parentId`. */
async function subtasksAmong(parentId: string, ids: Iterable<string>): Promise<Set<string>> {
  const { getTask } = await import('../task-manager.js');
  const out = new Set<string>();
  for (const id of new Set(ids)) {
    const t = await getTask(id).catch(() => null);
    const p = t?.parent_task_id;
    if (!p) continue;
    const exact = p === parentId || (await getTask(p).catch(() => null))?.id === p;
    if (isSubtaskOf(t, parentId, exact)) out.add(id);
  }
  return out;
}

/**
 * The task ids a queued message is a Walnut notice about, when the message is
 * nothing but Walnut notification envelopes (a subtask notice batch, a request
 * fallback); [] for anything else.
 */
export function noticeSubjects(text: string): string[] {
  const about: string[] = [];
  let rest = text.trim();
  while (rest) {
    const env = parseWalnutMessage(rest);
    if (!env || !rest.startsWith(env.raw) || env.kind !== 'notification' || env.attrs.from !== 'Walnut') return [];
    const task = env.attrs['about-task'];
    if (!task) return [];
    about.push(task);
    rest = rest.slice(env.raw.length).trim();
  }
  return about;
}

/**
 * A task just completed: it hears nothing more from its own direct subtasks
 * until it is reopened. The replies it still waited for from them are
 * withdrawn (a subtask stops seeing them as owed, the sweeper never fires for
 * them, restoreWithdrawnAsks brings them back), and Walnut notices about them
 * still waiting in its sessions' queues are dropped: a boot or reconnect drain
 * would otherwise run a turn in the closed task. Asks to anyone else and every
 * other queued message stay. Never throws.
 */
export async function quietCompletedParent(parentTaskId: string): Promise<{ withdrawn: number; dropped: number }> {
  const none = { withdrawn: 0, dropped: 0 };
  try {
    const { getSessionsForTask } = await import('../session-tracker.js');
    // Completions held for its team's end (subtask-batch.ts) go too: a closed leader hears nothing.
    const heldDropped = await (await import('./subtask-batch.js')).dropHeld(parentTaskId);
    const sids = (await getSessionsForTask(parentTaskId).catch(() => [])).map((s) => s.claudeSessionId);
    if (sids.length === 0) return { withdrawn: 0, dropped: heldDropped };
    const requests = await import('../session-requests.js');
    const queue = await import('../session-message-queue.js');
    const asks = (await Promise.all(sids.map((sid) => requests.pendingRequestsFromSession(sid)))).flat();
    const queued = (await Promise.all(sids.map(async (sid) => (await queue.getQueue(sid))
      .filter((m) => m.status === 'pending')
      .map((m) => ({ sid, id: m.id, about: noticeSubjects(m.message) })))))
      .flat().filter((q) => q.about.length > 0);
    if (asks.length === 0 && queued.length === 0) return { withdrawn: 0, dropped: heldDropped };
    const children = await subtasksAmong(parentTaskId, [
      ...asks.flatMap((r) => (r.toTaskId ? [r.toTaskId] : [])), ...queued.flatMap((q) => q.about),
    ]);
    let withdrawn = 0;
    let dropped = heldDropped;
    for (const r of asks) {
      if (r.toTaskId && children.has(r.toTaskId) && await requests.withdrawRequest(r.id, 'asker_closed')) withdrawn++;
    }
    for (const q of queued) {
      if (q.about.every((id) => children.has(id)) && await queue.deleteMessage(q.sid, q.id)) dropped++;
    }
    if (withdrawn + dropped > 0) log.session.info('parent completed: its subtasks no longer reach it', { parentTaskId, withdrawn, dropped });
    return { withdrawn, dropped };
  } catch (err) {
    log.session.warn('quieting a completed parent failed', {
      parentTaskId, error: err instanceof Error ? err.message : String(err),
    });
    return none;
  }
}

/**
 * A completed task was reopened: every ask its sessions had withdrawn while it
 * was complete (to its subtasks at completion, to anyone by the fallback) is
 * pending again, so a reply or a fallback notice can reach it. Never throws.
 */
export async function restoreWithdrawnAsks(taskId: string): Promise<number> {
  try {
    const { getSessionsForTask } = await import('../session-tracker.js');
    const requests = await import('../session-requests.js');
    const sids = (await getSessionsForTask(taskId).catch(() => [])).map((s) => s.claudeSessionId);
    let restored = 0;
    for (const sid of sids) {
      for (const r of await requests.requestsFromSession(sid, 'withdrawn')) {
        if (await requests.restoreRequest(r.id)) restored++;
      }
    }
    if (restored > 0) log.session.info('task reopened: its withdrawn asks are pending again', { taskId, restored });
    return restored;
  } catch (err) {
    log.session.warn('restoring withdrawn asks failed', {
      taskId, error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}

/** Only the newest notice per child and kind survives a batch. */
export function coalesce(batch: SubtaskNotice[]): SubtaskNotice[] {
  const latest = new Map<string, SubtaskNotice>();
  for (const n of batch) latest.set(`${n.child.id}/${n.kind}`, n);
  return [...latest.values()];
}

interface Pending { notices: SubtaskNotice[]; timer: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();

/**
 * Queue a notice for the parent. Never throws: a notice is best effort, and the
 * child's edge must not fail because its parent could not be told.
 */
export async function queueSubtaskNotice(n: SubtaskNotice): Promise<void> {
  try {
    if (ackOnlyStop(n.kind, n.lastWords)) {
      log.session.info('subtask notice skipped: its turn was only an agent-ack', { parentTaskId: n.parentTaskId, childTaskId: n.child.id });
      return;
    }
    const limit = stopLimit(n);
    if (limit === 'told') {
      log.session.info('subtask notice skipped: this stop was told', { parentTaskId: n.parentTaskId, childTaskId: n.child.id });
      return;
    }
    const toldAlready = () => {
      if (n.kind !== 'completed' || !(completionTold(n, Date.now()) || completionSending(n))) return false;
      log.session.info('subtask notice skipped: this completion was already told', {
        parentTaskId: n.parentTaskId, childTaskId: n.child.id, completedAt: n.completedAt,
      });
      return true;
    };
    if (toldAlready()) return;
    const { getTask } = await import('../task-manager.js');
    const parent = await getTask(n.parentTaskId).catch(() => null);
    if (!parent) return;
    const { mayShareTaskContext } = await import('../router/context-sharing.js');
    if (!await mayShareTaskContext(n.child.id, parent.id)) return;
    const dest = await resolveParentDestination(parent);
    if (!dest) {
      log.session.info('subtask notice skipped: parent cannot hear', {
        parentTaskId: n.parentTaskId, childTaskId: n.child.id, kind: n.kind, parentPhase: parent.phase,
      });
      return;
    }
    n = await attachCardLine(n);
    if (n.queuedAt === undefined) n = { ...n, queuedAt: Date.now() };
    // An edge that does not say which completion it is takes the child's own: without it the
    // dedupe cannot match it (2026-11-14, ab0043cd: told at 08:17, an edge with no completed_at
    // was held at 08:24 and released at 08:26 as a second notice of the same completion).
    if (n.kind === 'completed' && !n.completedAt) {
      const stored = await getTask(n.child.id).catch(() => null);
      if (stored?.completed_at) n = { ...n, completedAt: stored.completed_at };
    }
    // Again after the reads above: another edge's flush may have told it meanwhile.
    if (toldAlready()) return;
    // A newer stop, or the end of the task, says more than the stop still held for this child.
    if (n.kind === 'stopped' || n.kind === 'completed') await dropHeldStop(n);
    if (limit !== undefined) {
      await holdStop({ ...n, notBefore: limit });
      return;
    }
    const sid = dest.claudeSessionId;
    const slot = pending.get(sid);
    if (slot) {
      slot.notices.push(n);
      clearTimeout(slot.timer);
      slot.timer = setTimeout(() => { if (homeWritesStopped()) return; void flush(sid); }, COALESCE_MS);
      slot.timer.unref?.();
      return;
    }
    const timer = setTimeout(() => { if (homeWritesStopped()) return; void flush(sid); }, COALESCE_MS);
    timer.unref?.();
    pending.set(sid, { notices: [n], timer });
  } catch (err) {
    log.session.warn('subtask notice failed', {
      parentTaskId: n.parentTaskId, childTaskId: n.child.id, kind: n.kind, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Past the limit (STOPS_MAX): the newest stop of a child waits on disk for the window to open. */
async function holdStop(n: SubtaskNotice): Promise<void> {
  await (await import('./subtask-batch.js')).holdNotices(n.parentTaskId, [n]);
  armHeldWatch();
  log.session.info('subtask stop held: too many were told with nothing sent into the child', {
    parentTaskId: n.parentTaskId, childTaskId: n.child.id, until: new Date(n.notBefore!).toISOString(),
  });
}

async function dropHeldStop(n: SubtaskNotice): Promise<void> {
  await (await import('./subtask-batch.js')).takeHeld<SubtaskNotice>(n.parentTaskId, (h) => h.notBefore !== undefined && h.child.id === n.child.id);
}

/**
 * Take the held stops that may go now: every one when a message goes out anyway (`riding`), else those
 * whose window opened. One whose child is in a newer turn stays: that turn's own stop replaces it.
 */
async function takeHeldStops(parentTaskId: string, riding: boolean, now = Date.now()): Promise<SubtaskNotice[]> {
  const batch = await import('./subtask-batch.js');
  const due = (await batch.heldNotices<SubtaskNotice>(parentTaskId)).filter((h) => h.notBefore !== undefined && (riding || h.notBefore <= now));
  if (due.length === 0) return [];
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const ready = new Set(await withoutUndoneStops(due, getSessionByClaudeId));
  return batch.takeHeld<SubtaskNotice>(parentTaskId, (h) => ready.has(h));
}

/** The held completions: what an idle parent is woken for. */
async function takeHeldCompletions(parentTaskId: string): Promise<SubtaskNotice[]> {
  return (await import('./subtask-batch.js')).takeHeld<SubtaskNotice>(parentTaskId, (h) => h.notBefore === undefined);
}

/**
 * The completions in `notices` learn what is left of the team: the last one carries the
 * "Still open" line (subtask-batch.ts), counted once for the whole message.
 */
async function withRemaining(parentTaskId: string, notices: SubtaskNotice[]): Promise<{ notices: SubtaskNotice[]; shown?: () => void }> {
  // A one-line completion (its reply carried the result) carries no team list.
  const last = notices.map((n) => (n.kind === 'completed' && !replyCovered(n) ? 'counted' : '')).lastIndexOf('counted');
  if (last === -1) return { notices };
  const { openSiblings, remainingLine, siblingFingerprint } = await import('./subtask-batch.js');
  const done = new Set(notices.filter((n) => n.kind === 'completed').map((n) => n.child.id));
  const open = await openSiblings(parentTaskId, done);
  const line = remainingLine(open, siblingsSeen(parentTaskId));
  // Recorded once the notice went out: a failed delivery is held and retried, never "seen".
  const shown = open ? () => noteSiblingsShown(parentTaskId, open, siblingFingerprint) : undefined;
  // The PARTIAL line as it stands now: a held completion's items may have been settled since.
  // One at a time: a few reads, and concurrent first imports of one module can stall under bun.
  const fresh: SubtaskNotice[] = [];
  for (const n of notices) fresh.push(n.kind === 'completed' ? { ...n, ...(await recordOf(n.child.id)) } : n);
  return { notices: fresh.map((n, i) => (i === last ? { ...n, remaining: line } : n.kind === 'completed' ? { ...n, remaining: undefined } : n)), shown };
}

/** Deliver one parent's buffered notices as one message. */
async function flush(parentSid: string): Promise<void> {
  const slot = pending.get(parentSid);
  pending.delete(parentSid);
  if (!slot) return;
  // A completion another flush told, or is telling now, is dropped here, before any await; the
  // rest are claimed, and only this flush's own claims are released when it ends.
  let notices = coalesce(slot.notices).filter((n) => n.kind !== 'completed' || !(completionTold(n, Date.now()) || completionSending(n)));
  if (!notices.length) return;
  const sending: [string, string][] = notices.filter((n) => n.kind === 'completed').map((n) => [`${n.parentTaskId}/${n.child.id}`, n.completedAt ?? '']);
  for (const [key, at] of sending) completionsSending.set(key, at);
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const target = await getSessionByClaudeId(parentSid);
    if (!target || target.archived) return;
    // Completed inside the coalesce window: a COMPLETE parent hears nothing.
    const { getTask } = await import('../task-manager.js');
    const parentTaskId = notices[0].parentTaskId;
    const parent = await getTask(parentTaskId).catch(() => null);
    if (parent?.phase === 'COMPLETE') {
      log.session.info('subtask notice not sent: the parent completed meanwhile', {
        parentSid, parentTaskId,
        children: notices.map((n) => ({ id: n.child.id, kind: n.kind })),
      });
      return;
    }
    notices = await withWaitingOn(await withoutUndoneStops(notices, getSessionByClaudeId));
    if (notices.length === 0) return;
    const batch = await import('./subtask-batch.js');
    // Not mid-turn: wake it once, when its team settles (see subtask-batch.ts and the header).
    if (target.process_status !== 'running') {
      // A completion its reply already told asks nothing: it rides the parent's next message.
      const covered = notices.filter(replyCovered);
      if (covered.length > 0) {
        const { holdNotice } = await import('./held-notices.js');
        const texts = covered.map(buildSubtaskNoticeText);
        covered.forEach((n, i) => { void holdNotice(parentSid, `subtask-completed:${n.child.id}`, texts[i]); });
        noteCompletionsTold(covered);
        log.session.info('subtask completion held for the next message: its reply already reached the parent', {
          parentSid, parentTaskId, children: covered.map((n) => n.child.id),
        });
        notices = notices.filter((n) => !replyCovered(n));
        if (notices.length === 0) return;
      }
      const edgeIds = new Set(notices.map((n) => n.child.id));
      const others = (await batch.openSiblings(parentTaskId, edgeIds));
      const settled = batch.teamSettled(others);
      const held = settled || notices.some((n) => n.kind === 'error') ? await takeHeldCompletions(parentTaskId) : [];
      if (!settled && !notices.some((n) => n.kind === 'error')) {
        const completions = notices.filter((n) => n.kind === 'completed');
        if (completions.length > 0) {
          await batch.holdNotices(parentTaskId, completions);
          noteCompletionsTold(completions);
          armHeldWatch();
          log.session.info('subtask completion held: the parent is idle and its team still works', {
            parentSid, parentTaskId, children: completions.map((n) => n.child.id),
            working: (others ?? []).filter((o) => o.state === 'working').map((o) => o.id),
          });
        }
        const dropped = notices.filter((n) => n.kind !== 'completed');
        if (dropped.length > 0) {
          log.session.info('subtask notice not sent: the parent is not mid-turn', {
            parentSid, parentTaskId: target.taskId, status: target.process_status,
            children: dropped.map((n) => ({ id: n.child.id, kind: n.kind })),
          });
        }
        return;
      }
      // Settled (or an error): what it held goes out with this edge. A stop, a block or a
      // park is still never sent to an idle parent (the "Still open" line says where each
      // stands); it only lets the held completions go when it leaves nothing working.
      const quiet = notices.filter((n) => !noticeWakes(n.kind));
      if (quiet.length > 0) {
        log.session.info('subtask notice not sent: the parent is not mid-turn', {
          parentSid, parentTaskId: target.taskId, status: target.process_status,
          children: quiet.map((n) => ({ id: n.child.id, kind: n.kind })),
        });
      }
      notices = [...held, ...notices.filter((n) => noticeWakes(n.kind))];
      if (notices.length === 0) return;
    } else {
      // Mid-turn: anything held rides this message (the parent is reading now).
      const held = await takeHeldCompletions(parentTaskId);
      if (held.length > 0) notices = [...held, ...notices];
    }
    notices = [...await takeHeldStops(parentTaskId, true), ...notices];
    await deliverOrHold(target, coalesce(notices));
  } catch (err) {
    log.session.warn('subtask notice delivery failed', {
      parentSid, children: notices.map((n) => ({ id: n.child.id, kind: n.kind })),
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    for (const [key, at] of sending) if (completionsSending.get(key) === at) completionsSending.delete(key);
  }
}

/**
 * A `stopped` whose child started a new turn after it was queued is no news: the CLI's own
 * follow-up turn after a background command, or a message that woke it at once. Its leader read
 * "stopped" while the child worked (2026-10-06: 29 of 166 hand-backs were undone within 1.5 s;
 * 2026-10-28: 134 of 519 within 30 s). A child still in the turn that moved its own phase (its
 * status unchanged since before the notice) is a real stop: that turn's end says nothing more.
 */
export async function withoutUndoneStops(
  notices: SubtaskNotice[],
  sessionOf: (sid: string) => Promise<SessionRecord | null | undefined>,
): Promise<SubtaskNotice[]> {
  const out: SubtaskNotice[] = [];
  for (const n of notices) {
    const sid = n.kind === 'stopped' ? n.child.sessionId : undefined;
    const first = sid ? await sessionOf(sid).catch(() => null) : null;
    // An engine switch replaced that session: its task's new session is the child now.
    const rec = isSupersededSession(first) && first?.supersededBy ? await sessionOf(first.supersededBy).catch(() => null) : first;
    const since = Date.parse(rec?.statusUpdatedAt ?? '');
    if (rec?.process_status === 'running' && n.queuedAt !== undefined && Number.isFinite(since) && since > n.queuedAt) {
      log.session.info('subtask notice not sent: a new turn of the child already started', {
        parentTaskId: n.parentTaskId, childTaskId: n.child.id, childSid: sid,
      });
      continue;
    }
    out.push(n);
  }
  return out;
}

/**
 * Deliver; when that fails, the completions (and a stop that came from the hold) go back to it, so a daemon hiccup never loses a
 * whole batch (the next edge, turn or sweep sends them).
 */
async function deliverOrHold(target: SessionRecord, notices: SubtaskNotice[]): Promise<void> {
  try {
    await deliverNotices(target, notices);
  } catch (err) {
    const back = notices.filter((n) => n.kind === 'completed' || n.notBefore !== undefined);
    if (back.length > 0) {
      const batch = await import('./subtask-batch.js');
      await batch.holdNotices(back[0].parentTaskId, back);
      // Held is on its way: the next edge of the same completion is no news (noteCompletionsTold).
      noteCompletionsTold(back);
      armHeldWatch();
    }
    throw err;
  }
}

/** Send notices into the parent's session as one message (a lone replaceable one edits its pending row). */
async function deliverNotices(target: SessionRecord, raw: SubtaskNotice[]): Promise<void> {
  const parentSid = target.claudeSessionId;
  const { notices, shown } = await withRemaining(raw[0].parentTaskId, raw);
  const text = notices.map(buildSubtaskNoticeText).join('\n\n');
  const key = notices.length === 1 ? noticeQueueId(notices[0]) : undefined;
  const deliveryId = key ? eventRowId(key) : undefined;
  if (key) {
    const { editMessage } = await import('../session-message-queue.js');
    const row = await queuedEventRow(parentSid, key);
    if (row && await editMessage(parentSid, row.id, noticeContentOnce(parentSid, null, text).text, { onlyUnsent: true })) {
      log.session.info('subtask notice replaced a pending one', { parentSid, messageId: row.id, kind: notices[0].kind });
      return;
    }
  }
  const { deliverToSession } = await import('./session-send-core.js');
  const { delivery, messageId } = await deliverToSession(target, {
    busText: text, enqueueText: text, source: NOTICE_SOURCE, taskId: target.taskId,
    ...(deliveryId ? { messageId: deliveryId } : {}),
    // A subtask that finished or failed is what a waiting parent waits for.
    ...(notices.some((n) => n.kind === 'completed' || n.kind === 'error') ? { endsWait: true } : {}),
  });
  noteCompletionsTold(notices);
  noteStopsTold(notices);
  shown?.();
  log.session.info('subtask notice delivered', {
    parentSid, parentTaskId: target.taskId, delivery, messageId,
    children: notices.map((n) => ({ id: n.child.id, kind: n.kind })),
  });
}

// ── Held completions going out (subtask-batch.ts) ──

const HELD_SWEEP_MS = 60_000;
let heldTimer: ReturnType<typeof setInterval> | null = null;
let heldBeat: WatchLoop | null = null;
let heldListening = false;

/**
 * A held stop (holdStop) rides any message to its parent, or goes on its own once its window opened and
 * the parent is mid-turn; it never wakes one. Held completions leave by three doors besides a settling edge: the parent's next turn
 * (whatever starts it, they ride it mid-turn), a sweep that finds the team settled without
 * an edge reaching here (a session that died, a status the sync moved) or the hold a day
 * old, and the parent completing (dropped: a closed leader hears nothing).
 */
function armHeldWatch(): void {
  if (!heldListening) {
    heldListening = true;
    void import('../event-bus.js').then(({ bus, EventNames }) => {
      bus.subscribe('subtask-held', (event) => {
        const d = event.data as { sessionId?: string; taskId?: string | null; process_status?: string } | undefined;
        if (d?.process_status !== 'running' || !d.taskId) return;
        void releaseHeld(d.taskId, 'parent-turn').catch(() => {});
      }, { global: true, interest: [EventNames.SESSION_STATUS_CHANGED] });
    }).catch(() => {});
  }
  if (heldTimer) return;
  heldBeat = watchLoop('subtask-notices', HELD_SWEEP_MS);
  heldTimer = setInterval(() => { if (homeWritesStopped()) return; heldBeat?.tick(sweepHeld); }, HELD_SWEEP_MS);
  heldTimer.unref?.();
}

/** Deliver what is held for a parent now, if it can hear. */
async function releaseHeld(parentTaskId: string, why: 'parent-turn' | 'settled' | 'too-old' | 'before-reap' | 'gone', now = Date.now()): Promise<number> {
  const batch = await import('./subtask-batch.js');
  if (!(await batch.hasHeld(parentTaskId))) return 0;
  const { getTask } = await import('../task-manager.js');
  const parent = await getTask(parentTaskId).catch(() => null);
  if (!parent || parent.phase === 'COMPLETE') {
    await batch.dropHeld(parentTaskId);
    return 0;
  }
  const dest = await resolveParentDestination(parent);
  if (!dest) {
    // Its session went away (Walnut's idle reap, a stop): nothing will hear them now, and a stopped
    // parent is never woken for a notice. It reads which subtasks closed when it next runs (open_items);
    // a child's last stop is told nowhere else, so that one waits for the parent's next turn, a day at most.
    if (why !== 'parent-turn') {
      const n = why === 'too-old' ? await batch.dropHeldOld(parentTaskId, now) : (await takeHeldCompletions(parentTaskId)).length;
      if (n) log.session.info('held subtask notices dropped: the parent can no longer hear', { parentTaskId, why, count: n });
    }
    return 0;
  }
  // A turn already running hears them mid-turn; otherwise only a settled team (or an old hold) wakes it.
  if (why === 'parent-turn' && dest.process_status !== 'running') return 0;
  const completions = await takeHeldCompletions(parentTaskId);
  const riding = completions.length > 0;
  const held = [...(riding || dest.process_status === 'running' ? await takeHeldStops(parentTaskId, riding, now) : []), ...completions];
  if (held.length === 0) {
    // A stop alone never wakes an idle parent, and a day old it is no news: task_get says where the child stands.
    if (why === 'too-old') await batch.dropHeldOld(parentTaskId, now);
    return 0;
  }
  log.session.info('held subtask notices released', { parentTaskId, why, children: held.map((n) => n.child.id) });
  await deliverOrHold(dest, coalesce(held));
  return held.length;
}

async function sweepHeld(now = Date.now()): Promise<void> {
  const batch = await import('./subtask-batch.js');
  const list = await batch.heldParents();
  if (list.length === 0) {
    if (heldTimer) { clearInterval(heldTimer); heldTimer = null; heldBeat?.stop(); }
    return;
  }
  for (const h of list) {
    try {
      const old = now - Date.parse(h.since) >= batch.HOLD_MAX_MS;
      // An idle parent session is reaped after SESSION_IDLE_KILL_MS: wake it with what it holds
      // before that, while it can still hear (and a parent already gone drops them).
      const { getTask } = await import('../task-manager.js');
      const parent = await getTask(h.parentTaskId).catch(() => null);
      const dest = parent && parent.phase !== 'COMPLETE' ? await resolveParentDestination(parent) : null;
      if (!dest) { await releaseHeld(h.parentTaskId, old ? 'too-old' : 'gone', now); continue; }
      const idleSince = Date.parse(dest.last_status_change ?? dest.lastActiveAt ?? '');
      const nearReap = dest.process_status !== 'running' && Number.isFinite(idleSince) && awakeBetween(idleSince, now) >= batch.RELEASE_BEFORE_REAP_MS;
      if (old || nearReap || batch.teamSettled(await batch.openSiblings(h.parentTaskId))) {
        await releaseHeld(h.parentTaskId, old ? 'too-old' : nearReap ? 'before-reap' : 'settled', now);
      } else if (dest.process_status === 'running') {
        const stops = await takeHeldStops(h.parentTaskId, false, now);
        if (stops.length > 0) await deliverOrHold(dest, stops);
      }
    } catch (err) {
      log.session.warn('held subtask notices: sweep failed', { parentTaskId: h.parentTaskId, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/** Boot: a restart keeps what was held; start watching it again. */
export async function resumeHeldSubtaskNotices(): Promise<void> {
  const batch = await import('./subtask-batch.js');
  if ((await batch.heldParents()).length > 0) armHeldWatch();
}

/** Test seam: run the held sweep now. */
export async function sweepHeldSubtaskNotices(now?: number): Promise<void> {
  await sweepHeld(now);
}

/** Test seam: deliver everything buffered now. */
export async function flushSubtaskNotices(): Promise<void> {
  const sids = [...pending.keys()];
  for (const sid of sids) {
    const slot = pending.get(sid);
    if (slot) clearTimeout(slot.timer);
    await flush(sid);
  }
}
