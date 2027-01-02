/**
 * An Org node's Threads: the user's own requests to Main, a VP or a lead, one thread per subject
 * (core/org/threads-model.ts). Walnut files each message he sends there (core/org/thread-capture.ts);
 * the node and the user both change them here, the same way: every action open to a person is
 * open to an agent too.
 *
 *   GET   /api/v1/tasks/:id/threads[?open=1|closed=1][&limit=N][&answer_max=N][&known=<digest>]
 *                                                        (`known`, opt-in: the same bytes as the client holds answer { unchanged: true, digest },
 *                                                          else the answer with `digest` first: threads-known-digest.ts;
 *                                                          with `&delta=1` only the threads that changed, and with `&each=1` a fact they all carry once: threads-delta-answer.ts)
 *                                                          (`rows=lean|whole`, opt-in: one page of it, cut here: threads-page-answer.ts)
 *                                                        { task_id, threads, closed_count, shown_count }  (with threads_layers on, each
 *                                                          thread under a parent carries `parent` { id, title, named }; open first; each message with
 *                                                          the node's answer, read from its chat in the background; each thread's
 *                                                          `shown` is his view's rule over all of them; 503 primary_only on every replica, but a host's own
 *                                                          call while the leader is away, read from its copy with `copy` { as_of }: threads-copy-read.ts;
 *                                                          a merge's record or a move's pointer with no words of its own carries `went`,
 *                                                          additive: the few words of the thread it went into, for its head line, thread-went-words.ts)
 *   GET   /api/v1/tasks/:id/threads/:thread                { task_id, thread }  (one thread whole, its `shown` as above; reading marks nothing)
 *   POST  /api/v1/tasks/:id/threads/:thread/shown          { messages: [tm-…] } -> { seen }: the node was shown these replies of his whole (thread_get)
 *   POST  /api/v1/tasks/:id/threads/:thread/request-count  { request, as PATCH takes it, or requests: a list, one call each } -> { before, after, also, refused }: what that would make of the card, counted; nothing is written
 *   POST  /api/v1/tasks/:id/threads                        { text, images?, imageRefs?, thread?, ask_id?, key? } -> file one of his messages
 *                                                          (`pressed_ago`, ms, additive, here and on PATCH: his page kept it while Walnut was away; 409 thread_changed when the card moved on since: core/org/held-press.ts)
 *   PATCH /api/v1/tasks/:id/threads/:thread                { title?, ask?, state?, user_kind?, user_kind_why?, user_kind_words?, user_kind_about?, ask_owner?, reply?, options?, tasks?, add_tasks?, drop_tasks?, known?, close?, user_words?, close_why?, reopen?, snooze?, watch?, watch_at?, merge_into?, branch_of?, branch_name? }
 *                                                          (request: { in: "#18", title, about? } or a list of them titles his Requests and moves nothing else, as far as it can be done:
 *                                                          `request_done` says each; messages: ["#12"] puts those of his in it, with no `in` in a new one: core/org/request-call.ts)
 *                                                          (branch_of: the thread or named parent it branched from, "" takes it out: core/org/thread-layers.ts)
 *                                                          (merge_into a thread on a task above or below this one that keeps Threads: this
 *                                                          thread moves there and is merged there, `merged_on` names that task)
 *                                                          (left_open, a session's merge_into of a thread it wrote on needs it: what the merged thread leaves open, or "none";
 *                                                          written on the kept thread, core/org/thread-merge-left.ts)
 *   POST  /api/v1/tasks/:id/threads/open                   { title, text, from, ref?, state?, reply?, options?, user_kind?, user_kind_why?, user_kind_words?, user_kind_about?, separate_reason?, tasks? } -> the node opens one itself (from "chat" with { title, tldr, description, into?, separate_reason? }: on a node with open threads the first call answers listed + open_threads and opens nothing; into puts his messages of this turn on that open thread; core/org/thread-explicit-open.ts); never refused for resembling another thread by its words: open_threads lists its other open ones and those of its tasks, same_matter says how to join one; 422 bad_input for state answered without reply (core/org/thread-answered-readable.ts), except the drain's replay of a held open, which opens working and answers nothing_to_read (core/offline-merge/held-replay-mark.ts)
 *                                                          (`options`: with needs, the choices he clicks, [{ id?, label, detail?, recommended? }], 1 to 5;
 *                                                          none: he answers in words)
 *   POST  /api/v1/tasks/:id/threads/:thread/split          { message, keep_open?, merge_into?, request? } -> that message becomes its own thread
 *                                                          (request: true, its whole request with its follow-ups, a sub-thread under this
 *                                                          one that stays open; 409 first_request for the request that opened it,
 *                                                          409 with threads_layers off (nothing moves): core/org/thread-branch-out.ts;
 *                                                          `sendCapabilities` on /api/config lists thread-branch-v1 where it is known)
 *                                                          (within: 'apart' keeps it in the thread, a Request of its own again, 'back' undoes it: request-apart.ts)
 *                                                          (201), or with merge_into goes straight into that open thread (200,
 *                                                          `merged_into`); `from_closed` when the source closed with it (nothing
 *                                                          was left open on it), which keep_open: true prevents
 *   POST  /api/v1/tasks/:id/threads/:thread/move           { to, why? } -> it goes to another node's Threads with its work
 *                                                          (core/org/thread-follow.ts): `to` a node, a task in its team, a project or a VP's name
 *   POST  /api/v1/tasks/:id/threads/:thread/undo           { kind, at, thread? } -> one change an agent or Walnut made to it taken back
 *                                                          (core/org/thread-change-undo.ts): `kind` merge, split, take, move, group or out, and
 *                                                          `at` (with `thread`, the other thread) as the list's `undoable` names it; 409 undo_gone
 *                                                          when it is not one of those now, in a sentence for a person
 *   PUT   /api/v1/tasks/:id/threads/:thread/follow-ups/:messageId -> the message with that id, relayed
 *                                                          by the companion, is his Follow up in this thread
 *
 * Under the experiment threads_pop_up (core/org/thread-popup.ts) a node's list also holds the threads
 * of tasks below it that wait on him, after its own, each with `owner`, `can_answer_now` and
 * `ask_id`, and counted in `shown_count`; a thread read, written or answered here that lives on a
 * task below (or moved on) is that one record: his reply (POST with `thread`, optional `ask_id`)
 * is filed there and goes to its owner (core/org/thread-reply.ts), answering `owner` and `delivery`.
 *
 * Every thread read here carries `askedIn` when a task already asks him its decision (projected,
 * never stored: core/org/thread-task-ask.ts), so `shown`, the counts and a client agree. A thread
 * he acknowledged (core/org/thread-known.ts) carries `ackedAt`, once placed `ackPlaced`
 * { to: working | waiting | closed, by: node | walnut, at, why? } (stored), and `awaits`, what holds
 * it: { tasks: [{ id, title, what?, waitingOn?, until? }], replies, letter } (projected; all additive).
 * PATCH takes the node's `place` and `place_why` on one (core/org/thread-ack.ts checkPlace).
 *
 * Under the experiment ask_threads (core/org/ask-threads.ts) a task that keeps no Threads of its own
 * is served only the threads Walnut opened for its questions (`askThread`): GET lists only those, GET
 * of one reads one of them, POST files his words only on one of them (with `thread`), and POST open
 * with state needs stores its ask as the task's report and answers the thread opened for it (any
 * other state 409 threads_off). A session of a task that keeps no Threads also reads and writes by id a thread
 * another task holds (threadTask: it was handed one). Every other route refuses it as before.
 *
 * The caller comes from `x-walnut-caller-sid`: none = the user, only for his own request (person-caller.ts;
 * any other caller with none is an agent). Writes answer 501 on every replica.
 * The session that wrote a summary or a first post is the caller's own, read from its session
 * record (core/org/thread-caller.ts); a `sid`, `host` or `by` in the body is never read.
 */
import { listedNote } from '../../core/org/thread-listed.js'
import { clause } from '../../utils/format.js';
import { answersAnother, newsSince, pressedAt } from '../../core/org/held-press.js';
import { idOverPlace, placeOf } from '../../core/org/pressed-question.js';
import { answerTo } from '../../core/org/thread-said.js';
import { Router, type NextFunction, type Request, type Response } from 'express'
import { withReadScope } from '../../core/read-scope.js'
import { headOutOfMarkup } from '../../core/text-cut.js'
import type { Task } from '../../core/types.js'
import { log } from '../../logging/index.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { requestNumbers, startsRequest } from '../../lib/card-said-places.js'
import { resolveThreadCaller, type ThreadCaller } from '../../core/org/thread-caller.js'
import { heldAsChat } from '../../core/org/thread-agent-files-switch.js'
import { coversNow } from '../../core/org/thread-keep-one.js'
import { unreadHere } from '../../core/org/unread-here.js'
import { beforeMerge, leftSaid, noteLeft, otherWayWords } from '../../core/org/thread-merge-left.js'
import type { MergeOf } from '../../core/org/merge-message.js'
import { movedAway, ThreadError, THREAD_ID_RE, THREAD_MESSAGE_ID_RE, sortedThreads, type OpenThreadInput, type OrgThread, type ThreadPatch, type ThreadSource, type ThreadState, type ThreadWriter } from '../../core/org/threads-model.js'
import { boxRefOf, drewToOf, pressRefOf, QUESTION_CHANGED } from '../../core/org/box-ref.js'
import { mergedAway, mergedEnd, mergedWords } from '../../core/org/thread-merged-record.js'
import { CHANGE_KINDS, type UndoableChange } from '../../core/org/thread-undoable.js'
import { isLineThreadId, lineThreads } from '../../core/org/line-threads.js'
import { linkNote, linkNotMade } from '../../core/org/thread-task-ask.js'
import { fileThreadMessage, mergeThread, nodeView, openNodeThread, patchThread, readThreads, threadHolder, type AckSkipped, splitThread } from '../../core/org/threads-store.js'
import { keepWent, lastWentFor, wentWordsFor, wordlessRecord, type WentWords } from '../../core/org/thread-went-words.js'
import { nodeThreadsView } from '../../core/org/node-view.js'
import { inItsTree, inTheirTree, layerFields } from '../../core/org/thread-layers-served.js'
import { opTurn, writtenByTurn } from '../../core/org/turn-wrote.js'
import { hisSnoozeNote, snoozeRaisedNote } from '../../core/org/thread-snooze-times.js'
import { snoozeSaid, snoozeStandsNote } from '../../core/org/snooze-said.js'
import { waitNote } from '../../core/org/thread-wait-time.js'
import { resolveThreadAnswers } from '../../core/org/thread-answers.js'
import { answerReplacedInRequests } from '../../core/org/thread-answer-replaced.js'
import { cardHost, cardView, changedForHimAt, holdReplaced, inViewMemo, listedForHim, newViewMemo, sharedAnswers, shownToHim } from '../../core/org/thread-view.js'
import { withResultSince } from '../../core/org/still-waits.js'
import { drawnSummary, type Described } from '../../core/org/thread-reply-view.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { entryInputsFor, threadGroupFields } from '../../core/org/thread-group-fields.js'
import { conversationStatusNow } from '../../core/org/conversation-status-switch.js'
import type { Work5 } from '../../core/org/thread-status5.js'
import { conversationStatusOn, status5Adder, withStatus5Answer, type Status5Field } from '../../core/org/thread-status5-served.js'
import { LIVE_SEND_MS } from '../../core/org/reads-nothing.js'
import { doneForNothing, threadCounts, threadStateOf, backingNode, threadsForHim, workingTaskIds } from '../../core/org/thread-groups.js'
import { followerName, isFollower } from '../../core/server-role.js'
import { body, header, param, resolveTask, RouteError } from './board-v1.js'
import { sendV1Error as sendError } from './v1-control-relay.js'
import { markRuleRefusal } from '../middleware/rule-refusal.js'
import { sendOwnAnswer } from '../middleware/coded-refusal-answer.js'
import { keepsThreads, threadsForEveryTask, threadsLeader, threadsOnNow } from '../../core/org/keeps-threads.js'
import { askThreadsOn, askThreadsServed, holdsAskThreadsOnly, isAskThread } from '../../core/org/ask-threads.js'
import type { ThreadWhere } from '../../core/org/thread-where.js'
import { carriedRows, elsewhereThread, poppedIndex, poppedOne, threadsPopUpOn, threadWhereItLives, watchedBelow, wheresFor } from '../../core/org/thread-popup.js'
import { checkRequestCalls, replyPlaceOn, requestCallOf, requestDone, tryRequestCalls, tryRequestGroups, writeRequestCalls } from '../../core/org/request-call.js'
import { requestResponseNow } from '../../core/org/request-response-switch.js'
import { requestsField } from '../../core/org/requests-served.js'
import { withoutSaidAsk } from '../../core/org/ask-in-words.js'
import { livesOn, namedPlace, refuseMergedWords, threadIdNowOrBelow } from '../../core/org/thread-id-place.js'
import { withKnownAwaits } from '../../core/org/thread-ack.js'
import { shownAskId } from '../../core/org/ask-id-words.js'
import { othersAskNote, sameAsSaid } from '../../core/org/asked-answer.js'
import { callerSidOrOutside } from './changed-by.js'
import type { ReplyTurn } from '../../core/org/thread-question.js'
import { withCallerAnswerBy } from '../../lib/answer-by.js'
import { branchViaOf, WALNUT_WRITER } from '../../core/org/thread-layers-view.js'
import { ACK_ANSWERS_MAX, ackAtValid, parseAckAnswers } from '../../core/org/thread-answer-ack.js'
import { ACK_REPLIES_MAX, parseAckReplies } from '../../core/org/thread-requests.js'
import { withoutOwnMarks } from '../../core/org/thread-own-marks.js'
import { cardStreamNow } from '../../core/org/card-stream-switch.js'
import { turnCardsRead } from '../../core/org/turn-cards-read.js'
import { queuedOnThreads, queuedServed, queuedSessionsOf } from '../../core/org/turn-queued.js'
import { withEarlierAsks } from '../../core/org/ask-earlier.js'
import { drawnTo } from '../../core/org/request-replied.js'
import { onThreads, servedAsking } from '../../core/org/kept-served.js'
import { withLeavesHere } from '../../core/org/leaves-here-served.js'
import { newestWords } from '../../core/org/thread-one-wording.js'
import { saidNewest } from '../../core/org/report-said.js'
import { answerDeltaWhenAsked } from './threads-delta-answer.js'
import { answerUnchangedWhenKnown } from './threads-known-digest.js'
import { fromCopyOr } from './threads-copy-read.js'
import { threadOpened } from './opened-by-caller.js'
import { answerPageWhenAsked, pageAsked } from './threads-page-answer.js'
import { threadsPage } from '../../ops/threads-page.js'
import { putOtherwise } from '../../core/org/which-message.js'

export const orgThreadsV1Router = Router()

