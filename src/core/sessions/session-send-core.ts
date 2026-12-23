/**
 * session_send core — THE one way anything sends a message to a session.
 *
 * One entry point (`performSessionSend`) absorbs what used to be three
 * surfaces: the old `session_send` op (plain enqueue by session id), the
 * `walnut peers send` gateway capability (session→session notes in an
 * envelope), and the resume half of `task_start` (send by TASK id into its live
 * session). The differences between them were never different message kinds —
 * they were delivery-layer properties (who is speaking → envelope or not; how
 * the target was named → id vs task vs title), so they live here as properties,
 * keyed on the caller identity the transport already stamps
 * (x-walnut-caller-sid).
 *
 * Reply loop: expect_reply registers a pending row in session-requests.ts and
 * appends a Walnut-authored trailer telling the receiver the exact command to
 * answer with; in_reply_to settles that row FIRST (atomic — the status flip
 * must never wait on delivery embellishment) and routes the answer back to the
 * asker. Fallback notification when no reply comes lives in
 * session-hooks/builtins.ts (turn-end edge) + the deadline sweeper.
 */

import { log } from '../../logging/index.js';
import { matchIdRef, refNamesId } from '../../lib/id-ref.js';
import type { SessionRecord } from '../types.js';
import type { QueuedMessage } from '../session-queue-store.js';
import type { UserSaid } from './user-spoke.js';
import { appSenderName, buildPeerWrapper } from '../peers/peer-wrapper.js';
import { jobAppSender, pluginCallerName } from '../plugins/plugin-caller.js';
import { senderTitleOf } from '../peers/sender-name.js';
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import { addToEnvelopeBody, buildWalnutNote, sessionHandle } from '../peers/walnut-message-tag.js';
import { PeerThrottle, PEER_PENDING_CAP, PEER_REPEAT_REFUSAL, PEER_SAME_MESSAGE_REFUSAL } from '../peers/peer-throttle.js';
import { isSideThreadLane } from './side-thread-fork.js';
import {
  buildReplyDeliveryText,
  buildReplyTrailer,
  sameAskerOpen,
  createSessionRequest,
  deletePendingRequest,
  getSessionRequest,
  settleReplied,
  clearReplyOutbox,
  withdrawRequest,
  listAllSessionRequests,
  answerDigest,
  noteAnswerDelivered,
  sameAnswerOf,
  SAME_ANSWER_WINDOW_MS,
  type AnswerStamp,
  type ReplyOutbox,
  type SessionRequest,
} from '../session-requests.js';
import { queueSentBy, sendSourceOf } from './send-sent-by.js';
import { relayedRowOpts, type RelayedAs } from './relayed-row.js';
import { assertAreaDelivery } from '../router/delivery-scope.js';
import { sendWithin } from '../../lib/send-deadline.js';
import { frameForSource } from './send-frame.js';
import { isPersonSource } from './send-sent-by.js';
import { noteRequestDelivering } from './undelivered-requests.js';
import { isSupersededSession } from './engine-switch-marker.js';
import { OWNER_SEND_MAX_PER_WINDOW, ownerOf, ownerThrottleKey, type ProgramCaller } from '../program-owner.js';
import { admitRetiredLeadRule, asksReply, directionDecides, holdsQuietly, parentCompleteRefusal, replyKindOf, wakeFalseConflict, type SendRuleRefusal } from './send-rules.js';

const kit = createEnvelopeKit();

/** Enqueue + bus fan-out ceiling — same rationale as letter delivery. */
const DELIVERY_TIMEOUT_MS = 8_000;

/** Shared across all callers in this process — throttle state is per-sender. */
const sharedThrottle = new PeerThrottle();

export class SendError extends Error {
  constructor(
    public code:
      | 'bad_request' | 'unknown_target' | 'ambiguous_target' | 'task_has_no_session'
      | 'target_archived' | 'task_starting' | 'self_send' | 'queue_full' | 'throttled' | 'delivery_failed'
      | 'unknown_request' | 'request_already_settled' | 'not_request_target' | 'origin_session_gone'
      | 'parent_complete' | 'target_complete' | 'lead_handed_over' | 'org_off' | 'not_above' | 'no_open_ask' | 'user_words' | 'user_spoke_since' | 'area_forbidden' | 'cross_area'
      | 'human_approval' | 'not_confirmed' | 'delivery_unconfirmed' | 'flag_off',
    message: string,
    public statusCode = 400,
    public detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SendError';
  }
}

export interface SessionSendInput {
  /** Session id, unique id prefix (>=4), task id/prefix, or unique title substring. */
  to?: string;
  text: string;
  /**
   * The caller sends again on a timeout (POST /api/v1/messages tells its client "retry"): the
   * delivery gets a deadline that stores nothing when it passes (deliverToSession `deadline`,
   * lib/send-deadline.ts). Every other caller's send is never dropped for being slow.
   */
  deadline?: true;
  /** Register a pending request; the target is told how to reply. Session
   *  callers only. Tri-state, and `undefined` is NOT "off" (changed
   *  2026-09-01): true = register and fail loudly for a non-session caller,
   *  undefined = DEFAULT ON for a session caller / silently skipped otherwise,
   *  false = never. Ignored on an `inReplyTo` send (that IS the answer). */
  expectReply?: boolean;
  /** Seconds until the no-reply fallback notification (clamped 60s..24h, default 1h). */
  replyTimeoutSecs?: number;
  /** What the request asks for, when the caller knows better than the target (a task start): its default deadline. */
  replyKind?: import('../session-requests.js').ReplyKind;
  /** rq-… id — this send IS the reply; `to` may be omitted (routes to the asker). */
  inReplyTo?: string;
  /** More rq-… ids this same answer settles (task_send `in_reply_to` as a list): each asker
   *  reads it once, however many of its requests it answers (performReplies). */
  alsoAnswers?: string[];
  /** rq-… id of a request the caller owes and hands to the target with this ask: its asker
   *  waits for the target's answer (session-requests.ts linkHandoffs). Needs the reply request. */
  handsOn?: string;
  /** The sender's one-line TL;DR of `text`: the envelope's `title`, the line the
   *  reader's card shows until opened. Only a fenced (non-human) send carries one. */
  title?: string;
  /** A COMPLETE target takes a session's message only with `force: true` and a
   *  `reason` (why it must act again), which leads the delivered text. */
  force?: boolean;
  reason?: string;
  /** Idempotency id (qm-…) forwarded to the durable queue. */
  messageId?: string;
  /** With `messageId`: the queue takes that id once, ever (session-message-queue.ts enqueueMessage), so a send repeated after a lost answer arrives once. */
  onceById?: true;
  /** The companion's relay of a person's words that this send answers for (sessions/relayed-row.ts): with `messageId`, its row takes the relay's fate. */
  relayed?: RelayedAs;
  /** The plugin the call was made through (`x-walnut-plugin-id`, ops/executor.ts CALLER_PLUGIN_HEADER):
   *  with an outside caller it is a program's own message (sessions/plugin-run.ts isProgramCall). */
  callerPluginId?: string;
  /** A reply's structured fields (peers/structured-reply.ts): `inReplyTo` sends only. The asker
   *  reads them as sections of the text; a non-empty `not_done` marks the reply Partial. */
  reply?: { result?: unknown; evidence?: unknown; not_done?: unknown; score?: unknown };
  /** This message answers the target's open question to the user, in the user's place
   *  (sessions/ask-answer.ts): only from a task above it, its lead or VP, Main, or the person. */
  answersAsk?: boolean;
  /** This send must reach its own target even when it stands on an error (an answer for the user it asked for): never handed up (stopped-target.ts). */
  keepTarget?: boolean;
  /** With answersAsk: the user withdrew this ask for good, until they bring it up again. */
  withdrawAsk?: boolean;
  /** With answersAsk on an ask only the user approves: their own words it acts on. */
  userWords?: string;
  /** Internal (answers_ask): deliver only into this session while it runs, bound to the stop fence
   *  read when it was checked (ask-answer.ts liveSendGuard); never through the route. */
  liveOnly?: import('./ask-answer.js').LiveDelivery;
  /** Transport-stamped caller session id; undefined = the human's own CLI. */
  callerSid?: string;
  /** Walnut itself sends this (a start that continues a task's conversation, on behalf of a routine, a
   *  script or another task's start): with a source no person types into, a caller-less send is framed
   *  as Walnut's instead of read as the human's own CLI (sessions/send-frame.ts). */
  source?: string;
  /** Transport-stamped host the calling CLI runs on — labels an ANONYMOUS
   *  sender's envelope honestly (a session caller's host comes from its record). */
  callerHost?: string;
  /** An anonymous caller that named itself: a script or scheduled job (the CLI's `x-walnut-sender`). */
  callerLabel?: string;
  /** The plugin job a caller `external` is, as its host's daemon vouched (plugin-jobs/job-caller.ts, read by
   *  sessions/request-caller.ts): only who the envelope names (its App's job), never a gate (appSenderOf). */
  callerJob?: import('../plugin-jobs/job-caller.js').VouchedJob;
  /** An outside program that presented its sender key (core/program-owner.ts, read by sessions/request-caller.ts):
   *  into a task it created, its message is its own (named, not anonymous) under its own send budget. Never a gate. */
  callerProgram?: ProgramCaller;
  /** false: the note asks nothing, so it starts no turn at once; it rides the target's next message,
   *  or goes on its own once the oldest held for that target waited 15 minutes or 10 wait
   *  (sessions/quiet-notes.ts). A script's note that ends "No reply needed" is read so too.
   *  true: it goes now, also to a session whose prompt cache expired, where a note that asks for
   *  no reply otherwise waits for that session's next wake (sessions/cold-hold.ts). */
  wake?: boolean;
  /** Why this send must start a turn now (sendMessageToSession's wakeReason): an answer its asker waits on. */
  wakeReason?: string;
}

export interface SessionSendResult {
  /** queued = dispatched; deferred = enqueued but target awaits a permission prompt;
   *  recorded = an answer for the user kept on a task it was not delivered to (`notWoken`). */
  delivery: 'queued' | 'deferred' | 'recorded' | 'held' | 'settled';
  /** settled: an answers_ask whose ask lived outside the task's report, answered where it lives (ask-settle.ts). */
  settled?: import('./ask-settle.js').SettledVia;
  /** An answers_ask send to a COMPLETE task or one with no session running: recorded, no turn started. */
  notWoken?: 'complete' | 'stopped';
  /** The user's ask was permanently withdrawn, not merely answered. */
  withdrawn?: true;
  /** An answers_ask send, or a message to a task that still asks (openAsk): what the user wrote there (user-spoke.ts). */
  userSaid?: UserSaid;
  targetSessionId: string;
  targetTitle: string | null;
  targetTaskId?: string;
  /** A session's send to a task that owns a deliverable: that deliverable in one line (task-deliverable.ts). */
  targetDeliverable?: string;
  /** The resolved target, in the shape `to` accepts back: `handle` is the
   *  printed `Title [8hex]`, so a caller can address the same session again
   *  without re-deriving anything. */
  target: { handle: string; sessionId: string; taskId?: string };
  queueDepth?: number;
  /** Present when expect_reply registered a request. */
  requestId?: string;
  /** The target stood on an error (sessions/stopped-target.ts): since when, why, and what the send did. */
  stoppedTarget?: import('./stopped-target.js').StoppedSession & {
    outcome: Exclude<import('./stopped-target.js').StoppedPlan['kind'], 'none'>;
    passed?: import('./stopped-target.js').StoppedSession[];
    handedTo?: { taskId: string; title: string; sessionId: string };
    /** sender_is_next: the nearest working task above is not the sender but the asker of the request it handed on. */
    asker?: { taskId: string; title: string };
    /** Every task above was stopped too: whether the machine-stop watch told the user ('unknown': it did not answer in time). */
    userTold?: boolean | 'unknown';
  };
  /** The requests this ask handed on (`hands_on`), and the ones it could not, with why. */
  handedOn?: string[];
  handOnRefused?: { id: string; reason: string }[];
  /** Present on an in_reply_to send. */
  repliedTo?: string;
  /** The requests the answered one carried, answered by it too: the answer went to the outermost one's asker. */
  answeredFor?: string[];
  /** The request whose answer, already delivered with the same words, settled this one: nothing was delivered again. */
  sameAnswerAs?: string;
  /** in_reply_to as a list: every request this one answer settled (performReplies). */
  answered?: string[];
  /** in_reply_to as a list: the requests it could not settle (their answer failed), and why. */
  notAnswered?: string[];
  notAnsweredWhy?: string;
  /** The target's open ask of the user, sent by a task above it without answers_ask (openAskBelow). */
  openAsk?: string;
  /** A line of a task's message (or reply) that asks someone to decide, sent to a task not below it (decisionAskedIn). */
  asksDecision?: string;
  messageId?: string;
}

const shortId = (sid: string): string => sid.slice(0, 8);

/**
 * The ask of the user that the target holds open, when the sender stands above it (a lead, VP or
 * Main) and sent without answers_ask: if the message answers it, only answers_ask takes it off the
 * user's list (2026-11-04: Main decided a launch date in a plain message, nothing recorded it, and
 * the task asked the user again the next day).
 */
