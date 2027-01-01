/**
 * Every message the user sends to an Org node (Main, a VP, a lead) is filed as one of its
 * Threads (threads-model.ts), on the send path itself (hints/hint-send.ts), so no request is
 * left to an agent's memory. The node is told in the same message which thread it went to and
 * which threads are open (the `threads` message hint), so it can put a message about an open
 * subject under that thread and keep each one current.
 *
 * What counts: words a person typed into the node's chat (the web, the phone, the CLI, the
 * relay), and the note he wrote answering one of its letters. Not a peer's or Walnut's message,
 * not a slash command, not a letter answered by a choice alone (that answers the node's own
 * question).
 */
import type { ThreadReply } from './thread-requests.js';
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { walnutLetterLanguage } from '../human-inbox/walnut-letters/languages.js';
import {
  fileMessage, isOpen, lastReactionAt, lastUserAt, movedAway, SAME_CONVERSATION_MS, newThreadId, newThreadMessageId, reactedSince, sortedThreads,
  type FileMessageInput, type OrgThread, type ThreadCloseHow, type ThreadDelivery, type ThreadMessage, type ThreadsFile, type ThreadState, type ThreadWriter,
} from './threads-model.js';
import { exchangesOf, snoozedNow, watchedNow, summaryBehindHim, summaryOwed } from './thread-view.js';
import { keepsThreads, threadsOnNow } from './keeps-threads.js';
import { askThreadsOn, holdsAskThreadsOnly, isAskThread, repliedSinceAsk } from './ask-threads.js';
import { askMarkId } from './ask-thread-mark.js';
import { endedByLine, type EndedAsk, type ReportAsk } from '../sessions/report-asks-now.js';
import { heldAsChat, joinWords } from './thread-agent-files-switch.js';
import { cardTagLine } from '../../lib/card-tag.js';
import { letterThreadId } from './letter-thread-model.js';
import { askCardForAnswer, type AskingTaskOf } from './ask-thread-open.js';
import { cardAnswerFit, cardAnswerThread } from './card-answer-thread.js';
import { choiceIn } from '../ask-options.js';
import { threadsLayersNow } from './thread-layers-switch.js';
import { asksDecision, endsUndecided } from './undecided.js';
import { endedWait } from './asked-answer.js';
import { nothingLeft, withoutCredentials } from '../credential-text.js';
import { cutToWidth } from '../../lib/thread-latest.js';
import { asksBranchOut, branchFromOf, branchOutRequest } from './thread-branch-out.js';
import { userWordsOf } from './thread-row-words.js';
import { boxQuestionOf, type BoxRef } from './thread-box-follow-up.js';
import { NO_REPLY, type PressRef } from './box-ref.js';
import { askedSince, handledBy } from './request-replied.js';
import { answeredAll, pickedIn } from './thread-picked.js';
import { isDecisionAck } from './decision-ack.js';
import { decisionSettled, validReplies } from './thread-requests.js';
import { newestOfChain } from './thread-requests-said.js';
import { stillAsks } from './ask-alike.js';
import { answeredAsk, spokeOf } from './same-question.js';
import { boxInputOn } from './box-input-switch.js';
import { looseNews, looseWords, noteLooseTold } from './request-loose.js';
import { requestNote, type RequestNote } from './request-place.js';
import { requestResponseNow } from './request-response-switch.js';
import { saidNoteOf, type SaidNote } from './thread-capture-said.js';
import { mergedAway } from './thread-merged-record.js';
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { asksThere, picksChoice } from './thread-return.js';
import { idOverPlace, placeOf, pressedQuestion } from './pressed-question.js';
import { pressOf, pressedOnThread } from './thread-pressed.js';
import { pressedButtonLine, type PressedButton } from '../pressed-button.js';
import { namingThreads } from './threads-named.js';

// His own words in a message: thread-row-words.ts (pure, shared with the web's chat match).
export { userWordsOf, type UserWords } from './thread-row-words.js';

/** Open threads named to the node with each message (the newest). */
export const HINT_OPEN_MAX = 12;
/** A close older than this is not news to the node. */
const CLOSE_NEWS_MS = 3 * 24 * 3600_000;

export interface ThreadHintState {
  /** The thread this message went to. */
  threadId: string;
  title: string;
  /** A new thread was opened for it. */
  created: boolean;
  /** The user sent it from the thread's Follow up. */
  followUp: boolean;
  /** It asks again about this closed thread. */
  follows?: { id: string; title: string };
  /** This send was filed already (a retry with its id): nothing new. */
  duplicate: boolean;
  open: Array<{ id: string; title: string; state: ThreadState; snoozedUntil?: string; watchedBy?: ThreadWriter }>;
  /** Threads closed since the node was last told, and by whom. */
  closed: Array<{ id: string; title: string; how: ThreadCloseHow; by: ThreadWriter }>;
  /** The Follow up named a thread that moved to another node with its work: filed there (thread-follow.ts). */
  movedTo?: { task: string; title: string };
  /** `movedTo` is the task below that owns it (threads_pop_up): it gets his words (thread-reply.ts). */
  popped?: boolean;
  /** It went to a thread it did not name (threads-model.ts FileMessageResult.joined). */
  joined?: 'reopened' | 'reaction';
  /** His words ended the decision that waited on him there (threads_answer_before_ask, thread-return.ts). */
  endedAsk?: true;
  /** He acknowledged the question instead, and chose nothing (decision-ack.ts): `endedQuestion` says which. */
  acked?: true;
  /** That question was over before the press came (he answered it on another screen meanwhile): it closed nothing. */
  ackedLate?: true;
  /** It waits on in words he had not read when he pressed (ackedNothing): nothing was filed. */
  ackedUnread?: true;
  /** Each question they ended, in quotes and with its id, on one line (endedQuestionOf). Absent: it is not known which. */
  endedQuestion?: string;
  /** His words in the chat ended questions of the task's report (sessions/report-asks-now.ts): each as `endedQuestion` names one, those with no option chosen, and those his line may choose an option of. */
  endedReport?: { question?: string; maybeChose?: string };
  /** Only that is told: the task keeps no Threads, so where his words were filed means nothing to it (askThreadCapture). */
  endedOnly?: true;
  /** His message pressed one of the card's buttons (thread-pressed.ts): the line that says so names them all (pressed-button.ts). */
  pressed?: PressedButton;
  /** Only that, and `endedReport`, is told: nothing was filed the session hears of (thread-pressed.ts hintWithPress, withReportEnded). */
  pressedOnly?: true;
  /** With `card`: the thread has no title of its own yet, so the line it asks for carries one. */
  untitled?: boolean;
  /** threads_request_response: the Request his message is taken for, and the others there (request-place.ts). */
  requests?: RequestNote;
  /** With `card`, the reply as the card in force: the line may say update, and his message's number (thread-capture-said.ts). */
  said?: SaidNote;
  /** A new thread marked chat only (thread-chat-first.ts): the note says it is chat, never a placement. */
  chatNote?: boolean;
  /** An open thread waiting on his decision, read from every thread (`open` is capped): his words may answer it. */
  waits?: string;
  /** Typed in one box of its card (threads_box_input): the question it follows, in a few words (thread-box-follow-up.ts). */
  box?: { kind: 'his' | 'opener' | 'description'; words: string };
  /**
   * The new thread is a sub-thread he branched out of this one from one reply card
   * (thread-branch-out.ts): nothing is offered to merge, which would undo his Branch out.
   */
  branchedOut?: { id: string; title: string };
}

