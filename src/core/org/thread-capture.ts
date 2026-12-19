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
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { walnutLetterLanguage } from '../human-inbox/walnut-letters/languages.js';
import {
  fileMessage, FOLLOW_UP_REOPENS_MS, isOpen, lastUserAt, movedAway, SAME_CONVERSATION_MS, newThreadId, newThreadMessageId, reactedSince, sortedThreads,
  type FileMessageInput, type OrgThread, type ThreadCloseHow, type ThreadDelivery, type ThreadsFile, type ThreadState, type ThreadVia, type ThreadWriter,
} from './threads-model.js';
import { exchangesOf, snoozedNow, watchedNow, summaryBehindHim, summaryOwed } from './thread-view.js';
import { keepsThreads, threadsOnNow } from './keeps-threads.js';
import { askThreadsOn, holdsAskThreadsOnly, isAskThread } from './ask-threads.js';
import { asksHimNow } from './thread-summary-content.js';
import { threadsKeptNow } from './threads-kept.js';
import { eachQuestionOn, isQuestionThread } from './thread-question.js';
import { matterHomeOn } from './thread-matter-home-switch.js';
import { HOME_WHY, type MatterHome } from './thread-matter-home.js';
import { oneMatterNow } from './thread-one-matter.js';
import { chatFirstOn, explicitOpenNow, heldAsChat, joinWords } from './thread-agent-files-switch.js';
import { cardTagLine } from '../../lib/card-tag.js';
import { letterThreadId } from './letter-thread-model.js';
import { cardAnswerThread } from './card-answer-thread.js';
import { threadsSwitchedText, threadsSwitchIn, type ThreadsWordSwitch } from './threads-word-switch.js';
import { lookupsSettled, relatedForNewThread, relatedThreadsText, threadsRelatedOn, type RelatedThread } from './thread-related.js';
import { followUpJoinsNow, threadsLayersNow } from './thread-layers-switch.js';
import { asksBranchOut, branchFromOf, branchOutRequest } from './thread-branch-out.js';
import { userWordsOf } from './thread-row-words.js';
import { boxQuestionOf, type BoxRef } from './thread-box-follow-up.js';
import type { SeenRef } from './box-ref.js';
import { boxInputOn } from './box-input-switch.js';
import { saidNoteOf, type SaidNote } from './thread-capture-said.js';
import { mergedAway } from './thread-merged-record.js';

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
  joined?: 'reopened' | 'recent' | 'reaction';
  /** threads_matter_home: which rule placed it on the matter's thread (threads-model.ts FileMessageResult.home). */
  home?: MatterHome;
  /** His words switched this task's Threads off or back on (threads-word-switch.ts): nothing was filed. */
  switched?: ThreadsWordSwitch;
  /** A new thread: threads around it that may be its subject (threads_related, thread-related.ts). */
  related?: RelatedThread[];
  /** Its session ends its reply with a card line for this thread (threads_reply_tag, reply-card.ts). */
  card?: boolean;
  /** With `card`: the thread has no title of its own yet, so the line it asks for carries one. */
  untitled?: boolean;
  /** With `card`, threads_reply_said in force: the line may say update, and his message's number (thread-capture-said.ts). */
  said?: SaidNote;
  /** A new thread marked chat only (threads_chat_first, thread-chat-first.ts): the note offers its id, never a placement. */
  chatNote?: boolean;
  /** A new thread his question opened (threads_each_question, thread-question.ts): no merge is offered. */
  question?: boolean;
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
 * (card-answer-thread.ts); every other word of his stays unfiled. Silent: the session reads his words
 * as any chat message, with no threads hint. Null when no ask thread takes it.
 */