/**
 * What every answer of these routes carries. Never a card's `describeWas` (thread-own-marks.ts): it is
 * Walnut's own bookkeeping, and no read carries it, the phone's, the web's and an agent's thread_get
 * and thread_list alike. And a client's read (the web, the phone: no caller session) gets each
 * thread as it is drawn (drawnSummary: the summary without
 * its carried earlier note, the note in its own field) and with its Requests (requestsField); an agent's thread_get and thread_list keep
 * the stored text, and so does every read with the switch off (its cards draw the note inside the
 * summary), and a call the CLI marks as no person's (a script, an agent's job: review round 1 of
 * 2026-12-06, F2).
 */
function shapeAnswer(req: Request, res: Response, work: Work5): void {
  // `known` with `delta=1` (the web's list): what changed since the answer it holds, read off the threads as everything below shaped them.
  answerDeltaWhenAsked(req, res)
  // `rows=lean` (thread_list, an agent's read): the page's threads as rows, made of them as everything below shaped them.
  answerPageWhenAsked(req, res)
  // threads_conversation_status: every thread an answer carries gets its status5, judged once (thread-status5-served.ts), on the copy sent.
  // Kept by the copy it was judged for: the Requests are read off it first (drawnBody), and the answer sends the same.
  const judged = new WeakMap<object, Status5Field>(), first = status5Adder(undefined, work)
  const add = first && ((t: object) => judged.get(t) ?? first(t))
  const sent = res.json.bind(res)
  // A decision it keeps while the agent goes on is served to him as the card asks it (kept-served.ts), judged first as stored. An agent reads what is stored: its own write's receipt says what it wrote.
  const his = !header(req, 'x-walnut-caller-sid')
  // What that decision said before it was put again goes with it (ask-earlier.ts `askEarlier`), for the phone; the web's box reads the same from the messages.
  const asked = (body: unknown) => sent(his ? onThreads(body, (t) => withEarlierAsks(servedAsking(withLeavesHere(t)))) : body)
  const json = add ? (body: unknown) => asked(withStatus5Answer(body, add)) : asked
  const kind = header(req, CALLER_KIND_HEADER)
  const drawn = !header(req, 'x-walnut-caller-sid') && (!kind || kind === 'person')
  // One reply is one text to him, its newest (thread-one-wording.ts): said so before its Requests are made of it and it is judged.
  // And its task's question says what the report said last under it, on a card an older version left with the words before (report-said.ts).
  // How far the card goes (request-replied.ts drawnTo): a client sends it back with what he does on the card, so what came after it stays his to read.
  const worded = (body: unknown) => (his ? onThreads(body, (t) => ({ ...newestWords(saidNewest(t as OrgThread)), drawn_to: drawnTo(t as OrgThread) })) : body)
  res.json = (body: unknown) => json(drawn ? drawnBody(withoutOwnMarks(worded(body)), add, judged) : withoutOwnMarks(worded(body)))
}

/**
 * Every handler runs under the deadline its request carries (lib/answer-by.ts): a card write waits
 * on model reads (the same-ask meaning read), and none of them may run past
 * the moment its caller stops waiting (2026-11-30: three thread_create calls given up at 10 s).
 * A GET is one read (core/read-scope.ts): each threads file and config.yaml it reads is asked
 * about once in it.
 */
export function route(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    const answer = async () => {
      // Who works now, as the groups of this answer read it (never throws).
      shapeAnswer(req, res, conversationStatusNow() && req.params.id ? await entryInputsFor(req.params.id as string) : {})
      await fn(req, res)
    }
    const run = req.method === 'GET' ? () => withReadScope(answer) : answer
    withCallerAnswerBy(req.headers, run).catch((err: unknown) => {
      // A 409 or 422 here is a Threads rule's answer, saying what to write instead (rule-refusal.ts).
      if (err instanceof RouteError || err instanceof ThreadError) markRuleRefusal(res, err.status, err.code)
      if (err instanceof RouteError) return sendError(res, err.status, err.code, err.message, err.extra)
      if (err instanceof ThreadError) return sendError(res, err.status, err.code, err.message)
      if (sendOwnAnswer(req, res, err)) return
      sendError(res, 500, 'internal', err instanceof Error ? err.message : String(err))
    })
  }
}

/** A read's `thread` and each of its `threads` as a client draws them (drawnSummary, withoutSaidAsk, requestsField). Copies only what changes. */
function drawnBody(body: unknown, add: ((t: object) => Status5Field) | null, judged: WeakMap<object, Status5Field>): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const b = body as { thread?: unknown; threads?: unknown }
  const one = (t: unknown) => {
    if (!t || typeof t !== 'object') return t
    const drawn = withoutSaidAsk(typeof (t as Described).reply === 'string' ? drawnSummary(t as Described) : t) as object
    // Its status, judged once: what each Request says is read off it, and the answer sends the same. A thread judged in its tree
    // already (threads_layers: thread-layers-served.ts) carries its own, which the adder leaves as it is: the Requests read that one.
    const own = (drawn as Status5Field).status5, five = own ? undefined : add?.(drawn), named = requestsField(drawn, own ?? five?.status5)
    if (!named.requests && !named.requests_untitled) return drawn
    const out = { ...drawn, ...named }
    if (five) judged.set(out, five)
    return out
  }
  const thread = one(b.thread)
  const threads = Array.isArray(b.threads) ? b.threads.map(one) : b.threads
  if (thread === b.thread && (threads === b.threads || (threads as unknown[]).every((t, i) => t === (b.threads as unknown[])[i]))) return body
  return { ...b, ...(b.thread !== undefined ? { thread } : {}), ...(b.threads !== undefined ? { threads } : {}) }
}

/** A task's lines as threads, only under the experiment task_threads and for a task that is no Org node (an Org node's lines stay its chat's). */
/** The task's own lines as threads, but the ask a stored thread already holds (org/thread-report-ask.ts): never twice. */
function ownLineThreads(task: Task, stored: readonly { closed?: unknown; heldAsk?: { id: string } }[] = []) {
  if (task.org_role || !threadsForEveryTask()) return []
  const held = new Set(stored.filter((t) => !t.closed && t.heldAsk).map((t) => t.heldAsk!.id))
  return lineThreads(task.user_status, task.user_status?.checkedAt ?? task.updated_at ?? new Date().toISOString())
    .filter((t) => !t.line.item || !held.has(t.line.item))
}

export async function nodeTask(req: Request): Promise<Task> {
  return keeperOnly(await resolveTask(param(req.params.id)))
}

/**
 * The task a thread by id is read or changed for. A session's write of a thread another task holds is that task's
 * matter: its own Threads turned off keep no thread of its own, never the one a hand-off told it to write
 * (2026-12-25: such a task was handed a thread and every way to answer on it was refused).
 */
async function threadTask(req: Request): Promise<Task> {
  const task = await resolveTask(param(req.params.id))
  if (!threadsOnNow() || keepsThreads(task) || !header(req, 'x-walnut-caller-sid')) return keeperOnly(task)
  const there = await threadWhereItLives(task.id, threadIdOf(req))
  const holder = there && there.node !== task.id ? there.task ?? (await (await import('../../core/task-manager.js')).listTasksByIds([there.node]))[0] : undefined
  return holder && keepsThreads(holder) ? task : keeperOnly(task)
}

/**
 * The task, or with ask_threads one that keeps no Threads of its own (org/ask-threads.ts): `askOnly`,
 * so the route serves its ask threads alone. Every other route still refuses such a task (nodeTask).
 */
async function nodeOrAskTask(req: Request): Promise<{ task: Task; askOnly: boolean }> {
  const task = await resolveTask(param(req.params.id))
  if (holdsAskThreadsOnly(task, await askThreadsOn())) return { task, askOnly: true }
  return { task: keeperOnly(task), askOnly: false }
}

/** A task that keeps Threads, or the refusal it gets (409 threads_off or not_org_node). */
function keeperOnly(task: Task): Task {
  // He turned them off for this task: say so, and what to do instead (session-context.ts TASK_THREADS_OFF_LINE).
  // A leader too, under threads_modes (keeps-threads.ts: one that keeps them with the switch unread); a router's threads_on is never his switch.
  // Threads are off as a whole (the experiment threads, keeps-threads.ts): nobody keeps them, and no retry changes that.
  if (!threadsOnNow()) {
    throw new RouteError(409, 'threads_off', 'Threads are off in this Walnut (Settings, Experimental, Threads). Answer the user in the chat; nothing keeps threads until he turns them on, so do not retry.')
  }
  if (!keepsThreads(task) && task.threads_on === false && (!task.org_role || threadsLeader(task))) {
    throw new RouteError(409, 'threads_off', `Threads are off for "${task.title}": the user turned them off for it. Answer him in the chat; nothing here keeps threads until he turns them back on, so do not retry.`)
  }
  if (!keepsThreads(task)) {
    throw new RouteError(409, 'not_org_node', 'Only Main, the leads (a VP is a lead) and a task the user turned Threads on for keep Threads.')
  }
  return task
}

/** The writer and its verified session, from the header alone; none is the user only for his own request (changed-by.ts). */
export async function callerOf(req: Request): Promise<ThreadCaller> {
  return resolveThreadCaller(callerSidOrOutside(req))
}


/** When the turn before the one `sid` is in ended, which a question put on a card of `node` is read by (ask-apart.ts newOnCard). Another task's call is of no turn that wrote this report. */
async function turnSince(node: string, by: ThreadWriter, sid: string | undefined): Promise<string | undefined> {
  if (by !== `task:${node}` || !sid) return new Date().toISOString()
  const rec = await (await import('../../core/session-tracker.js')).getSessionByClaudeId(sid).catch(() => null)
  return (await import('../../core/org/reply-card-op.js')).answerBound(sid, rec, Date.now(), true).since
}

/** A new question `patch` puts on card `id`, read against the task's report before the write (apartAhead). */
const toldAhead = async (node: string, id: string, patch: ThreadPatch, by: ThreadWriter, sid: string | undefined): Promise<{ newId?: string; counted?: boolean }> =>
  (patch.decision === 'new' ? (await import('../../core/org/thread-report-ask.js')).apartAhead(node, id, patch, await turnSince(node, by, sid)) : {})

/**
 * `t` as it asks him after `patch`: where that is what its task's report asks too, the report leaves the question to the card in the same call, as
 * after a card line (reply-card-decision.ts). Left to the next status pass, it had two ids till then, and his pick on the card left the report's waiting.
 * `was.counted`: what was read before the write (toldAhead): a status pass since then took the question off the report, and nothing says it after.
 */
async function askedOnce(node: string, t: OrgThread, patch: ThreadPatch, by: ThreadWriter, sid: string | undefined, sameOut: () => void, was: { counted?: boolean } = {}): Promise<OrgThread> {
  if (patch.state !== 'needs' || by === 'human') return t
  const asks = await import('../../core/org/thread-report-ask.js')
  const counted = patch.decision === 'new' && (await asks.keepApartFromCard(node, t.id, await turnSince(node, by, sid)) === 'same' || !!was.counted)
  if (counted) sameOut()
  const taken = await asks.askNowOnThread(node), told = counted && await (await import('../../core/org/ask-explained.js')).explainOnCard(node, null, { counted })
  if (!taken && !told) return t
  return (await readThreads(node)).threads.find((x) => x.id === t.id) ?? t
}

/**
 * The turn of the calling node session whose reply is under way (reply-card.ts replyTurnOf): a merge
 * or a move it makes mid-turn carries his words of that turn, which its reply answers (mergedState).
 * Undefined for him, Walnut, or a caller with no session.
 */
async function callerTurn(req: Request, task: Task, by: ThreadWriter): Promise<ReplyTurn | undefined> {
  const sid = header(req, 'x-walnut-caller-sid')
  // Only the node's own session: another node's or his own merge stays as it was.
  if (!sid || by !== `task:${task.id}`) return undefined
  const { replyTurnOf } = await import('../../core/org/reply-card.js')
  // After a restart the turn starts at the session record's read mark (reply-turn-read.ts).
  const rec = await (await import('../../core/session-tracker.js')).getSessionByClaudeId(sid).catch(() => null)
  // His messages still in its queue are named on it: this turn never read them (core/org/reply-queued.ts fenceTurn).
  return (await import('../../core/org/reply-queued.js')).fencedTurn(replyTurnOf(sid, Date.now(), rec), task.id)
}

async function writerOf(req: Request): Promise<ThreadWriter> {
  return (await callerOf(req)).by
}

function threadIdOf(req: Request): string {
  const id = param(req.params.thread)
  // A task's line (org/line-threads.ts) is no stored thread: it is answered, snoozed and closed
  // as its Action needed item (`line.item`), or it ends with what it waits on.
  if (isLineThreadId(id)) throw new RouteError(409, 'line_thread', `${id} is one of the task's lines, not a stored thread: answer or snooze it as its Action needed item (line.item).`)
  if (!THREAD_ID_RE.test(id)) throw new RouteError(400, 'bad_request', `Not a thread id: ${id}`)
  return id
}

/**
 * The thread the URL names on this node now: an id a merge put under another thread names that
 * thread (threads-model.ts threadIdNow), so a caller that kept the id it was given reaches the
 * subject where it lives; an id that is a live thread of a task below stays that thread's, the card
 * drawn (thread-id-place.ts threadIdNowOrBelow). Every route with `:thread` reads its id here
 * (tests/e2e/thread-id-below-routes-guard.test.ts).
 */
async function threadNowOf(req: Request, taskId: string): Promise<string> {
  return threadIdNowOrBelow(taskId, threadIdOf(req))
}

/** What user_words speak for when they go with one of these: a close, or what he read. Alone, or with the node's own words, they are his answer. */
const WORDS_FOR_OTHER = ['close', 'known', 'ack_answer', 'ack_answers', 'ack_replies', 'covers'] as const
/** What puts words on the card that he has not seen yet: none of it goes in the call that snoozes the card by his own words. */
const WORDS_NEW_TO_HIM = ['reply', 'ask', 'options'] as const

/** `merge_into` as it names a thread on this node now (one on another task of the tree stays as given). */
async function mergeIntoNow(taskId: string, id: string | undefined): Promise<string | undefined> {
  return id === undefined || !THREAD_ID_RE.test(id) ? id : threadIdNowOrBelow(taskId, id)
}

/** `owner` as a request names it: the body's, else the query's (a PUT or a GET has no body). */
function ownerOf(req: Request, b?: Record<string, unknown>): unknown {
  return b?.owner !== undefined ? b.owner : typeof req.query.owner === 'string' ? req.query.owner : undefined
}

function str(b: Record<string, unknown>, k: string): string | undefined {
  const v = b[k]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new RouteError(400, 'bad_request', `${k} must be a string`)
  return v
}

function ids(b: Record<string, unknown>, k: string): string[] | undefined {
  const v = b[k]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new RouteError(400, 'bad_request', `${k} must be a list of task ids`)
  return v as string[]
}