export interface ThreadCapture {
  hint: ThreadHintState;
  /** Filed with no threads hint to the session (a task that keeps no Threads of its own: ask-threads.ts). */
  silent?: true;
  /** The plain filing on this node's own thread: a send may answer before it (thread-filings.ts). */
  afterAnswer?: true;
  /** Store the message. Call after the text is safely queued. `told`: the threads hint went out
   *  with it, so the closes it named are told. Never throws. */
  commit(opts: { told: boolean }): Promise<void>;
}

/**
 * Plan filing this message for the node `task`: read its threads, decide where the message goes
 * (exactly as the store will), and hand back what to tell the node plus the write. Null when the
 * task is not an Org node or the message holds none of the user's words.
 */
/**
 * His reply to a task that keeps no Threads of its own (ask_threads, ask-threads.ts): filed only on a
 * thread opened for its question, the one his Follow up names or the one his card answer quotes
 * (card-answer-thread.ts); every other word of his stays unfiled. The session reads his words as any
 * chat message, with no threads hint, but for one line when they pick none of the choices
 * (threads_answer_before_ask): they ended that decision and are answered first. Null when no ask thread takes it.
 */
async function askThreadCapture(task: AskingTaskOf, input: CaptureInput, words: NonNullable<ReturnType<typeof userWordsOf>>): Promise<ThreadCapture | null> {
  const taskId = task.id;
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  const nothing = await ackedNothing(taskId, input);
  if (nothing) return nothing;
  const store = await import('./threads-store.js');
  const { threads } = await store.readThreads(taskId), open = threads.filter((t) => isAskThread(t) && !t.closed && !t.movedTo);
  const at = new Date(input.now ?? Date.now()).toISOString();
  const target = input.threadId ? open.find((t) => t.id === input.threadId)
    : words.via === 'chat' ? await askCardForAnswer(task, threads, { text: words.text, at, key: input.key }) ?? cardAnswerThread(open, words.text) : null;
  if (!target) return null;
  const messageId = newThreadMessageId();
  const draft: FileMessageInput = {
    text: words.text, images: words.images, via: input.threadId ? 'follow-up' : words.via, threadId: target.id,
    key: input.key ?? `fu-${messageId}`, onCard: true, ...(input.sid ? { sid: input.sid } : {}),
    // A filing only (a drained send): not live from his card (threads-model.ts ThreadMessage.notLive).
    ...(input.fileOnly ? { notLive: true as const } : {}),
    ...(input.press ? { press: input.press } : {}),
    ...await boxFields(input),
    newThreadId: newThreadId(), messageId, at, lang: await walnutLetterLanguage(),
  };
  const inBox = !!input.box && !idOverPlace(target, input.press, placeOf(input.box));
  const ended = answerBeforeAskNow() && endsAskThread(target, words.text, inBox, input.press, at);
  const pressed = ended || inBox ? undefined : pressedOnThread(target, words.text, undefined, pressedQuestion(target, words.text, input.press)?.by);
  return {
    hint: { threadId: target.id, title: target.title, created: false, duplicate: false, followUp: !!input.threadId, open: [], closed: [], ...(ended ? { ...(isDecisionAck(words.text) ? { acked: true as const } : { endedAsk: true as const, endedOnly: true as const }), ...endedQuestionOf(target) } : {}), ...(pressed ? { pressed } : {}) },
    ...(ended ? {} : { silent: true as const }),
    async commit() {
      await store.fileThreadMessage(taskId, draft).catch((err) => log.session.warn('org threads: reply on an ask thread not filed', { taskId, threadId: target.id, error: err instanceof Error ? err.message : String(err) }));
    },
  };
}

type CaptureInput = Parameters<typeof prepareThreadCapture>[0];

/**
 * His Acknowledge of a question asked in other words since his card drew it, by a way that could not refuse it (a relay from
 * another machine): filed, it would end the words he has not read, so nothing of it is, and his task is told so. Else null.
 */
async function ackedNothing(taskId: string, input: CaptureInput): Promise<ThreadCapture | null> {
  const { threadId, press, message, key } = input;
  if (!threadId || press?.saw === undefined || !await (await import('./held-send.js')).acksUnreadThere({ taskId, threadId, text: message, press, key })) return null;
  return { hint: { threadId, title: '', created: false, duplicate: false, followUp: !!input.threadId, open: [], closed: [], ackedUnread: true }, async commit() {} };
}

/**
 * His words on a thread Walnut opened for the task's question, which it still asks him there with choices, pick none of
 * them: they ended that question. Not once he answered it, nor typed in one box of its card (a question about that box). Pure.
 */