async function openAskBelow(callerSid: string | undefined, targetTaskId: string | undefined): Promise<{ ask: string; userSaid?: UserSaid } | null> {
  if (!targetTaskId) return null;
  const caller = await resolveCaller(callerSid);
  if (caller.kind !== 'session' || !caller.record.taskId || caller.record.taskId === targetTaskId) return null;
  // The store's own rows, read only (every send used to copy the whole board here).
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const everything = await taskStoreSnapshot();
  const from = everything.find((t) => t.id === caller.record.taskId);
  const target = everything.find((t) => t.id === targetTaskId);
  if (!from || !target) return null;
  const { openAskOf, standsAbove } = await import('./ask-answer.js');
  const open = openAskOf(target);
  if (!('ask' in open) || !standsAbove(from, target, everything)) return null;
  // What the user wrote there, so a message that decides the ask is not sent past his words (user-spoke.ts).
  const { userSaidIn } = await import('./user-spoke.js');
  const said = await userSaidIn(target, everything).catch(() => null);
  return { ask: open.ask, ...(said?.words.length ? { userSaid: said } : {}) };
}
/**
 * A line of a task's message that asks someone to decide ("you decide", "your call", "do you want me
 * to", decision-question.ts userQuestionIn), when it goes to a task not below the sender (a reply to its
 * lead, a note to a peer). 2026-11-11: a worker wrote the user's "you decide" into a reply to another
 * task, so neither its lead nor the user saw it. The send is never refused: the sender is told in one
 * line to make it its own ask if it is the user's. A question down to the sender's own team is theirs.
 */
async function decisionAskedIn(input: SessionSendInput, targetTaskId: string | undefined): Promise<string | undefined> {
  const { userQuestionIn } = await import('./decision-question.js');
  const asText = (v: unknown): string | string[] | undefined =>
    typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
  const line = userQuestionIn(input.text, asText(input.reply?.result), asText(input.reply?.not_done));
  if (!line) return undefined;
  const caller = await resolveCaller(input.callerSid);
  if (caller.kind !== 'session' || !caller.record.taskId) return undefined;
  if (targetTaskId) {
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const everything = await taskStoreSnapshot();
    const from = everything.find((t) => t.id === caller.record.taskId);
    const target = everything.find((t) => t.id === targetTaskId);
    const { standsAbove } = await import('./ask-answer.js');
    // Main speaks to the user itself; down the sender's own team the question is theirs.
    if (target?.org_role === 'main' || (from && target && standsAbove(from, target, everything))) return undefined;
  }
  return line;
}

const displayHost = (host: string | undefined): string =>
  !host || host === '__local__' ? 'local' : host;

/**
 * Same candidate filter as peers.list had: real CLI sessions only. The store's own rows, read only:
 * the ladder reads a few fields of each and hands out one, a copy (2026-12-15: every send copied all
 * ~8.5k rows through listSessions, the top whole-store copier in a 2 GB memory burst).
 */
async function sendCandidates(): Promise<{
  candidates: ReadonlyArray<Readonly<SessionRecord>>;
  /** A candidate handed out as a send target: a copy of the store's row, the caller's own. */
  targetOf: (s: Readonly<SessionRecord>) => ResolvedTarget;
}> {
  const { sessionRowsWhere, isEnvironmentSession, cloneSession } = await import('../session-tracker.js');
  // Side threads are hidden asides of another session, addressable only by their
  // own id — never a name/prefix match target for a peer send.
  const candidates = await sessionRowsWhere(
    (s) => s.provider !== 'embedded'
      && !isEnvironmentSession(s)
      && !isSideThreadLane(s.lane),
  );
  return { candidates, targetOf: (s) => ({ session: cloneSession(s) }) };
}

export interface ResolvedTarget {
  session: SessionRecord;
  /** Set when `to` named a task — carried into the queue + request rows. */
  taskId?: string;
}

function ambiguous(target: string, hits: Array<{ id: string; title?: string | null; host?: string }>): SendError {
  return new SendError('ambiguous_target', `"${target}" matches ${hits.length} sessions/tasks — use a longer id`, 400, {
    candidates: hits.slice(0, 5).map((h) => ({
      shortId: shortId(h.id), title: h.title ?? null, host: displayHost(h.host),
    })),
  });
}

/** Live enough to receive a message through the durable queue (resume revives). */
function liveSessionsForTask(sessions: SessionRecord[]): SessionRecord[] {
  return sessions.filter((s) => !s.archived);
}

/** A task's session a send goes to: its current slot when that one is live, else its most recently active. */
function pickTaskSession(sessions: readonly SessionRecord[], slot?: string): SessionRecord | undefined {
  return sessions.find((s) => s.claudeSessionId === slot)
    ?? [...sessions].sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))[0];
}

/**
 * The session a task_send to this task reaches now, or '' when it has none: the same pick as the send
 * (a task's slot fields can be empty while its session runs: an org node's are, 2026-11-23 audit).
 */
export async function currentSessionOfTask(task: { id: string; session_id?: string | null; exec_session_id?: string | null }): Promise<string> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  const live = liveSessionsForTask(await getSessionsForTask(task.id));
  return pickTaskSession(live, task.session_id || task.exec_session_id || undefined)?.claudeSessionId ?? '';
}

/**
 * The task's session that was running at `at` (an ISO time): the latest one started by then, archived
 * ones too (their transcripts stay), or '' when none had started. For a message that names no session.
 */
export async function sessionOfTaskAt(taskId: string, at: string): Promise<string> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  const started = (await getSessionsForTask(taskId)).filter((s) => s.startedAt && s.startedAt <= at);
  return started.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]?.claudeSessionId ?? '';
}

/** The `Title [8hex]` / `[8hex]` handle every envelope and session_list row
 *  prints. The class is wider than hex because provider-issued session ids
 *  (ACP engines) are not UUIDs and still get printed this way. */
const PRINTED_HANDLE = /\[([0-9a-z][0-9a-z-]{3,})\]\s*$/i;

/** How many recently active sessions' tasks a bare name is matched against by task title. */
const TASK_TITLE_MATCH_MAX = 200;

/**
 * Resolve `to` → one target session.
 * ⓪ printed `Title [8hex]` handle (exact id, then unique prefix; a bracketed
 *   word that matches no session, e.g. `css [fade]`, falls through) →
 * ① exact session id → ② task id/unique prefix (its attached session) →
 * ③ unique session-id prefix (>=4) → ④ unique case-insensitive title substring.
 * A `to` that matches BOTH a task and a session at the same stage is ambiguous.
 */
export async function resolveSendTarget(to: string): Promise<ResolvedTarget> {
  const found = await resolveSendTargetAddress(to);
  // An old handle of a session an engine switch replaced (printed in a transcript, a
  // notice, a request) reaches the task's active session instead (engine-switch.ts).
  if (isSupersededSession(found.session) && found.session.taskId) return resolveSendTargetAddress(found.session.taskId);
  return found;
}

async function resolveSendTargetAddress(to: string, byName = false): Promise<ResolvedTarget> {
  const { candidates, targetOf } = await sendCandidates();

  const printed = to.match(PRINTED_HANDLE)?.[1]?.toLowerCase();
  if (printed) {
    const byHandle = candidates.find((s) => s.claudeSessionId.toLowerCase() === printed)
      ?? null;
    if (byHandle) return targetOf(byHandle);
    const hits = matchIdRef(candidates, printed, (s) => s.claudeSessionId.toLowerCase());
    if (hits.length === 1) return targetOf(hits[0]);
    if (hits.length > 1) {
      throw ambiguous(to, hits.map((s) => ({ id: s.claudeSessionId, title: s.title, host: s.host })));
    }
    // No session owns that id: the brackets were part of a title, keep going.
  }

  const exact = candidates.find((s) => s.claudeSessionId === to);
  if (exact) return targetOf(exact);

  // Task handle: getTask is the canonical prefix matcher (throws on no match /
  // ambiguity). A miss is fine — `to` may be a session prefix or a title.
  let taskHit: { id: string; title: string; session_id?: string; exec_session_id?: string } | undefined;
  try {
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(to);
    taskHit = { id: task.id, title: task.title, session_id: task.session_id, exec_session_id: task.exec_session_id };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('Ambiguous ID prefix')) throw new SendError('ambiguous_target', msg, 400);
    // "No task found" and store errors both fall through to session matching.
  }

  // An org node by name: Main as "Main" or "CEO", a VP by its name or "<project> VP"
  // (org-tree.ts orgNodeNames). After the id stages (an id send reads no task list), before the
  // title stages, which would read "Main" as a title substring of whichever sessions contain it
  // (2026-11-11). The node's id resolves at the task stage; `byName` stops a second lookup.
  if (!taskHit && !byName) {
    const node = await orgNodeByName(to);
    if (node) return resolveSendTargetAddress(node, true);
  }

  const lower = to.toLowerCase();
  const byPrefix = to.length >= 4
    ? matchIdRef(candidates, lower, (s) => s.claudeSessionId.toLowerCase())
    : [];

  if (taskHit && byPrefix.length > 0) {
    throw ambiguous(to, [
      { id: taskHit.id, title: `task: ${taskHit.title}` },
      ...byPrefix.map((s) => ({ id: s.claudeSessionId, title: s.title, host: s.host })),
    ]);
  }

  if (taskHit) {
    const { getSessionsForTask } = await import('../session-tracker.js');
    let sessions = liveSessionsForTask(await getSessionsForTask(taskHit.id));
    if (sessions.length === 0) {
      // Mid engine switch the task has no active session for a few seconds: wait for the new one.
      const { awaitSwitch, movingFrom } = await import('./engine-switch.js');
      // A move takes minutes: the message is held on the session it replaces and moves with the task.
      const moving = movingFrom({ taskId: taskHit.id });
      const from = moving ? (await getSessionsForTask(taskHit.id)).find((s) => s.claudeSessionId === moving) : undefined;
      if (from) sessions = [from];
      else if (await awaitSwitch(taskHit.id)) sessions = liveSessionsForTask(await getSessionsForTask(taskHit.id));
    }
    if (sessions.length === 0) {
      throw new SendError('task_has_no_session',
        `Task "${taskHit.title}" (${taskHit.id}) is not started. Use task_start with that id.`,
        409, { taskId: taskHit.id });
    }
    return { session: pickTaskSession(sessions, taskHit.session_id || taskHit.exec_session_id)!, taskId: taskHit.id };
  }

  if (byPrefix.length === 1) return targetOf(byPrefix[0]);
  if (byPrefix.length > 1) {
    throw ambiguous(to, byPrefix.map((s) => ({ id: s.claudeSessionId, title: s.title, host: s.host })));
  }

  const byTitle = candidates.filter((s) => (s.title ?? '').toLowerCase().includes(lower));
  if (byTitle.length === 1) return targetOf(byTitle[0]);
  if (byTitle.length > 1) {
    throw ambiguous(to, byTitle.map((s) => ({ id: s.claudeSessionId, title: s.title, host: s.host })));
  }

  // Envelopes name a sender by its TASK title (peers/sender-name.ts), so a name copied
  // from one without its `[8hex]` is matched against the titles of the tasks behind the
  // most recently active sessions (bounded: an in-memory lookup each, never a table read).
  const recent = candidates
    .filter((s) => !s.archived && s.taskId)
    .sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''));
  const taskIds = [...new Set(recent.map((s) => s.taskId!))].slice(0, TASK_TITLE_MATCH_MAX);
  const { getTask } = await import('../task-manager.js');
  const named: Array<{ id: string; title: string }> = [];
  for (const id of taskIds) {
    const title = await getTask(id).then((t) => t.title ?? '', () => '');
    if (title.toLowerCase().includes(lower)) named.push({ id, title });
  }
  if (named.length === 1) return resolveSendTargetAddress(named[0].id);
  if (named.length > 1) throw ambiguous(to, named.map((t) => ({ id: t.id, title: `task: ${t.title}` })));

  throw new SendError('unknown_target', `nothing matches "${to}" — a session id/prefix, task id, or unique title substring`, 404);
}

/** The task id of the org node `to` names, if any (a store read, never a throw). */
async function orgNodeByName(to: string): Promise<string | undefined> {
  try {
    const [{ orgTaskView }, { orgNodeNamed }] = await Promise.all([import('../org/org-store.js'), import('../org/org-tree.js')]);
    return orgNodeNamed(await orgTaskView(), to)?.id;
  } catch {
    return undefined;
  }
}

/**
 * The App an anonymous send is from, for its envelope and its quiet note: its server half's own call
 * (`plugin:<id>`, caller.app), or its background job its host's daemon vouched for (`callerJob`), else
 * undefined. Only the sender's name: the job stays an outside caller to every gate (resolveCaller is
 * unchanged, so caller.app stays the server half's alone), and it is never the user's word.
 */
function appSenderOf(caller: CallerIdentity, job: SessionSendInput['callerJob']): { app: string; appJob?: string } | undefined {
  if (caller.kind !== 'external') return undefined;
  if (caller.app) return { app: caller.app };
  return job ? jobAppSender(job) : undefined;
}

/**
 * The outside program a send comes from when it created the target task (core/program-owner.ts): an
 * outside caller (no session, not an App, no vouched job) whose sender key's hash and host match the
 * task's `program_owner`. Undefined for every other caller and every task it did not create.
 */
async function programOwnerOf(caller: CallerIdentity, input: SessionSendInput, taskId: string | undefined): Promise<ProgramCaller | undefined> {
  if (caller.kind !== 'external' || caller.app || input.callerJob || !input.callerProgram || !taskId) return undefined;
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  // Named as the task's stamp names it, never by this call's own label (core/program-owner.ts ownerOf).
  return await ownerOf(task, input.callerProgram);
}