/**
 * No replica keeps Threads of its own (core/server-role.ts isFollower), so none of a task's Threads routes
 * answers there, but a host's own list and one-thread reads from its copy (threads-copy-read.ts). Asked for a list, an empty one read as
 * "no open threads" on the phone while its header counted four (2026-11-06); asked to write, it judged
 * the thread by its own task copy and refused his Acknowledge with a 409, as if a retry could not help
 * (2026-12-25). It says which server could not reach the Mac, before anything else is looked at, and the
 * phone tries again (OrgThreadsStore.readError). With Threads off as a whole the list read says that itself.
 */
export function leaderOnly(req: Request, res: Response, next: NextFunction): void {
  if (!threadsOnNow() && req.method === 'GET' && !req.params.thread && callerSidOrOutside(req) === undefined) return next()
  if (isFollower()) {
    sendError(res, 503, 'primary_only', `${followerName()} could not ${req.method === 'GET' ? 'get the threads from' : 'reach'} your Mac just now.`)
    return
  }
  next()
}

/**
 * The words a wordless record's head line reads, from where it went (thread-went-words.ts), under a
 * deadline: a late or failed read answers the last words computed for each row (lastWentFor), so the
 * line never blinks off. Never rejects, so a caller starts it beside its other reads.
 */
const WENT_DEADLINE_MS = 1_500
function wentRead(node: string, rows: readonly OrgThread[]): Promise<Map<string, WentWords>> {
  if (!rows.some(wordlessRecord)) return Promise.resolve(new Map())
  const fresh = wentWordsFor(node, rows, threadHolder).then((went) => { keepWent(node, rows, went); return went })
  return withDeadline(fresh, WENT_DEADLINE_MS, () => lastWentFor(node, rows)).catch(() => lastWentFor(node, rows))
}