function endsAskThread(t: OrgThread, text: string, inBox: boolean, press: PressRef | undefined, at: string): boolean {
  const options = t.reportAsk?.options ?? [];
  if (!isAskThread(t) || !options.length || inBox || repliedSinceAsk(t, t.reportAsk!.at) || (press?.ask === undefined && askedSince(t as never, { at, drewTo: press?.drewTo }))) return false;
  // His page says which question he answers and with what: another than this one, or an option of it, ends nothing here.
  const named = pressedQuestion(t, text, press);
  if (named && (!named.waits || named.pick !== undefined)) return false;
  const frame = cardAnswerFit([t], text)?.card.words, said = frame ?? text;
  // The very test his press is told by (thread-pressed.ts): words it calls no press ended the question.
  return !choiceIn(said, options, { card: frame !== undefined }) && !picksChoice(t, said);
}

/**
 * The filing planned for his words, with the store's second write of a Branch out from one card
 * (threads-store.ts branchOutFiled, thread-branch-out.ts) when the box asks one: the node is told
 * the sub-thread his words open, under the id the store will give it. Anything else is the plan as filed. Pure but for the switch.
 */
function branchOutPlan(plan: ReturnType<typeof fileMessage>, draft: FileMessageInput, at: string): ReturnType<typeof fileMessage> & { branchedOut?: OrgThread } {
  if (plan.duplicate || plan.created || !draft.threadId || !asksBranchOut(draft.reReplies) || !threadsLayersNow()) return plan;
  try {
    const from = branchFromOf(plan.thread, plan.message);
    const r = branchOutRequest(plan.file, plan.thread.id, plan.message.id, 'human', at, { hang: true, ...(draft.newThreadId ? { newId: draft.newThreadId } : {}), ...(from ? { from } : {}), ...(draft.lang ? { lang: draft.lang } : {}) });
    return { ...plan, file: r.file, thread: r.thread, created: true, branchedOut: r.from };
  } catch {
    return plan;
  }
}

/**
 * The box a Follow up was typed in, as every filing of it takes it (threads-model.ts FileMessageInput
 * re, reAt, boxOff; threads_box_input): the box always, so the message never reads more than it, kept
 * or refused; the time its Acknowledge drew only on a live send with the switch on; the switch off
 * refuses the box and keeps the mark. Every filing a box send can reach spreads it
 * (tests/core/org/thread-box-lost-guard.test.ts).
 */
export async function boxFields(input: Pick<CaptureInput, 'threadId' | 'box' | 'fileOnly'>): Promise<Pick<FileMessageInput, 're' | 'reAt' | 'boxOff' | 'reReplies' | 'reReply' | 'fromCard' | 'drewTo'>> {
  if (!input.threadId || !input.box) return {};
  // A Reply from one card of the retired request view (BoxRef.replies) names its request and its replies
  // itself: kept whatever threads_box_input says, those replies alone read (threads-model.ts fileMessage).
  // A name no reply holds reads nothing: the screen's Follow up on a request names "A0" (replies count
  // from 1), so his words are a new request that follows that one up, nothing of it read or answered.
  // The one reply he pressed Reply on, with the time his card drew: said since, it is not the reply he read (threads-model.ts).
  const reply = { ...(input.box.drewTo ? { drewTo: input.box.drewTo } : {}), ...(input.box.reply ? { reReply: { id: input.box.reply, ...(input.box.at ? { at: input.box.at } : {}) } } : {}) };
  // With A0 the time is the chat card's own: it says where his words stand, and reads nothing (ThreadMessage.fromCard).
  const fromCard = !input.box.reply && input.box.at && input.box.replies?.includes(NO_REPLY) ? { fromCard: input.box.at } : {};
  if (input.box.replies?.length) return { re: input.box.re, reReplies: input.box.replies, ...reply, ...fromCard };
  const on = await boxInputOn();
  return { re: input.box.re, ...(on && !input.fileOnly && input.box.at !== undefined ? { reAt: input.box.at } : {}), ...(on ? {} : { boxOff: true as const }), ...reply };
}

/**
 * The record his Follow up's announce named (thread-follow-up-intent.ts followUpOwnerFor), checked
 * again now: undefined when none was named or it no longer holds (the capture reads the id as
 * before), null for this node's own.
 */
async function ownedPlace(taskId: string, input: { threadId?: string; key?: string }) {
  if (!input.threadId || !input.key) return undefined;
  const owner = (await import('./thread-follow-up-intent.js')).followUpOwnerFor(taskId, input.key, input.threadId);
  if (!owner) return undefined;
  return (await import('./thread-id-place.js')).namedPlace(taskId, input.threadId, owner).catch(() => undefined);
}

/** What a send files: the thread it names is there for it, and for the write that follows, also past its week (threads-named.ts). */
export async function prepareThreadCapture(input: Parameters<typeof captureOf>[0]): Promise<ThreadCapture | null> {
  const names = input.threadId ? [input.threadId] : [], plan = await namingThreads(names, () => captureOf(input));
  return plan && names.length ? { ...plan, commit: (...args) => namingThreads(names, () => plan.commit(...args)) } : plan;
}