async function askThreadCapture(taskId: string, input: CaptureInput, words: NonNullable<ReturnType<typeof userWordsOf>>): Promise<ThreadCapture | null> {
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  const store = await import('./threads-store.js');
  const open = (await store.readThreads(taskId)).threads.filter((t) => isAskThread(t) && !t.closed && !t.movedTo);
  const target = input.threadId ? open.find((t) => t.id === input.threadId) : words.via === 'chat' ? cardAnswerThread(open, words.text) : null;
  if (!target) return null;
  const at = new Date(input.now ?? Date.now()).toISOString();
  const messageId = newThreadMessageId();
  const draft: FileMessageInput = {
    text: words.text, images: words.images, via: input.threadId ? 'follow-up' : words.via, threadId: target.id,
    key: input.key ?? `fu-${messageId}`, ...(input.sid ? { sid: input.sid } : {}),
    // A filing only (a drained send): not live from his card (threads-model.ts ThreadMessage.notLive).
    ...(input.fileOnly ? { notLive: true as const } : {}),
    ...await boxFields(input), ...seenField(input),
    newThreadId: newThreadId(), messageId, at, lang: await walnutLetterLanguage(),
  };
  return {
    hint: { threadId: target.id, title: target.title, created: false, duplicate: false, followUp: !!input.threadId, open: [], closed: [] },
    silent: true,
    async commit() {
      await store.fileThreadMessage(taskId, draft).catch((err) => log.session.warn('org threads: reply on an ask thread not filed', { taskId, threadId: target.id, error: err instanceof Error ? err.message : String(err) }));
    },
  };
}

type CaptureInput = Parameters<typeof prepareThreadCapture>[0];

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
async function boxFields(input: Pick<CaptureInput, 'threadId' | 'box' | 'fileOnly'>): Promise<Pick<FileMessageInput, 're' | 'reAt' | 'boxOff' | 'reReplies'>> {
  if (!input.threadId || !input.box) return {};
  // A Reply from one card of the new Threads screen (BoxRef.replies) names its request and its replies
  // itself: kept whatever threads_box_input says, those replies alone read (threads-model.ts fileMessage).
  // A name no reply holds reads nothing: the screen's Follow up on a request names "A0" (replies count
  // from 1), so his words are a new request that follows that one up, nothing of it read or answered.
  if (input.box.replies?.length) return { re: input.box.re, reReplies: input.box.replies };
  const on = await boxInputOn();
  return { re: input.box.re, ...(on && !input.fileOnly && input.box.at !== undefined ? { reAt: input.box.at } : {}), ...(on ? {} : { boxOff: true as const }) };
}