/** Caller classes the envelope decision keys on. */
export type CallerIdentity =
  | { kind: 'session'; record: SessionRecord }
  | { kind: 'external'; app?: string } // gateway 'external' or an unknown sid; `app`: an installed plugin's own call
  | { kind: 'human' };              // no caller sid: Walnut's own in-process call, or the person (a route passes web/routes/changed-by.ts callerSidOrOutside, so any other caller arrives as 'external')

/** The caller's own session id when the header resolves to a live record, else undefined (a person or unknown). */
export async function trustedCallerSessionId(callerSid: string | undefined): Promise<string | undefined> {
  const caller = await resolveCaller(callerSid).catch(() => null);
  return caller?.kind === 'session' ? caller.record.claudeSessionId || undefined : undefined;
}

export async function resolveCaller(callerSid: string | undefined): Promise<CallerIdentity> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return { kind: 'human' };
  if (sid === 'external') return { kind: 'external' };
  // An installed App's own op call: no session, but not an unknown program either (plugin-caller.ts).
  const app = pluginCallerName(sid);
  if (app) return { kind: 'external', app };
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(sid);
    // A session an engine switch replaced keeps no authority as its task: a process
    // still finishing a command must not complete, answer for or stop the task.
    if (record && isSupersededSession(record)) {
      log.session.info('caller is a session an engine switch replaced; treated as an outside caller', { callerSid: sid, taskId: record.taskId, supersededBy: record.supersededBy });
      return { kind: 'external' };
    }
    return record ? { kind: 'session', record } : { kind: 'external' };
  } catch {
    return { kind: 'external' };
  }
}

/**
 * Deliver `text` to a session with the letter-ops three-state handling:
 * normal → durable queue + dispatch; parked on a permission prompt → enqueue
 * WITHOUT dispatch (the row waits behind the prompt and goes out once it is
 * answered, see QueuedMessage.closesPrompt); missing session is the caller's error.
 *
 * `fromLeader`: the sender leads the target (its parent task's session). A
 * worker's question is its leader's to answer, so a pending AskUserQuestion
 * does not hold the leader's message: it is dispatched, and the delivery path
 * closes the question (2026-10-05: a worker asked the user a question, and the
 * leader's two messages carrying the user's answer sat behind it for hours).
 * A tool permission prompt still holds every message but the user's own.
 */
export async function deliverToSession(
  target: SessionRecord,
  opts: {
    busText: string; enqueueText: string; source: string; taskId?: string; messageId?: string; onceById?: true; fromLeader?: boolean; endsWait?: boolean;
    liveOnly?: import('./ask-answer.js').LiveDelivery;
    /** A relayed person's message this row stands for (sessions/relayed-row.ts). */
    relayed?: RelayedAs;
    /** Checked again just before the row is stored: false and nothing is queued (SendNoLongerWantedError). */
    stillWanted?: () => boolean;
    /** Why a notice whose kind asks nothing must start a turn (sendMessageToSession, sessions/wake-policy.ts). */
    wakeReason?: string;
    /**
     * Only for a caller that sends again on a timeout (an API client told "retry"): the send gets
     * DELIVERY_TIMEOUT_MS to reach its store, else it stores nothing and throws 'delivery_failed'
     * (lib/send-deadline.ts). Without it, a send is never dropped for being slow: a notice nobody sends
     * again is stored late rather than lost.
     */
    deadline?: true;
  },
): Promise<{ delivery: 'queued' | 'deferred'; messageId?: string }> {
  // A person's source from a browser under automation goes on as an agent's (automated-client.ts).
  opts = { ...opts, source: sendSourceOf(opts.source) };
  const sid = target.claudeSessionId;
  // An answer for the user goes only into the live session it was checked against (ask-answer.ts).
  let guard: { stopFence: string | null; stillWanted: () => boolean } | undefined;
  if (opts.liveOnly) {
    const { AnswerNotLiveError, liveSendGuard } = await import('./ask-answer.js');
    if (opts.liveOnly.sid !== sid) throw new AnswerNotLiveError(sid);
    guard = await liveSendGuard(opts.liveOnly);
    if (!guard.stillWanted()) throw new AnswerNotLiveError(sid);
  }
  const leaderAnswersQuestion = opts.fromLeader === true && target.pendingPermission?.toolName === 'AskUserQuestion';
  if (target.pendingPermission && !leaderAnswersQuestion) {
    // The raw enqueue below skips sendMessageToSession, so the area check runs here, on the
    // record as it is now (router/delivery-scope.ts), never on the caller's snapshot.
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const fresh = await getSessionByClaudeId(sid);
    if (!fresh) throw new SendError('unknown_target', `session ${shortId(sid)} no longer exists`, 404);
    assertAreaDelivery(fresh, sid, opts.source, opts.messageId);
    const { enqueueMessage } = await import('../session-message-queue.js');
    const { escapeHintTags } = await import('../hints/hint-format.js');
    const sentBy = queueSentBy(opts.source);
    // No deadline: a raw enqueue starts its store at once, and a store under way is answered by
    // its own outcome, never "timed out, retry" (lib/send-deadline.ts); the store bounds itself.
    // Escaped like every queued send (hints/hint-format.ts); no hint rides a parked row.
    const parked = await enqueueMessage(sid, frameForSource(escapeHintTags(opts.enqueueText), opts.source), { recentText: opts.busText, ...(opts.messageId ? { id: opts.messageId } : {}), ...(sentBy ? { sentBy } : {}), ...(opts.onceById ? { onceById: true } : {}), ...relayedRowOpts(opts.relayed, sid), ...(guard ? { stopFence: guard.stopFence } : {}) });
    // Parked behind a prompt is still sent: an ask from outside the team is its leader's to know
    // now, as sendMessageToSession's own rows are (org/team-asks.ts, org/direction-notice.ts).
    void import('../org/team-asks.js').then((m) => m.noteTeamAsk(sid, opts.busText, opts.enqueueText, opts.source, parked.id)).catch(() => {});
    return { delivery: 'deferred', messageId: parked.id };
  }
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const callerWants = opts.stillWanted;
  // Every reason not to store, asked right before the row is stored.
  const wanted = (): boolean => (!callerWants || callerWants()) && (!guard || guard.stillWanted());
  const send = (gate?: { inTime: () => boolean; onStored: (m: QueuedMessage) => void }) => sendMessageToSession(sid, opts.busText, {
    source: opts.source,
    enqueueMessage: opts.enqueueText === opts.busText ? undefined : opts.enqueueText,
    ...(opts.taskId ? { taskId: opts.taskId } : {}),
    ...(opts.messageId ? { messageId: opts.messageId } : {}),
    ...(opts.onceById ? { onceById: true } : {}),
    ...(leaderAnswersQuestion ? { closesPrompt: true } : {}),
    ...(opts.endsWait ? { endsWait: true } : {}),
    ...(opts.wakeReason ? { wakeReason: opts.wakeReason } : {}),
    ...relayedRowOpts(opts.relayed, sid),
    ...(guard ? { stopFence: guard.stopFence } : {}),
    // The deadline last: passed, the row is committed (lib/send-deadline.ts).
    stillWanted: gate ? () => wanted() && gate.inTime() : wanted,
    ...(gate ? { onStored: gate.onStored } : {}),
  });
  if (!opts.deadline) {
    const queued = await send();
    return { delivery: 'queued', messageId: queued.id };
  }
  // The deadline ends only a send that stored nothing yet: one whose row is on its way to the disk
  // is answered by its row, never "timed out, retry" (a retry would send it twice).
  let storedId: string | undefined;
  const outcome = await sendWithin(DELIVERY_TIMEOUT_MS, (gate) => send({
    inTime: gate.inTime,
    onStored: (m) => { storedId = m.id; gate.stored(); },
  }), {
    onLateError: (err, late) => log.session[late.level](`a send ${late.words}`, { sessionId: sid, ...(storedId ? { messageId: storedId } : {}), error: err instanceof Error ? err.message : String(err) }),
  });
  if (outcome.status === 'sent') return { delivery: 'queued', messageId: outcome.value.id };
  if (outcome.status === 'stored') return { delivery: 'queued', ...(storedId ? { messageId: storedId } : {}) };
  if (outcome.status === 'timed_out') throw new SendError('delivery_failed', 'delivery timed out and nothing was queued: retry', 503);
  throw new SendError('delivery_unconfirmed', 'the message is still being stored and may arrive: do not send it again', 504);
}

/**
 * A task's latest result (Task.result_report), from a reply or a completion. A reply with fields,
 * or any completion, replaces it, so a full answer after a partial one clears the Partial mark; a
 * plain reply writes only to end a Partial of the same request (a quick answer elsewhere settles
 * nothing, and erases no result).
 * Best effort: a failed write never fails the reply or the completion.
 */
/**
 * A review's score alone (a close that settles the user's items writes its own result). Best effort.
 * `opts.at` / `opts.requestId`: when and for which request the score was given, for one a host
 * journalled while the server was away (offline-handover.ts). A replay of the same one, or one
 * older than the score the task holds, changes nothing.
 */