async function captureOf(input: {
  task: (AskingTaskOf & { threads_on?: boolean }) | null | undefined;
  message: string;
  inChat: boolean;
  /** The Follow up button named this thread. */
  threadId?: string;
  /** The send's own id (the phone's qm- id), so a retry of it is filed once. */
  key?: string;
  /** The node session it goes to: its answer is read there (thread-answers.ts). */
  sid?: string;
  now?: number;
  /** Filed after the fact (the drain's filing only), with when its session last ended a turn (threads-model.ts FileMessageInput.filedLate). */
  filedLate?: { nodeTurnEnd?: string };
  /**
   * File it, never send it: the words already reached a session (a send this leader files when it
   * drains its record, delivered-send-filing.ts). A thread that moved or belongs to a task below gets
   * the message filed where it lives now, and no session is sent anything.
   */
  fileOnly?: boolean;
  /** The box of the named thread's card it was typed in (threads_box_input; thread-box-follow-up.ts BoxRef). */
  box?: BoxRef;
  /** The question his press answers and the option he pressed, as his page drew them (box-ref.ts). */
  press?: PressRef;
  /** The questions of the task's report that wait on him as he writes this (sessions/report-asks-now.ts): a line in the chat ends them. */
  reportAsks?: readonly ReportAsk[];
}): Promise<ThreadCapture | null> {
  const task = input.task;
  // Off as a whole (the experiment threads): no message is filed.
  if (!task || !threadsOnNow()) return null;
  const keeps = keepsThreads(task);
  // ask_threads: a task with no Threads of its own holds the threads opened for its questions (ask-threads.ts).
  const holder = !keeps && !task.org_role && holdsAskThreadsOnly(task, await askThreadsOn());
  const words = keeps || holder ? userWordsOf(input.message, { inChat: input.inChat }) : null;
  if (!words) return null;
  if (!keeps) return askThreadCapture(task, input, words);
  // Every replica keeps no Threads: the leader files his message when it gets it.
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  const nothing = await ackedNothing(task.id, input);
  if (nothing) return nothing;
  const store = await import('./threads-store.js');
  let cur = await store.readThreads(task.id);
  const at = new Date(input.now ?? Date.now()).toISOString();
  const messageId = newThreadMessageId();
  // His note answering a letter a thread of this node holds (letters_as_threads) goes under that thread.
  const letterThread = !input.threadId && words.letter ? cur.threads.find((t) => t.id === letterThreadId(words.letter!) && !movedAway(t)) : undefined;
  // His answer from a card names no thread: it goes under the one that asked it, never a new one (card-answer-thread.ts).
  const fromCard = !input.threadId && !letterThread && words.via === 'chat';
  const placed = fromCard ? await askCardForAnswer(task, cur.threads, { text: words.text, at, key: input.key }) : null;
  if (placed) cur = await store.readThreads(task.id);
  const cardThread = placed ?? (fromCard ? cardAnswerThread(cur.threads.filter((t) => !movedAway(t)), words.text) : null);
  const named = input.threadId ?? letterThread?.id ?? cardThread?.id;
  // Its session ends its reply with card lines: the store marks his new thread chat only (asksLines).
  const draft: FileMessageInput = {
    text: words.text, images: words.images, via: input.threadId ? 'follow-up' : words.via,
    asksLines: true,
    ...(words.about ? { about: words.about } : {}),
    ...(words.letter ? { letter: words.letter } : {}),
    ...(cardThread ? { onCard: true } : {}),
    ...(named ? { threadId: named } : { joinRecent: windowMs('WALNUT_THREAD_JOIN_SECS', SAME_CONVERSATION_MS) }),
    // A Follow up carries a key of its own, so a send of it on to the node holding the thread now
    // (it moved between this plan and the write) finds it filed (thread-follow.ts deliverMovedFollowUp).
    ...(input.key || input.threadId ? { key: input.key ?? `fu-${messageId}` } : {}),
    ...(input.sid ? { sid: input.sid } : {}),
    ...(input.filedLate ? { filedLate: input.filedLate } : {}),
    // A filing only (a drained send): not live from his card (threads-model.ts ThreadMessage.notLive).
    ...(input.fileOnly ? { notLive: true as const } : {}),
    // Typed in one box of the named card (threads_box_input): filed with that box.
    ...await boxFields(input),
    ...((input.threadId || cardThread) && input.press ? { press: input.press } : {}),
    newThreadId: newThreadId(), messageId, at,
    // The title the store will give a picture alone, in the letter language.
    lang: await walnutLetterLanguage(),
  };
  // The card he typed in, as its announce named it (follow-ups PUT `owner`): that task's record, never read again by id.
  const owned = await ownedPlace(task.id, input);
  // A Follow up on a thread that moved on: his message goes to the node holding it now, filed in
  // the thread there; this node is told it is not its own (thread-follow.ts).
  const away = input.threadId && !owned ? cur.threads.find((t) => t.id === input.threadId && movedAway(t)) : undefined;
  if (away?.movedTo) {
    const holder = await store.threadHolder(away.movedTo.task, away.id).catch(() => null);
    const movedTo = { task: holder?.node ?? away.movedTo.task, title: holder?.title ?? away.movedTo.title };
    const message = input.message;
    const key = draft.key!;
    return {
      hint: { threadId: away.id, title: away.title, created: false, duplicate: false, followUp: true, open: [], closed: [], movedTo },
      async commit() {
        const { deliverMovedFollowUp } = await import('./thread-follow.js');
        await deliverMovedFollowUp({ node: movedTo.task, threadId: away.id, title: away.title, message, key, from: task.id, filed: false, ...(input.box ? { box: input.box } : {}), ...(input.press ? { press: input.press } : {}), ...(input.fileOnly ? { fileOnly: true, at, ...(input.filedLate ? { filedLate: true } : {}) } : {}) });
      },
    };
  }
  // threads_pop_up: a Follow up on a task's thread below it (an older client sends it to this
  // node's chat): his words go to that one record and its owner; this node is told it is not its own.
  // A merge's record here by that id is no thread of this node's (thread-popup.ts elsewhereThread): a live one below is the card he typed in.
  const below = owned !== undefined ? owned : input.threadId && !cur.threads.some((t) => t.id === input.threadId && !mergedAway(t))
    ? await (await import('./thread-popup.js')).elsewhereThread(task.id, input.threadId).catch(() => null) : null;
  if (below) {
    const { title } = (await (await import('./thread-popup.js')).poppedOne(below)).owner;
    return {
      hint: { threadId: below.thread.id, title: below.thread.title, created: false, duplicate: false, followUp: true, open: [], closed: [], movedTo: { task: below.node, title }, popped: true },
      async commit() {
        // Filed only: on the owner's thread with no delivery waiting, so nothing wakes the owner to send it.
        // It says the list he typed it in (`via`, as thread-reply.ts writes), so an answer to it he has
        // not read keeps the card listed there (thread-view.ts unreadReplyLists); delivered and told: the
        // words reached a session already, and nothing about it is told again (review F4).
        const typedHere: ThreadDelivery = { state: 'delivered', at, via: task.id, told: true };
        const filing = input.fileOnly
          ? store.fileThreadMessage(below.node, { text: words.text, images: words.images, via: 'follow-up', threadId: below.thread.id, at, key: draft.key!, notLive: true, delivery: typedHere, ...(draft.press ? { press: draft.press } : {}), ...(draft.drewTo ? { drewTo: draft.drewTo } : {}), ...(draft.re ? { re: draft.re } : {}), ...(draft.fromCard ? { fromCard: draft.fromCard } : {}), ...(input.filedLate ? { filedLate: {} } : {}) })
          : import('./thread-reply.js').then(({ replyOnThread }) => replyOnThread({ viewer: task.id, node: below.node, threadId: below.thread.id, text: words.text, images: words.images, by: 'human', at, key: draft.key!, viewerHeard: true, ...(draft.press ? { askId: draft.press.ask, ...(draft.press.pick ? { pick: draft.press.pick } : {}) } : {}), ...(draft.drewTo ?? draft.press?.drewTo ? { drewTo: draft.drewTo ?? draft.press?.drewTo } : {}), ...(draft.re ? { re: draft.re } : {}), ...(draft.reReplies ? { reReplies: draft.reReplies } : {}), ...(draft.reReply ? { reReply: draft.reReply } : {}), ...(draft.fromCard ? { fromCard: draft.fromCard } : {}) }));
        await filing.catch((err) => log.session.warn('org threads: reply below not filed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
      },
    };
  }
  // The same pure step the store runs, on the copy read now: the node is told what will be.
  const filedPlan = fileMessage(cur, draft);
  // His words from a card's Branch out: the store files them there, then makes them a sub-thread (thread-branch-out.ts).
  const planned = branchOutPlan(filedPlan, draft, at);
  const nowMs = Date.parse(at);
  // A thread this message opened again is no close to tell.
  const closed = cur.threads.filter((t) => t.closed && !t.closed.told && t.id !== planned.thread.id && nowMs - Date.parse(t.closed.at) < CLOSE_NEWS_MS);
  // A Branch out: his words are a sub-thread by his own press, so no open thread is offered to merge it into.
  const branched = planned.branchedOut;
  const others = branched ? [] : sortedThreads(planned.file.threads).filter((t) => isOpen(t) && t.id !== planned.thread.id);
  const open = others.slice(0, HINT_OPEN_MAX);
  // Before the cap: an older decision past HINT_OPEN_MAX is still named (review 2026-12-17 N6).
  // A line in the chat, which names no question, ends the ones the report asks.
  const endedReport = input.inChat && !spokeOf(planned.thread, planned.message, askMarkId(planned.thread)) ? endedByLine(input.reportAsks ?? [], words.text, input.press) : [];
  const waits = others.find(asksDecision);
  const follows = planned.thread.follows ? cur.threads.find((t) => t.id === planned.thread.follows) : undefined;
  // The box the store takes it for (fileMessage kept `re`): the node hears which question it follows.
  // A Branch out's box is a card of the thread it branched out of, where that message stays: that
  // thread as the plan resolved it (an id merged away names its target, whose record holds the box).
  const boxThread = cur.threads.find((t) => t.id === (branched ? branched.id : planned.thread.id)) ?? planned.thread;
  // A reply on a card of a task below is on its thread before its task is woken (thread-reply.ts): a duplicate here, which hears its question all the same.
  const about = planned.message.re ? boxQuestionOf(boxThread, planned.message.re) : null;
  const said = await saidNoteOf(task.id, cur, planned.file, planned.message.id, at);
  // Kept on the message as it was filed (`took`): his reply from a card above is filed before this send. A letter's answer says its press itself (letter-ops.ts).
  const pressed = planned.message.via !== 'letter' ? pressOf(boxThread, planned.message) : undefined;
  // His answer to a question the card asks no more leaves the one it asks now with him.
  const answersAnother = !planned.message.re && pressedQuestion(boxThread, words.text, input.press)?.waits === false;
  // The questions his words ended in the Request he typed them in (request-replied.ts), on the thread already or by this filing; one whose option he picked is told as his press, when it is one.
  const m = planned.message, itsAsks = m.re || (answerBeforeAskNow() && m.chose) ? (planned.duplicate ? answeredAll(boxThread, m) : handledBy(boxThread as never, m).ends.map((w) => w.r)).filter((r) => !pressed || !pickedIn(r, m)) : [];
  const hint: ThreadHintState = {
    threadId: planned.thread.id, title: planned.thread.title, created: planned.created, duplicate: planned.duplicate,
    followUp: !!input.threadId && !planned.created,
    ...(planned.joined ? { joined: planned.joined } : {}),
    ...(follows ? { follows: { id: follows.id, title: follows.title } } : {}),
    open: open.map((t) => ({ id: t.id, title: t.title, state: t.state, ...(snoozedNow(t, nowMs) ? { snoozedUntil: t.snoozed!.until } : {}), ...(watchedNow(t) ? { watchedBy: t.watched!.by } : {}) })),
    closed: closed.map((t) => ({ id: t.id, title: t.title, how: t.closed!.how, by: t.closed!.by })),
    ...(planned.thread.titled ? {} : { untitled: true }), ...(said ? { said } : {}),
    ...(requestResponseNow() && !planned.created ? { requests: looseNews(task.id, planned.thread.id, requestNote(planned.thread, planned.message as never)) } : {}),
    ...(planned.created && planned.thread.chatOnly ? { chatNote: true } : {}),
    ...(waits ? { waits: waits.id } : {}),
    ...(about ? { box: about } : {}),
    ...(isDecisionAck(m.text) ? { acked: true as const, ...(closesNothing(boxThread, m, planned.duplicate) ? { ackedLate: true as const } : {}), ...ackedQuestionOf(boxThread, m) } : itsAsks.length ? { endedAsk: true as const, ...endedQuestions(itsAsks.map(namedAsk)) } : answerBeforeAskNow() && planned.thread.state !== 'needs' && (planned.message.chose || asksThere(boxThread) || endsUndecided(boxThread, planned.message) || endsAskThread(boxThread, words.text, !!input.box, input.press, at)) && !answersAnother && !planned.message.picked ? { endedAsk: true as const, ...endedQuestionOf(boxThread, planned.message) } : {}),
    ...(endedReport.length ? { endedReport: reportEnded(endedReport) } : {}),
    ...(pressed ? { pressed } : {}),
    ...(branched ? { branchedOut: { id: branched.id, title: branched.title } } : {}),
  };
  return {
    hint,
    afterAnswer: true,
    async commit({ told }) {
      try {
        // Filed before its send (his reply from a card above): this session is where it went.
        if (planned.duplicate && !planned.message.sid && input.sid) await store.noteSentToSession(task.id, [planned.message.id], input.sid);
        if (!planned.duplicate) {
          const filed = await store.fileThreadMessage(task.id, draft);
          // The letter ended with his words between the plan and this write (held-his-words.ts): this session is where they went.
          if (filed.duplicate && filed.node === task.id && !filed.message.sid && input.sid) await store.noteSentToSession(task.id, [filed.message.id], input.sid);
          // Its ids were chosen ahead, so only a thread that moved in between (the Follow up's
          // target merged or closed a moment ago) lands elsewhere than the node was told.
          if (filed.thread.id !== planned.thread.id) {
            log.session.warn('org threads: filed elsewhere than told', { taskId: task.id, told: planned.thread.id, filed: filed.thread.id });
          }
          // The thread moved to another node between the plan and the write: that node gets his message
          // (filed there already; a filing only sends nothing).
          if (filed.node !== task.id && !filed.duplicate && !input.fileOnly) {
            const { deliverMovedFollowUp } = await import('./thread-follow.js');
            await deliverMovedFollowUp({ node: filed.node, threadId: filed.thread.id, title: filed.thread.title, message: input.message, key: draft.key!, from: task.id, filed: true });
          }
        }
        if (told) noteLooseTold(task.id, planned.thread.id, hint.requests);
        if (told) await store.noteClosesTold(task.id, closed.map((t) => t.id));
      } catch (err) {
        log.session.warn('org threads: message not filed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}

function q(s: string): string { return JSON.stringify(s); }

/** A window from the environment in seconds (0 turns it off), else its default. */
function windowMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n * 1000 : fallback;
}

/**
 * For a user's reply on a card in needs, with why. One rule prevents two failures: the same question
 * put back first reads as ignoring the reply, and an answer that drops a question still open leaves it
 * with nobody to raise it again. The rule spells out when to ask again, because a bare "ask again only
 * if one is still needed" lets a model answer and stop.
 */
const ENDED_ASK_RULE = 'Answer each thing he says first. If the matter still waits on him then (a question, "let me understand first", "not yet"), end that same reply with the decision asked again, fitted to his words: else the card reads finished and nobody raises it again. If his words settled or dropped it, ask nothing. The question back with no answer reads as his words being ignored. Only what he said yes to is a yes.';
/** `question`: each one they ended, in quotes with its id, so the agent asks that one again and no other, and never takes his words for a choice. */
const endedWords = (what: string, question?: string, chose?: string): string => `${[question || !chose ? `${what}${question ? `, no option chosen: ${question}.` : '.'}` : '', chose ? `${what}: ${chose}.` : ''].filter(Boolean).join(' ')} ${ENDED_ASK_RULE}`;
export const endedAskWords = (question?: string): string => endedWords('It ended the decision that waited there', question);
export const ENDED_ASK_WORDS = endedAskWords();
/** The same of the question the task itself asked him. `chose`: the ones his words may choose an option of, so the note claims nothing of that. */
export const endedQuestionWords = (question?: string, chose?: string): string => endedWords('His words ended the question you had waiting on him', question, chose);
export const ENDED_QUESTION_WORDS = endedQuestionWords();

/** The named question at most: 80 letters, a wide one (Chinese) counted as two, cut at a word (thread-latest.ts cutToWidth). */
export const ENDED_QUESTION_MAX = 80;
/** The question his message ended on `t`, for the note: a code or password in it is masked as in the title beside it, and one of nothing else, or a card with only a title, names none. Pure. */
function endedQuestionOf(t: OrgThread, m: Pick<ThreadMessage, 're' | 'reReplies'> = {}): Pick<ThreadHintState, 'endedQuestion'> {
  const w = endedWait(t, m);
  return w && (w.r || w.kind === 'report' || t.ask?.trim()) ? endedQuestions([w]) : {};
}
/** The same for each of `asks`, one after the other. */
function endedQuestions(asks: ReadonlyArray<{ ask: string; id?: string }>): Pick<ThreadHintState, 'endedQuestion'> {
  const each = asks.map((x) => ({ ...x, ask: withoutCredentials(x.ask) })).filter((x) => !nothingLeft(x.ask))
    .map((x) => `"${cutToWidth(x.ask.replace(/"/g, "'"), ENDED_QUESTION_MAX)}"${x.id ? ` (${x.id})` : ''}`);
  return each.length ? { endedQuestion: each.join(' and ') } : {};
}
/** The questions of the report his words ended, as the note names them. */
const reportEnded = (asks: readonly EndedAsk[]): NonNullable<ThreadHintState['endedReport']> => {
  const { endedQuestion: question } = endedQuestions(asks.filter((a) => !a.maybeChose)), { endedQuestion: maybeChose } = endedQuestions(asks.filter((a) => a.maybeChose));
  return { ...(question ? { question } : {}), ...(maybeChose ? { maybeChose } : {}) };
};
/** `hint` with the questions of the report his words `text` ended, for a chat message no thread took (a task that keeps none). None ended: `hint` itself. Pure. */
export function withReportEnded(hint: ThreadHintState | undefined, asks: readonly ReportAsk[], text: string, press?: PressRef): ThreadHintState | undefined {
  const ended = endedByLine(asks, text, press);
  if (!ended.length) return hint;
  return { ...(hint ?? { threadId: '', title: '', created: false, duplicate: false, followUp: false, open: [], closed: [], pressedOnly: true }), endedReport: reportEnded(ended) };
}
/** A decision of a card as that names it. */
const namedAsk = (r: ThreadReply): { ask: string; id?: string } => ({ ask: r.ask ?? r.text, ...(r.askId ? { id: r.askId } : {}) });

/** The question his Acknowledge `m` closed on `t`: the one his press named, the one of the box it stood in, else the card's own. */
function ackedQuestionOf(t: OrgThread, m: ThreadMessage): Pick<ThreadHintState, 'endedQuestion'> {
  const id = answeredAsk(m), at = id ? pressedQuestion(t, m.text, { ask: id }) : undefined;
  return at?.ask ? endedQuestions([{ ask: at.ask, ...(at.id ? { id: at.id } : {}) }]) : endedQuestionOf(t, m);
}
/** His Acknowledge `m` named a question of `t` that was over before it came. `filed`: `t` holds it already, so what it ended says. A letter answered before takes none (letter-ops.ts). */
function closesNothing(t: OrgThread, m: ThreadMessage, filed: boolean): boolean {
  if (m.via === 'letter') return false;
  const asksOf = (h: { replies?: unknown } | undefined) => validReplies(h?.replies).filter((r) => r.kind === 'ask');
  if (filed) return !m.took && ![t.opener, ...t.messages].some((h) => asksOf(h).some((r) => r.acted?.at === m.at));
  // One asked again since the card was drawn: the asking that stands is the one it closes (thread-requests-write.ts boxAsk).
  if (m.re) { const all = validReplies((m.re === 'opener' ? t.opener : t.messages.find((x) => x.id === m.re))?.replies), named = all.filter((r) => r.kind === 'ask' && m.reReplies?.includes(r.name)).map((r) => newestOfChain(all, r)); return named.length > 0 && named.every(decisionSettled); }
  const id = m.onQuestion?.askId;
  return !!id && !stillAsks(t, id) && pressedQuestion(t, m.text, { ask: id })?.waits === false;
}
/** What the node reads beside his Acknowledge, whose own words say that it approves nothing: which question it closed, and that no reply is due. */
const ackedWords = (question?: string, late?: boolean): string => late ? `It closed nothing: ${question ? question : 'that question'} was over before it came, and what he answered there stands. It needs no reply.` : `It closed ${question ? question : 'the question that waited there'} without a choice. It needs no reply: go on with what does not need that answer.`;

const ACKED_UNREAD = 'it closed nothing. You asked it in other words after his card was drawn, he has not read those, and the question still waits on him. It needs no reply.';

/** What his words `m` ended on the card `t`, for a message told beside the first one (thread-reply.ts), whose note says its own; '' when they ended none or picked an option. */
export function endedByWords(t: OrgThread, m: ThreadMessage): string {
  const asks = answeredAll(t, m).filter((r) => !pickedIn(r, m));
  if (isDecisionAck(m.text)) return ackedWords(endedQuestions(asks.map(namedAsk)).endedQuestion ?? ackedQuestionOf(t, m).endedQuestion, closesNothing(t, m, true));
  return asks.length ? endedAskWords(endedQuestions(asks.map(namedAsk)).endedQuestion) : '';
}

/**
 * What the `threads` hint tells the node about this message: where it was filed, and for a new
 * thread the open ones it might belong to. Only the facts of this message; the rules for keeping
 * threads are in the node's prompt (thread-rules.ts threadsRules). The text stays concise because it
 * is sent with every message, and repeating rules the prompt already has only adds to its size.
 */
export function threadHintText(s: ThreadHintState): string {
  if (s.ackedUnread) return `his Acknowledge of the question in thread ${s.threadId}: ${ACKED_UNREAD}`;
  if (s.endedOnly) return endedQuestionWords(s.endedQuestion);
  const ended = s.endedReport ? endedQuestionWords(s.endedReport.question, s.endedReport.maybeChose) : '';
  if (s.pressedOnly) return [s.pressed ? pressedButtonLine(s.pressed) : '', ended].filter(Boolean).join(' ');
  let text: string;
  if (s.movedTo && s.popped) return `his reply in thread ${s.threadId} ${q(s.title)} of ${s.movedTo.title} (${s.movedTo.task}), a task below you: filed there, and it goes to that task. Not yours to act on.`;
  if (s.movedTo) return `a follow-up in thread ${s.threadId} ${q(s.title)}, which moved to ${s.movedTo.title} (${s.movedTo.task}) with its work: filed there, and ${s.movedTo.title} reads it. Not yours to act on; at most tell him it is with ${s.movedTo.title} now.`;
  // the number his message takes, right after where it went ('' with it off: today's words).
  const n = s.said?.req !== undefined ? ` as #${s.said.req}` : '';
  // A new thread already reads "filed as": its number in brackets, so the note says "as" once, and its
  // head stays the one the reader knows (reply-thread.ts HEAD_RE).
  const nNew = s.said?.req !== undefined ? ` (#${s.said.req})` : '';
  if (s.duplicate) text = `already filed under thread ${s.threadId} ${q(s.title)}${n}.${s.box ? boxWords(s.box) : ''}`;
  else if (s.followUp) {
    text = s.joined === 'reopened'
      ? `a follow-up in thread ${s.threadId} ${q(s.title)}, which was closed: filed there${n}, and the thread is open again.`
      : `a follow-up in thread ${s.threadId} ${q(s.title)}, filed there${n}.${s.box ? boxWords(s.box) : ''}`;
  } else if (s.created && s.branchedOut) {
    // His Branch out made it a sub-thread: no merge offered, which would undo it.
    text = `filed as new thread ${s.threadId}${nNew}, a sub-thread he branched out of ${s.branchedOut.id} ${q(s.branchedOut.title)}: keep it apart.${s.box ? boxWords(s.box) : ''}`;
  } else if (s.created && s.chatNote) {
    // His message is chat until a thread takes it: thread_create opens one for it, so no id is offered (thread-explicit-open.ts).
    text = `his message${nNew} is chat until a thread takes it.`;
    // A decision waiting on him: his words may answer it, and only the node's line there says so.
    const waits = s.waits ?? s.open.find((t) => t.state === 'needs')?.id;
    if (waits) text += ` ${waits} waits on him: if this answers it, say so there.`;
  } else if (s.created) {
    text = `filed as new thread ${s.threadId}${s.follows ? ` (asks again about closed ${s.follows.id} ${q(s.follows.title)})` : ''}${nNew}.`;
    // Its title and a merge are said once, with the line below, never as a thread_update beside it (2026-11-25).
    if (s.open.length) text += ` Open: ${s.open.map((t) => `${t.id} ${q(t.title)}`).join('; ')}.`;
  } else text = `filed under thread ${s.threadId} ${q(s.title)}${n}.`;
  if (s.acked) text += ` ${ackedWords(s.endedQuestion, s.ackedLate)}`;
  if (s.pressed) text += ` ${pressedButtonLine(s.pressed)}`;
  // The line of a button he pressed names the question over it already.
  if (s.endedAsk) text += ` ${endedAskWords(s.pressed?.ask?.trim() ? undefined : s.endedQuestion)}`;
  if (ended) text += ` ${ended}`;
  if (s.closed.length) text += ` Closed since: ${s.closed.map((t) => `${t.id}${t.by === 'human' ? ' (by him)' : ''}`).join(', ')}.`;
  // The line his reply ends with, its thread filled in (the rule is in the prompt); none for a chat-only note, nor for his Acknowledge, which is owed no reply.
  if (!(s.created && s.chatNote) && !s.acked) text += cardLineWords(s);
  return text;
}

/** The question a box's Follow up follows, for the node (threads_box_input): one short clause. */
export function boxWords(b: NonNullable<ThreadHintState['box']>): string {
  return ` It follows ${b.kind === 'his' ? 'his question' : b.kind === 'opener' ? 'your first post' : 'your summary'} ${q(b.words)}.`;
}

/**
 * The words that ask for the reply's card line. A thread with no title of its own yet gets its
 * title in that line; a new thread beside open ones may be one of them, which is the line's merge.
 */
function cardLineWords(s: Pick<ThreadHintState, 'threadId' | 'created' | 'untitled' | 'open' | 'requests'>): string {
  return `${s.requests ? `${requestWords(s.requests, !!s.untitled)}${looseWords(s.threadId, s.requests)}` : ''}${lineWords(s)}`;
}
/** Which Request his message is taken for, so the agent speaks up only where it is another. A long card names the last few and where the rest are. */
function requestWords({ now, others, more }: RequestNote, untitled: boolean): string {
  // An untitled thread's line below asks for both already.
  if (!now) return untitled ? '' : ' No Request there yet: add request="new" title="..." about="..." to the line.';
  const rest = others.length ? ` Others there: ${others.map((r) => `#${r.no} ${q(r.title)}`).join(', ')}${more ? `, ${more} more: thread_get` : ''}.` : '';
  return ` It is taken as part of Request ${now.no === undefined ? '' : `#${now.no} `}${q(now.title)}.${rest} Another matter: say so with ${others.length ? 'request="#.." or ' : ''}request="new" in the line.`;
}
function lineWords(s: Pick<ThreadHintState, 'threadId' | 'created' | 'untitled' | 'open'>): string {
  const line = cardTagLine(s.threadId);
  // The state is the node's word on this reply, never the thread's status to him (thread-rules.ts cardRest says why, once).
  const states = 'reply state: wip, snoozed, done';
  // A thread just opened has none, whatever the mark says.
  if (!s.untitled && !s.created) return ` End your reply with: ${line} (${states}).`;
  const merge = s.created && s.open.length ? ` Same subject as an open one: ${joinWords(s.threadId)} instead.${threadsLayersNow() ? ' A separate question of one: add under="th-...".' : ''}` : '';
  // With Requests on, that title names his Request too, which has none without it (request-titles.ts threadTitleOf).
  return ` End your reply with: ${line.replace(/\/>$/, () => `${requestResponseNow() ? ' request="new"' : ''} title="..."/>`)} (${states}; title: a short one of your own).${merge}`;
}

/** A thread the node should look at again: why, in a few words. */
export interface TidyItem { id: string; title: string; state: ThreadState; why: 'reacted' | 'untitled' | 'state' | 'summary' }

export interface ThreadsTidyState {
  items: TidyItem[];
  /** What the list says, as one key: a new item is a new thing to say. */
  key: string;
}

/** A thread Walnut titled is left to the node this long before it is reminded. */
const UNTITLED_MS = 10 * 60_000;
export const TIDY_MAX = 8;

/**
 * Pure: the open threads that need the node's decision now. He wrote to the node after an answer
 * it gave in another thread (did he react to it? then mark it known, or close it if finished); a
 * thread still under Walnut's stand-in title; a thread still "new" though the node answered it.
 */
export function threadsTidyOf(file: ThreadsFile, nowMs = Date.now()): ThreadsTidyState | null {
  const items: TidyItem[] = [];
  const lastHis = lastUserAt(file) ?? '';
  for (const t of sortedThreads(file.threads)) {
    // A thread he put aside is not asked about until it is back (its date, or news).
    if (!isOpen(t) || snoozedNow(t, nowMs) || heldAsChat(t)) continue;
    const xs = exchangesOf(t);
    const waiting = xs.filter((x) => (x.answer || x.opener) && !x.known);
    // The node looked at this thread since his last message (any update of its own): its call stands.
    const reviewed = !!t.by?.startsWith('task:') && t.updatedAt > lastHis;
    let why: TidyItem['why'] | null = null;
    const untitled = !t.titled && nowMs - Date.parse(t.createdAt) > UNTITLED_MS;
    // A pending thread is the node's call that nothing on it is news: only a stand-in title is asked about.
    if (t.state === 'pending') why = untitled ? 'untitled' : null;
    // A summary older than the user's last words comes first: the card must not lead with an outdated one.
    else if (summaryBehindHim(t)) why = 'summary';
    else if (!reviewed && waiting.some((x) => reactedSince(t, (x.answer ?? x.opener)!, lastReactionAt(file)))) why = 'reacted';
    else if (untitled) why = 'untitled';
    else if (t.state === 'new' && xs.some((x) => x.answer)) why = 'state';
    // A card the user sees always leads with the node's summary (thread-view.ts summaryOwed).
    else if (summaryOwed(t)) why = 'summary';
    if (why) items.push({ id: t.id, title: t.title, state: t.state, why });
  }
  if (!items.length) return null;
  // Summaries first (stable within each group), then the cap.
  items.sort((a, b) => Number(b.why === 'summary') - Number(a.why === 'summary'));
  items.splice(TIDY_MAX);
  return { items, key: items.map((i) => `${i.id}:${i.why}`).join(',') };
}

const TIDY_WHY: Record<TidyItem['why'], string> = {
  summary: 'summary missing or older than his message or your answer: rewrite it',
  reacted: 'did he react to your answer?',
  untitled: 'needs a title',
  state: 'answered, still new',
};

/** What the `threads-tidy` reminder says: one line, the threads by why (the rules are in the prompt). */
export function threadsTidyText(s: ThreadsTidyState): string {
  const groups = (Object.keys(TIDY_WHY) as TidyItem['why'][])
    .map((why) => ({ why, ids: s.items.filter((i) => i.why === why).map((i) => i.id) }))
    .filter((g) => g.ids.length)
    .map((g) => `${g.ids.join(', ')} (${TIDY_WHY[g.why]})`);
  return `threads to tidy: ${groups.join('; ')}.`;
}