/** What the named card showed at his press, read with his choice there (FileMessageInput.cardSeen, choice-reads-seen.ts): a live send only. */
function seenField(input: Pick<CaptureInput, 'threadId' | 'seen' | 'fileOnly'>): Pick<FileMessageInput, 'cardSeen'> {
  return input.threadId && input.seen?.length && !input.fileOnly ? { cardSeen: input.seen } : {};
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

export async function prepareThreadCapture(input: {
  task: (Pick<Task, 'id' | 'org_role'> & { threads_on?: boolean }) | null | undefined;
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
  /** False where its hint is never sent (a filing alone): no related-threads lookup. */
  related?: boolean;
  /** The box of the named thread's card it was typed in (threads_box_input; thread-box-follow-up.ts BoxRef). */
  box?: BoxRef;
  /** His choice or reply on the named card in needs: every entry its boxes drew at his press (FileMessageInput.cardSeen; box-ref.ts SeenRef). */
  seen?: SeenRef[];
}): Promise<ThreadCapture | null> {
  const task = input.task;
  // Off as a whole (the experiment threads): no message is filed, and his words switch no task's Threads.
  if (!task || !threadsOnNow()) return null;
  // "别回 thread" turns this task's Threads off, "开回 thread" back on: only his own chat words,
  // only a task that is no Org node (Main's and a lead's Threads are the org's).
  const keeps = keepsThreads(task);
  // ask_threads: a task with no Threads of its own holds the threads opened for its questions (ask-threads.ts).
  const holder = !keeps && !task.org_role && holdsAskThreadsOnly(task, await askThreadsOn());
  const words = keeps || holder || task.threads_on === false ? userWordsOf(input.message, { inChat: input.inChat }) : null;
  if (!words) return null;
  const turn = !task.org_role && words.via === 'chat' && !input.threadId ? threadsSwitchIn(words.text) : null;
  if (!keeps && turn !== 'on') return holder ? askThreadCapture(task.id, input, words) : null;
  // Every replica keeps no Threads: the leader files his message when it gets it.
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  if (turn === 'off' && keeps) return threadsSwitch(task.id, 'off');
  if (turn === 'on' && !keeps) return threadsSwitch(task.id, 'on');
  const store = await import('./threads-store.js');
  // A related-threads lookup of the message before still running: plan this one after it (thread-related.ts).
  await lookupsSettled(task.id);
  const cur = await store.readThreads(task.id);
  const at = new Date(input.now ?? Date.now()).toISOString();
  const messageId = newThreadMessageId();
  // His note answering a letter a thread of this node holds (letters_as_threads) goes under that thread.
  const letterThread = !input.threadId && words.letter ? cur.threads.find((t) => t.id === letterThreadId(words.letter!) && !movedAway(t)) : undefined;
  // His answer from a card names no thread: it goes under the one that asked it, never a new one (card-answer-thread.ts).
  const cardThread = !input.threadId && !letterThread && words.via === 'chat' ? cardAnswerThread(cur.threads.filter((t) => !movedAway(t)), words.text) : null;
  const named = input.threadId ?? letterThread?.id ?? cardThread?.id;
  // Its session ends its reply with card lines (threads_reply_tag): the note asks for one, and with threads_chat_first the store marks his new thread chat only (asksLines).
  const card = await cardLineAsked(task);
  const draft: FileMessageInput = {
    text: words.text, images: words.images, via: input.threadId ? 'follow-up' : words.via,
    ...(card ? { asksLines: true } : {}),
    ...(words.about ? { about: words.about } : {}),
    ...(words.letter ? { letter: words.letter } : {}),
    ...(named ? { threadId: named, reopenWithin: windowMs('WALNUT_THREAD_REOPEN_SECS', FOLLOW_UP_REOPENS_MS) } : { joinRecent: windowMs('WALNUT_THREAD_JOIN_SECS', SAME_CONVERSATION_MS) }),
    // A Follow up carries a key of its own, so a send of it on to the node holding the thread now
    // (it moved between this plan and the write) finds it filed (thread-follow.ts deliverMovedFollowUp).
    ...(input.key || input.threadId ? { key: input.key ?? `fu-${messageId}` } : {}),
    ...(input.sid ? { sid: input.sid } : {}),
    ...(input.filedLate ? { filedLate: input.filedLate } : {}),
    // A filing only (a drained send): not live from his card (threads-model.ts ThreadMessage.notLive).
    ...(input.fileOnly ? { notLive: true as const } : {}),
    // Typed in one box of the named card (threads_box_input): filed with that box.
    ...await boxFields(input), ...seenField(input),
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
        await deliverMovedFollowUp({ node: movedTo.task, threadId: away.id, title: away.title, message, key, from: task.id, filed: false, ...(input.box ? { box: input.box } : {}), ...(input.fileOnly ? { fileOnly: true, at, ...(input.filedLate ? { filedLate: true } : {}) } : {}) });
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
          ? store.fileThreadMessage(below.node, { text: words.text, images: words.images, via: 'follow-up', threadId: below.thread.id, at, key: draft.key!, notLive: true, delivery: typedHere, ...(draft.re ? { re: draft.re } : {}), ...(input.filedLate ? { filedLate: {} } : {}) })
          : import('./thread-reply.js').then(({ replyOnThread }) => replyOnThread({ viewer: task.id, node: below.node, threadId: below.thread.id, text: words.text, images: words.images, by: 'human', at, key: draft.key!, ...(draft.re ? { re: draft.re } : {}) }));
        await filing.catch((err) => log.session.warn('org threads: reply below not filed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
      },
    };
  }
  // threads_each_question as it is set now, not as last read (right after a restart or a Settings change).
  await eachQuestionOn();
  // threads_matter_home as it is set now, the same way (thread-matter-home-switch.ts).
  await matterHomeOn();
  // threads_agent_files and threads_chat_first the same way: the note says chat only exactly when the store marks it so (thread-chat-first.ts).
  await chatFirstOn();
  // The same pure step the store runs, on the copy read now: the node is told what will be.
  const filedPlan = fileMessage(cur, draft);
  // His words from a card's Branch out: the store files them there, then makes them a sub-thread (thread-branch-out.ts).
  const planned = branchOutPlan(filedPlan, draft, at);
  const nowMs = Date.parse(at);
  // A thread this message opened again is no close to tell.
  const closed = cur.threads.filter((t) => t.closed && !t.closed.told && t.id !== planned.thread.id && nowMs - Date.parse(t.closed.at) < CLOSE_NEWS_MS);
  // A Branch out: his words are a sub-thread by his own press, so no open or related thread is offered to merge it into.
  const branched = planned.branchedOut;
  const others = branched ? [] : sortedThreads(planned.file.threads).filter((t) => isOpen(t) && t.id !== planned.thread.id);
  const open = others.slice(0, HINT_OPEN_MAX);
  // Before the cap: an older decision past HINT_OPEN_MAX is still named (review 2026-12-17 N6).
  const waits = others.find((t) => t.state === 'needs');
  const follows = planned.thread.follows ? cur.threads.find((t) => t.id === planned.thread.follows) : undefined;
  // threads_chat_first: a chat-only thread's note offers its id alone, so no related threads are looked up for it.
  const related = planned.created && !planned.duplicate && !branched && !planned.thread.chatOnly && input.related !== false ? await relatedOf(task.id, words.text, planned.thread.id, nowMs, cur.threads) : [];
  // The box the store takes it for (fileMessage kept `re`): the node hears which question it follows.
  // A Branch out's box is a card of the thread it branched out of, where that message stays: that
  // thread as the plan resolved it (an id merged away names its target, whose record holds the box).
  const boxThread = cur.threads.find((t) => t.id === (branched ? branched.id : planned.thread.id)) ?? planned.thread;
  const about = planned.message.re && !planned.duplicate ? boxQuestionOf(boxThread, planned.message.re) : null;
  const said = card ? await saidNoteOf(task.id, cur, planned.file, planned.message.id, at) : undefined;
  const hint: ThreadHintState = {
    threadId: planned.thread.id, title: planned.thread.title, created: planned.created, duplicate: planned.duplicate,
    followUp: !!input.threadId && !planned.created,
    ...(planned.joined ? { joined: planned.joined } : {}),
    ...(planned.home ? { home: planned.home } : {}),
    ...(follows ? { follows: { id: follows.id, title: follows.title } } : {}),
    open: open.map((t) => ({ id: t.id, title: t.title, state: t.state, ...(snoozedNow(t, nowMs) ? { snoozedUntil: t.snoozed!.until } : {}), ...(watchedNow(t) ? { watchedBy: t.watched!.by } : {}) })),
    closed: closed.map((t) => ({ id: t.id, title: t.title, how: t.closed!.how, by: t.closed!.by })),
    ...(related.length ? { related } : {}),
    ...(card ? { card: true, ...(planned.thread.titled ? {} : { untitled: true }), ...(said ? { said } : {}) } : {}),
    ...(planned.created && planned.thread.chatOnly ? { chatNote: true } : {}),
    ...(waits ? { waits: waits.id } : {}),
    ...(planned.created && isQuestionThread(planned.thread) ? { question: true } : {}),
    ...(about ? { box: about } : {}),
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
        if (told) await store.noteClosesTold(task.id, closed.map((t) => t.id));
      } catch (err) {
        log.session.warn('org threads: message not filed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}

/** threads_related: the threads that may be a new thread's subject, within its deadline; [] when off. Never throws. */
async function relatedOf(taskId: string, text: string, threadId: string, now: number, own: ThreadsFile['threads']): Promise<RelatedThread[]> {
  try {
    if (!text.trim() || !(await threadsRelatedOn())) return [];
    return await relatedForNewThread({ taskId, text, newThreadId: threadId, now, own });
  } catch {
    return [];
  }
}

/** threads_reply_tag: whether this task's session says where a thread stands with a card line (reply-card.ts). Never throws. */
async function cardLineAsked(task: Pick<Task, 'org_role'> & { threads_on?: boolean }): Promise<boolean> {
  try {
    if (!(await (await import('./reply-card-switch.js')).replyTagOn())) return false;
    return (await import('./reply-card.js')).tagsReplies(task);
  } catch {
    return false;
  }
}

/** His words switch the task's Threads: the same write as its ⋮ menu's Turn off / Turn on Threads, nothing filed. */
function threadsSwitch(taskId: string, to: ThreadsWordSwitch): ThreadCapture {
  return {
    hint: { threadId: '', title: '', created: false, duplicate: false, followUp: false, open: [], closed: [], switched: to },
    async commit() {
      // The agent is already told it switched: a busy task file (its lock) gets two more tries.
      const { updateTask } = await import('../task-manager.js');
      for (let attempt = 0; ; attempt++) {
        try {
          await updateTask(taskId, { threads_on: to === 'on' }, { source: 'threads-word-switch' });
          log.session.info('org threads: his words switched threads', { taskId, to });
          return;
        } catch (err) {
          if (attempt >= 2) {
            log.session.error('org threads: switch not saved', { taskId, to, error: err instanceof Error ? err.message : String(err) });
            return;
          }
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        }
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
 * What the `threads` hint tells the node about this message: where it was filed, and for a new
 * thread the open ones it might belong to. Only the facts of this message; the rules for keeping
 * threads are in the node's prompt (session-context.ts THREADS_LINE). 2026-11-06, the user: "The
 * text itself should be concise also"; it was 5.4 KB a message, 63% of it rules the prompt has.
 */
export function threadHintText(s: ThreadHintState): string {
  let text: string;
  if (s.switched) return threadsSwitchedText(s.switched);
  if (s.movedTo && s.popped) return `his reply in thread ${s.threadId} ${q(s.title)} of ${s.movedTo.title} (${s.movedTo.task}), a task below you: filed there, and it goes to that task. Not yours to act on.`;
  if (s.movedTo) return `a follow-up in thread ${s.threadId} ${q(s.title)}, which moved to ${s.movedTo.title} (${s.movedTo.task}) with its work: filed there, and ${s.movedTo.title} reads it. Not yours to act on; at most tell him it is with ${s.movedTo.title} now.`;
  // threads_reply_said: the number his message takes, right after where it went ('' with it off: today's words).
  const n = s.said?.req !== undefined ? ` as #${s.said.req}` : '';
  // A new thread already reads "filed as": its number in brackets, so the note says "as" once, and its
  // head stays the one the reader knows (reply-thread.ts HEAD_RE).
  const nNew = s.said?.req !== undefined ? ` (#${s.said.req})` : '';
  if (s.duplicate) text = `already filed under thread ${s.threadId} ${q(s.title)}${n}.`;
  else if (s.followUp) {
    text = s.joined === 'reopened'
      ? `a follow-up in thread ${s.threadId} ${q(s.title)}, which he had closed a moment ago: filed there${n}, and the thread is open again.`
      : `a follow-up in thread ${s.threadId} ${q(s.title)}, filed there${n}.${s.box ? boxWords(s.box) : ''}`;
  } else if (s.joined === 'recent') {
    // threads_matter_home: why it went there, and with a card line asked, the line that moves it out (reply-card-apart.ts).
    const move = s.home && s.card ? `, or end with its line with title= and apart="<why>"` : '';
    text = `filed under thread ${s.threadId} ${q(s.title)}${n}: ${HOME_WHY[s.home ?? 'recent']}. Another subject: thread_split it out${move} (the status question asks too).`;
  } else if (s.joined === 'reaction') {
    text = `filed under thread ${s.threadId} ${q(s.title)}${n}: a bare reaction to your newest answer there.`;
  }
  else if (s.created && s.branchedOut) {
    // His Branch out made it a sub-thread: no merge offered, which would undo it.
    text = `filed as new thread ${s.threadId}${nNew}, a sub-thread he branched out of ${s.branchedOut.id} ${q(s.branchedOut.title)}: keep it apart.${s.box ? boxWords(s.box) : ''}`;
  } else if (s.created && s.card && s.chatNote) {
    // threads_chat_first: his message is chat until a line takes it; the id is an offer, never a placement ask (thread-chat-first.ts).
    // threads_explicit_open: a thread for it is opened by thread_create, so no id is offered (thread-explicit-open.ts).
    text = explicitOpenNow() ? `his message${nNew} is chat until a thread takes it.` : `his message${nNew} is chat until a thread takes it; ${s.threadId} if you open one for it.`;
    // A decision waiting on him: his words may answer it, and only the node's line there says so.
    const waits = s.waits ?? s.open.find((t) => t.state === 'needs')?.id;
    if (waits) text += ` ${waits} waits on him: if this answers it, say so there.`;
  } else if (s.created) {
    // threads_one_matter: the new thread is his message's for now; the reply that answers it judges its subject (thread-one-matter.ts).
    const one = !!s.card && oneMatterNow();
    text = `filed as new thread ${s.threadId}${s.follows ? ` (asks again about closed ${s.follows.id} ${q(s.follows.title)})` : ''}${one ? ' for now' : ''}${nNew}.`;
    // Walnut keeps the threads (threads-kept.ts): its title comes with the status answer, so only a merge is the node's.
    const kept = threadsKeptNow();
    const open = s.open.map((t) => `${t.id} ${q(t.title)}`).join('; ');
    // A card line asked: its title and a merge are said once, with the line below, never as a
    // thread_update beside it (2026-11-25: "Give it a short title (thread_update). End your reply
    // with: ..." asked for the title in two places).
    if (s.card) text += s.open.length ? ` Open: ${open}.` : '';
    else if (s.question && !oneMatterNow()) text += (s.open.length ? ` Open: ${open}.` : '') + ` His own question: its own thread${kept ? '' : ', a short title that says what it asks (thread_update)'}.`;
    else text += s.open.length
      ? ` Open: ${open}. ${threadsLayersNow() ? `Serves its work: thread_update merge_into; ${followUpJoinsNow() ? 'a separate piece of work of one: branch_of with separate_reason' : 'a separate question of one: branch_of'}` : 'Same subject as one: thread_update merge_into'}${kept ? '' : '; else give it a short title'}.`
      : kept ? '' : ' Give it a short title (thread_update).';
    // His question opened its own thread while another waits on him: his words may answer that one too,
    // and nothing else moves it (a question typed in the chat is never read as an answer by itself).
    const waits = s.question ? s.waits ?? s.open.find((t) => t.state === 'needs')?.id : undefined;
    if (waits) text += ` ${waits} waits on him: if this answers it, say so there.`;
    if (s.related?.length) text += relatedThreadsText(s.related, s.threadId, new Set(s.open.map((t) => t.id)), s.question && !oneMatterNow() ? 'own' : s.card && !explicitOpenNow() ? 'line' : 'op');
  } else text = `filed under thread ${s.threadId} ${q(s.title)}${n}.`;
  if (s.closed.length) text += ` Closed since: ${s.closed.map((t) => `${t.id}${t.by === 'human' ? ' (by him)' : ''}`).join(', ')}.`;
  // threads_reply_tag: the line his reply ends with, its thread filled in (the rule is in the prompt); none for a chat-only note.
  if (s.card && !(s.created && s.chatNote)) text += cardLineWords(s);
  return text;
}

/** The question a box's Follow up follows, for the node (threads_box_input): one short clause. */
function boxWords(b: NonNullable<ThreadHintState['box']>): string {
  return ` It follows ${b.kind === 'his' ? 'his question' : b.kind === 'opener' ? 'your first post' : 'your summary'} ${q(b.words)}.`;
}

/**
 * The words that ask for the reply's card line. A thread with no title of its own yet gets its
 * title in that line; a new thread beside open ones may be one of them, which is the line's merge.
 */
function cardLineWords(s: Pick<ThreadHintState, 'threadId' | 'created' | 'untitled' | 'open' | 'question' | 'said'>): string {
  const line = cardTagLine(s.threadId);
  // threads_reply_said: news while the work goes on is its own state (thread-rules.ts SAID_STATES).
  const states = s.said ? 'state: working, update, waiting, answered, done' : 'state: working, waiting, answered, done';
  // A thread just opened has none, whatever the mark says.
  if (!s.untitled && !s.created) return ` End your reply with: ${line} (${states}).`;
  // threads_one_matter: a new thread of his words may be an open one's subject, his question too; the
  // states are the prompt's, so the join fits in the bytes the note had (2026-11-30).
  if (s.created && oneMatterNow()) {
    // threads_layers: an ask that serves an open thread's work joins it; a separate question of it goes under it (thread-under.ts).
    const join = !s.open.length ? '' : threadsLayersNow()
      ? `; serves its work: ${joinWords(line, s.threadId)}; a separate question of one: add under="th-..."`
      : `; same subject as one: ${joinWords(line, s.threadId)}`;
    return ` End with: ${line.replace(/\/>$/, ' title="..."/>')}${join}.`;
  }
  const merge = s.created && s.open.length && !s.question ? ` Same subject as an open one: ${joinWords(line, s.threadId)} alone instead.${threadsLayersNow() ? ' A separate question of one: add under="th-...".' : ''}` : '';
  return ` End your reply with: ${line.replace(/\/>$/, ' title="..."/>')} (${states}; title: a short one of your own).${merge}`;
}

/** A thread the node should look at again: why, in a few words. */
export interface TidyItem { id: string; title: string; state: ThreadState; why: 'reacted' | 'untitled' | 'state' | 'summary' | 'decide' }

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
    // A card that asks him to decide but is no decision card: Done or hidden, it is not on his Needs
    // you, and a lead's view lists a task's decision only from needs (2026-11-24, his VP: "where is it";
    // eight such cards in his data that day, one in his Done saying the choices waited on another card).
    const decides = t.state !== 'needs' && asksHimNow(t.reply);
    // A pending thread is the node's call that nothing on it is news: only a stand-in title is asked about.
    if (t.state === 'pending') why = decides ? 'decide' : untitled ? 'untitled' : null;
    // A summary he wrote past comes first (2026-11-08, the user: "Walnut needs to make sure it doesn't happen").
    else if (summaryBehindHim(t)) why = 'summary';
    else if (decides) why = 'decide';
    else if (!reviewed && waiting.some((x) => reactedSince(file, (x.answer ?? x.opener)!))) why = 'reacted';
    else if (untitled) why = 'untitled';
    else if (t.state === 'new' && xs.some((x) => x.answer)) why = 'state';
    // A card he sees always leads with the node's summary (thread-view.ts summaryOwed; 2026-11-08).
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
  decide: 'its card asks him to decide but is no decision card: thread_update state needs with its options, or say only its result',
};

/** What the `threads-tidy` reminder says: one line, the threads by why (the rules are in the prompt). */
export function threadsTidyText(s: ThreadsTidyState): string {
  const groups = (Object.keys(TIDY_WHY) as TidyItem['why'][])
    .map((why) => ({ why, ids: s.items.filter((i) => i.why === why).map((i) => i.id) }))
    .filter((g) => g.ids.length)
    .map((g) => `${g.ids.join(', ')} (${TIDY_WHY[g.why]})`);
  return `threads to tidy: ${groups.join('; ')}.`;
}