export async function noteReviewScore(
  taskId: string,
  score: import('../peers/structured-reply.js').ReviewScore,
  via: 'reply' | 'complete',
  opts: { at?: string; requestId?: string } = {},
): Promise<void> {
  try {
    const { updateTaskRaw } = await import('../task-manager.js');
    const { mergeReviewScore } = await import('../peers/structured-reply.js');
    const at = opts.at && Number.isFinite(Date.parse(opts.at)) ? opts.at : new Date().toISOString();
    await updateTaskRaw(taskId, (t) => {
      const merged = mergeReviewScore(t.review_score, score, { at, via, ...(opts.requestId ? { request_id: opts.requestId } : {}) });
      return merged ? { review_score: merged } : null;
    }, { source: 'result-report', push: false });
  } catch (err) {
    log.session.warn('review score not recorded on the task', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

export async function noteResultReport(
  taskId: string,
  head: Omit<import('../peers/structured-reply.js').TaskResultReport, 'at' | 'result' | 'evidence' | 'not_done' | 'settled' | 'score'>,
  fields: import('../peers/structured-reply.js').StructuredReply | null,
  opts: { emit?: boolean } = {},
): Promise<import('../peers/structured-reply.js').TaskResultReport | undefined> {
  try {
    const { updateTaskRaw } = await import('../task-manager.js');
    const { score, ...rest } = fields ?? {};
    const plain = !rest.result && !rest.evidence?.length && !rest.not_done?.length;
    let report: import('../peers/structured-reply.js').TaskResultReport = { ...head, at: new Date().toISOString(), ...rest };
    const { isPartial, openOwed, mergeReviewScore } = await import('../peers/structured-reply.js');
    // One read-modify-write under the row lock: a settle racing this write is never lost to it.
    const { task, changed } = await updateTaskRaw(taskId, (cur) => {
      const was = cur.result_report;
      // A review's score is kept on its own field, part by part: a later result never erases it.
      const merged = score ? mergeReviewScore(cur.review_score, score, { at: report.at, via: head.via, ...(head.request_id ? { request_id: head.request_id } : {}) }) : null;
      const reviewScore = merged ? { review_score: merged } : {};
      // A plain reply carries no result: it only ends a Partial it answers itself (the same
      // request), and never erases a result written before (a completion's, another reply's).
      // A score alone is plain too: it is written on its own, and the result stays.
      if (plain) {
        const endsPartial = head.via === 'reply' ? isPartial(was) && was?.request_id === head.request_id : isPartial(was);
        if (!endsPartial) return merged ? reviewScore : null;
      }
      // A reply never ends what a close left for the user (sessions/owed-to-user.ts): the hold rides on.
      const held = head.via === 'reply' ? openOwed(was) : undefined;
      // The merged list mixes an earlier writer's items: its writer is unknown, result/evidence stay this one's.
      if (held) report = { ...report, owed: held, not_done: [...new Set([...(report.not_done ?? []), ...held.items])], not_done_by: 'unknown' };
      return { result_report: report, ...reviewScore };
    }, { source: 'result-report', push: false });
    if (!changed) return undefined;
    // Surfaces learn of it (the Board's Partial); a completion's own event carries it instead.
    if (opts.emit !== false && task) {
      const { bus, EventNames } = await import('../event-bus.js');
      bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'result-report' });
    }
    return report;
  } catch (err) {
    log.session.warn('result not recorded on the task', {
      taskId, via: head.via, error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/**
 * A subtask never messages its COMPLETE parent (2026-10-04, user call: "once I
 * close it, the subtask must not keep messaging it"). A parent may now complete
 * while its subtasks run, and a peer message reopens a completed task, so
 * without this a worker's report or reply would pull a closed leader back to
 * IN_PROGRESS. Refused with a pointer instead; anyone else's message to a
 * completed task still reopens it, and reopening the parent lifts this.
 */
async function refuseSendToCompleteParent(caller: CallerIdentity, targetTaskId: string | undefined): Promise<void> {
  if (caller.kind !== 'session' || !caller.record.taskId || !targetTaskId) return;
  const { getTask } = await import('../task-manager.js');
  const own = await getTask(caller.record.taskId).catch(() => undefined);
  // A stored parent id may be a legacy short prefix of the parent's id.
  const parentRef = own?.parent_task_id;
  if (!parentRef) return;
  const exact = await isTaskId(parentRef);
  if (!refNamesId(parentRef, targetTaskId, exact, own?.id)) return;
  const target = await getTask(targetTaskId).catch(() => undefined);
  if (!target || !refNamesId(parentRef, target.id, exact, own?.id) || target.phase !== 'COMPLETE') return;
  throw sendErrorOf(parentCompleteRefusal(target));
}

/** A shared rule's refusal (send-rules.ts) as the leader's SendError. */
function sendErrorOf(r: SendRuleRefusal): SendError {
  return new SendError(r.code as SendError['code'], r.message, r.status, r.detail);
}

/**
 * The org is off (org/org-enabled.ts): Main and the VPs take no new message from an agent or from
 * Walnut. A person's own message still goes in, and so does an answer to a question one of them
 * asked (performReply), so nothing it waits on is left open.
 */
async function refuseOrgNodeWhileOff(caller: CallerIdentity, source: string | undefined, targetTaskId: string | undefined): Promise<void> {
  if (!targetTaskId) return;
  if (caller.kind === 'human' && (!source || isPersonSource(source))) return;
  const { isOrgEnabled, isOrgNode, ORG_OFF_MESSAGE } = await import('../org/org-enabled.js');
  if (await isOrgEnabled()) return;
  const { getTask } = await import('../task-manager.js');
  const target = await getTask(targetTaskId).catch(() => undefined);
  if (isOrgNode(target)) throw new SendError('org_off', ORG_OFF_MESSAGE, 409, { taskId: target!.id });
}

/**
 * A session's message to a lead that handed its project over goes to the lead that took it over
 * (org/retired-lead.ts; 2026-10-26, Main's go for six stack deletions reached the old lead 85
 * minutes after its handover, and both leads followed it). Refused with that pointer, unless the
 * old lead itself must act (`force` with a reason, which then leads the text; a COMPLETE one's
 * reason is admitCompleteTarget's to lead) or the caller is the lead that took over. The human
 * always reaches it. Returns the text to deliver.
 */
async function admitRetiredLead(caller: CallerIdentity, targetTaskId: string | undefined, input: SessionSendInput, text: string): Promise<string> {
  if (caller.kind !== 'session' || !targetTaskId) return text;
  const { retiredLeadRefusal } = await import('../org/retired-lead.js');
  const refusal = await retiredLeadRefusal(caller.record.taskId, targetTaskId);
  if (!refusal) return text;
  const admitted = admitRetiredLeadRule(refusal, input, text);
  if ('error' in admitted) throw sendErrorOf(admitted.error);
  return admitted.text;
}

/**
 * A session's message to a COMPLETE task (envelope-kit.ts checkCompleteTarget):
 * refused unless it passes `force` with a reason, which then leads the text.
 * Returns the text to deliver. The human, an anonymous process, and a send to a
 * task that is still open pass untouched.
 */
async function admitCompleteTarget(
  caller: CallerIdentity,
  targetTaskId: string | undefined,
  input: SessionSendInput,
  text: string,
  mode: 'send' | 'reply',
): Promise<string> {
  if (caller.kind !== 'session' || !targetTaskId) return text;
  const { getTask } = await import('../task-manager.js');
  const target = await getTask(targetTaskId).catch(() => undefined);
  if (target?.phase !== 'COMPLETE') return text;
  const check = kit.checkCompleteTarget({ id: target.id, title: target.title }, input, mode);
  if (!check.ok) {
    throw new SendError(check.code, check.message, check.code === 'target_complete' ? 409 : 400,
      { taskId: target.id, phase: 'COMPLETE' });
  }
  log.session.info('session_send: a complete task is reopened by a forced message', {
    targetTaskId: target.id, callerSessionId: caller.record.claudeSessionId, mode, reason: check.reason,
  });
  return check.text(text);
}

/**
 * The deliverable of the task a session just handed work (task-deliverable.ts), for the sender to read
 * beside "queued": a message that was other work shows at once. '' for a note up the org (a report to
 * its own lead hands no work), a lead or Main (no deliverable of its own), an unknown task, or any error.
 * Best effort: a same-host send the host daemon delivers itself (offline-host-core.ts) carries none.
 */
async function workTargetDeliverable(callerTaskId: string | undefined, taskId: string | undefined): Promise<string> {
  if (!taskId) return '';
  try {
    const { goesUp } = await import('./reply-direction.js');
    if (await goesUp(callerTaskId, taskId)) return '';
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(taskId).catch(() => undefined);
    if (!task || task.org_role) return '';
    const { deliverableLine } = await import('../task-deliverable.js');
    return deliverableLine(task);
  } catch {
    return '';
  }
}

/**
 * Why a session's note that asks no reply still goes now to a cold session: it hands work. Only a
 * report up the org (to the sender's own leader, its VP or Main: reply-direction.ts goesUp) may wait
 * for a cold session's next wake (cold-hold.ts). 2026-11-24, measured on the Mac's log: 100 holds in
 * two days, a median of 60.3 minutes each, most of them a VP or lead passing on the user's words
 * down the org, or a forced message that reopened a completed task ("the Org rows are too long"
 * reached its owner 61 minutes after the VP sent it). A note with no task to tell the way goes now.
 */
async function handsWorkReason(caller: CallerIdentity, taskId: string | undefined, reopens: boolean): Promise<string | undefined> {
  if (caller.kind !== 'session') return undefined;
  if (reopens) return 'it reopens a completed task, which must act again';
  const { goesUp } = await import('./reply-direction.js');
  const up = await goesUp(caller.record.taskId, taskId).catch(() => false);
  return up ? undefined : 'a note down or across the org hands work';
}

/** The caller's task is the parent of `taskId` (a stored parent id may be a legacy prefix). */
async function callerLeads(caller: CallerIdentity, taskId: string | undefined): Promise<boolean> {
  if (caller.kind !== 'session' || !caller.record.taskId || !taskId) return false;
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => undefined);
  const parentRef = task?.parent_task_id;
  return !!parentRef && refNamesId(parentRef, caller.record.taskId, await isTaskId(parentRef), task.id);
}

/** Some task's id is `ref` itself (so `ref` is no prefix of another id). */
async function isTaskId(ref: string): Promise<boolean> {
  const { getTask } = await import('../task-manager.js');
  return (await getTask(ref).catch(() => undefined))?.id === ref;
}

/** A request's kind by its target (send-rules.ts replyKindOf: a lead or Main). Unknown counts as not. */
async function replyKindOfTask(taskId: string | undefined): Promise<'lead' | 'send'> {
  if (!taskId) return 'send';
  const { getTask } = await import('../task-manager.js');
  return replyKindOf((await getTask(taskId).catch(() => undefined))?.org_role);
}

/** The answers being delivered now, by asker, words and replier (performReply's single flight). */
const answering = new Map<string, Promise<void>>();

/** Wait for an answer with the same key in flight, then hold the key; the returned call releases it. */
async function holdAnswer(key: string): Promise<() => void> {
  while (answering.has(key)) await answering.get(key)!.catch(() => {});
  let release!: () => void;
  answering.set(key, new Promise<void>((resolve) => { release = resolve; }));
  return () => { answering.delete(key); release(); };
}

/** A send that went out as a message (every send but an answer for the user that was only recorded). */
export type DeliveredSendResult = SessionSendResult & { delivery: 'queued' | 'deferred' };
/** Only on `wake: false`: a note that asks nothing waits for the target's next message (quiet-notes.ts). */
export type HeldSendResult = SessionSendResult & { delivery: 'held' };

/** The one send entry point (route + gateway both land here). */
export async function performSessionSend(input: SessionSendInput & { answersAsk?: false; wake?: true }): Promise<DeliveredSendResult>;
export async function performSessionSend(input: SessionSendInput): Promise<SessionSendResult>;
export async function performSessionSend(input: SessionSendInput): Promise<SessionSendResult> {
  if (input.withdrawAsk && !input.answersAsk) {
    throw new SendError('bad_request', 'withdraw_ask requires answers_ask: true');
  }
  if (input.answersAsk && input.wake === false) {
    throw new SendError('bad_request', 'answers_ask is delivered to the task: it cannot be a wake=false note');
  }
  if (!input.answersAsk) {
    const result = await performPlainSend(input);
    const open = input.inReplyTo ? null : await openAskBelow(input.callerSid, result.targetTaskId).catch(() => null);
    const asked = await decisionAskedIn(input, result.targetTaskId).catch(() => undefined);
    return {
      ...result,
      ...(open ? { openAsk: open.ask, ...(open.userSaid ? { userSaid: open.userSaid } : {}) } : {}),
      ...(asked ? { asksDecision: asked } : {}),
    };
  }
  // An answer for the user (ask-answer.ts): checked and led by Walnut's line, then recorded.
  const caller = await resolveCaller(input.callerSid);
  if (caller.kind === 'external' || (caller.kind === 'session' && !caller.record.taskId)) {
    throw new SendError('bad_request', 'answers_ask needs a task\'s session or the person as the sender');
  }
  let targetTaskId: string | undefined;
  let asked: SessionRequest | undefined;
  let destination: SessionRecord | undefined;
  if (input.inReplyTo) {
    asked = await getSessionRequest(input.inReplyTo);
    if (asked) {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      targetTaskId = (await getSessionByClaudeId(asked.fromSessionId).catch(() => undefined))?.taskId;
    }
  } else if (input.to) {
    // A target that cannot be reached fails here as the send would, never as a plain send; a task
    // with no session at all is still answered (recorded), never started.
    try {
      const resolved = await resolveSendTarget(input.to);
      targetTaskId = resolved.taskId ?? resolved.session.taskId;
      destination = resolved.session;
    } catch (err) {
      if (!(err instanceof SendError && err.code === 'task_has_no_session' && typeof err.detail?.taskId === 'string')) throw err;
      targetTaskId = err.detail.taskId;
    }
  }
  const { prepareAskAnswer, AskAnswerError, answerReach, liveDelivery, notDeliveredLive } = await import('./ask-answer.js');
  const words = input.text?.trim() || (typeof input.reply?.result === 'string' ? input.reply.result : '');
  let prepared: Awaited<ReturnType<typeof prepareAskAnswer>>;
  try {
    prepared = await prepareAskAnswer(
      caller.kind === 'session' ? caller.record.taskId! : null, targetTaskId, words, input.userWords,
      caller.kind === 'session' ? caller.record.claudeSessionId : undefined,
      { withdraw: input.withdrawAsk === true },
    );
  } catch (err) {
    if (err instanceof AskAnswerError) throw new SendError(err.code, err.message, err.status, targetTaskId ? { taskId: targetTaskId } : undefined);
    throw err;
  }
  // An ask that lives outside the task's report (a Board choice, a prompt, a letter) is settled
  // there, which tells the task on its own path; only when it does not (`tell`) does our message go too.
  let settled: Awaited<ReturnType<NonNullable<typeof prepared.settle>>> | undefined;
  if (prepared.settle) {
    if (input.handsOn) throw new SendError('bad_request', `hands_on cannot ride an answer to "${prepared.target.title}"'s ${prepared.where === 'choice' ? 'Board choice' : prepared.where}: answer it without hands_on, then send the request on its own.`, 400, { taskId: prepared.target.id });
    try {
      settled = await prepared.settle();
    } catch (err) {
      if (err instanceof AskAnswerError) throw new SendError(err.code, err.message, err.status, { taskId: prepared.target.id });
      throw err;
    }
    log.session.info('answers_ask: settled where the ask lives', { taskId: prepared.target.id, via: settled.via, tell: settled.tell === true, requestId: asked?.id });
    if (!settled.tell) {
      if (asked) await settleAnswerNotDelivered(asked, caller, input);
      await prepared.commit();
      const sid = 'sessionId' in settled ? settled.sessionId : destination?.claudeSessionId ?? '';
      return {
        delivery: 'settled', settled, targetSessionId: sid, targetTitle: prepared.target.title, targetTaskId: prepared.target.id,
        target: { handle: sessionHandle(prepared.target.title, sid), sessionId: sid, taskId: prepared.target.id },
        ...(asked ? { repliedTo: asked.id } : {}),
        ...(input.withdrawAsk ? { withdrawn: true as const } : {}),
        ...(prepared.userSaid ? { userSaid: prepared.userSaid } : {}),
      };
    }
  }
  // An answer to a request goes where performReply would send it: past the asker for a request it
  // carries, or the asker's live fork (reply-routing.ts). The gate judges that very session.
  if (asked && caller.kind === 'session') destination = await replyDestinationOf(asked, caller.record.claudeSessionId);
  // A COMPLETE task, or one whose session is not running, is never woken by an answer: it is
  // recorded and taken off the user's Needs you (2026-11-06: an answer resumed a stopped session).
  const forced = input.force === true && !!input.reason?.trim();
  const reach = answerReach(prepared.target, destination ? [destination] : [], { force: forced });
  const recordOnly = async (why: 'complete' | 'stopped'): Promise<SessionSendResult> => {
    if (asked) await settleAnswerNotDelivered(asked, caller, input);
    await prepared.commit();
    log.session.info('answers_ask: recorded, not delivered', { taskId: prepared.target.id, why, requestId: asked?.id });
    const sid = destination?.claudeSessionId ?? asked?.fromSessionId ?? '';
    return {
      delivery: 'recorded', notWoken: why, ...(settled ? { settled } : {}), targetSessionId: sid, targetTitle: prepared.target.title, targetTaskId: prepared.target.id,
      target: { handle: sessionHandle(prepared.target.title, sid), sessionId: sid, taskId: prepared.target.id },
      ...(asked ? { repliedTo: asked.id } : {}),
      ...(input.withdrawAsk ? { withdrawn: true as const } : {}),
      ...(prepared.userSaid ? { userSaid: prepared.userSaid } : {}),
    };
  };
  if (!reach.wakes) {
    if (input.handsOn) {
      throw new SendError('bad_request', `hands_on needs "${prepared.target.title}" (${prepared.target.id}) to work on the request, and it is ${reach.why === 'complete' ? 'complete' : 'not running'}: answer without hands_on, then task_start it with the request.`, 409, { taskId: prepared.target.id });
    }
    return recordOnly(reach.why);
  }
  // Delivered only into the session just checked, while it still runs and no Stop came since; a
  // forced answer may resume it, as a forced message does.
  const liveOnly = !forced && destination ? await liveDelivery(destination.claudeSessionId) : undefined;
  let result: DeliveredSendResult;
  try {
    // An answer is always delivered: wake=false was refused above. Never held, so never 'held'.
    result = await performPlainSend({
      ...input, answersAsk: false, keepTarget: true, wake: undefined, ...(liveOnly ? { liveOnly } : {}),
      // Its task waits on the user's answer: it never waits for a cold session's next wake (cold-hold.ts).
      wakeReason: 'an answer to the session\'s ask of the user',
      text: input.text?.trim() ? `${prepared.line}\n\n${input.text}` : prepared.line,
    }) as DeliveredSendResult;
  } catch (err) {
    // It stopped between the check and the write: nothing was queued, so it is only recorded.
    if (liveOnly && await notDeliveredLive(err)) return recordOnly('stopped');
    throw err;
  }
  await prepared.commit();
  return { ...result, ...(settled ? { settled } : {}), ...(input.withdrawAsk ? { withdrawn: true as const } : {}), ...(prepared.userSaid ? { userSaid: prepared.userSaid } : {}) };
}

/** Where an answer to `request` from `replierSid` goes (performReply's own routing), or undefined. */
async function replyDestinationOf(request: SessionRequest, replierSid: string): Promise<SessionRecord | undefined> {
  const { onwardAnswer } = await import('./reply-handoff.js');
  const onward = await onwardAnswer(request, replierSid);
  if (onward) return onward.destination.session;
  const { resolveReplyDestination } = await import('./reply-routing.js');
  return (await resolveReplyDestination(request.fromSessionId, { exclude: [replierSid] }))?.session;
}

/** Whether the caller answers this request: its target, or the task it was handed on to (request-handoff.ts). */
function answersRequest(caller: CallerIdentity, request: Pick<SessionRequest, 'toSessionId' | 'toTaskId' | 'carriedBy'>): boolean {
  if (caller.kind !== 'session') return false;
  return caller.record.claudeSessionId === request.toSessionId
    || (!!request.toTaskId && caller.record.taskId === request.toTaskId)
    || (!!caller.record.taskId && (request.carriedBy ?? []).some((c) => c.taskId === caller.record.taskId));
}

/**
 * An answer for the user to a request whose asker is not running (or is complete): the request is
 * settled by it, as a reply would settle it, and nothing is delivered, so no overdue notice wakes
 * the asker later either. The answer itself is kept on the asker (Task.ask_answered).
 */
async function settleAnswerNotDelivered(
  request: SessionRequest, caller: CallerIdentity, input: SessionSendInput,
): Promise<void> {
  if (!answersRequest(caller, request)) {
    throw new SendError('not_request_target', `request ${request.id} was not addressed to this session`, 403);
  }
  const { readStructuredReply } = await import('../peers/structured-reply.js');
  const fields = input.reply ? readStructuredReply(input.reply) : null;
  // Open, or settled before without an answer: decided in the store's own write (settleReplied).
  await settleReplied(request.id, fields).catch(() => null);
}

async function performPlainSend(input: SessionSendInput): Promise<DeliveredSendResult | HeldSendResult> {
  // A send the throttle admitted and that then failed before it reached the queue is taken back
  // from it, so the sender's retry of the same words is admitted (peer-throttle.ts forget). Never
  // once it was delivered, nor when its store is unconfirmed (it may still land). A timed-out send
  // stored nothing (lib/send-deadline.ts): it is taken back too.
  const throttled: { undo?: () => void } = {};
  try {
    return await performPlainSendOnce(input, throttled);
  } catch (err) {
    throttled.undo?.();
    throw err;
  }
}

async function performPlainSendOnce(input: SessionSendInput, throttled: { undo?: () => void }): Promise<DeliveredSendResult | HeldSendResult> {
  const { readStructuredReply, composeReplyText, scoreProblem } = await import('../peers/structured-reply.js');
  const badScore = scoreProblem(input.reply?.score);
  if (badScore) throw new SendError('bad_request', badScore);
  const fields = input.reply ? readStructuredReply(input.reply) : null;
  if (fields && !input.inReplyTo) {
    throw new SendError('bad_request', 'result, evidence, not_done and score answer a request: pass in_reply_to (rq-…)');
  }
  // A result that names an experiment off in the user's config reads as delivered when it is not.
  const flagClaim = await (await import('../experimental-claims.js')).admitFlagClaim(fields, { bySession: input.callerSid !== undefined });
  if (!flagClaim.ok) throw new SendError('flag_off', flagClaim.message, 409, { flags: flagClaim.flags });
  const text = composeReplyText(input.text, fields).trim();
  if (!text) throw new SendError('bad_request', 'text must be a non-empty string (or, answering a request, give result)');
  const caller = await resolveCaller(input.callerSid);

  if (input.inReplyTo) {
    const ids = [...new Set([input.inReplyTo, ...(input.alsoAnswers ?? [])])];
    return ids.length > 1 ? performReplies(input, caller, text, fields, ids) : performReply(input, caller, text, fields);
  }

  if (!input.to) throw new SendError('bad_request', '`to` is required (or pass in_reply_to)');
  if (input.handsOn !== undefined && !/^rq-[a-f0-9]{6,}$/.test(input.handsOn)) throw new SendError('bad_request', 'hands_on must be an rq-… id');
  if (input.handsOn && input.expectReply === false) {
    throw new SendError('bad_request', 'hands_on needs a reply request: its asker waits for this answer (leave expect_reply on)');
  }
  let target: Awaited<ReturnType<typeof resolveSendTarget>>;
  try {
    target = await resolveSendTarget(input.to);
  } catch (err) {
    // A completed parent usually has no live session: say why, never "use task_start".
    if (err instanceof SendError && err.code === 'task_has_no_session') {
      const noSessionTask = typeof err.detail?.taskId === 'string' ? err.detail.taskId : undefined;
      await refuseSendToCompleteParent(caller, noSessionTask);
      await admitRetiredLead(caller, noSessionTask, input, text);
      // A complete task says so, not "not started"; forced, task_start is the way on.
      await admitCompleteTarget(caller, noSessionTask, input, text, 'send');
    }
    throw err;
  }
  let targetSid = target.session.claudeSessionId;
  if (caller.kind === 'session' && caller.record.taskId) {
    const { mayShareTaskContext } = await import('../router/context-sharing.js');
    if (!await mayShareTaskContext(caller.record.taskId, target.taskId ?? target.session.taskId)) {
      throw new SendError('area_forbidden', 'A router talks only through its router tools, and no task sends into a router.', 403);
    }
  }

  // A session its task is moving away from is archived until the move is done: a message for it
  // is held there and moves with the task (engine-switch.ts movingFrom), never refused.
  if (target.session.archived && !(await import('./engine-switch.js')).movingFrom({ sessionId: targetSid })) {
    throw new SendError('target_archived', `session ${shortId(targetSid)} is archived`, 409);
  }
  if (caller.kind === 'session' && caller.record.claudeSessionId === targetSid) {
    throw new SendError('self_send', 'target resolves to the calling session itself');
  }
  await refuseSendToCompleteParent(caller, target.taskId ?? target.session.taskId);
  await refuseOrgNodeWhileOff(caller, input.source, target.taskId ?? target.session.taskId);
  const admitted = await admitRetiredLead(caller, target.taskId ?? target.session.taskId, input, text);
  const body = await admitCompleteTarget(caller, target.taskId ?? target.session.taskId, input, admitted, 'send');
  // admitCompleteTarget leads the text with its reason only when this send reopens a COMPLETE task.
  const reopens = body !== admitted;

  // A target standing on an error (sessions/stopped-target.ts): the sender hears since when and why in
  // this answer, and a request goes instead to the nearest working task above it.
  // The throttle counts this send on the session it names: the same words to two stopped tasks may both go up.
  const sentTo = targetSid;
  const sentToTask = target.taskId ?? target.session.taskId;
  let stoppedPlan = await stoppedTargetPlan(caller, input, target, text);
  if (stoppedPlan.kind === 'hand_up') {
    const up = stoppedPlan;
    const above = await resolveSendTarget(up.to.taskId).catch(() => null);
    // The task above must still be the session the plan judged, with room in its queue; anything
    // else stays where it was sent.
    const full = above && caller.kind !== 'human'
      ? (await (await import('../session-message-queue.js')).getQueue(above.session.claudeSessionId).catch(() => [])).length >= PEER_PENDING_CAP
      : false;
    if (above && above.session.claudeSessionId === up.to.sessionId && !full) {
      target = above;
      targetSid = above.session.claudeSessionId;
      log.session.info('session_send: the target stands on an error; the request goes to the task above', {
        stoppedSessionId: up.stopped.sessionId, stoppedTaskId: up.stopped.taskId,
        toTaskId: up.to.taskId, toSessionId: targetSid, since: up.stopped.since, cause: up.stopped.cause,
      });
    } else {
      stoppedPlan = { kind: 'told', stopped: up.stopped };
    }
  }

  // Envelope + throttle apply exactly when the SPEAKER is not the human:
  // another session (named peer-note) or an unidentified process (anonymous).
  const walnutSends = caller.kind === 'human' && !!input.source && !isPersonSource(input.source);
  const fenced = caller.kind !== 'human' || walnutSends;
  // The outside program that created the target task, proved by its sender key (core/program-owner.ts).
  const programOwner = await programOwnerOf(caller, input, target.taskId ?? target.session.taskId);
  if (fenced && !walnutSends) {
    // An anonymous (env-less) caller is bucketed per HOST, not under one global
    // `external` key: otherwise a runaway agent on a dev box would throttle the
    // user's own terminal on the Mac. A tracked session is its own bucket, and so
    // is a verified owner (its key, never its label): a key that owns nothing
    // stays in its host's bucket, so a new key per call buys no budget.
    const senderKey = caller.kind === 'session'
      ? caller.record.claudeSessionId
      : programOwner ? ownerThrottleKey(programOwner)
      : `external@${input.callerHost?.trim().slice(0, 64) || 'local'}`;
    const decision = sharedThrottle.admit(senderKey, sentTo, text, input.messageId, programOwner ? OWNER_SEND_MAX_PER_WINDOW : undefined);
    if (!decision.allowed) {
      // A repeat says what it is, apart from the sender's rate; a second copy of the very message (same id)
      // says that: a held journal's replay drops the copy and never retries a repeat (offline-handover.ts).
      const why = decision.duplicate ? `: ${PEER_SAME_MESSAGE_REFUSAL}` : decision.repeat ? `: ${PEER_REPEAT_REFUSAL}` : '';
      throw new SendError('throttled', `peer send throttled${why} — do not retry in a loop`, 429,
        { retryAfterMs: decision.retryAfterMs, ...(decision.repeat ? { repeat: true } : {}), ...(decision.duplicate ? { duplicate: true } : {}) });
    }
    const at = sharedThrottle.admittedAt(senderKey, sentTo, text);
    throttled.undo = () => sharedThrottle.forget(senderKey, sentTo, text, at);
    const { getQueue } = await import('../session-message-queue.js');
    const queueDepth = (await getQueue(targetSid)).length;
    if (queueDepth >= PEER_PENDING_CAP) {
      throw new SendError('queue_full', `session ${shortId(targetSid)} already has ${queueDepth} queued messages`, 429);
    }
  }

  // A note that asks nothing starts no turn at once: it waits for the target's next message, folded
  // with the same sender's other such notes, at most 15 minutes or until 10 wait (sessions/quiet-notes.ts).
  const conflict = wakeFalseConflict(input);
  if (conflict) throw sendErrorOf(conflict);
  const appSender = appSenderOf(caller, input.callerJob);
  if (holdsQuietly(input) && fenced) {
    const { holdQuietNote } = await import('./quiet-notes.js');
    const label = caller.kind === 'session'
      ? sessionHandle(await senderTitleOf(caller.record), caller.record.claudeSessionId)
      : appSender ? appSenderName(appSender.app, appSender.appJob)
        : programOwner ? `${programOwner.label} (program that created this task)`
        : input.callerLabel ? `automation: ${input.callerLabel}` : walnutSends ? `Walnut (${input.source})` : 'an unidentified process';
    const host = caller.kind === 'session' ? displayHost(caller.record.host)
      : programOwner ? displayHost(programOwner.host) : input.callerHost?.trim().slice(0, 64) || 'unknown';
    const heldTaskId = target.taskId ?? target.session.taskId;
    // Its message id keys it (a replay holds nothing more) and names it to op_result; on disk
    // before this send is answered, so a restart cannot drop it (held-notices-store.ts).
    const noteId = input.messageId ?? (await import('../session-queue-store.js')).generateId();
    const { duplicate, full } = await holdQuietNote(targetSid, {
      key: caller.kind === 'session' ? caller.record.claudeSessionId : `${label}@${host}`,
      label: caller.kind === 'session' ? label : `${label} (on ${host}, not your user)`,
    }, {
      at: Date.now(), ...(input.title ? { title: input.title } : {}), text: body, mid: noteId,
      // Who sent it: every note goes on its own by its rule (15 minutes or 10); a session's or a
      // script's tells its sender when it cannot, Walnut's own has nobody to tell (held-notices-sweep.ts deliverDueQuietNotes).
      // In the order its label is picked: an App's or a named automation's note is a script's.
      by: caller.kind === 'session' ? 'session'
        : (caller.kind === 'external' && caller.app) || input.callerLabel ? 'script' : walnutSends ? 'walnut' : 'script',
      // A task's own note is kept whole and never dropped by age or the fold cap (quiet-notes.ts).
      ...(caller.kind === 'session' ? {
        from: caller.record.claudeSessionId, whole: true, ...(caller.record.taskId ? { fromTask: caller.record.taskId } : {}),
      } : {}),
      // The program that created the task is kept whole too: its notes are its work, not noise.
      ...(programOwner ? { whole: true } : {}),
      ...(heldTaskId ? { task: heldTaskId } : {}),
    });
    if (full) {
      // Never cut: the sender reads why, and can send it so it starts a turn.
      const kb = (n: number) => Math.ceil(n / 1024);
      throw new SendError('queue_full',
        `session ${shortId(targetSid)} already holds ${kb(full.heldBytes)} KB of unread wake=false notes, and this one (${kb(full.bytes)} KB) would take it past ${kb(full.maxBytes)} KB; `
        + 'nothing was held. Send it with wake=true (it starts a turn and is read now), or wait: what it holds goes with its next message, or on its own within about 15 minutes.',
        429, { heldBytes: full.heldBytes, bytes: full.bytes, maxBytes: full.maxBytes });
    }
    // The delivery ledger names it by its message id (sessions/delivery-ledger.ts); a replay held nothing more.
    if (!duplicate) {
      void import('./delivery-ledger.js').then(({ recordDelivery }) => recordDelivery({
        step: 'held', id: noteId, sessionId: targetSid, ...(heldTaskId ? { taskId: heldTaskId } : {}),
        from: caller.kind === 'session' ? caller.record.claudeSessionId : label,
        ...(caller.kind === 'session' && caller.record.taskId ? { fromTaskId: caller.record.taskId } : {}),
        ...(input.source ? { source: input.source } : {}), ...(input.title ? { title: input.title } : {}),
      })).catch(() => {});
    }
    log.session.info('session_send held: the note asks nothing; it rides the next message or goes by the 15 minutes / 10 notes rule', {
    targetSessionId: targetSid, taskId: heldTaskId, callerKind: caller.kind, wake: input.wake, messageId: noteId, duplicate,
  });
    return {
      delivery: 'held',
      messageId: noteId,
      targetSessionId: targetSid,
      targetTitle: target.session.title ?? null,
      ...(heldTaskId ? { targetTaskId: heldTaskId } : {}),
      target: { handle: sessionHandle(target.session.title, targetSid), sessionId: targetSid, ...(heldTaskId ? { taskId: heldTaskId } : {}) },
      ...(stoppedPlan.kind !== 'none' ? { stoppedTarget: { ...stoppedPlan.stopped, outcome: 'told' as const } } : {}),
    };
  }

  // expect_reply: register the pending row BEFORE the envelope is built (the
  // request id rides INSIDE the open tag as `request="rq-…"`, not just in the
  // trailer) and before delivery, so nothing ever names an id that does not exist.
  //
  // ON unless explicitly disabled. A session asking another session something
  // wants the answer; making that opt-in meant every forgotten flag silently
  // dropped it. A human/external caller has nowhere to route a reply to, so
  // the DEFAULT degrades to "no request" there — only an explicit `true` still
  // errors, because then the caller asked for something impossible.
  // (An inReplyTo send never reaches here — performReply returns at :259.)
  let request: (SessionRequest & { handOnRefused?: { id: string; reason: string }[] }) | undefined;
  // The queue row's id, picked before the request row: the row then names it from the start, so
  // its delivery stamps the request reached however fast it goes (session-requests.ts markRequestsReached).
  const rowId = input.messageId ?? (await import('../session-queue-store.js')).generateId();
  // A note up the org (to its own leader, its VP, or Main) reports: no request unless asked for one
  // (reply-direction.ts). A hand-off keeps its asker's request.
  // Read for the task it was sent to: one handed up asks what it asked there.
  const reportsUp = directionDecides(input) && caller.kind === 'session'
    && await (await import('./reply-direction.js')).goesUp(caller.record.taskId, sentToTask).catch(() => false);
  if (asksReply(input, reportsUp)) {
    if (caller.kind !== 'session') {
      if (input.handsOn) throw new SendError('bad_request', 'hands_on needs a session caller: only a session owes a request');
      if (input.expectReply === true) {
        throw new SendError('bad_request',
          'expect_reply needs a session caller — a reply can only be routed back to a tracked session');
      }
    } else {
      request = await createSessionRequest({
        fromSessionId: caller.record.claudeSessionId,
        ...(caller.record.taskId ? { fromTaskId: caller.record.taskId } : {}),
        toSessionId: targetSid,
        toTaskId: target.taskId ?? target.session.taskId,
        text,
        replyTimeoutSecs: input.replyTimeoutSecs,
        // Nobody asked for this one — the default did. Longer fallback fuse, so
        // routine session→session notes don't each become a "no reply" notice.
        implicit: input.expectReply === undefined,
        // A lead's or Main's answer waits on its teams: a longer default deadline.
        kind: input.replyKind ?? await replyKindOfTask(target.taskId ?? target.session.taskId),
        ...(input.handsOn ? { handsOn: [input.handsOn] } : {}),
        messageId: rowId,
      });
    }
  }
  // Until its message is queued, no edge of the target speaks for this request.
  const delivered = request ? noteRequestDelivering(request.id) : undefined;

  let enqueueText = body;
  if (fenced) {
    enqueueText = buildPeerWrapper(body, caller.kind === 'session'
      ? {
        // The sender's TASK title (sender-name.ts); none → the handle is just `[8hex]`.
        title: await senderTitleOf(caller.record),
        shortId: shortId(caller.record.claudeSessionId),
        sessionId: caller.record.claudeSessionId,
        taskId: caller.record.taskId,
        host: displayHost(caller.record.host),
        ...(request ? { requestId: request.id } : {}),
      }
      : {
        title: '',
        shortId: '',
        // A verified owner's host is the one its key was proven from. Otherwise no transport host =
        // genuinely unknown; never guess 'local' for an anonymous sender the way displayHost() does.
        host: programOwner ? displayHost(programOwner.host) : input.callerHost?.trim()
          ? displayHost(input.callerHost.trim().slice(0, 64))
          : walnutSends ? 'local' : 'unknown',
        anonymous: true,
        ...(appSender ? appSender
          : programOwner ? { program: programOwner.label }
          : input.callerLabel ? { automation: input.callerLabel } : walnutSends ? {
            automation: input.source?.startsWith('automation:') ? input.source.slice('automation:'.length) : `Walnut (${input.source})`,
          } : {}),
      }, { title: input.title });
  }
  if (stoppedPlan.kind === 'hand_up') {
    const { handedUpNote } = await import('./stopped-target.js');
    enqueueText = `${buildWalnutNote(handedUpNote(stoppedPlan, !!request))}\n${enqueueText}`;
  }
  // One `\n`, one line, and only when a request exists to answer.
  // The asker's other open requests to this target ride the same line: one answer settles all.
  if (request) enqueueText = `${enqueueText}\n${buildReplyTrailer(request, await sameAskerOpen(request))}`;

  const taskId = target.taskId ?? target.session.taskId;
  // A program's own plain send into a program run is the program's (sessions/plugin-run.ts isProgramCall):
  // it never makes the run a regular task; only a person's message does (phase.ts inputAdoptsPluginRun).
  const { programSendSource } = await import('./plugin-run.js');
  const source = await programSendSource(caller, { sid: input.callerSid, pluginId: input.callerPluginId, label: input.callerLabel }, input.source, taskId)
    ?? (caller.kind === 'human' && !walnutSends ? 'cli' : 'peer');
  let delivery: 'queued' | 'deferred';
  let messageId: string | undefined;
  try {
    const fromLeader = await callerLeads(caller, taskId);
    // wake=true, an answer the asker waits on, or a note that hands work goes now even to a cold
    // session (sessions/cold-hold.ts).
    const wakeReason = (stoppedPlan.kind === 'hand_up' ? 'the task it was sent to stands on an error' : undefined) ?? input.wakeReason ?? (input.wake === true ? 'the sender asked to wake it now (wake=true)' : undefined)
      // A forced wake=false note is delivered as any message (send-rules.ts holdsQuietly), so a reopen
      // goes now whatever its wake says.
      ?? (input.wake === undefined || reopens ? await handsWorkReason(caller, taskId, reopens) : undefined);
    const deliver = () => deliverToSession(target.session, {
      busText: body, enqueueText, source, taskId, messageId: rowId, fromLeader,
      ...(input.liveOnly ? { liveOnly: input.liveOnly } : {}),
      ...(input.relayed ? { relayed: input.relayed } : {}),
      ...(input.onceById && input.messageId ? { onceById: true as const } : {}),
      ...(wakeReason ? { wakeReason } : {}),
      ...(input.deadline ? { deadline: true as const } : {}),
    });
    ({ delivery, messageId } = await deliver());
    // Delivered: whatever throws after this must not take the send back from the throttle.
    throttled.undo = undefined;
  } catch (err) {
    // A rejected delivery never landed, so a request row we just created would
    // otherwise sit pending until its deadline and the sweeper would tell the
    // asker "no reply by your deadline" about a send that never happened. A
    // timeout is such a delivery too: the deadline ends only a send that stored
    // nothing, and shuts its gate so it never does (lib/send-deadline.ts). An
    // unconfirmed one is not: its store is still under way and its envelope
    // (carrying request="rq-…") may arrive, so its row and its throttle entry stay.
    const mayLand = err instanceof SendError && err.code === 'delivery_unconfirmed';
    if (mayLand) throttled.undo = undefined;
    if (request && !mayLand) {
      await deletePendingRequest(request.id).catch((e) => {
        log.session.warn('session_send: could not drop the orphaned request row', {
          requestId: request.id, error: e instanceof Error ? e.message : String(e),
        });
      });
    }
    throw err;
  } finally {
    delivered?.();
  }

  log.session.info('session_send delivered', {
    targetSessionId: targetSid, taskId, delivery, fenced,
    requestId: request?.id, callerKind: caller.kind, messageId,
  });
  // Who sent it, in the delivery ledger beside where it got to (sessions/delivery-ledger.ts).
  void import('./delivery-ledger.js').then((m) => m.recordDelivery({
    step: 'sent', id: messageId ?? rowId, sessionId: targetSid, ...(taskId ? { taskId } : {}), source,
    // An in-process call is the person's only when its source is his (send-sent-by.ts queueSentBy): Walnut's
    // own notes (a reflection's record, a guidance note) read as 'walnut', never as his words (2026-11-29 audit).
    from: caller.kind === 'session' ? caller.record.claudeSessionId : caller.kind === 'human' ? (queueSentBy(source) === 'person' ? 'person' : 'walnut') : caller.kind,
    ...(caller.kind === 'session' && caller.record.taskId ? { fromTaskId: caller.record.taskId } : {}),
    ...(input.title ? { title: input.title } : {}), ...(request ? { requestId: request.id } : {}),
  })).catch(() => {});
  // A request handed up is not new work for the task above: no word about its deliverable.
  const targetDeliverable = caller.kind === 'session' && stoppedPlan.kind !== 'hand_up' ? await workTargetDeliverable(caller.record.taskId, taskId) : '';
  return {
    delivery,
    targetSessionId: targetSid,
    targetTitle: target.session.title ?? null,
    ...(taskId ? { targetTaskId: taskId } : {}),
    ...(targetDeliverable ? { targetDeliverable } : {}),
    target: {
      handle: sessionHandle(target.session.title, targetSid),
      sessionId: targetSid,
      ...(taskId ? { taskId } : {}),
    },
    ...(request ? { requestId: request.id } : {}),
    ...(request?.carries?.length ? { handedOn: request.carries } : {}),
    ...(request?.handOnRefused?.length ? { handOnRefused: request.handOnRefused } : {}),
    ...(messageId ? { messageId } : {}),
    ...(await stoppedTargetAnswer(stoppedPlan, request?.id ?? messageId ?? rowId, caller, input.title, !!request).catch(() => ({}))),
  };
}

/** What a send does about a target standing on an error; never fails the send. */
async function stoppedTargetPlan(
  caller: CallerIdentity, input: SessionSendInput, target: Awaited<ReturnType<typeof resolveSendTarget>>, text: string,
): Promise<import('./stopped-target.js').StoppedPlan> {
  try {
    const st = await import('./stopped-target.js');
    const deps = st.livePlanDeps((task) => admitsAsTarget(caller, input, text, task.id));
    if (!st.stoppedSession(target.session) && !await deps.faultOf(target.session)) return { kind: 'none' };
    // Only a session's own message to a TASK, one that would start a turn there, may move: a send by session id, a restart (task_start),
    // an answer for the user, a forced send or a note stays with the session it names.
    const byTask = target.taskId;
    // Whether it asked for a reply says nothing of whether it waits: on 2026-12-22 a question for a VP's
    // decision and 17 of a worker's questions asked for none, and each sat in a stopped session's queue.
    const moves = caller.kind === 'session' && !!byTask && !holdsQuietly(input) && !input.force && !input.keepTarget
      && input.replyKind !== 'start' && !input.liveOnly;
    const sender = caller.kind === 'session' ? caller.record.taskId : undefined;
    let asker: string | undefined;
    // A request handed on (hands_on) never goes back to its own asker: that asker decides.
    if (input.handsOn) {
      const handed = await getSessionRequest(input.handsOn).catch(() => null);
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      asker = handed ? (await getSessionByClaudeId(handed.fromSessionId).catch(() => null))?.taskId : undefined;
    }
    return await st.planStoppedTarget({
      target: target.session,
      ...(byTask ? { targetTaskId: byTask } : {}),
      ...(sender ? { sender } : {}), ...(asker ? { asker } : {}), moves,
    }, deps);
  } catch (err) {
    log.session.warn('session_send: could not read whether the target stands on an error', {
      targetSessionId: target.session.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    });
    return { kind: 'none' };
  }
}

/** The send's own gates, for a task it would hand a request up to: each refusal counts it out. */
async function admitsAsTarget(caller: CallerIdentity, input: SessionSendInput, text: string, taskId: string): Promise<boolean> {
  try {
    await refuseSendToCompleteParent(caller, taskId);
    await refuseOrgNodeWhileOff(caller, input.source, taskId);
    await admitRetiredLead(caller, taskId, input, text);
    if (caller.kind === 'session' && caller.record.taskId) {
      const { mayShareTaskContext } = await import('../router/context-sharing.js');
      if (!await mayShareTaskContext(caller.record.taskId, taskId)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** How long a send waits for the machine-stop watch to take a stopped chain before it answers. */
const CHAIN_TELL_WAIT_MS = 2_000;

/**
 * The answer's words about a stopped target. Every task above stopped too: the machine-stop watch
 * tells the user (machine-stop.ts reportChainStopped), and the answer says whether it did. Runs after
 * delivery, so nothing here may fail the send.
 */
async function stoppedTargetAnswer(
  plan: import('./stopped-target.js').StoppedPlan, requestId: string, caller: CallerIdentity, title: string | undefined, asked: boolean,
): Promise<Pick<SessionSendResult, 'stoppedTarget'>> {
  if (plan.kind === 'none') return {};
  const passed = plan.kind === 'told' ? [] : plan.passed;
  let userTold: boolean | 'unknown' | undefined;
  if (plan.kind === 'all_stopped' && plan.stopped.taskId) {
    const toTaskId = plan.stopped.taskId;
    const told = (async () => {
      const [{ reportChainStopped }, { chainSessionIds }] = await Promise.all([import('./machine-stop.js'), import('./stopped-target.js')]);
      return (await reportChainStopped({
        sessionIds: chainSessionIds(plan),
        request: {
          id: requestId, toTaskId,
          ...(caller.kind === 'session' && caller.record.taskId ? { fromTaskId: caller.record.taskId } : {}),
          ...(title ? { title } : {}),
        },
      })).told;
    })().catch((err) => {
      log.session.warn('session_send: the machine-stop watch could not be told of a stopped chain', {
        requestId, error: err instanceof Error ? err.message : String(err),
      });
      return 'unknown' as const;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    userTold = await Promise.race([told, new Promise<'unknown'>((r) => { timer = setTimeout(() => r('unknown'), CHAIN_TELL_WAIT_MS); })]);
    clearTimeout(timer);
  }
  return {
    stoppedTarget: {
      ...plan.stopped,
      ...(asked ? { asked: true } : {}),
      outcome: plan.kind,
      ...(passed.length ? { passed } : {}),
      ...(plan.kind === 'hand_up' ? { handedTo: plan.to } : {}),
      ...(plan.kind === 'sender_is_next' && plan.asker ? { asker: plan.asker } : {}),
      ...(userTold !== undefined ? { userTold } : {}),
    },
  };
}

/** Most requests one answer may settle (task_send `in_reply_to` as a list). */
export const MAX_ANSWERED_AT_ONCE = 20;

/**
 * in_reply_to as a list: one answer settles every request it names, and each asker reads it once
 * (2026-11-13, the org reflection: a task holding three requests from its lead answered each, three
 * nearly identical replies in three seconds; another sent its completion twice). Checked whole
 * before anything is sent: an id that is unknown, or not this session's to answer, refuses the call.
 * Grouped by where each answer goes (a handed-on request's answer goes past its asker to the
 * original one, reply-handoff.ts): per destination, its first request carries the answer and names
 * the others (by the ids that asker knows), which then settle and deliver nothing (quietRepeat).
 * A group that fails after another was delivered is not hidden: the answer lists what it did not
 * settle (notAnswered) so the caller sends again for those only.
 */
async function performReplies(
  input: SessionSendInput,
  caller: CallerIdentity,
  text: string,
  fields: import('../peers/structured-reply.js').StructuredReply | null,
  ids: readonly string[],
): Promise<DeliveredSendResult> {
  if (ids.length > MAX_ANSWERED_AT_ONCE) throw new SendError('bad_request', `in_reply_to names ${ids.length} requests; at most ${MAX_ANSWERED_AT_ONCE} at once`);
  if (caller.kind !== 'session') throw new SendError('not_request_target', 'replies must come from the session the request was sent to', 403);
  const requests: SessionRequest[] = [];
  for (const id of ids) {
    if (!/^rq-[a-f0-9]{6,}$/.test(id)) throw new SendError('bad_request', `in_reply_to must list rq-… ids (got "${id.slice(0, 40)}")`);
    const request = await getSessionRequest(id);
    if (!request) throw new SendError('unknown_request', `no such request: ${id}`, 404);
    if (!answersRequest(caller, request)) throw new SendError('not_request_target', `request ${id} was not addressed to this session`, 403);
    requests.push(request);
  }
  const sid = caller.record.claudeSessionId;
  const { onwardAnswer } = await import('./reply-handoff.js');
  const byDestination = new Map<string, { id: string; known: string; onward: boolean }[]>();
  const { directCarriers } = await import('./reply-handoff.js');
  const rows = await listAllSessionRequests().catch(() => [] as SessionRequest[]);
  for (const r of requests) {
    const onward = await onwardAnswer(r, sid).catch(() => null);
    const dest = onward?.destination.session.claudeSessionId ?? (await replyDestinationOf(r, sid).catch(() => undefined))?.claudeSessionId ?? r.fromSessionId;
    // Up a chain: past asks in between, onward or past the open asks that handed it to this task.
    const up = !!onward || directCarriers(r, caller.record.taskId, rows).length > 0;
    byDestination.set(dest, [...(byDestination.get(dest) ?? []), { id: r.id, known: onward?.final.id ?? r.id, onward: up }]);
  }
  // In a group, an answer up a chain leads: its delivery is the one that carries the chain's mark.
  for (const group of byDestination.values()) group.sort((a, b) => Number(b.onward) - Number(a.onward));
  // The answers to the askers themselves go first, then the ones that go up a chain past them: an
  // asker in between that reads this answer itself is then the one who decides, and the outer
  // asker's copy says so (reply-handoff.ts sameAnswerNearer).
  const groups = [...byDestination.values()].sort((a, b) => Number(a.some((r) => r.onward)) - Number(b.some((r) => r.onward)));
  // The group of the request named first is the call's own: its delivery takes the call's message
  // id and its result is the answer, whichever order the groups go out in.
  const primary = groups.find((g) => g.some((r) => r.id === ids[0])) ?? groups[0];
  let first: DeliveredSendResult | undefined;
  let primarySent: DeliveredSendResult | undefined;
  let firstError: unknown;
  const answered: string[] = [];
  const notAnswered: string[] = [];
  let failure = '';
  for (const group of groups) {
    const [lead, ...rest] = group;
    let sent: DeliveredSendResult;
    try {
      sent = await performReply({ ...input, inReplyTo: lead.id, alsoAnswers: undefined, ...(group === primary ? {} : { messageId: undefined }) }, caller, text, fields, { covers: [...new Set(rest.map((r) => r.known))], together: ids });
    } catch (err) {
      firstError ??= err;
      failure ||= err instanceof Error ? err.message : String(err);
      notAnswered.push(...group.map((r) => r.id));
      continue;
    }
    first ??= sent;
    if (group === primary) primarySent = sent;
    answered.push(lead.id);
    for (const r of rest) {
      try {
        await performReply({ ...input, inReplyTo: r.id, alsoAnswers: undefined, messageId: undefined }, caller, text, fields, { quietRepeat: true });
        answered.push(r.id);
      } catch (err) {
        failure ||= err instanceof Error ? err.message : String(err);
        notAnswered.push(r.id);
      }
    }
  }
  if (!first) throw firstError;
  log.session.info('one reply settled several requests', {
    requestIds: ids, destinations: byDestination.size, answered, notAnswered, fromSessionId: sid,
  });
  return { ...(primarySent ?? first), answered, ...(notAnswered.length ? { notAnswered, notAnsweredWhy: failure.slice(0, 300) } : {}) };
}

/**
 * in_reply_to: settle the request FIRST (atomic pending→replied; whoever wins
 * this transition is the one voice the asker hears), then route the answer to
 * the asker. Only the request's target session may close it.
 */
async function performReply(
  input: SessionSendInput,
  caller: CallerIdentity,
  text: string,
  fields: import('../peers/structured-reply.js').StructuredReply | null = null,
  /** `covers`: the asker's other requests this answer settles too (named in it, performReplies).
   *  `quietRepeat`: one of those, after the answer naming it reached the same asker: it settles, and nothing more is delivered. */
  many: { covers?: readonly string[]; quietRepeat?: boolean; together?: readonly string[] } = {},
): Promise<DeliveredSendResult> {
  // One replier's same words, one at a time across askers: two calls racing (one up a chain, one
  // to the asker in between) each see the other's mark (reply-handoff.ts chainAnswerMarks).
  const by = caller.kind === 'session' ? (caller.record.taskId ?? caller.record.claudeSessionId) : '';
  const release = await holdAnswer(`chain\u0000${answerDigest(text)}\u0000${by}`);
  try {
    return await replyOnce(input, caller, text, fields, many);
  } finally {
    release();
  }
}

async function replyOnce(
  input: SessionSendInput,
  caller: CallerIdentity,
  text: string,
  fields: import('../peers/structured-reply.js').StructuredReply | null,
  many: { covers?: readonly string[]; quietRepeat?: boolean; together?: readonly string[] },
): Promise<DeliveredSendResult> {
  const id = String(input.inReplyTo);
  const request = await getSessionRequest(id);
  if (!request) throw new SendError('unknown_request', `no such request: ${id}`, 404);

  if (caller.kind !== 'session') {
    throw new SendError('not_request_target', 'replies must come from the session the request was sent to', 403);
  }
  // The task it was handed on to (request-handoff.ts) answers it as well as its target.
  if (!answersRequest(caller, request)) {
    throw new SendError('not_request_target',
      `request ${id} was not addressed to this session`, 403);
  }
  // A request that carries another one (hands_on) is answered for that one's asker: the answer
  // goes straight there, and the asker in between reads one line (reply-handoff.ts).
  const { onwardAnswer, wentPastLine } = await import('./reply-handoff.js');
  const onward = await onwardAnswer(request, caller.record.claudeSessionId);
  // Asked by the parent, which has completed since: refused before anything
  // else (its session is usually stopped by then), and the ask is withdrawn.
  // Not when the answer goes up past it to an asker still there: the closed
  // parent hears nothing but a line riding its next message (reply-handoff.ts).
  if (!onward) {
    try {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const asker = await getSessionByClaudeId(request.fromSessionId).catch(() => undefined);
      await refuseSendToCompleteParent(caller, asker?.taskId);
    } catch (err) {
      if (request.status === 'pending') await withdrawRequest(id, 'asker_closed').catch(() => null);
      throw err;
    }
  }

  // Resolve the asker BEFORE settling: a gone asker means there is nowhere to
  // deliver, and settling first would burn the request (status → replied) with
  // the answer lost forever. Left pending, the sweeper closes it honestly.
  //
  // The address is RESOLVED, not read off the row: a human who forked the asking
  // session and carried on in the fork is not reading the session that registered
  // the request any more (see reply-routing.ts for the incident). The common case
  // — an asker that is still live — resolves to itself, unchanged.
  const { resolveReplyDestination, logReplyReroute } = await import('./reply-routing.js');
  const destination = onward?.destination ?? await resolveReplyDestination(request.fromSessionId, {
    // Never route the answer back into the session that is answering.
    exclude: [caller.record.claudeSessionId],
  });
  if (!destination) {
    throw new SendError('origin_session_gone',
      `the asking session (${shortId(request.fromSessionId)}) is gone — nothing to deliver to`, 410);
  }
  logReplyReroute(onward?.final.id ?? id, onward?.final.fromSessionId ?? request.fromSessionId, destination);
  const origin = destination.session;
  if (caller.record.taskId) {
    const { mayShareTaskContext } = await import('../router/context-sharing.js');
    if (!await mayShareTaskContext(caller.record.taskId, origin.taskId)) {
      throw new SendError('cross_area', 'A reply never crosses into or out of a router. Nothing was delivered or settled.', 403);
    }
  }
  // Before the settle: a refused answer leaves the request open for a forced retry.
  const replyBody = await admitCompleteTarget(caller, origin.taskId, input, text, 'reply');

  // Settles one request with this answer, open or settled before without one; `fwd` marks one whose asker the answer went past.
  const settleOpen = async (rid: string, fwd?: string) => await settleReplied(rid, fields, fwd).catch(() => null);
  // The same words from this task already reached this asker for another (or this) request:
  // this one settles with it, and the asker reads one line instead of the answer again.
  const stamp: AnswerStamp = {
    digest: answerDigest(replyBody), deliveredTo: origin.claudeSessionId,
    by: { sessionId: caller.record.claudeSessionId, ...(caller.record.taskId ? { taskId: caller.record.taskId } : {}) },
  };
  // A session working a program's run answers for that program: its answer into another program run
  // never makes that run a regular task, as its plain send does not (sessions/plugin-run.ts).
  const { programSendSource } = await import('./plugin-run.js');
  const answerSource = (await programSendSource(caller, { sid: caller.record.claudeSessionId }, undefined, origin.taskId)) ?? 'peer';
  let sameAs: string | undefined;
  // One answer at a time per asker and words: a second task_send with the same text waits until
  // the first is delivered (or failed), then reads it as a repeat (or as the answer, if it failed).
  const answeredFor = onward?.final ?? request;
  // One chain, two askers reading this same answer (reply-handoff.ts): the nearer one decides.
  // Going up past askers in between: one of them already read these words, so this copy says it
  // handles it. Going to an asker that handed a request of the chain on: these words went past it
  // already, so this copy says it decides, and the outer asker is told.
  const handoff = await import('./reply-handoff.js');
  // The asks this answer goes past: the chain below the outermost one, or the asks that handed
  // `request` on to the task answering it directly. Each settles, and its asker reads one line.
  const passed = onward
    ? [request, ...onward.chain.slice(0, -1)]
    : handoff.directCarriers(request, caller.record.taskId, await listAllSessionRequests().catch(() => []));
  // A quiet member of a group still tells its asker in between who decides (the same as its lead
  // did); only the after-the-fact line to an outer asker is for a delivered answer alone.
  const marks = await handoff.chainAnswerMarks(request, passed, {
    digest: stamp.digest, by: stamp.by, now: Date.now(), windowMs: SAME_ANSWER_WINDOW_MS, together: many.together,
  }).catch(() => ({} as Awaited<ReturnType<typeof handoff.chainAnswerMarks>>));
  const nearer = marks.nearer;
  const farther = many.quietRepeat ? undefined : marks.farther;
  const whoOf = async (sid: string): Promise<{ title: string | null; taskId: string | null; sid: string }> => {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sid).catch(() => undefined);
    return { title: rec ? (await senderTitleOf(rec)) || null : null, taskId: rec?.taskId ?? null, sid };
  };
  const nearerWho = nearer ? await whoOf(nearer.fromSessionId) : undefined;
  const fartherWho = farther?.deliveredTo ? await whoOf(farther.deliveredTo) : undefined;
  let delivery: 'queued' | 'deferred' = 'queued';
  let messageId: string | undefined;
  // What the asker reads, known before the settle so the settle can owe it (reply-outbox.ts).
  const replierTitle = await senderTitleOf(caller.record);
  const answerText = () => {
    const wrapped = buildReplyDeliveryText(answeredFor, {
      // The replier's TASK title (sender-name.ts); none → the handle is just `[8hex]`.
      title: replierTitle,
      shortId: shortId(caller.record.claudeSessionId),
      sessionId: caller.record.claudeSessionId,
      taskId: caller.record.taskId,
      host: displayHost(caller.record.host),
    }, replyBody, { title: input.title });
    // The asker's other requests it answers, named once (performReplies): no separate line for each.
    const lines = [
      ...(many.covers?.length ? [`This one answer also settles your request${many.covers.length === 1 ? '' : 's'} ${many.covers.join(', ')} to the same task: nothing more comes for ${many.covers.length === 1 ? 'it' : 'them'}.`] : []),
      ...(nearerWho ? [handoff.handledByNearerLine(nearerWho)] : []),
      ...(farther && fartherWho ? [handoff.youDecideLine({
        replier: { title: replierTitle || null, taskId: caller.record.taskId ?? null }, yours: farther.id, final: farther.forwardedTo!, finalAsker: fartherWho,
      })] : []),
    ];
    if (!lines.length) return wrapped;
    // Inside the answer's envelope: loose words after it read as typed, and the send's framing then
    // wrapped the whole answer a second time, its envelope escaped into words (send-frame.ts).
    const note = lines.join(' ');
    return addToEnvelopeBody(wrapped, note) ?? `${wrapped}\n\n${buildWalnutNote(note)}`;
  };
  const fromLeader = await callerLeads(caller, origin.taskId);
  // The queue row the answer goes out as: the same id when the outbox delivers it again.
  let deliveryId = input.messageId ?? (await import('../session-queue-store.js')).generateId();
  let owed = false;
  // The replier's latest result, kept on its task: the Board and the Brief read Partial from it.
  const resultHead = caller.record.taskId ? {
    via: 'reply' as const, request_id: answeredFor.id, ...(origin.taskId ? { to_task_id: origin.taskId } : {}), by: `task:${caller.record.taskId}`,
    ...(caller.record.claudeSessionId ? { sessionId: caller.record.claudeSessionId } : {}),
  } : undefined;
  const { replyInFlight } = await import('./reply-outbox.js');
  const releaseAnswer = onward ? () => {} : await holdAnswer(`${stamp.deliveredTo}\u0000${stamp.digest}\u0000${stamp.by.taskId ?? stamp.by.sessionId}`);
  // While this call runs, the outbox sweep leaves this request to it (reply-outbox.ts).
  const releaseFlight = replyInFlight(id);
  try {
    // Read again once the key is held: a send of the same words to the same request that waited
    // behind it finds the request settled by the first one, and reads itself as its repeat.
    const fresh = onward ? request : ((await getSessionRequest(id).catch(() => null)) ?? request);
    const status = fresh.status;
    if (onward) {
      // Settled once the answer is delivered: a failed delivery leaves the whole chain open.
    } else {
      // The answer's delivery is owed in the same write as the settle (reply-outbox.ts): a server
      // that dies before it reaches the asker's queue delivers it at its next start. Not for a
      // repeat (the asker has it) or an answer only for a live session (ask-answer.ts).
      const owe = many.quietRepeat || input.liveOnly ? undefined : (row: SessionRequest): ReplyOutbox | undefined => row.sameAnswerAs ? undefined : {
        to: origin.claudeSessionId, from: caller.record.claudeSessionId, ...(origin.taskId ? { taskId: origin.taskId } : {}), messageId: deliveryId,
        busText: replyBody, enqueueText: answerText(), source: answerSource, ...(fromLeader ? { fromLeader } : {}),
        ...(resultHead ? { report: { taskId: caller.record.taskId!, head: resultHead, fields } } : {}),
        at: new Date().toISOString(),
      };
      // Open, or settled before without an answer (a turn end's notice, overdue, withdrawn): this
      // answer settles it, decided in the store's own write, so a racing sweep or turn end never
      // leaves it there (settleReplied).
      const settled = await settleReplied(id, fields, undefined, stamp, owe);
      owed = !!settled?.outbox;
      if (!settled) {
        // Answered already (or by a racing answer): a real answer beats silence, so it goes out late.
        log.session.info('session reply after settle — delivering late', { requestId: id, status });
      } else if (settled.lateFrom) {
        log.session.info('session reply settled a request that ended without one', { requestId: id, lateFrom: settled.lateFrom });
      }
      // Answered already, and these may be the very words it got then (or another request got).
      sameAs = settled ? settled.sameAnswerAs : sameAnswerOf(await listAllSessionRequests().catch(() => []), stamp)?.id;
      // Its answer is still owed (the server died before delivering it, and the replier sends again):
      // this answer goes out as that same queue row, and the outbox owes nothing more.
      if (!settled && fresh.outbox && !sameAs) { deliveryId = fresh.outbox.messageId; owed = true; }
    }
    if (resultHead) await noteResultReport(caller.record.taskId!, resultHead, fields);

    if (many.quietRepeat) {
      // Named in the one answer the asker just got (performReplies): nothing more to read.
      log.session.info('session reply settled with the answer it named — nothing more delivered', {
        requestId: id, sameAnswerAs: sameAs, fromSessionId: caller.record.claudeSessionId, toSessionId: origin.claudeSessionId,
      });
    } else if (sameAs) {
      // Delivered once: the asker reads which requests the answer it already has settles.
      const who = handoff.named({ title: replierTitle || null, taskId: caller.record.taskId ?? null }, 'The task');
      const line = sameAs === id
        ? `${who} sent its answer to ${id} again, word for word: you already have it, so it was not delivered twice.`
        : `${who} answered ${id} with the same words as its answer to ${sameAs}, which you already have: ${id} is settled by it too, not delivered twice.`;
      const { getTask } = await import('../task-manager.js');
      if (origin.taskId && (await getTask(origin.taskId).catch(() => null))?.phase === 'WAITING') {
        // Parked on this answer since the first one: the line is what ends its wait.
        const { statusText } = await import('./status-push.js');
        const text = statusText([line]);
        ({ delivery, messageId } = await deliverToSession(origin, { busText: text, enqueueText: text, source: 'walnut-notify', taskId: origin.taskId, endsWait: true, ...(input.liveOnly ? { liveOnly: input.liveOnly } : {}) }));
      } else {
        // Read with its next message (or now, mid-turn): the answer itself is already there.
        const { tellOrRide } = await import('./status-push.js');
        await tellOrRide(origin.claudeSessionId, `same-answer-${id}`, line);
      }
      log.session.info('session reply was the same answer already delivered — not delivered again', {
        requestId: id, sameAnswerAs: sameAs, fromSessionId: caller.record.claudeSessionId, toSessionId: origin.claudeSessionId,
      });
    } else {
      try {
        ({ delivery, messageId } = await deliverToSession(origin, {
          busText: replyBody, enqueueText: answerText(), source: answerSource, endsWait: true,
          taskId: origin.taskId, messageId: deliveryId, fromLeader,
          ...(input.liveOnly ? { liveOnly: input.liveOnly } : {}),
        }));
      } finally {
        // Delivered, or failed in front of the replier (which sends again): owed no more either way.
        if (owed) await clearReplyOutbox(id, deliveryId).catch(() => {});
      }
    }

    // A later answer with these words to this asker is a repeat of this one (sameAnswerOf).
    if (!onward && !sameAs) await noteAnswerDelivered(id, stamp).catch(() => {});
  } finally {
    releaseAnswer();
    releaseFlight();
  }
  const originSid = origin.claudeSessionId;
  for (const r of passed) {
    // The words that went past it, and where: its asker reading the same answer directly later
    // is the one who decides (sameAnswerFarther). Only on a row this answer settled.
    if (await settleOpen(r.id, onward?.final.id ?? id)) await noteAnswerDelivered(r.id, { digest: stamp.digest, deliveredTo: originSid }).catch(() => {});
  }
  if (onward) await settleOpen(onward.final.id);
  const fartherAt = farther?.deliveredTo && !sameAs
    ? await resolveReplyDestination(farther.deliveredTo, { exclude: [caller.record.claudeSessionId, originSid] }).catch(() => null)
    : null;
  if (farther && fartherAt) {
    // The outer asker read these words before this asker did: it hears that this one handles them.
    const { tellOrRide } = await import('./status-push.js');
    await tellOrRide(fartherAt.session.claudeSessionId, `nearer-${id}`, handoff.nearerGotItTooLine({
      nearer: { title: (await senderTitleOf(origin)) || null, taskId: origin.taskId ?? null },
      replier: { title: replierTitle || null, taskId: caller.record.taskId ?? null },
      final: farther.forwardedTo!,
    }));
  }
  if (passed.length) {
    // Where each asker reads now (never woken; the answer itself is not repeated).
    const { tellOrRide } = await import('./status-push.js');
    for (const r of passed) {
      const at = await resolveReplyDestination(r.fromSessionId, { exclude: [caller.record.claudeSessionId, originSid] });
      if (!at) continue;
      const finalAsker = { title: (await senderTitleOf(origin)) || null, taskId: origin.taskId ?? null };
      // The asker that read this answer itself decides: never "nothing to relay" to it.
      await tellOrRide(at.session.claudeSessionId, `onward-${r.id}`, marks.nearerAsks?.includes(r.id)
        ? handoff.youDecideLine({ replier: { title: replierTitle || null, taskId: caller.record.taskId ?? null }, yours: r.id, final: answeredFor.id, finalAsker })
        : wentPastLine({ replier: { title: replierTitle || null, taskId: caller.record.taskId ?? null }, yours: r.id, final: answeredFor, finalAsker }));
    }
  }
  log.session.info('session reply delivered to asker', {
    requestId: id, fromSessionId: caller.record.claudeSessionId,
    requesterSessionId: request.fromSessionId,
    ...(onward ? { answeredFor: onward.chain.map((r) => r.id) } : {}),
    toSessionId: originSid, delivery, messageId,
  });
  return {
    delivery,
    // The RESOLVED address, not the row's fromSessionId: a caller that reads this
    // back must see where its answer actually went.
    targetSessionId: originSid,
    targetTitle: origin.title ?? null,
    ...(origin.taskId ? { targetTaskId: origin.taskId } : {}),
    // The "target" of a reply is the asker it routed back to.
    target: {
      handle: sessionHandle(origin.title, originSid),
      sessionId: originSid,
      ...(origin.taskId ? { taskId: origin.taskId } : {}),
    },
    repliedTo: id,
    ...(onward ? { answeredFor: onward.chain.map((r) => r.id) } : {}),
    ...(sameAs ? { sameAnswerAs: sameAs } : {}),
    ...(messageId ? { messageId } : {}),
  };
}