const flag = (v: unknown) => v === '1' || v === 'true'
const positive = (v: unknown) => {
  const n = typeof v === 'string' ? Number(v) : NaN
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/**
 * GET /api/v1/thread-states?ids=a,b,c  { on, states: { [taskId]: { state, id, title } }, more? }
 * What each task's own open threads give it (thread-groups.ts threadStateOf: needs > read >
 * working > waiting; Acknowledged reads waiting), read as his Threads read them (nodeView: a
 * decision a task asks waits here, a result below it carries reads in its thread's place), for a Board card's status while the Brief is off (experiment brief_off). Only the tasks
 * that have threads are read, at most THREAD_STATES_MAX of them (`more`: how many were left out).
 * Off, or for a task with no open thread, nothing: the card keeps its own status.
 */
const THREAD_STATES_MAX = 300
orgThreadsV1Router.get('/thread-states', route(async (req, res) => {
  const { briefOffOn } = await import('../../core/org/brief-off.js')
  if (!(await briefOffOn())) { res.json({ on: false, states: {} }); return }
  const { threadTaskIds } = await import('../../core/org/threads-store.js')
  const nodes = new Set(await threadTaskIds())
  const asked = [...new Set(String(req.query.ids ?? '').split(',').map((x) => x.trim()))].filter((id) => nodes.has(id))
  const ids = asked.slice(0, THREAD_STATES_MAX)
  const tasks = ids.length ? await (await import('../../core/task-manager.js')).listTasks() : []
  // A thread whose task is working is Working, not Waiting (threads_working_by_task): the rule reads the switch itself.
  await (await import('../../core/org/thread-at-work-switch.js')).atWorkSwitchOn()
  const working = workingTaskIds(tasks)
  const now = Date.now()
  const states: Record<string, { state: string; id: string; title: string }> = {}
  // One deadline for the whole read, not one per node.
  await settledFirst(ids)
  for (const id of ids) {
    const file = await readThreads(id).catch(() => null)
    if (!file?.threads.length) continue
    // A result below it carries stands in its own thread's place (thread-subject-pairs.ts): the card reads it as to read.
    // The node's shared view (core/org/node-view.ts): computed once per state of what it reads, for every reader.
    const view = await nodeThreadsView(id, { reader: 'thread-states' })
    const got = threadStateOf([...view.threads, ...view.carried.map((c) => c.thread)], now, working, backingNode(tasks.find((x) => x.id === id)))
    if (got) states[id] = got
  }
  res.json({ on: true, states, ...(asked.length > ids.length ? { more: asked.length - ids.length } : {}) })
}))

/**
 * GET /api/v1/threads-kept  { on, kept }
 * Whether Threads are on as a whole (the experiment threads), and off, how many tasks have threads
 * on disk. Off with some kept is a Walnut that had Threads before they became a switch: where it
 * showed them, the page says they are off and where to turn them on (web ThreadsOffNote). One that
 * never had a thread is told nothing.
 */
const THREADS_KEPT_DEADLINE_MS = 3_000
orgThreadsV1Router.get('/threads-kept', route(async (_req, res) => {
  const on = threadsOnNow()
  if (on) { res.json({ on, kept: 0 }); return }
  // A listing of the store, so under a deadline: a slow one answers none kept (the page then says nothing) and never holds a connection.
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<number>((resolve) => { timer = setTimeout(() => resolve(0), THREADS_KEPT_DEADLINE_MS) })
  const kept = await Promise.race([import('../../core/org/threads-store.js').then((s) => s.threadTaskIds()).then((ids) => ids.length, () => 0), late])
  clearTimeout(timer)
  res.json({ on, kept })
}))

/** The threads of tasks below this one that he watches: what the bar over its Threads keeps beside its own (thread-popup.ts watchedBelow). Enough to name each and light its dot (a phone reads it as a thread, so its messages are there, none); the card is read where it lives. */
orgThreadsV1Router.get('/tasks/:id/threads-watched', leaderOnly, route(async (req, res) => {
  const task = await resolveTask(param(req.params.id))
  const rows = await threadsPopUpOn() ? await watchedBelow(task.id) : []
  res.json({ task_id: task.id, threads: rows.map((t) => ({ id: t.id, title: t.title, state: t.state, latest: t.latest, createdAt: t.createdAt, updatedAt: t.updatedAt, messages: [], owner: t.owner, watched: t.watched })) })
}))

orgThreadsV1Router.get('/tasks/:id/threads', fromCopyOr(leaderOnly), route(async (req, res) => {
  // `?known=`: the same bytes as the answer the client holds come back as `{ unchanged, digest }` (threads-known-digest.ts).
  answerUnchangedWhenKnown(req, res)
  // `rows`: one page, cut below over the finished list; null for the web, the phone and any read that names none.
  const asked = pageAsked(req)
  // Threads are off as a whole (the experiment threads): a person's own client that still shows a
  // node's Threads (a phone app or a page from before the switch) reads none, never an error. A
  // session is told they are off (keeperOnly's 409), so it stops asking.
  if (!threadsOnNow() && callerSidOrOutside(req) === undefined) {
    await resolveTask(param(req.params.id))
    res.json({ threads: [], shown_count: threadCounts([], Date.now()).shown, closed_count: 0, off: true })
    return
  }
  const { task, askOnly } = await nodeOrAskTask(req)
  // A task that keeps no Threads of its own: only the threads opened for its questions (org/ask-threads.ts).
  // A list read changes nothing of his replies on their way: it shows a line of each (ownerSees).
  await settledFirst([task.id])
  const f = await readThreads(task.id)
  const file = askOnly ? { ...f, threads: askThreadsServed(task, f.threads, true) } : f
  // `awaits` on each thread he acknowledged (core/org/thread-ack.ts): what holds it, for its card.
  // threads_pop_up: the results of tasks below on the subjects of its own threads come with it (nodeView `carried`).
  // The node's shared view (core/org/node-view.ts); a task that keeps no Threads reads only the threads
  // opened for its questions, a list that is no node's stored one, computed for this read.
  const view = askOnly ? await nodeView(task.id, sortedThreads(file.threads)) : await nodeThreadsView(task.id, { reader: 'web' })
  const all = await withKnownAwaits(view.threads)
  const shared = sharedAnswers(all)
  const now = Date.now()
  const open = flag(req.query.open)
  const closedOnly = !open && flag(req.query.closed)
  let threads = all.filter((t) => (open ? !t.closed : closedOnly ? !!t.closed : true))
  // His chat Walnut holds while a turn runs (`chatOnly`) is no thread a session may list and take over
  // (QA 2026-12-18: a session found one by thread_list and titled it): it opens one with thread_create.
  // His own client still reads them all.
  if (callerSidOrOutside(req) !== undefined) threads = threads.filter((t) => !heldAsChat(t))
  const limit = asked ? undefined : positive(req.query.limit)
  if (limit !== undefined) threads = threads.slice(0, limit)
  // A merge's record and a move's pointer keep no words: `went`, the words of the thread each went into, for its head line
  // (thread-went-words.ts). Started here, beside the reads below, so it adds no time of its own.
  const wentP = wentRead(task.id, threads)
  // `answer_max`: each answer he already reacted to cut to that many characters (`clipped`), so a
  // phone's read fits what the companion carries back from the Mac; an answer his card shows (not
  // reacted to yet) stays whole, and `GET .../threads/:thread` gives one thread whole.
  const answerMax = positive(req.query.answer_max)
  const popUp = !closedOnly && !askOnly && await threadsPopUpOn()
  const popped = popUp ? (await poppedIndex({ onlyViewer: task.id, answerable: true, reader: 'above-list' })).byViewer.get(task.id) ?? [] : []
  const listedBelow = popUp && view.carried.length ? [...popped, ...await carriedRows(view.carried, popped, { answerable: true })] : popped
  const below = listedBelow
  // Judged over ALL the node's threads and the ones below (an answer shared with a closed thread
  // counts). `shown`: his list holds it (thread-view.ts listedForHim). `counted`: it waits on him
  // (thread-groups.ts threadsForHim), the rule `user_status.threads` and `shown_count` count by, so
  // a client's count of its list (the phone's Threads tab) is the badge's. Both additive.
  // The view work of this read, each thread's once (thread-view.ts inViewMemo): synchronous, on threads no one writes in place.
  const vm = newViewMemo()
  const forHim = new Set<unknown>(inViewMemo(vm, () => threadsForHim([...all, ...below], now)))
  // threads_working_by_task: each thread says its group and whether a task of it works (thread-group-fields.ts); absent with the switch off.
  const groupOf = await threadGroupFields(task, now)
  const listedSet = groupOf ? new Set<unknown>(inViewMemo(vm, () => listedForHim([...all, ...below], now))) : null
  // A merged record's link goes to where its thread lives now, through every merge since (thread-merged-record.ts mergedEnd).
  const byId = new Map([...all, ...below].map((t) => [t.id, t] as const))
  // What an agent or Walnut did to a thread that he can take back (core/org/thread-undoable.ts), by row: a task's below is read with its own records.
  const undoable = await undoableRows(f.threads, all, below, now)
  const fieldsOf = (t: OrgThread, isBelow = false) => {
    // `changedAt`: when its content last changed for him (thread-view.ts changedForHimAt), the key every list orders by, newest first. Additive.
    const fields = { ...(groupOf ? groupOf(t, listedSet!.has(t), shared) : {}), changedAt: changedForHimAt(t), ...whereField(whereAt(t)), ...(t.mergedInto ? { mergedInto: mergedEnd(t, byId) } : {}), ...(undoable.has(t) ? { undoable: undoable.get(t) } : {}) }
    // What a merged record keeps for a split back (thread-merged-record.ts MergeKept: the merged thread's own words) stays on the server.
    return 'mergeKept' in t ? { ...fields, mergeKept: undefined } : fields
  }
  // `where`: the VP, the project and the leader of its work (org/thread-where.ts), what the filter over the list offers. Additive.
  const whereAt = await wheresFor(task.id)
  const layers = await layerFields(task.id, all, now, threads.map((t) => t.id))
  // threads_card_stream: the node's turn ends whose card lines are written, by session (org/turn-cards-read.ts).
  const cardsRead = cardStreamNow() ? turnCardsRead(task.id) : undefined
  // threads_card_stream: his messages each session's running turn does not answer, so the live words go to the one it took (org/turn-queued.ts).
  const queued = cardStreamNow() ? await queuedOnThreads(threads, queuedSessionsOf(task, cardsRead)) : undefined
  // A list the pages were not told (it moved with no queue fact) is told to them all, in order.
  if (cardStreamNow()) queuedServed(task.id, queued, threads.map((t) => t.id))
  // The phone reads the one-card switch off each thread (org/one-card.ts): its buttons, no
  // Acknowledge while it waits on him, and To read. Additive; absent means off. Set on each row as it
  // is made, the last field, where a copy of every row would put it, without the cost of that copy on each read.
  const { oneCardOn } = await import('../../core/org/one-card.js')
  const oneCardField = await oneCardOn() ? { one_card: true as const } : {}
  const went = await wentP
  const out = inViewMemo(vm, () => [
    ...threads.map((t) => ({
      ...layers?.get(t.id),
      ...markShared(answerMax === undefined ? t : clipAnswers(t, shared, answerMax), shared, t),
      // A done thread (thread-done-kind.ts) counts for nothing, so a client that lists by `shown` (the
      // phone groups by state and has no Done group of its own) lists it out of his open cards too:
      // its count and its list agree. The web draws it in its own group from the thread itself.
      shown: shownToHim(t, shared, now) && !doneForNothing(t),
      counted: forHim.has(t),
      ...fieldsOf(t),
      ...(cardsRead ? { cards_read: cardsRead } : {}),
      ...(queued?.has(t.id) ? { queued: queued.get(t.id) } : {}),
      ...oneCardField,
      ...(went.has(t.id) ? { went: went.get(t.id) } : {}),
    })),
    // `lines=1`: a task's own lines, each a thread of its own (org/line-threads.ts), after the
    // stored ones and outside `limit`. Only a client that renders them asks (an older one would
    // offer a stored thread's buttons on them); counted where they already are (its status and
    // Action needed), never in shown_count.
    // threads_pop_up: what waits on him below this node, the owner's own records, outside `limit`.
    ...below.map((t) => ({ ...withResultSince((answerMax === undefined ? t : withoutWhole(t)), t), ...replyOfField(t), shown: true, counted: forHim.has(t), ...fieldsOf(t, true), ...oneCardField })),
    ...(closedOnly || askOnly || !flag(req.query.lines) ? [] : ownLineThreads(task, all)).map((t) => ({ ...(answerMax === undefined ? t : withoutWhole(t)), shown: true, ...oneCardField })),
  ])
  // Answers still missing are read from the node's chat meanwhile; a kept one says so (org-threads:changed).
  if (!isFollower()) void resolveThreadAnswers(task.id)
  const answer = {
    task_id: task.id, title: task.title, threads: out,
    closed_count: file.threads.filter((t) => !!t.closed).length,
    shown_count: inViewMemo(vm, () => threadCounts([...all, ...below], now)).shown,
  }
  res.json(asked ? threadsPage(answer, asked) : answer)
}))

const whereField = (where: ThreadWhere | undefined) => (where ? { where } : {})

/** Each listed thread's changes he can take back, by the records as stored (`stored`: this node's own), as the Undo reads them; none on most, so most rows carry no field. */
async function undoableRows(stored: readonly OrgThread[], all: readonly OrgThread[], below: ReadonlyArray<OrgThread & { owner?: { task_id: string } }>, now: number): Promise<Map<OrgThread, UndoableChange[]>> {
  const { undoableOf } = await import('../../core/org/thread-change-undo.js')
  const out = new Map<OrgThread, UndoableChange[]>()
  const add = async (records: readonly OrgThread[], rows: readonly OrgThread[]) => {
    const found = await undoableOf(records, rows, now)
    for (const t of rows) { const c = found.get(t.id); if (c) out.set(t, c) }
  }
  await add(stored, all)
  const byOwner = new Map<string, OrgThread[]>()
  for (const t of below) if (t.owner && (t.was?.length || t.splitFrom || t.tookIn || t.movedFrom || t.branchOf || t.branchBefore)) byOwner.set(t.owner.task_id, [...(byOwner.get(t.owner.task_id) ?? []), t])
  for (const [node, rows] of byOwner) await add((await readThreads(node)).threads, rows)
  return out
}

/**
 * An answer's text cut to about `max` characters for a list read: by code point (a cut inside an
 * emoji's surrogate pair is JSON a phone cannot decode, and the whole read failed), backed off out
 * of a tag or a code fence it would split, and to a space when one is near.
 */
export function clipAnswerText(text: string, max: number): string {
  const points = Array.from(text)
  if (points.length <= max) return text
  let head = headOutOfMarkup(points.slice(0, max).join(''))
  const space = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'))
  if (space > head.length / 2) head = head.slice(0, space)
  return `${head.trimEnd()}\u2026`
}

/** A read that cuts answers (the phone's) draws `reply`, the reply's bounded head: its whole stays home, on every row it lists. */
function withoutWhole<T extends { replyWhole?: string; reportSaid?: unknown; reportAsk?: { explained?: string } }>(t: T): Omit<T, 'replyWhole' | 'reportSaid'> {
  const { replyWhole: _whole, reportSaid: _parts, ...head } = t
  // What its report says under its question is in the held ask it is served with.
  if (head.reportAsk?.explained !== undefined) { const { explained: _said, ...place } = head.reportAsk; return { ...head, reportAsk: place } }
  return head
}

function clipAnswers(t: OrgThread, shared: ReadonlySet<string>, max: number): OrgThread {
  // The answer that is the card's description is on the card too, whole.
  const card = cardView(t, shared, { reply: true })
  // The answer the summary is (summaryHost, holding words included) is never cut: a client that reads
  // a cut copy would draw the summary beside it as words of its own (2026-12-05, the phone).
  const host = cardHost(t)
  const onCard = new Set([...card.unread, ...(card.summary.exchange ? [card.summary.exchange] : []), ...(host ? [host] : [])].flatMap((x) => x.messages.map((m) => m.id)))
  return {
    ...withoutWhole(t),
    messages: t.messages.map((m) => (m.answer && !onCard.has(m.id) && Array.from(answerTo(m)!.text).length > max
      ? { ...m, answer: { ...putOtherwise(m.answer, clipAnswerText(answerTo(m)!.text, max)), clipped: true as const } }
      : m)),
  }
}

/** Each message whose answer is one reply shared with another thread says so (`shared`), judged
 *  over all of them: a client that reads part of the list, or cut answers, cannot tell by itself. */
function markShared(t: OrgThread, shared: ReadonlySet<string>, whole: OrgThread = t): OrgThread & { reply_of?: string } {
  const replyOf = replyOfFor(whole)
  const replaced = replacedHolds(whole)
  const marks = (m: OrgThread['messages'][number]) => shared.has(m.id) || replaced.has(m.id)
  const marked = withResultSince(!t.messages.some(marks) ? t : { ...t, messages: t.messages.map((m) => (marks(m) ? { ...m, ...(shared.has(m.id) ? { shared: true as const } : {}), ...(replaced.has(m.id) ? { hold_replaced: true as const } : {}) } : m)) }, whole)
  return replyOf ? { ...marked, reply_of: replyOf } : marked
}

/**
 * `hold_replaced` (additive, 2026-12-06): his messages whose holding words (or hand-off row) a later
 * result on the thread replaced (thread-answer-facts.ts holdReplaced), or, with the reply as the card in
 * force, whose answer the node corrected since (thread-answer-replaced.ts answerReplacedInRequests,
 * 2026-12-10: the phone drew such an answer as a box of its own beside the correction), judged here
 * on the whole thread, as thread-view.ts exchangesOf reads both: a client reads them as answered
 * history, never as "No answer yet" nor as an answer to read, with no rule of its own. The
 * record's reading, never the told one: the phone reads these as known (read), and the told fact must
 * change nothing unread. What he is told still waits travels apart, as `result_since` (additive,
 * 2026-12-10: core/org/still-waits.ts withResultSince, judged here on the whole thread too).
 */
function replacedHolds(t: OrgThread): ReadonlySet<string> {
  // A corrected answer that is holding words keeps its question owed on the server (heldOpen reads
  // holdReplaced alone), and the phone reads the mark as "no longer owed" too: only a real answer
  // takes it, so the two read the card alike (review of 2026-12-10).
  const ids = t.messages.filter((m) => holdReplaced(t, m) || (m.answer?.interim !== true && answerReplacedInRequests(t, m))).map((m) => m.id)
  return ids.length ? new Set(ids) : NO_IDS
}
const NO_IDS: ReadonlySet<string> = new Set()

/** How long a read waits, in all, for the hand-offs' settles to be written before it answers as it stands. */
const SETTLE_READ_MS = 1500
/** Nodes read against the request records at once. */
const SETTLE_AT_ONCE = 4
/** When each node's settle check last started (settledFirst): the longest ago go first. */
const settleStartedAt = new Map<string, number>()

/**
 * A handed question whose requests were all settled, with a result since, is answered before it is
 * read (core/org/thread-handed-settle.ts): once per version of each node's threads, the nodes a few
 * at a time, all within ONE deadline for the read. Past it the read answers with what is stored, and
 * no node not yet started is started: a later read picks the rest up, the nodes checked longest ago
 * first, so on a busy server the end of a long list is not always the part left out.
 */
async function settledFirst(taskIds: readonly string[]): Promise<void> {
  // A host's copy is only read: the leader settles its threads.
  if (!taskIds.length || isFollower()) return
  const { settleHandedHolds } = await import('../../core/org/thread-handed-settle.js')
  const queue = [...taskIds].sort((a, b) => (settleStartedAt.get(a) ?? 0) - (settleStartedAt.get(b) ?? 0))
  let late = false
  const next = (): string => { const id = queue.shift()!; settleStartedAt.delete(id); settleStartedAt.set(id, Date.now()); if (settleStartedAt.size > 2000) settleStartedAt.delete(settleStartedAt.keys().next().value!); return id }
  const worker = async (): Promise<void> => { while (!late && queue.length) await settleHandedHolds(next()) }
  const all = Promise.all(Array.from({ length: Math.min(SETTLE_AT_ONCE, queue.length) }, worker)).then(() => true)
  await withDeadline(all, SETTLE_READ_MS, () => { late = true; return false })
}

/**
 * `reply_of` (additive, 2026-12-05): the id of his first message of the exchange whose answer the
 * summary is, judged here on the whole texts, so a client never decides it by comparing the copies a
 * cut read carries: that answer and the summary are one entry, drawn once. Absent when the summary is
 * words of its own.
 */
function replyOfFor(t: OrgThread): string | undefined {
  return cardHost(t)?.messages[0]?.id
}

const replyOfField = (t: OrgThread): { reply_of?: string } => { const id = replyOfFor(t); return id ? { reply_of: id } : {} }

/** One thread whole: what a phone opens a thread's Conversation with after a cut list read. */
/** `?unread=1`: what he has not read on the thread, whole, and the `covers` that settles it (core/org/unread-here.ts). */
const unreadField = (req: Request, t: OrgThread): { unread_here?: ReturnType<typeof unreadHere> & { covers: string } } => {
  if (req.query.unread !== '1') return {}
  const now = Date.now()
  return { unread_here: { ...unreadHere(t, now), covers: coversNow(t, now) } }
}

orgThreadsV1Router.get('/tasks/:id/threads/:thread', threadOpened, fromCopyOr(leaderOnly), route(async (req, res) => {
  const asked = await resolveTask(param(req.params.id))
  const raw = param(req.params.thread)
  // A task that keeps no Threads of its own is served a thread opened for its question, and one another task holds.
  const askOnly = holdsAskThreadsOnly(asked, await askThreadsOn()) && (await readThreads(asked.id)).threads.some((t) => t.id === raw && isAskThread(t))
  const task = askOnly ? asked : isLineThreadId(raw) ? keeperOnly(asked) : await threadTask(req)
  if (isLineThreadId(raw)) {
    const line = ownLineThreads(task, (await nodeThreadsView(task.id, { reader: 'web' })).threads).find((t) => t.id === raw)
    if (!line) throw new RouteError(404, 'no_thread', `No line ${raw} on this task now.`)
    res.json({ task_id: task.id, thread: { ...line, shown: true } })
    return
  }
  const named = askOnly ? undefined : await namedPlace(task.id, threadIdOf(req), ownerOf(req))
  const id = named ? raw : await threadNowOf(req, task.id)
  await settledFirst([task.id])
  // A merged thread's id reads the thread it went into, with what happened to it (core/org/thread-merged-record.ts):
  // its record here, or the pointer a merge on another task of the tree left (thread-tree-merge.ts).
  const record = (await readThreads(task.id)).threads.find((t) => t.id === raw && mergedAway(t))
  const mergedFrom = record?.mergedInto ? { merged_from: { id: raw, into: record.mergedInto, words: mergedWords(record) } } : {}
  const view = await nodeThreadsView(task.id, { reader: 'web' })
  const all = await withKnownAwaits(view.threads)
  const thread = named ? undefined : all.find((t) => t.id === id)
  if (!thread || movedAway(thread) || mergedAway(thread)) {
    // A task's thread below, or one that moved on (threads_pop_up): the one record, read where it lives,
    // with the thread of this node whose subject it carries, as the list reads it. A merge's record here
    // by the same id is not it (thread-popup.ts elsewhereThread).
    // A session reads any thread it may write (threadTask), but not the emptied record a merge left where the thread
    // went: its answer is what became of it (merged_from).
    const there = named ?? (named === null ? null : header(req, 'x-walnut-caller-sid') && !record ? await threadWhereItLives(task.id, id) : await elsewhereThread(task.id, id))
    if (there) {
      const carries = view.carried.find((c) => c.thread.id === id)?.carries
      const one = { ...await poppedOne(there), ...(carries ? { carries } : {}) }
      const groupOne = await threadGroupFields(task, Date.now())
      const listedOne = () => listedForHim([one]).includes(one)
      // merged_from only when the id was read as the thread it went into: a card below by that id is its own thread.
      res.json({ task_id: task.id, ...(id !== raw ? mergedFrom : {}), thread: { ...one, ...replyOfField(one), shown: shownToHim(one, sharedAnswers([one]), Date.now()), counted: threadsForHim([one]).includes(one), ...unreadField(req, one), ...(groupOne ? groupOne(one, listedOne()) : {}) } })
      return
    }
    if (!thread) throw new RouteError(404, 'no_thread', `No thread ${id} on this node.`)
  }
  // Its `went` (a wordless record's words from where it went), read beside the rest.
  const wentP = wentRead(task.id, [thread])
  const shared = sharedAnswers(all)
  const layers = await layerFields(task.id, all, undefined, [thread.id])
  const now = Date.now()
  const groupOf = await threadGroupFields(task, now)
  const listedOne = () => listedForHim(all, now).includes(thread)
  const went = (await wentP).get(thread.id)
  res.json({ task_id: task.id, ...mergedFrom, thread: { ...layers?.get(thread.id), ...markShared(thread, shared), shown: shownToHim(thread, shared, now), counted: threadsForHim(all).includes(thread), ...unreadField(req, thread), ...(groupOf ? groupOf(thread, listedOne(), shared) : {}), ...(went ? { went } : {}) } })
}))

/**
 * What an agent's words do on a card that asks him (an answer in his name that he never gave would act for him): with
 * `answers`, and words Walnut finds in a message he wrote after it was asked, that message answers it (`answered`, nothing
 * else filed); else they are filed beside it as the agent's, and `words` tells the agent so and which field ends it.
 * Nothing on a card that asks him nothing.
 */
async function agentAnswer(viewer: string, node: string, id: string, text: string, answers: boolean): Promise<{ answered?: OrgThread; words?: string }> {
  const t = (await readThreads(node)).threads.find((x) => x.id === id)
  const asks = !!t && (await import('../../core/org/undecided.js')).asksDecision(t)
  if (answers) {
    const no = await (await import('../../core/org/answer-said.js')).answerSaid(node, id, text, { writer: viewer })
    if (!no) return { answered: (await readThreads(node)).threads.find((x) => x.id === id)! }
    return { words: no.none ? `Filed; it answered nothing: ${clause(no.why)}.` : `Filed beside the decision, which still asks him: ${clause(no.why)}.` }
  }
  return asks ? { words: `Filed beside the decision, which still asks him: your words answer it only with answers: true, when they quote a message he wrote after it was asked.` } : {}
}

orgThreadsV1Router.post('/tasks/:id/threads', leaderOnly, route(async (req, res) => {
  const { task, askOnly } = await nodeOrAskTask(req)
  const b = body(req)
  const text = str(b, 'text') ?? ''
  // Pictures: saved paths (a session's import), or his own uploads (`imageRefs`, the web) and inline
  // pictures (`images` as { data, mediaType }), saved here as every answer box's are (answer-pictures.ts).
  const images = [
    ...(Array.isArray(b.images) ? (b.images as unknown[]).filter((x): x is string => typeof x === 'string') : []),
    ...(await savedPicturePaths(b)),
  ]
  if (!text.trim() && !images.length) throw new RouteError(400, 'bad_request', 'text (the user\'s words) is required')
  const thread = str(b, 'thread')
  if (thread && !THREAD_ID_RE.test(thread)) throw new RouteError(400, 'bad_request', `Not a thread id: ${thread}`)
  // A task that keeps no Threads of its own files his words only on a thread opened for its question.
  if (askOnly && !(thread && (await readThreads(task.id)).threads.some((t) => t.id === thread && isAskThread(t) && !t.closed))) keeperOnly(task)
  const at = str(b, 'at')
  // Kept by his page while Walnut was away (`pressed_ago`): said when he said it, so what came since is still his to read.
  const person = (await writerOf(req)) === 'human', pressed = person ? pressedAt(b.pressed_ago) : undefined
  const atIso = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : pressed ?? new Date().toISOString()
  // His reply on a task's thread below: filed on that one record and sent to its owner (core/org/thread-reply.ts).
  // `owner`: the task whose card he typed in (namedPlace); else the one record below, as before.
  const named = thread && !askOnly ? await namedPlace(task.id, thread, b.owner) : undefined
  const there = named !== undefined ? named : thread && !askOnly ? await elsewhereThread(task.id, thread) : null
  // His late answer to a question this thread asks no more is no answer to the one it asks now (core/org/held-press.ts).
  const late = thread ? pressed : undefined
  const place = person ? boxRefOf(b.threadRe, b.threadReAt, b.threadReplies, b.threadReply) : undefined
  if (late) {
    const now = (await readThreads(there?.node ?? task.id)).threads.find((t) => t.id === thread), key = str(b, 'key'), ask = str(b, 'ask_id'), pick = str(b, 'threadPick'), press = ask ? { ask, ...(pick !== undefined ? { pick } : {}) } : undefined
    if (now && (!place || idOverPlace(now, press, placeOf(place))) && !(key && now.messages.some((m) => m.key === key)) && answersAnother(now, late, text, press)) throw new ThreadError('thread_changed', 409, QUESTION_CHANGED)
  }
  // His Acknowledge of a question he has answered, or one asked in other words since his card drew it (`threadSaw`), closes nothing, and an option that question never offered picks nothing.
  const unasked = thread ? await (await import('../../core/org/held-send.js')).sendRefused({ taskId: there?.node ?? task.id, threadId: thread, text, press: pressRefOf(b.ask_id, b.threadPick, undefined, b.threadSaw), box: boxRefOf(b.threadRe, b.threadReAt, b.threadReplies, b.threadReply), key: str(b, 'key') }) : undefined
  if (unasked) throw new ThreadError('thread_changed', 409, unasked)
  if (there) {
    const { replyOnThread } = await import('../../core/org/thread-reply.js')
    const by = await writerOf(req)
    // An agent's words answer the decision there only when it says so and Walnut finds them in what he wrote (core/org/answer-said.ts);
    // else they stand beside it, and it still asks him.
    const beside = by === 'human' ? undefined : await agentAnswer(task.id, there.node, thread!, text, b.answers === true)
    if (beside?.answered) {
      res.json({ task_id: task.id, thread: await inItsTree(there.node, beside.answered), created: false, duplicate: true })
      return
    }
    // A reply whose own time is older than its arrival by more than LIVE_SEND_MS was held on the way: his card may be older than the thread (core/org/reads-nothing.ts sentLive).
    const notLive = Date.now() - Date.parse(atIso) > LIVE_SEND_MS
    // `threadRe`, `threadReAt` (additive): the box of the card he typed in (core/org/box-ref.ts): his words follow that box and never answer the decision.
    // `threadReplies`: the decision whose pick he changes, his alone to change (core/org/thread-repick.ts). `threadReply`: the id of the one reply he pressed Reply on.
    const box = boxRefOf(b.threadRe, b.threadReAt, by === 'human' ? b.threadReplies : undefined, by === 'human' ? b.threadReply : undefined, b.threadDrewTo)
    // How far his card went, with a box or a press on an option (`threadDrewTo`, additive).
    const { drewTo } = drewToOf(b.threadDrewTo);
    const boxed = box ? await (await import('../../core/org/thread-capture.js')).boxFields({ threadId: thread!, box, ...(notLive ? { fileOnly: true } : {}) }) : {}
    const r = await replyOnThread({ viewer: task.id, node: there.node, threadId: thread!, text, images, by, at: atIso, ...(notLive ? { notLive: true as const } : {}), ...boxed, ...(str(b, 'ask_id') ? { askId: str(b, 'ask_id') } : {}), ...(str(b, 'threadPick') ? { pick: str(b, 'threadPick') } : {}), ...(drewTo ? { drewTo } : {}), ...(str(b, 'key') ? { key: str(b, 'key') } : {}) })
    const owner = (await poppedOne({ node: r.node, thread: r.thread })).owner
    res.status(r.created ? 201 : 200).json({ task_id: task.id, thread: await inItsTree(r.node, r.thread), message: r.message, created: r.created, duplicate: r.duplicate, owner, delivery: r.message.delivery, ...(beside?.words ? { words: beside.words } : {}) })
    return
  }
  // Freedom first: a filing always goes through on its first call, whatever is open.
  const filer = await writerOf(req)
  // The agent says his words answer the decision waiting there: read against what he wrote, never filed to pass (core/org/answer-said.ts).
  let unended: string | undefined
  if (thread && filer !== 'human') {
    const id = await threadIdNowOrBelow(task.id, thread)
    const beside = await agentAnswer(task.id, task.id, id, text, b.answers === true)
    if (beside.answered) {
      res.json({ task_id: task.id, thread: await inItsTree(task.id, beside.answered), created: false, duplicate: true })
      return
    }
    unended = beside.words
  }
  const out = await fileThreadMessage(task.id, {
    text, images, via: 'import', at: atIso, ...(thread ? { threadId: thread } : {}),
    // Who wrote it: his post here is his new words (a request's readable version); an agent's never as his.
    writer: await writerOf(req),
  })
  log.task.info('org thread message filed', { taskId: task.id, threadId: out.thread.id, created: out.created, by: await writerOf(req) })
  // A session's new thread: its receipt lists the other open threads, so it may merge it if it judges them one matter.
  const others = out.created && filer !== 'human' && filer !== 'agent' && !askOnly
    ? await import('../../core/org/thread-explicit-open.js').then((open) => Promise.all([readThreads(task.id), entryInputsFor(task.id)]).then(([f, work]) => {
      const choices = open.chatOpenChoices(f.threads).filter((t) => t.id !== out.thread.id)
      return choices.length ? { open_threads: open.chatChoiceLines(choices, undefined, work), words: open.chatChoiceWords(choices.length, out.thread.id).trim() } : {}
    }))
    : {}
  res.status(out.created ? 201 : 200).json({ task_id: task.id, thread: await inItsTree(task.id, out.thread), message: out.message, created: out.created, duplicate: out.duplicate, ...(unended ? { words: unended } : {}), ...others })
}))

/** The paths of the pictures a reply carries as uploads or inline, saved in the images folder. */
async function savedPicturePaths(b: Record<string, unknown>): Promise<string[]> {
  const inline = Array.isArray(b.images) ? (b.images as unknown[]).filter((x) => !!x && typeof x === 'object') : []
  if (!Array.isArray(b.imageRefs) && !inline.length) return []
  const [{ saveAnswerPictures }, { IMAGES_DIR }, path] = await Promise.all([
    import('../../core/answer-pictures.js'), import('../../constants.js'), import('node:path'),
  ])
  try {
    const names = await saveAnswerPictures({ ...(Array.isArray(b.imageRefs) ? { imageRefs: b.imageRefs } : {}), ...(inline.length ? { images: inline } : {}) })
    return names.map((n) => path.join(IMAGES_DIR, n))
  } catch (err) {
    // A picture that cannot go is refused with its reason, and nothing is filed: his words and
    // pictures stay in the box for the next try.
    const { isImageAttachError } = await import('./images.js')
    if (isImageAttachError(err)) throw new RouteError(err.status, err.code, err.message)
    throw err
  }
}

/**
 * A Follow up on its way through the companion: the message with this id is his reply in this
 * thread (core/org/thread-follow-up-intent.ts). The companion forwards this to the Mac; its own
 * relay of the words cannot carry the thread.
 */
orgThreadsV1Router.put('/tasks/:id/threads/:thread/follow-ups/:messageId', leaderOnly, route(async (req, res) => {
  const task = await nodeTask(req)
  // `owner`: the task whose card he typed in (namedPlace); kept with the announce, so the capture files his words on that record.
  const named = await namedPlace(task.id, threadIdOf(req), ownerOf(req))
  const id = named ? threadIdOf(req) : await threadNowOf(req, task.id)
  const messageId = param(req.params.messageId)
  if (!/^qm-[A-Za-z0-9-]{1,64}$/.test(messageId)) throw new RouteError(400, 'bad_request', `Not a message id: ${messageId}`)
  // A task's thread shown here (threads_pop_up) or one that moved on is answered here too: the
  // relayed words then go to that one record and its owner (thread-capture.ts). 2026-11-20: a
  // phone's Follow up on a task's popped card at its VP was refused here and filed by Walnut's pick.
  const own = named || (await readThreads(task.id)).threads.find((t) => t.id === id)
  if (!own && !(await elsewhereThread(task.id, id))) throw new RouteError(404, 'no_thread', `No thread ${id} on this node.`)
  const { noteFollowUpIntent } = await import('../../core/org/thread-follow-up-intent.js')
  noteFollowUpIntent(task.id, id, messageId, Date.now(), named?.node)
  log.task.info('org thread follow-up announced', { taskId: task.id, threadId: id, messageId })
  res.json({ task_id: task.id, thread_id: id, message_id: messageId })
}))

orgThreadsV1Router.post('/tasks/:id/threads/open', leaderOnly, route(async (req, res) => {
  const { task, askOnly } = await nodeOrAskTask(req)
  const b = body(req)
  const { by, source } = await callerOf(req)
  // The replay of an open made on a host while this server was away: under the id its session has used since.
  const awayOpen = await (await import('../../core/org/held-thread-open.js')).awayOpenOf(task.id, req.headers['x-walnut-op-id'], source?.sid)
  if (awayOpen.made) { res.status(201).json({ task_id: task.id, thread: await projected(task.id, awayOpen.made) }); return }
  if (askOnly) { await openAskOnly(req, res, task, b, awayOpen.id); return }
  // The Request its first message starts. thread_create says null for one left out (ops/org-threads.ts). A call held on its host while
  // this server was away is opened without: its turn is over, and nobody would send it again.
  if (b.request === null && by !== 'human' && !(await import('../../core/offline-merge/held-replay-mark.js')).isHeldReplay(req.headers['x-walnut-op-id'], source?.sid)) throw new RouteError(400, 'bad_request', NO_REQUEST)
  const request = by === 'human' ? undefined : startsRequest(b.request)
  // A thread for his chat, opened by one call with its title, latest line and description (core/org/thread-explicit-open.ts).
  if (b.from === 'chat') {
    if (by === 'human') throw new RouteError(400, 'bad_request', 'from "chat" opens a thread for his chat only for a session: name where it came from (mail, task, letter, trigger, node).')
    await openForHisChat(res, task.id, b, by, source, req.headers['x-walnut-op-id'], awayOpen.id, request)
    return
  }
  // A node's new thread keeps the description it gives; one missing is said in the answer, never refused (thread-label-check.ts).
  const described = by !== 'human'
  // threads_layers: the thread it branched from, checked before anything is opened (thread-layers.ts).
  const branchTo = str(b, 'branch_of')
  const notUnder = branchTo ? await checkBranchTarget(task.id, branchTo, by).then(() => undefined, (err: Error) => `Not under ${branchTo}: ${err.message}`) : undefined
  const under = branchTo && !notUnder ? { branchUnder: await threadIdNowOrBelow(task.id, branchTo) } : {}
  const input: OpenThreadInput = {
    // Its summary alone is its one message: nobody has to write a first post beside it.
    ...(awayOpen.id ? { id: awayOpen.id } : {}),
    ...(request ? { request } : {}),
    title: str(b, 'title') ?? '', text: str(b, 'text')?.trim() ? str(b, 'text')! : str(b, 'reply') ?? '', from: (str(b, 'from') ?? 'node') as ThreadSource,
    ...(described && str(b, 'tldr') ? { tldr: str(b, 'tldr') } : {}),
    ...(described && str(b, 'description') ? { description: str(b, 'description') } : {}),
    ...(str(b, 'ref') ? { ref: str(b, 'ref') } : {}),
    ...(str(b, 'state') ? { state: str(b, 'state') as ThreadState } : {}),
    ...(ids(b, 'tasks') ? { tasks: ids(b, 'tasks') } : {}),
    ...(b.options !== undefined ? { options: b.options } : {}),
    ...(str(b, 'user_kind') ? { user_kind: str(b, 'user_kind') } : {}),
    ...(str(b, 'user_kind_why') ? { user_kind_why: str(b, 'user_kind_why') } : {}),
    ...(str(b, 'user_kind_words') ? { user_kind_words: str(b, 'user_kind_words') } : {}),
    ...(str(b, 'user_kind_about') ? { user_kind_about: str(b, 'user_kind_about') } : {}),
    ...(str(b, 'reply') ? { reply: str(b, 'reply') } : {}),
    ...(ids(b, 'supersedes') ? { supersedes: ids(b, 'supersedes') } : {}),
    ...(str(b, 'separate_reason') ? { separate_reason: str(b, 'separate_reason') } : {}),
  }
  const places: string[] = []
  const open = () => openNodeThread(task.id, input, by, source, { author: true, placesOut: places, ...under })
  const thread = await writtenByTurn(opTurn(source, 'thread_create', req.headers['x-walnut-op-id']), open)
  log.task.info('org thread opened by the node', { taskId: task.id, threadId: thread.id, by, from: thread.opener?.from, parentId: thread.branchOf?.id })
  // What the node holds beside it, so it judges itself whether the new one repeats one (threads-held.ts).
  const { createdAnswerFor } = await import('../../core/org/threads-held.js')
  const held = by === 'human' ? null : await createdAnswerFor(task.id, thread, thread.tasks ?? [])
  const toFix = described ? (await import('../../core/org/thread-label-check.js')).labelNote(thread.id, { title: thread.title, description: thread.description, latest: thread.latest, latestCut: thread.latestCut }) : null
  res.status(201).json({ task_id: task.id, thread: await projected(task.id, thread), ...(held ?? {}), ...cardNote(waitNote(thread, {}, by), notUnder, ...places), ...(toFix ? { to_fix: toFix } : {}), ...(await otherAsks(task.id, by, true, thread, input)) })
}))

/** thread_create for his chat: `tldr` is stored as the thread's `latest` line. */
/** A chat open's `messages`: his numbers ("#22", or a list of them), read as a line's continues reads them; undefined when not given. */
function chatPick(raw: unknown): number[] | undefined {
  if (raw === undefined || raw === null) return undefined
  const words = typeof raw === 'string' ? raw : Array.isArray(raw) && raw.every((x) => typeof x === 'string') ? raw as string[] : null
  const nos = words ? requestNumbers(words) : null
  if (!nos) throw new RouteError(400, 'bad_request', `messages names his messages of this turn by number, as ["#22"] or ["#21", "#22"], not ${JSON.stringify(raw)}`)
  return nos
}

/** The user finds a message by the title of its Request, and only the agent writes one. */
const NO_REQUEST = 'Not written: its first message needs a Request he finds it by. Send it again with request: {"title":"<what is wanted>","about":"<what, why>"}.'

async function openForHisChat(res: Response, taskId: string, b: Record<string, unknown>, by: ThreadWriter, source: ThreadCaller['source'], opId: unknown, heldId?: string, request?: { title: string; about?: string }): Promise<void> {
  const [open, { isHeldReplay }, { labelNote }] = await Promise.all([
    import('../../core/org/thread-explicit-open.js'), import('../../core/offline-merge/held-replay-mark.js'), import('../../core/org/thread-label-check.js'),
  ])
  const sid = source?.sid ? { sid: source.sid, ...(source.host ? { host: source.host } : {}) } : undefined
  // The drain's replay of a held call: its turn is over, so it takes none of his messages (offline-merge/held-replay-mark.ts).
  const replay = isHeldReplay(opId, source?.sid)
  const turn = opTurn(source, 'thread_create', opId)
  // His messages of this turn it takes, by number ("#22"; card-said-places.ts requestNumbers, the rule of a
  // line's continues); none named: every one still held as chat.
  const pick = chatPick(b.messages)
  // The thread it belongs to, named after the list: his messages of this turn go there and nothing opens.
  const into = str(b, 'into')
  if (into) {
    const put = await writtenByTurn(turn, () => open.attachChat(taskId, into, by, sid, replay, pick))
    log.task.info('org his chat put on an open thread', { taskId, threadId: put.thread.id, took: put.took.map((m) => m.id), ...(pick ? { named: pick } : {}), replay })
    res.json({ task_id: taskId, thread: await projected(taskId, put.thread), took: put.took.map((m) => ({ id: m.id, ...(m.req !== undefined ? { req: m.req } : {}) })), words: open.chatAttachedWords(put.thread, put.took, put.left) })
    return
  }
  // No description given is none sent (never ''), so the thread it takes keeps one written on it before (applyDescription).
  const given = str(b, 'description')
  const input = { title: str(b, 'title') ?? '', tldr: str(b, 'tldr') ?? '', ...(given?.trim() ? { description: given } : {}) }
  const refused = open.chatOpenRefusal(input)
  if (refused) throw new RouteError(400, 'bad_request', refused)
  // Freedom first: it always opens on its first call; its receipt lists the other open
  // threads, so the session merges it if it judges them one matter. A reason given is kept as its word
  // that it is apart from those (OrgThread.apart); none is asked for.
  const reasoned = open.separateReasonGiven(b.separate_reason)
  const choices = open.chatOpenChoices((await readThreads(taskId)).threads)
  const apart = reasoned && choices.length ? { apart: { reason: str(b, 'separate_reason')!, from: choices.map((t) => t.id) } } : {}
  const opened = await writtenByTurn(turn, async () => {
    const made = await open.openChatThread(taskId, { ...input, ...apart, ...(heldId ? { id: heldId } : {}) }, by, sid, replay, pick)
    if (request) await (await import('../../core/org/request-words-write.js')).titleOpened(taskId, made.thread.id, request)
    return made
  })
  log.task.info('org thread opened for his chat', { taskId, threadId: opened.thread.id, took: opened.took.map((m) => m.id), ...(pick ? { named: pick } : {}), replay })
  // The other open threads, the same lines a list gave, so it judges itself whether the new one repeats one.
  const others = choices.filter((t) => t.id !== opened.thread.id), below = await (await import('../../core/org/threads-held.js')).othersToJoin(taskId), listed = others.length + below.length
  const held = listed ? { open_threads: open.chatChoiceLines(others, undefined, await entryInputsFor(taskId), below) } : null
  const toFix = labelNote(opened.thread.id, { title: opened.thread.title, tldr: input.tldr, description: opened.thread.description, latest: opened.thread.latest, latestCut: opened.thread.latestCut })
  res.status(201).json({ task_id: taskId, thread: await projected(taskId, opened.thread), took: opened.took.map((m) => ({ id: m.id, ...(m.req !== undefined ? { req: m.req } : {}) })), words: `${open.chatOpenedWords(opened, input.tldr)}${listed ? open.chatChoiceWords(others.length, opened.thread.id, below.length) : ''}`, ...(held ?? {}), ...(toFix ? { to_fix: toFix } : {}) })
}

/**
 * A task that keeps no Threads of its own opens one only for a decision the user must make: stored as
 * its report ask through the report door, whose thread Walnut opens (org/ask-thread-open.ts).
 */
async function openAskOnly(req: Request, res: Response, task: Task, b: Record<string, unknown>, underId?: string): Promise<void> {
  const { ASK_THREAD_ONLY, AskThreadOpenError, openAskThreadAsReport } = await import('../../core/org/ask-thread-open.js')
  const { openingUnder } = await import('../../core/org/held-thread-open.js')
  // Only an explicit needs is his question; any other state, none included, is a thread this task does not keep.
  if (str(b, 'state') !== 'needs') throw new RouteError(409, 'threads_off', ASK_THREAD_ONLY)
  const keys = ['reply', 'ask', 'user_kind', 'user_kind_why', 'user_kind_words', 'user_kind_about', 'same_ask_reason'] as const
  const input = { title: str(b, 'title') ?? '', text: str(b, 'text') ?? '', ...Object.fromEntries(keys.flatMap((k) => (str(b, k) ? [[k, str(b, k)]] : []))), ...(b.options !== undefined ? { options: b.options } : {}) }
  if (!input.title.trim()) throw new RouteError(400, 'bad_request', 'title must be a few words.')
  try {
    const caller = await callerOf(req)
    // reply_turn_threads: the decision thread it opens is linked to the calling session's turn (core/org/turn-wrote.ts).
    const out = await writtenByTurn(opTurn(caller.source, 'thread_create', req.headers['x-walnut-op-id']), () => openingUnder(task.id, underId, () => openAskThreadAsReport(task, input, caller)))
    log.task.info('org thread opened for a task\'s question', { taskId: task.id, threadId: out.thread?.id })
    if (!out.thread) { res.json({ task_id: task.id, opened: false, why: 'Stored as the task\'s report, but it asks the user nothing of its own (another task holds that decision): no thread was opened.' }); return }
    res.status(201).json({ task_id: task.id, thread: await projected(task.id, out.thread), report: { state: out.task.status_report?.state, ask: out.task.status_report?.ask } })
  } catch (err) {
    if (err instanceof AskThreadOpenError) throw new RouteError(err.status, err.code, err.message)
    throw err
  }
}

/** `branch_was` as written: whole ({ by, at, via? }) or nothing. */
function branchWasOf(v: unknown): ThreadPatch['branch_was'] {
  if (!v || typeof v !== 'object') return undefined
  const x = v as Record<string, unknown>
  if (typeof x.by !== 'string' || !x.by || typeof x.at !== 'string' || Number.isNaN(Date.parse(x.at))) return undefined
  // Only Walnut's own writer puts back a placement as Walnut's (thread-layers-view.ts branchViaOf).
  const read = branchViaOf(x.via)
  const via = read === 'walnut' && x.by !== WALNUT_WRITER ? undefined : read
  return { by: x.by as ThreadWriter, at: x.at, ...(via ? { via } : {}) }
}

/** A branch_of a new thread may take: throws as a write of it would, and while threads_layers is off; the thread then opens with no parent and says why. */
async function checkBranchTarget(taskId: string, target: string, by: ThreadWriter): Promise<void> {
  const { branchFor, withLayerErrors, threadsLayersOn, THREADS_LAYERS_OFF } = await import('../../core/org/thread-layers.js')
  if (!await threadsLayersOn()) throw new RouteError(409, 'bad_input', THREADS_LAYERS_OFF)
  const file = await readThreads(taskId)
  const id = THREAD_ID_RE.test(target) ? await threadIdNowOrBelow(taskId, target) : target
  // Checked as for a thread not on the node yet: any id of its own cannot be named.
  withLayerErrors(() => branchFor(file, 'this thread', { id, via: by === 'human' ? 'moved' : 'said' }, by, new Date().toISOString()))
}

/** The node's own session asked with this write: what he has not read of the same Request beside it (core/org/ask-beside-reply.ts). */
async function askedBeside(req: Request, task: Task, by: ThreadWriter, patch: ThreadPatch, after: OrgThread): Promise<string | undefined> {
  if (patch.state !== 'needs' && !patch.ask && !(Array.isArray(patch.options) && patch.options.length)) return undefined
  const turn = await callerTurn(req, task, by)
  return turn && (await import('../../core/org/ask-beside-reply.js')).besideAskNote(after, turn.after, Date.now())
}

/** The `card_note` of a write's answer: what it has to say, or none. Pure. */
const cardNote = (...said: Array<string | undefined>): { card_note?: string } => {
  const words = said.filter(Boolean).join(' ')
  return words ? { card_note: words } : {}
}

/** A thread_update's `to_fix`: a TL;DR it gave that was cut to fit his card (core/org/thread-label-check.ts), and the places of its words the store could not make (`places`). */
async function updateToFix(by: ThreadWriter, patch: { latest?: unknown; options?: unknown }, thread: OrgThread, places: readonly string[]): Promise<{ to_fix?: string }> {
  const cut = by === 'human' || patch.latest === undefined ? null : (await import('../../core/org/thread-label-check.js')).labelNote(thread.id, { latest: thread.latest, latestCut: thread.latestCut }, false)
  const asks = by === 'human' ? null : await import('../../core/org/reply-card-asks.js')
  const noAsk = asks && patch.options !== undefined ? asks.noAskNote(thread) : []
  // A question with no choices shows no buttons (threads-model.ts: never another question's): any write that leaves it so is told the call that adds them.
  const noOptions = asks && patch.options === undefined ? asks.noOptionsNote(thread) : []
  const lines = [...(cut ? [cut] : []), ...noAsk, ...noOptions, ...places]
  return lines.length ? { to_fix: lines.join('\n') } : {}
}

/** What else the writer's task still asks him, beside the card this write put before him (core/org/thread-supersede.ts otherAsksNote). */
async function otherAsks(nodeId: string, by: ThreadWriter, put: boolean, thread: OrgThread, input: { ref?: unknown; tasks?: unknown; add_tasks?: unknown }): Promise<{ other_asks?: string }> {
  const note = put ? await (await import('../../core/org/thread-supersede.js')).otherAsksNote(nodeId, by, thread, input) : null
  return note ? { other_asks: note } : {}
}

/** One thread just written, as the reads return it (with `askedIn` and `awaits`, and its place in the tree: inItsTree), so a client's copy stays the same. */
async function projected(taskId: string, thread: OrgThread): Promise<OrgThread> {
  // As the node's list reads it (its shared view), so the client's copy is the list's.
  const read = (await nodeThreadsView(taskId, { reader: 'web' })).threads.find((t) => t.id === thread.id)
  return inItsTree(taskId, (await withKnownAwaits([read ?? thread]))[0] ?? thread)
}

orgThreadsV1Router.patch('/tasks/:id/threads/:thread', leaderOnly, route(async (req, res) => {
  const task = await threadTask(req)
  const b = body(req)
  const { by, source } = await callerOf(req)
  if (by === 'human' && (b.title !== undefined || b.description !== undefined)) await refuseMergedWords(task.id, threadIdOf(req), b.owner)
  // threads_explicit_open: a merged thread's own TL;DR or description is written on it, never on the thread it went into (thread-latest-write.ts labelOwnId).
  // `owner`: whose record his card is (namedPlace); none named, the id is read as before.
  const named = await namedPlace(task.id, threadIdOf(req), b.owner)
  const id = named ? threadIdOf(req) : (await import('../../core/org/thread-latest-write.js')).labelOwnId(await readThreads(task.id), threadIdOf(req), b, by) ?? await threadNowOf(req, task.id)
  const mergeInto = await mergeIntoNow(task.id, str(b, 'merge_into'))
  // Checked before anything of this request is written. A merge of a thread another node holds is
  // merged there, or refused, by mergeElsewhere below (core/org/thread-elsewhere.ts).
  if (mergeInto && !THREAD_ID_RE.test(mergeInto)) throw new RouteError(400, 'bad_request', `Not a thread id: ${mergeInto}`)
  // A session says what the merge leaves open (core/org/thread-merge-left.ts); his own merge asks nothing of him.
  const leftOpen = leftSaid(str(b, 'left_open'))
  if (leftOpen && !mergeInto) throw new ThreadError('bad_input', 400, 'left_open goes with merge_into: it says what the merged thread leaves open.')
  const patch: ThreadPatch = {}
  for (const k of ['title', 'ask', 'reply', 'state', 'close', 'known', 'ack_answer', 'ack_answer_at', 'snooze', 'user_kind', 'user_kind_why', 'user_kind_words', 'user_kind_about', 'ask_owner', 'user_words', 'close_why', 'place', 'place_why', 'since_you_wrote', 'covers', 'decision', 'separate_reason', 'answer_off', 'branch_of', 'branch_name', 'latest', 'description'] as const) {
    const v = str(b, k)
    if (v !== undefined) (patch as Record<string, unknown>)[k] = v
  }
  // The node's word for finished with nothing new for him: answered on disk, a state every release knows (core/org/thread-done-kind.ts).
  if ((patch.state as string | undefined) === 'done') { patch.state = 'answered'; if (by !== 'human') patch.done = true }
  // Its words while the work goes on are his to read (core/org/reply-said.ts).
  if (b.news === true && by !== 'human') patch.news = true
  // A merged id names the thread it is under now (threadIdNow), as every other id here does.
  if (patch.branch_of && THREAD_ID_RE.test(patch.branch_of)) patch.branch_of = await threadIdNowOrBelow(task.id, patch.branch_of)
  // An Undo of a move puts back who hung it there and how (a page from before the card's one Undo route still sends it), never his move.
  const branchWas = branchWasOf(b.branch_was)
  if (branchWas && patch.branch_of !== undefined) patch.branch_was = branchWas
  // threads_followup_joins: a session's branch_of on the thread his message opened this turn joins that thread, as merge_into would (core/org/thread-followup-joins.ts).
  const joinFor = patch.branch_of && !branchWas && !mergeInto ? await (await import('../../core/org/thread-followup-joins.js')).branchOfJoin({ taskId: task.id, threadId: id, under: patch.branch_of, by, separate: patch.separate_reason, turn: () => callerTurn(req, task, by) }) : null
  const tasks = ids(b, 'tasks')
  const addTasks = ids(b, 'add_tasks')
  const supersedes = ids(b, 'supersedes')
  if (supersedes) patch.supersedes = supersedes
  if (tasks) patch.tasks = tasks
  if (addTasks) patch.add_tasks = addTasks
  const dropTasks = ids(b, 'drop_tasks')
  if (dropTasks) patch.drop_tasks = dropTasks
  if (b.reopen === true) patch.reopen = true
  // Checked by the one reader of a choice's options (core/org/thread-options.ts).
  if (b.options !== undefined) patch.options = b.options
  // Several answers he read, each as his card drew it (core/org/thread-answer-ack.ts).
  if (b.ack_answers !== undefined) {
    // Its own code: the card says it can never go, where every other refusal says try again (thread-write-failure.tsx).
    if (Array.isArray(b.ack_answers) && b.ack_answers.length > ACK_ANSWERS_MAX) throw new RouteError(400, 'too_many', `ack_answers names ${b.ack_answers.length} answers: at most ${ACK_ANSWERS_MAX} in one call. Send them in several.`)
    const seen = parseAckAnswers(b.ack_answers)
    if (!seen) throw new RouteError(400, 'bad_request', `ack_answers must be 1 to ${ACK_ANSWERS_MAX} items, each { "id": "tm-..." (or "opener", "description"), "at": "<the answer's time as his card drew it>" }.`)
    patch.ack_answers = seen
    // His box's own press from a page that reads `skipped` (thread-answer-ack.ts ownBoxPress).
    if (b.ack_skip_stale === true) patch.ack_skip_stale = true
  }
  const undone = str(b, 'snooze_undo')
  if (undone !== undefined && patch.snooze !== undefined) patch.snooze_undo = undone
  // His Undo of one Acknowledge (core/org/thread-ack-undo.ts): checked by the store, which takes it alone.
  if (b.unack !== undefined) patch.unack = b.unack as ThreadPatch['unack']
  // Replies he acknowledged by name (core/org/thread-requests-write.ts actOnNamed).
  if (b.ack_replies !== undefined) {
    if (Array.isArray(b.ack_replies) && b.ack_replies.length > ACK_REPLIES_MAX) throw new RouteError(400, 'too_many', `ack_replies names ${b.ack_replies.length} replies: at most ${ACK_REPLIES_MAX} in one call. Send them in several.`)
    const named = parseAckReplies(b.ack_replies)
    if (!named) throw new RouteError(400, 'bad_request', `ack_replies must be 1 to ${ACK_REPLIES_MAX} items, each { "req": <the request's number>, "name": "A1" } (and "node" when another node numbered it).`)
    patch.ack_replies = named
  }
  // threads_conversation_status: his Snooze of the node's messages by id (`snooze_replies`, thread-items-v1.ts snoozeStampsOf),
  // stored in this call's one write (patchThread's `items`), or alone by the items door's write; every check first. Off: not read, as before.
  const itemsDoor = b.snooze_replies !== undefined && await conversationStatusOn() ? await import('./thread-items-v1.js') : null
  const snoozes = itemsDoor ? itemsDoor.snoozeStampsOf(b.snooze_replies, id, by, new Date().toISOString()) : null
  // What he saw goes with his ack of one answer (review round 3, S2); a node's own ack is held to his reaction instead.
  if (patch.ack_answer !== undefined && by === 'human' && !ackAtValid(patch.ack_answer_at)) throw new RouteError(400, 'bad_request', 'ack_answer needs ack_answer_at: the answer\'s time as his card drew it (ISO).')
  // `pin` is the watch's older name (2026-11-03 to 11-23): a page or a phone from then still sends it.
  const watch = b.watch !== undefined ? b.watch : b.pin
  if (typeof watch === 'boolean') patch.watch = watch
  else if (watch !== undefined) throw new RouteError(400, 'bad_request', 'watch must be true or false.')
  if (typeof b.watch_at === 'string') patch.watch_at = b.watch_at
  else if (b.watch_at !== undefined) throw new RouteError(400, 'bad_request', 'watch_at must be an ISO datetime.')
  if (b.watch_seen === true) patch.watch_seen = true
  else if (b.watch_seen !== undefined) throw new RouteError(400, 'bad_request', 'watch_seen must be true.')
  // The join's branch leaves the patch, kept for a refused join's fallback write (thread-followup-joins.ts takeJoinedBranch).
  const joinBranch = joinFor ? (await import('../../core/org/thread-followup-joins.js')).takeJoinedBranch(patch) : null
  // With a merge, user_words are his words asking to combine the threads (mergeThreads), no change of this thread.
  const combineWords = mergeInto ? patch.user_words : undefined
  if (mergeInto) delete patch.user_words
  // decision "same" rides a merge: the two cards ask him one decision (core/org/thread-merge-way.ts); "new" is refused as the op refuses it.
  if (mergeInto && patch.decision === 'new') throw new ThreadError('bad_input', 400, 'decision "new" with merge_into: two decisions are not merged, they stay two cards. Leave decision out, or send "same" when the two cards ask him one decision.')
  const sameDecision = !!mergeInto && patch.decision === 'same'
  if (sameDecision) delete patch.decision
  // A merge removes this thread: anything else asked of it would be written and then lost.
  if (mergeInto && Object.keys(patch).length) {
    // The same refusal as the op's own check (ops/org-threads.ts), under the same code.
    throw new ThreadError('bad_input', 400, `merge_into goes alone (this thread is gone after the merge, so ${Object.keys(patch).join(', ')} would be lost): send { merge_into } by itself, then change ${mergeInto} with its own update.`)
  }
  // threads_request_response: the Requests this call titles (core/org/request-call.ts). A title is no message: its own write, no part of the patch.
  if (b.request !== undefined && !requestResponseNow()) throw new ThreadError('bad_input', 409, 'request: threads_request_response is off, so no Request is titled and nothing was written.')
  const titles = requestCallOf(b.request)
  if (titles && mergeInto) throw new ThreadError('bad_input', 400, 'request does not go with merge_into (this thread is gone after the merge): title it in a call of its own.')
  if (snoozes) {
    // Checked before anything of this call is written, as the items door checks them (POST /org/thread-items).
    const alone = mergeInto ? 'merge_into (this thread is gone after the merge)' : joinFor ? 'a branch_of that joins this thread to another' : patch.unack !== undefined ? 'unack (an Undo goes alone)' : null
    if (alone) throw new ThreadError('bad_input', 400, `snooze_replies does not go with ${alone}: send it in a call of its own.`)
  }
  // Only a snooze: the items door's write alone, on the record where the thread lives.
  const snoozeOnly = !!snoozes && !Object.keys(patch).length
  let thread
  // What his Acknowledge named that was not read, and why: said in the answer (threads-store.ts patchThread).
  const heard: { skipped?: AckSkipped } = {}
  const told = (s: AckSkipped) => { heard.skipped = s }
  // A thread of another node: changed on its one record, where it lives. Any node may write any
  // thread, whoever holds it, so a thread's status can be changed from every task; one
  // this node does not hold and no view of it shows is found by its id alone (thread-holder-find.ts).
  const writes = Object.keys(patch).length > 0 || !!snoozes || !!titles
  const there = named !== undefined && !mergeInto ? (writes ? named : null) : writes && !mergeInto ? await threadWhereItLives(task.id, id, !!(patch.reopen || patch.watch)) : null
  // Kept by his page while Walnut was away: it never takes away what came after he pressed (core/org/held-press.ts).
  const late = by === 'human' && (patch.close || patch.snooze) && !patch.ack_answers && !patch.ack_replies ? pressedAt(b.pressed_ago) : undefined
  if (late) {
    const now = (await readThreads(there?.node ?? task.id)).threads.find((t) => t.id === id)
    if (now && !now.closed && newsSince(now, late)) throw new ThreadError('thread_changed', 409, `Thread ${id} has news from after he pressed (${late}): it stays with him.`)
  }
  // The card as it stood, for what this call hands on or tells its holder.
  const was = by === 'human' || !Object.keys(patch).length ? undefined : (await readThreads(there?.node ?? task.id)).threads.find((t) => t.id === id)
  const linked = (now: OrgThread) => (patch.ask_owner && !now.askOwner && patch.decision ? linkNotMade(patch.decision) : patch.ask_owner && now.askOwner ? linkNote(was, now) : undefined)
  // The places of its words the store could not make, for this answer (core/org/unnamed-answer.ts).
  const places: string[] = []
  let beside: string | undefined
  const noteOut = (n: string): void => { beside = n }
  // Said to be new, and counted as the question its task's report asks all the same.
  let reported = false
  const sameOut = (): void => { reported = true }
  if (there && patch.branch_of !== undefined) {
    throw new ThreadError('bad_input', 409, `Thread ${id} lives on ${there.node}'s Threads: it hangs under a thread there, never under one of this node's.`)
  }
  // The messages it names, on the file of the node that holds the thread now (again under the lock, in the write).
  if (snoozes) itemsDoor!.refuseItems((await readThreads(there?.node ?? task.id)).threads, snoozes)
  const items = snoozes ? { items: snoozes } : {}
  // Checked first and written last, so a call is refused whole. Alone, it tells no holder: no words of anyone's moved.
  const titledAt = [there?.node ?? task.id, id, titles ?? []] as const
  const along = titles ? await checkRequestCalls(...titledAt) : []
  // Its reply answers the message `in` names, and no other (replyPlace).
  const names = titles && typeof patch.reply === 'string' && by !== 'human' ? await replyPlaceOn(...titledAt) : undefined, placed = names ? { names } : {}
  // user_words with no close, merge or read of his: they answer the decision that waits here (core/org/answer-said.ts). Refused, nothing of the call
  // is written; where none waits, all else of it is, and the answer says so: no words of the agent's are lost over one field too many.
  let unasked: string | undefined
  // With a snooze they say until when, and answer nothing: the snooze is then his own (core/org/snooze-said.ts).
  let snoozeSaidAt: string | undefined
  if (by.startsWith('task:') && !mergeInto && patch.user_words && patch.snooze?.trim() && !WORDS_FOR_OTHER.some((k) => patch[k] !== undefined)) {
    const { user_words: when, decision: which } = patch
    if (which !== undefined && which !== 'same' && which !== 'new') throw new ThreadError('bad_input', 400, 'user_words with snooze say until when he waits, and answer no decision: leave decision out, or send his answer in a call of its own.')
    // What this call would put on the card he has never seen: it stays with him, in a call of its own.
    if (WORDS_NEW_TO_HIM.some((k) => patch[k] !== undefined) || patch.state === 'needs') throw new ThreadError('bad_input', 400, 'Nothing written: user_words with snooze put aside only what he had seen when he wrote them, so no reply, question or options go in the same call. Send the snooze with user_words alone; new words for him stay in his sight.')
    delete patch.user_words
    snoozeSaidAt = await snoozeSaid(when, [there?.node ?? task.id, task.id])
  }
  if (by.startsWith('task:') && !mergeInto && patch.user_words && !WORDS_FOR_OTHER.some((k) => patch[k] !== undefined)) {
    const { user_words: hisAnswer, decision: which } = patch
    delete patch.user_words
    const byId = which !== undefined && which !== 'same' && which !== 'new'
    if (byId) delete patch.decision
    const no = await (await import('../../core/org/answer-said.js')).answerSaid(there?.node ?? task.id, id, hisAnswer, { writer: task.id, ...(byId ? { decision: which } : {}) })
    const more = Object.keys(patch).length > 0 || !!snoozes || !!titles
    if (no && (!no.none || !more)) throw new ThreadError('bad_input', 409, `Nothing written: ${clause(no.why)}.`)
    if (no) unasked = `Written; user_words answered nothing: ${clause(no.why)}.`
    else if (!more) thread = (await readThreads(there?.node ?? task.id)).threads.find((t) => t.id === id)
  }
  const titleOnly = !!titles && !snoozes && !joinFor && !Object.keys(patch).length
  const titlesDone = titles ? { request_done: requestDone(titles, along) } : {}
  if (there) {
    // His words a close quotes are in this node's chat: they go under the thread it closes there (core/org/thread-elsewhere.ts).
    const elsewhere = await import('../../core/org/thread-elsewhere.js')
    const hisWords = patch.close && patch.user_words ? await elsewhere.hisWordsOn(task.id, patch.user_words) : undefined
    if (titleOnly) thread = await writeRequestCalls(...titledAt)
    else if (snoozeOnly) thread = await itemsDoor!.writeItemStamps(there.node, snoozes!)
    else if (!thread) {
      const { newId, counted } = await toldAhead(there.node, id, patch, by, source?.sid)
      const write = () => patchThread(there.node, id, patch, by, source, { author: true, told, placesOut: places, noteOut, newId, hisWords, snoozeSaidAt, ...placed, ...items })
      thread = await writtenByTurn(opTurn(source, 'thread_update', req.headers['x-walnut-op-id']), write)
      if (snoozes) itemsDoor!.heldOrRefused(thread, snoozes)
      thread = await askedOnce(there.node, thread, patch, by, source?.sid, sameOut, { counted })
      await noteNodeHandOff(task.id, by, was, patch, thread)
      // The holder hears that another task wrote its thread (core/org/thread-holder-told.ts).
      if (by.startsWith('task:') && by !== `task:${there.node}`) await (await import('../../core/org/thread-holder-told.js')).tellHolder(there.node, by.slice(5), was ?? there.thread, thread)
    }
    if (titles && !titleOnly) thread = await writeRequestCalls(...titledAt)
    log.task.info('org thread updated on its owner', { taskId: task.id, owner: there.node, threadId: id, by, fields: Object.keys(patch), snoozed: snoozes?.replies.length, titled: titles?.length })
    const wrote: OrgThread = thread
    // Still a result carried here: its card keeps `carries` (its Acknowledge), as the list reads it.
    const carries = (await nodeThreadsView(task.id, { reader: 'web' })).carried.find((c) => c.thread.id === id)?.carries
    res.json({ task_id: task.id, thread: { ...await poppedOne({ node: there.node, thread: await projected(there.node, wrote) }), ...(carries ? { carries } : {}) }, ...cardNote(unasked, linked(wrote), beside, was ? await listedNote(was, wrote, by, patch) : undefined, snoozeRaisedNote(wrote, patch.snooze, by), hisSnoozeNote(wrote, patch.snooze, by), snoozeStandsNote(wrote, patch, by), waitNote(wrote, patch, by)), ...titlesDone, ...(heard.skipped?.length ? { skipped: heard.skipped } : {}), ...(await updateToFix(by, patch, wrote, places)), ...(await otherAsks(there.node, by, patch.state === 'needs', wrote, patch)) })
    return
  }
  if (snoozeOnly) thread = await itemsDoor!.writeItemStamps(task.id, snoozes!)
  else if (Object.keys(patch).length) {
    // reply_turn_threads: the calling session's turn is linked to what it wrote (core/org/turn-wrote.ts).
    const { newId, counted } = await toldAhead(task.id, id, patch, by, source?.sid)
    const write = () => patchThread(task.id, id, patch, by, source, { author: true, told, placesOut: places, noteOut, newId, snoozeSaidAt, ...placed, ...items })
    thread = await writtenByTurn(opTurn(source, 'thread_update', req.headers['x-walnut-op-id']), write)
    if (snoozes) itemsDoor!.heldOrRefused(thread, snoozes)
    thread = await askedOnce(task.id, thread, patch, by, source?.sid, sameOut, { counted })
    await noteNodeHandOff(task.id, by, was, patch, thread)
  }
  if (titles) thread = await writeRequestCalls(...titledAt)
  const joined = joinFor ? await joinFor.write(() => writtenByTurn(opTurn(source, 'thread_update', req.headers['x-walnut-op-id']), () => patchThread(task.id, id, joinBranch!, by, source, { author: true, told }))) : null
  if (joined) thread = joined.thread
  let merged = mergeInto || joined?.joined ? id : undefined
  let mergedOn: { task: string; title: string } | undefined
  let leftFrom: MergeOf = { id }
  let leftUnsaid: string | undefined
  if (mergeInto) {
    // Both names are one thread now, through an id an earlier merge put under it: that merge is done.
    if (mergeInto === id && (threadIdOf(req) !== id || str(b, 'merge_into') !== id)) {
      const was = threadIdOf(req) !== id ? threadIdOf(req) : str(b, 'merge_into')
      throw new ThreadError('same_thread', 400, `Thread ${was} is under ${id} already (it was merged there): nothing to merge, write ${id}.`)
    }
    const turn = await callerTurn(req, task, by)
    const before = await beforeMerge({ writer: task.id, id, into: mergeInto, by, left: leftOpen, opts: { ...(combineWords ? { userWords: combineWords } : {}), ...(turn ? { replyTurn: turn } : {}), ...(sameDecision ? { sameDecision: true } : {}) } })
    if (before.refusal) throw before.refusal
    // The one that goes, and the one it goes under: which stays is Walnut's to read off what they hold (core/org/thread-merge-way.ts keptInstead).
    leftFrom = before.from
    const { from: { id: goes }, into: keeps } = before
    if (before.stays) { merged = goes; leftUnsaid = otherWayWords(before, leftOpen) }
    // A thread another node holds: merged there when the target lives there too, else refused (core/org/thread-elsewhere.ts).
    const elsewhere = await (await import('../../core/org/thread-elsewhere.js')).mergeElsewhere({ writer: task.id, id: goes, into: keeps, by, ...(combineWords ? { userWords: combineWords } : {}), ...(sameDecision ? { sameDecision: true } : {}) })
    if (elsewhere) {
      if (elsewhere.node !== task.id) mergedOn = { task: elsewhere.node, title: elsewhere.title }
      thread = elsewhere.thread
    } else {
      // A target on another task of this task's tree: this thread moves there and is merged there (thread-tree-merge.ts).
      const { mergeAcrossNodes } = await import('../../core/org/thread-tree-merge.js')
      const across = await mergeAcrossNodes({ from: task, threadId: goes, intoId: keeps, by, opts: { ...(turn ? { replyTurn: turn } : {}), ...(sameDecision ? { sameDecision: true } : {}) } })
      if (across) mergedOn = across.on
      thread = across ? across.thread : await mergeThread(task.id, goes, keeps, by, { ...(combineWords ? { userWords: combineWords } : {}), ...(turn ? { replyTurn: turn } : {}), ...(sameDecision ? { sameDecision: true } : {}) })
    }
    // Said to be one decision, the card that went held another task's question: that task's report is left to the card that stays.
    if (sameDecision && thread && before.place) await (await import('../../core/sessions/decision-twins.js')).leftToMerged(mergedOn?.task ?? task.id, thread, before.place)
    if (thread) await (await import('../../core/sessions/decision-twins.js')).followMerged(mergedOn?.task ?? task.id, thread, goes)
  }
  if (mergeInto && leftOpen && !leftUnsaid && thread) {
    const on = mergedOn?.task ?? task.id
    const noted = await noteLeft({ node: on, into: thread.id, from: leftFrom, left: leftOpen, by, source, turn: opTurn(source, 'thread_update', req.headers['x-walnut-op-id']) })
    thread = noted.thread ?? thread
    leftUnsaid = noted.unsaid
  }
  if (!thread) throw new RouteError(400, 'bad_request', 'Nothing to change: pass title, ask, ask_owner, state, reply, latest, description, options, tasks, add_tasks, drop_tasks, known, ack_answer, ack_answers, ack_replies, close, reopen, snooze, snooze_replies, watch, watch_at, request or merge_into.')
  log.task.info('org thread updated', { taskId: task.id, threadId: id, by, fields: Object.keys(patch), mergeInto, mergedOn: mergedOn?.task, snoozed: snoozes?.replies.length, titled: titles?.length })
  // Additive: `merged_on` names the task holding the merged thread when it is not this one.
  res.json({ task_id: task.id, thread: await projected(mergedOn?.task ?? task.id, thread), ...(merged ? { merged } : {}), ...(mergedOn ? { merged_on: mergedOn } : {}), ...cardNote(unasked, reported ? sameAsSaid(shownAskId(thread)) : was && othersAskNote(was, thread, patch), linked(thread), beside, mergeInto || was ? await listedNote(was, thread, by, patch) : undefined, leftUnsaid, snoozeRaisedNote(thread, patch.snooze, by), hisSnoozeNote(thread, patch.snooze, by), snoozeStandsNote(thread, patch, by), merged ? undefined : waitNote(thread, patch, by), merged ? undefined : await askedBeside(req, task, by, patch, thread)), ...titlesDone, ...(heard.skipped?.length ? { skipped: heard.skipped } : {}), ...(await updateToFix(by, patch, thread, places)), ...(await otherAsks(task.id, by, patch.state === 'needs', thread, patch)) })
}))

orgThreadsV1Router.post('/tasks/:id/threads/:thread/split', leaderOnly, route(async (req, res) => {
  const task = await nodeTask(req)
  const b = body(req)
  const named = await namedPlace(task.id, threadIdOf(req), ownerOf(req, b))
  const id = named ? threadIdOf(req) : await threadNowOf(req, task.id)
  // Split where it lives, on any node (core/org/thread-id-place.ts livesOn).
  const node = await livesOn(task.id, id, named)
  const message = str(b, 'message') ?? ''
  if (!THREAD_MESSAGE_ID_RE.test(message)) throw new RouteError(400, 'bad_request', 'message (a tm- id of this thread) is required')
  const mergeInto = await mergeIntoNow(node, str(b, 'merge_into'))
  if (mergeInto !== undefined && !THREAD_ID_RE.test(mergeInto)) throw new RouteError(400, 'bad_request', `merge_into must be a thread id (th-...), not ${mergeInto}`)
  if (b.keep_open !== undefined && typeof b.keep_open !== 'boolean') throw new RouteError(400, 'bad_request', 'keep_open must be true or false.')
  if (b.request !== undefined && typeof b.request !== 'boolean') throw new RouteError(400, 'bad_request', 'request must be true or false.')
  if (b.request === true && mergeInto) throw new RouteError(400, 'bad_request', 'request branches the request out into a sub-thread of its own: leave merge_into out.')
  if (b.within !== undefined && b.within !== 'apart' && b.within !== 'back') throw new RouteError(400, 'bad_request', 'within must be apart or back.')
  if (b.within !== undefined) {
    if (mergeInto || b.request === true) throw new RouteError(400, 'bad_request', 'within keeps the message in its thread: leave merge_into and request out.')
    const { writeWithinThread } = await import('../../core/org/request-apart.js')
    const thread = await writeWithinThread(node, id, message, b.within)
    log.task.info('org thread question taken apart', { taskId: task.id, ...(node !== task.id ? { owner: node } : {}), threadId: id, message, within: b.within })
    res.json({ task_id: task.id, thread: await inItsTree(node, thread), within: b.within })
    return
  }
  const by = await writerOf(req)
  const turn = mergeInto ? await callerTurn(req, task, by) : undefined
  // reply_turn_threads: the calling session's turn is linked to the thread it made (core/org/turn-wrote.ts).
  const out = await writtenByTurn(opTurn((await callerOf(req)).source, 'thread_split', req.headers['x-walnut-op-id']), () => splitThread(node, id, message, by, { keepOpen: b.keep_open === true, ...(mergeInto ? { mergeInto } : {}), ...(turn ? { replyTurn: turn } : {}), ...(b.request === true ? { request: true } : {}) }))
  log.task.info('org thread split', { taskId: task.id, ...(node !== task.id ? { owner: node } : {}), threadId: id, newThreadId: mergeInto ? undefined : out.thread.id, mergeInto, closedFrom: out.closedFrom, by })
  // Additive: `from_closed` when the source closed with it (nothing was left open on it), `merged_into`
  // when the message went straight into that thread (`thread` is then that thread, not a new one),
  // `already_split` when Walnut had taken it out before this call (thread-join-check.ts splitWhereItIs),
  // `answer_stayed` when the answer it shared with messages that stay was left with them (answer-comes-off.ts sharedAnswerStays).
  const [thread, from] = await inTheirTree(node, [out.thread, out.from])
  res.status(mergeInto || out.already ? 200 : 201).json({
    task_id: task.id, thread, from,
    ...(out.closedFrom ? { from_closed: true } : {}), ...(mergeInto ? { merged_into: mergeInto } : {}),
    ...(out.already ? { already_split: true } : {}),
    ...(out.answerStayed ? { answer_stayed: true } : {}),
  })
}))

orgThreadsV1Router.post('/tasks/:id/threads/:thread/move', leaderOnly, route(async (req, res) => {
  const task = await nodeTask(req)
  const b = body(req)
  const named = await namedPlace(task.id, threadIdOf(req), ownerOf(req, b))
  const id = named ? threadIdOf(req) : await threadNowOf(req, task.id)
  // Moved from where it lives, on any node (core/org/thread-id-place.ts livesOn).
  const node = await livesOn(task.id, id, named)
  const to = (str(b, 'to') ?? '').trim()
  if (!to) throw new RouteError(400, 'bad_request', 'to (the node, a task in its team, a project or a VP\'s name) is required')
  const by = await writerOf(req)
  const { moveThreadTo } = await import('../../core/org/thread-follow.js')
  const from = node === task.id ? task : (await (await import('../../core/task-manager.js')).listTasksByIds([node]))[0] ?? task
  const out = await moveThreadTo({ from, threadId: id, to, by, ...(str(b, 'why') ? { why: str(b, 'why') } : {}) })
  res.json({ task_id: task.id, thread: await inItsTree(out.to.task, out.thread), moved_to: out.to })
}))

/** The most messages one thread_get shows (its `limit`). */
const SHOWN_MAX = 200
/**
 * The node's own session was shown these messages of his whole (thread_get, once its answer is cut to the caller's room:
 * ops/org-threads.ts): those still on their way are seen (core/org/thread-reply.ts repliesSeenByOwner) and still go as his
 * message. The one door that marks them: a read alone cannot know what its caller was shown (2026-12-26: every plain
 * thread_get marked them, each cut to 600 characters). Another task's
 * read marks nothing on the thread; it is noted for that session alone (lines-told.ts).
 */
orgThreadsV1Router.post('/tasks/:id/threads/:thread/shown', leaderOnly, route(async (req, res) => {
  const task = await threadTask(req)
  const { messages } = body(req)
  if (!Array.isArray(messages) || !messages.length || messages.length > SHOWN_MAX || !messages.every((m) => typeof m === 'string' && THREAD_MESSAGE_ID_RE.test(m))) throw new RouteError(400, 'bad_request', `messages must be 1 to ${SHOWN_MAX} message ids (tm-...).`)
  const own = !!header(req, 'x-walnut-caller-sid') && (await callerOf(req)).by === `task:${task.id}`
  const { repliesSeenByOwner } = await import('../../core/org/thread-reply.js')
  const thread = await threadNowOf(req, task.id), ids = new Set(messages as string[])
  // Whichever session read them has their words: what it writes there may answer them, though their row still waits (lines-told.ts).
  const [{ noteLinesTold }, { readThreads }] = await Promise.all([import('../../core/org/lines-told.js'), import('../../core/org/threads-store.js')])
  noteLinesTold(header(req, 'x-walnut-caller-sid') || undefined, (await readThreads(task.id)).threads.find((t) => t.id === thread)?.messages.filter((m) => ids.has(m.id)) ?? [])
  res.json({ task_id: task.id, seen: own ? await repliesSeenByOwner(task.id, thread, messages as string[]) : 0 })
}))
/** What a PATCH `request` would make of the card, counted (core/org/request-call.ts): a route of its own, for a server from before it would take a flag on the write for nothing and write. */
orgThreadsV1Router.post('/tasks/:id/threads/:thread/request-count', leaderOnly, route(async (req, res) => {
  const task = await threadTask(req), id = await threadNowOf(req, task.id)
  if (!requestResponseNow()) throw new ThreadError('bad_input', 409, 'request: threads_request_response is off, so there is no Request to count.')
  const b = body(req), groups = Array.isArray(b.requests) ? b.requests as unknown[] : undefined, calls = groups ? null : requestCallOf(b.request)
  if (!groups && !calls) throw new ThreadError('bad_input', 400, 'request is what to count: {"title":"...","messages":["#12","#15"]}, or {"in":"#18","messages":["#12"]}; or requests: a list of them.')
  const there = await threadWhereItLives(task.id, id, false)
  res.json({ task_id: task.id, ...await (groups ? tryRequestGroups(there?.node ?? task.id, id, groups) : tryRequestCalls(there?.node ?? task.id, id, calls!)) })
}))
orgThreadsV1Router.post('/tasks/:id/threads/:thread/undo', leaderOnly, route(async (req, res) => {
  const task = await nodeTask(req)
  const b = body(req)
  // The thread as the card names it, never followed through a merge: a merged thread's own record has an Undo too.
  const id = threadIdOf(req)
  const named = await namedPlace(task.id, id, ownerOf(req, b))
  // His own choice on a decision, named by the decision's id: taken back while another option could still be pressed (core/org/thread-pick-back.ts).
  if (b.kind === 'pick') {
    const askId = str(b, 'ask_id')
    if (!askId) throw new RouteError(400, 'bad_request', 'ask_id must be the id of the decision whose choice is taken back.')
    const node = named?.node ?? (await threadWhereItLives(task.id, id, false))?.node ?? task.id
    const { takePickBack } = await import('../../core/org/thread-pick-back.js')
    const { undone, sent } = await takePickBack(node, id, askId)
    const now = (await readThreads(node)).threads.find((t) => t.id === id)
    return void res.json({ task_id: node, undone, sent, thread: now ? await inItsTree(node, now) : null })
  }
  const kind = CHANGE_KINDS.find((k) => k === b.kind)
  if (!kind) throw new RouteError(400, 'bad_request', `kind must be one of ${CHANGE_KINDS.join(', ')}, pick.`)
  const at = str(b, 'at') ?? ''
  if (!Number.isFinite(Date.parse(at))) throw new RouteError(400, 'bad_request', 'at must be the time of the change, as the thread list gives it (undoable).')
  const other = str(b, 'thread')
  const { undoThreadChange } = await import('../../core/org/thread-change-undo.js')
  const out = await undoThreadChange(named?.node ?? task.id, id, { kind, at, ...(other ? { thread: other } : {}) }, await writerOf(req))
  const thread = out.thread ? await inItsTree(out.node, out.thread) : null
  res.json({ task_id: out.node, thread })
}))

/**
 * The node's own write that gave the thread's work away (a task added or named, or the thread set
 * pending): a reply of this turn filed under his message waiting there is holding words, not his
 * answer (core/org/thread-handed-on.ts). Only the node itself: his writes, Walnut's and a letter's never.
 */
async function noteNodeHandOff(node: string, by: ThreadWriter, was: OrgThread | undefined, patch: ThreadPatch, after: OrgThread): Promise<void> {
  if (by !== `task:${node}`) return
  const { handedByWrite, noteHandedOn } = await import('../../core/org/thread-handed-on.js')
  const tasks = handedByWrite(was, patch, after)
  if (tasks) noteHandedOn(after, tasks)
}
