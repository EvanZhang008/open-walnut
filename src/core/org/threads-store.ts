/**
 * Where an Org node's Threads live (threads-model.ts): one JSON file per node task at
 * `WALNUT_HOME/org/threads/<taskId>.json`, written under the file lock (the user's browser and
 * the node's session write at once), or, while the experiment `threads_sqlite` is on, the Threads
 * database with those files kept current beside it (threads-backend.ts, threads-sync.ts). Every
 * function here reads and writes the same on either. Every change emits `org-threads:changed`
 * (envelope only).
 *
 * Only the leader keeps them. A host replica holds a read-only copy of the threads of the tasks that
 * live on it, in a folder of its own (replication/kinds/threads-follower.ts), read here only inside
 * threads-copy-scope.ts; the companion holds those of the tasks that run on its own machine, the same way. Writes are refused on both, the way Board writes are.
 */
import { oneQuestions, untouchedAsStored } from './ask-words.js';
import { markThreadsReadOnly, setKeptFreeze } from './thread-kept.js';
import type { AnswerSkip, TurnOwn } from './thread-answer-write.js';
import { readBefore } from './reply-turn-read.js';
import { withOneBody } from './thread-one-body.js';
import { oneCardOn } from './one-card.js';
import { filingsSettled } from './thread-filings.js';
import { giveOldReads, oldReadsGiven } from './thread-old-reads.js';
import type { StepStore } from './thread-node-steps.js';
import { yieldLoopTurn } from '../task-store-load.js';
import { answeredEmpty, nothingToReadText } from './thread-answered-readable.js';
import { readJsonFile, updateJsonFile } from '../../utils/fs.js';
import { forgetKeptJson, keptStampOf, readJsonFileShaped } from '../../utils/json-kept.js';
import { bus, EventNames } from '../event-bus.js';
import { isDecisionId, mintAskId } from '../ask-decision.js';
import { askIdHow, withAskId } from './ask-id-words.js';
import { log } from '../../logging/index.js';
import type { OrgThreadsChangedEvent } from '../event-types.js';
// Only the leader keeps Threads: every replica (the companion and a host replica alike) holds none.
import { isFollower } from '../server-role.js';
import { idToOpenUnder } from './held-thread-open.js';
import { threadsCopyNow } from './threads-copy-scope.js';
import { threadsOnNow } from './keeps-threads.js';
import { noteSnoozes } from './thread-snooze-times.js';
import { withWaitTime } from './thread-wait-time.js';
import { walnutLetterLanguage as letterLang } from '../human-inbox/walnut-letters/languages.js';
import {
  ackSeenFor, checkMovable, markSnoozesEnded, putSnoozes, heldNamedOf, patchCarriesMore, addMovedMessages, carryHisWords, withHisWordsFrom, closeAskOf, credentialFreeTitles, notReacted, reactedSince, deliveryOpen, emptyThreads, enteredNeeds, fileMessage, keepMergedIds, markClosesTold, markRechecked, mergeThreads, movedAway, moveStands, deliverySid, moveThreadIn, moveThreadOut, normalizeThreads, openThread, patchHandsToUser, relocateThreadOut, sentToSession, setAnswers, splitMessageInto, splitThreadMessage, stampLegacyReplyAt, ThreadError, threadIdNow, updateThread, 
  type FileMessageInput, type FileMessageResult, type MergeOptions, type MoveEnd, type OpenThreadInput, type ThreadAskOwner, type ThreadMoveKind, type ThreadSnoozed, type OrgThread, type UpdateOpts, type ThreadAnswer, type ThreadDelivery, type ThreadMessage, type ThreadPatch, type ThreadState, type ThreadRecheck, type ThreadsFile, type ThreadTextSource, type ThreadWriter,
  type MergedId, askPut,
} from './threads-model.js';
import { recordsIn, recordsInto, recordsOut } from './thread-merged-record.js';
import { threadsDbOnNow, useThreadsDb, writeThreadsLeftovers } from './threads-backend.js';
import { inSight, namesIt, writeInSight } from './threads-week.js';
import { threadsNamed } from './threads-named.js';
import { pickTakenBack, wordsTakenBack, type PickTakenBack } from './thread-take-back.js';
import type { AnswerThere, TakenThere } from './answered-there.js';
import { answersMoved, endsBy, endTwins, holdsOldAnswer, pickStandsAgain, type AnswersMoved } from './answered-twins.js';
import { heldOnCards, type HeldOnCard } from './held-on-card.js';
import { takenBackThere } from './undecided-write.js';
import { oneWaiting, questionsOn } from './undecided.js';
import { choicesOf } from './thread-ask-choices.js';
import { leavesUnread, namesReply, pressedReplies, type Pressed, type PressRefusal } from './thread-press-replies.js';
import { heldReply, pressActsOn, withRequests, type NamedReply, type RequestActs, type WithRequestsOpts } from './thread-requests-write.js';
import type { Edit } from './thread-requests-edit.js';
import { itemsRefusal, type ItemStamps } from './thread-message-fields.js';
import { actedOn, replyBox, type ThreadReply } from './thread-requests.js';
import { noteThreadsWritten, noteUnseenWritten } from './threads-written.js';
import { advanceNumberMarks, keepNumberMarks, loadNumberMarks, numberMarksNow } from './thread-numbers.js';
import { withQuietRead } from './thread-done-marks.js';
import { withCloseHandled } from './thread-close-handled.js';
import { saidOfPatch, type SaidLine } from './reply-said.js';
import type { AskedBy } from './thread-requests-replies.js';
import type { SaidRefusal } from './thread-requests-said.js';
import { toldAnew, waitsSaid, type WaitingSaid } from './unnamed-answer.js';
import { ackAnswersOn, ackClosesCard, ackPatchNow, ackSeenOf, cardCloseNow, cardSeenOf, OWN_PRESS_TAKEN, owesHim, ownBoxPress, owedCardAck, type AckPlan, type AckRefusal, type AckSeen } from './thread-answer-ack.js';
import { cardView, nodeShared, sharedAnswers } from './thread-view.js';
import { heldForHisAct } from './thread-answer-facts.js';
import { sameEnd } from './one-reply.js';
import { sameQuestionText, says } from './thread-text-stands.js';
import { asksOn } from './thread-return.js';
import { putTwice, sameWrite } from './ask-alike.js';
import { experimentalEnabled } from '../experimental.js';
import { recordPress, recordsShown, recordsShownUntil, undoLine, undoPress, withoutStaleRecords, type AckUndoTarget } from './thread-ack-undo.js';
import { endingItems, ItemsOver, itemsOver, withoutItems, type Decides } from './held-over.js';
import { dbMarkParents, dbMutateThreads, dbPastWeek, dbPastWeekIds, dbPutOnThreads, dbPrefetchFileChecks, dbReadThreads, dbRewriteNode, dbStoredNode, dbThreadNodes, dbThreadsVersion, flushNodeExport, jsonNodes, noteThreadsWrite, threadsJsonFile as threadsFile, VIEW_KEEP_MS, type Rewritten, type StoredThreads } from './threads-sync.js';
import { freezeReadForTests } from './frozen-read.js';
import { askOwnerKept, askOwnerOf, askOwnerTask, asksNow } from './thread-task-ask.js';
import { forgetPointerThreads, pointersOf } from './node-view-compute.js';
import { eachMessageRead } from './reads-nothing.js';
import { ambientStandIn } from '../sessions/stand-in-client.js';
import { askPlaceOf, endAskPlacedLate, placeOnThreads, taskAskNow, type TaskAsk } from './thread-report-ask.js';
import { waitingDecisions } from './thread-decision-waits.js';
import { fileAfterHisMessage, standingAskOf } from './one-decision-answered.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { withNewsEndingSnooze } from './news-ends-snooze.js';
import { withNewsOpening } from './news-opens-card.js';
import { askThreadsView, askThreadsWriteView, type AskScope } from './ask-threads.js';
import { withoutLeftToo } from '../action-needed.js';
import { keepThreadDecisions, stampAskIds, threadsPopUpNow } from './thread-popup-rules.js';
import { stampWatchNews } from './thread-watch-stamp.js';
import { asksOwn, giveOwnCardsDecisions } from './card-decision.js';
import type { ReplyTurn } from './thread-question.js';
import { takenOut, withBranchBefore } from './thread-branch-before.js';
import { chatOnlyAfterWrite } from './thread-chat-only-write.js';
import { choiceReadsOn } from './choice-reads-switch.js';
import { liveLetter } from './letter-thread-model.js';
import { lineWordsCurrentNow } from './thread-words-over.js';
import { isNamed, named, namedFile } from './which-message-name.js';
import { closedUpdate, opensForNews } from './thread-closed-by.js';
import { withLinesWaiting } from './thread-requests-edit.js';
import { noteTurnMarked, onlyMarksMoved, turnMarkedBy, turnQueuedNow, turnWritingNow, withFiledIds, withTurnWrites, writerNow } from './turn-wrote.js';
import { THREADS_MARKED } from '../../lib/threads-change.js';
import { identityChange, type IdentityChange } from './thread-identity-change.js';
import { asksBranchOut } from './thread-branch-out.js';
import { branchFor, openedForBranch, parentsKept, splitBranch, THREADS_LAYERS_OFF, threadsLayersNow, threadsLayersOn, WALNUT_PLACES, WALNUT_UNDONE_LOG, walnutPlacementsUndone, withBranch, withLayerErrors, type BranchActor } from './thread-layers.js';

function emit(event: OrgThreadsChangedEvent): void {
  // reply_turn_threads: a change a session's turn marked names that session (turn-wrote.ts turnMarkedBy).
  const wroteBy = turnMarkedBy();
  bus.emit(EventNames.ORG_THREADS_CHANGED, wroteBy ? { ...event, wroteBy } : event, ['web-ui'], { source: 'org-threads' });
}

function leaderOnly(): void {
  if (isFollower()) throw new ThreadError('bad_input', 501, 'Threads are kept on the primary; this server holds no copy.');
}

/**
 * Threads off as a whole (the experiment threads, keeps-threads.ts): what is kept stays exactly as
 * it is, so no write lands, whoever asks (a sweep, a settle, a late turn end). The one door of every
 * write (mutateThreads), so a new writer cannot forget it; tests/core/org/threads-off-store.test.ts.
 */
export const THREADS_OFF_WRITE = 'Threads are off in this Walnut (Settings, Experimental, Threads): what is kept stays as it is.';
function onOnly(): void {
  if (!threadsOnNow()) throw new ThreadError('bad_input', 409, THREADS_OFF_WRITE);
}

/**
 * Before the JSON files are read or written: what the database still holds for them goes out first
 * (a crash's leftovers at a start with the experiment off, a write waiting when it went off).
 */
async function jsonReady(taskId: string): Promise<void> {
  await writeThreadsLeftovers();
  await flushNodeExport(taskId);
}

/** The tasks that have a threads file (a reader goes through readThreads for each). */
export async function threadTaskIds(): Promise<string[]> {
  if (isFollower()) return (await threadsCopyNow()?.ids()) ?? [];
  return (await useThreadsDb()) ? dbThreadNodes() : jsonNodes();
}

// What thread-kept.ts keeps per read-only thread is frozen in a test run, as the threads are.
setKeptFreeze(freezeReadForTests);

/**
 * The node's threads, READ ONLY: every reader of a node shares one parsed value until the node
 * changes (a write here, or its file changed outside), in either store (threads-sync.ts sharedView;
 * the JSON mode by the file's stamp, json-kept.ts). A caller that changes threads builds new
 * objects or copies what it changes; the writes below get a copy of their own. Every reader sees
 * the view of ask_threads (ask-threads.ts askThreadsView: off, the threads Walnut opened that nobody
 * wrote on are out of sight); the writes below read the stored file through the same rule
 * (mutateThreads: such a thread's id is unknown to them, and it is kept as stored). Guard:
 * tests/core/org/ask-threads-view-guard.test.ts.
 */
export async function readThreads(taskId: string): Promise<ThreadsFile> {
  if (isFollower()) {
    // A host's copy, only inside a read that asked for it (threads-copy-scope.ts); a node it lacks reads as before.
    const copied = await threadsCopyNow()?.file(taskId);
    return copied ? askThreadsView(await handedOut(copied)) : emptyThreads(taskId);
  }
  return askThreadsView(await readStoredThreads(taskId));
}

/** A node's threads as a host's copy takes them (replication/kinds/threads.ts): stored, so the host applies its own ask_threads view. Throws when they cannot be read. */
export async function threadsForCopy(taskId: string): Promise<ThreadsFile> {
  leaderOnly();
  return readStoredThreads(taskId, 'throw');
}

/** A copied node's threads made what every reader gets of a stored file (replication/kinds/threads-follower.ts). */
export async function threadsFromCopy(taskId: string, raw: unknown): Promise<ThreadsFile> {
  return freezeReadForTests(normalizeThreads(raw, taskId, await letterLang()));
}

/**
 * A mark of the node's stored version, with no parse (the JSON mode: the file's stamp, json-kept.ts;
 * the database: its count of changes, threads-sync.ts): equal marks, the same threads for readThreads.
 * null: it cannot tell (a file changed a moment ago, or unreadable): read it. A reader that keeps a
 * verdict per node keys it on this (thread-popup.ts poppedIndex, a completed task with nothing listable).
 */
export async function threadsVersion(taskId: string): Promise<string | null> {
  if (isFollower()) return (await threadsCopyNow()?.version(taskId)) ?? null;
  if (await useThreadsDb()) return dbThreadsVersion(taskId);
  const stamp = await keptStampOf(threadsFile(taskId));
  return stamp && `json:${stamp}`;
}

/** A file as a reader gets it: each record of his presses only its time and boxes, and only in reach (thread-ack-undo.ts recordsShown). */
function shownFile(file: ThreadsFile): ThreadsFile {
  return file.threads.some((t) => t.ackUndo) ? { ...file, threads: file.threads.map((t) => recordsShown(t)) } : file;
}

/**
 * A stored version as every reader shares it: no closed card past its week (threads-week.ts), and
 * shownFile of the rest. Kept per version until a card or a record in it goes out of reach, so
 * readers still share one object (the memos keyed on it hit).
 */
const shownKept = new WeakMap<ThreadsFile, { file: ThreadsFile; until: number }>();
function sharedShown(stored: ThreadsFile): ThreadsFile {
  const now = Date.now();
  const hit = shownKept.get(stored);
  if (hit && now < hit.until) return hit.file;
  const seen = inSight(stored, now), file = shownFile(seen.file);
  if (file !== stored) freezeReadForTests(file);
  shownKept.set(stored, { file, until: Math.min(seen.until, recordsShownUntil(seen.file.threads, now)) });
  return file;
}

/**
 * The nodes a read is about to take (a view's pointers): with the Threads database on, their files'
 * checks sent at once inside the read running now (threads-sync.ts dbPrefetchFileChecks). The JSON
 * mode reads each file as it comes.
 */
export async function prefetchThreadReads(taskIds: Iterable<string>): Promise<void> {
  if (isFollower()) return;
  if (await useThreadsDb()) await dbPrefetchFileChecks(taskIds);
}

/** The stored threads as parsed, shared by every reader (readThreads), each record of his presses as a reader gets it (sharedShown). */
async function readStoredThreads(taskId: string, readErrors?: 'throw'): Promise<ThreadsFile> {
  // A message a send filed after it answered (thread-filings.ts) is part of what every reader sees.
  await filingsSettled(taskId);
  await oldReadsFirst(taskId);
  return handedOut(await threadsAsKept(taskId, readErrors));
}
/** As they are stored, for the steps over older cards too: they look for a card that is not named yet. */
async function threadsAsKept(taskId: string, readErrors?: 'throw'): Promise<ThreadsFile> {
  const named = threadsNamed();
  if (await useThreadsDb()) { const seen = sharedShown(await dbReadThreads(taskId)); return withNamed(seen, named, () => dbPastWeek(taskId, named, seen.threads)); }
  const stored = await wholeFile(taskId, readErrors), seen = sharedShown(stored);
  return withNamed(seen, named, () => stored.threads.filter((t) => namesIt(t, named) && !seen.threads.includes(t)));
}

/** A node's file whole, the closed cards out of sight too, as every reader of this version shares it. */
async function wholeFile(taskId: string, readErrors?: 'throw'): Promise<ThreadsFile> {
  await jsonReady(taskId);
  const lang = await letterLang();
  return readJsonFileShaped(threadsFile(taskId), null, (raw) => freezeReadForTests(normalizeThreads(raw, taskId, lang)), { keepMs: VIEW_KEEP_MS, ...(readErrors ? { readErrors } : {}) });
}

/** A shared list with the cards out of sight the call running now names (threads-named.ts) at its end: one object per list and names, so the views kept by it hold. */
const namedKept = new WeakMap<ThreadsFile, Map<string, ThreadsFile>>();
function withNamed(seen: ThreadsFile, named: ReadonlySet<string>, pastOf: () => readonly OrgThread[]): ThreadsFile {
  if (!named.size) return seen;
  const key = [...named].sort().join(' '), kept = namedKept.get(seen) ?? new Map<string, ThreadsFile>();
  const hit = kept.get(key);
  if (hit) return hit;
  const here = new Set(seen.threads.map((t) => t.id)), past = pastOf().filter((t) => !here.has(t.id)).map((t) => recordsShown(t));
  const file = past.length ? freezeReadForTests({ ...seen, threads: [...seen.threads, ...past] }) : seen;
  if (kept.size >= NAMED_KEPT) kept.clear();
  namedKept.set(seen, kept.set(key, file));
  return file;
}
const NAMED_KEPT = 50;

/** The closed cards of a node that are out of sight, by id, and `read`: some of them whole. For the search, which holds them too (search/thread-index.ts). */
export async function threadsPastWeek(taskId: string): Promise<{ ids: readonly string[]; read: (ids: readonly string[]) => Promise<readonly OrgThread[]> }> {
  if (isFollower()) return { ids: [], read: async () => [] };
  if (await useThreadsDb()) return { ids: dbPastWeekIds(taskId), read: async (ids) => dbPastWeek(taskId, new Set(ids)) };
  const stored = await wholeFile(taskId), seen = new Set(sharedShown(stored).threads.map((t) => t.id)), past = stored.threads.filter((t) => !seen.has(t.id));
  return { ids: past.map((t) => t.id), read: async (ids) => { const its = new Set(ids); return past.filter((t) => its.has(t.id)); } };
}

/**
 * How the changes of older cards (thread-old-reads.ts) read and write a node: beside the doors here, which wait for them. The write
 * puts marks and names alone, on what is stored at that moment: no number, act, push or event is made of it, for nothing was said.
 */
const OLD_READS: StepStore = {
  // What cannot be listed or read now is not "none": the change stays to do (its next start).
  nodes: async () => ((await useThreadsDb()) ? dbThreadNodes({ sure: true }) : jsonNodes({ sure: true })),
  read: async (taskId) => (await threadsAsKept(taskId, 'throw')).threads,
  write: async (taskId, ids, put) => {
    if ((await useThreadsDb()) && (await dbPutOnThreads(taskId, ids, put, threadsDbOnNow))) return;
    await jsonReady(taskId);
    const file = threadsFile(taskId), lang = await letterLang(), its = new Set(ids);
    await updateJsonFile<unknown>(file, null, (raw) => { const cur = normalizeThreads(raw, taskId, lang); return { ...cur, threads: cur.threads.map((t) => (its.has(t.id) ? put(t) : t)) }; });
    noteThreadsWrite();
    forgetKeptJson(file);
  },
};
const oldReadsFirst = (taskId: string): Promise<void> | undefined => (threadsOnNow() && !isFollower() ? oldReadsGiven(taskId, OLD_READS) : undefined);
/** Every node's older cards, after a server's start (thread-answers.ts startThreadAnswers): those no reader asked for yet. */
export const giveOldReadsEverywhere = async (): Promise<void> => { if (threadsOnNow() && !isFollower()) await giveOldReads(OLD_READS); };

/** The shared parse as readers get it: read only, one object per stored version, so a thread's pure readings are kept with it (thread-kept.ts). */
async function handedOut(file: ThreadsFile): Promise<ThreadsFile> {
  // A node of many cards is gone through once per stored card, and the loop is let go in between.
  if (!namedCopies.has(file)) {
    for (const t of file.threads) { if (heldLong()) await yieldLoopTurn(); namedCard(t); }
  }
  const its = freezeReadForTests(namedCopy(file));
  markThreadsReadOnly(its.threads);
  return its;
}
const NAME_SLICE_MS = 8;
/** Since when the loop has had no turn, as far as the naming knows: many small nodes read one after another add up. */
let heldSince: number | undefined;
function heldLong(): boolean {
  if (heldSince === undefined) { heldSince = performance.now(); void yieldLoopTurn().then(() => { heldSince = undefined; }); }
  return performance.now() - heldSince > NAME_SLICE_MS;
}
/**
 * A file with a card that names no message for its words yet (which-message-name.ts) as every reader and every write gets it: named, one copy per stored card, and
 * nothing is stored by a read. A start has named a server's own cards (OLD_READS), so this is for what an older version wrote beside this one, and for the
 * companion of an older server.
 */
function namedCopy(file: ThreadsFile): ThreadsFile {
  const hit = namedCopies.get(file);
  if (hit) return hit;
  const threads = file.threads.map(namedCard), made = threads.every((t, i) => t === file.threads[i]) ? file : { ...file, threads };
  namedCopies.set(file, made);
  return made;
}
const namedCopies = new WeakMap<ThreadsFile, ThreadsFile>();
/** Each card as named, told once: a card read is never changed in place, and most stand in many versions of their file. */
const namedCards = new WeakMap<OrgThread, OrgThread>();
function namedCard(t: OrgThread): OrgThread {
  let now = namedCards.get(t);
  if (!now) { now = isNamed(t) ? t : named(t); namedCards.set(t, now); namedCards.set(now, now); }
  return now;
}

/**
 * The Threads view of a node (askedIn, heldAsk, carried) is computed in node-view-compute.ts and
 * shared through node-view.ts nodeThreadsView; the uncached functions stay exported here for the
 * tests and the readers of a list that is no node's stored threads.
 */
export { nodeView, withTaskAsks, type CarriedBelow, type NodeViewOpts } from './node-view-compute.js';

/** Every node that has a threads file (the follow rule reads them all: thread-follow.ts). */
export async function listThreadNodes(): Promise<string[]> {
  return threadTaskIds();
}

/** A node as it is stored, in the files' format, and how a write reads one of its threads (thread-one-shape-run.ts). */
export async function storedThreads(taskId: string): Promise<StoredThreads> {
  await filingsSettled(taskId);
  await oldReadsFirst(taskId);
  // As every reader gets it: naming the messages its words are (namedCopy).
  const asRead = (t: OrgThread | undefined): OrgThread | undefined => t && named(t);
  if (await useThreadsDb()) { const node = await dbStoredNode(taskId); return { ...node, read: (t) => asRead(node.read(t)) }; }
  await jsonReady(taskId);
  const raw = await readJsonFile<unknown>(threadsFile(taskId), null, { readErrors: 'throw' });
  const lang = await letterLang();
  return { stored: raw, read: (t) => asRead(normalizeThreads({ version: 1, taskId, threads: [structuredClone(t)] }, taskId, lang).threads[0]) };
}

/**
 * A node's threads stored anew as `next` gives them, for the one change of the whole store to today's shape and its way
 * back (thread-one-shape-run.ts): no number, no act, no join and no push is made of it, for nothing was said. Under the
 * same lock as every write below, on what is stored at that moment; `next` answering null writes nothing.
 */
export async function rewriteThreads(taskId: string, change: (stored: unknown) => Rewritten | null): Promise<void> {
  leaderOnly();
  onOnly();
  let ids: ReadonlySet<string> = new Set();
  const next = (stored: unknown): Rewritten | null => { const made = change(stored); ids = made?.ids ?? new Set(); return made; };
  await filingsSettled(taskId);
  await oldReadsFirst(taskId);
  forgetPointerThreads(taskId);
  if (!((await useThreadsDb()) && (await dbRewriteNode(taskId, next, threadsDbOnNow)))) {
    await jsonReady(taskId);
    const file = threadsFile(taskId);
    let same = false;
    await updateJsonFile<unknown>(file, null, (raw) => { const made = next(raw); made?.holds?.(JSON.parse(JSON.stringify(made.file))); return made?.file ?? raw; }, { onUnchanged: () => { same = true; } });
    if (!same) { noteThreadsWrite(); forgetKeptJson(file); }
  }
  forgetPointerThreads(taskId);
  noteUnseenWritten(taskId, ids);
  noteThreadsWritten(taskId);
}

/**
 * Locked read-modify-write; `mutate` throwing writes nothing. The ONE place a threads file is
 * written, so every write path, today's and any later one, hands a thread that just moved into
 * needs to the phone push (push/thread-push.ts; tests/core/org/thread-needs-push-guard.test.ts).
 */
/** `file` with the card `on` asking under the id the write gives its decision. Pure. */
function underItsId(cur: ThreadsFile, file: ThreadsFile, its: WriteOpts['decision']): ThreadsFile {
  const id = its?.id(cur), was = its && cur.threads.find((t) => t.id === its.on);
  // The id the card has already keeps how it was given.
  return its && id ? { ...file, threads: file.threads.map((t) => (t.id === its.on && t.state === 'needs' && (t.askId !== id || its.named) ? withAskId(t, id, !its.named && was?.askId === id ? askIdHow(was) : 'certain') : t)) } : file;
}

/** What a write tells the requests layer (thread-requests-write.ts): his press, or that it only moves things. */
interface WriteOpts {
  /** The card this write puts a decision up on, and that decision's id from the threads as they are under the lock (ThreadDoor.decision). */
  decision?: { on: string; id: (cur: ThreadsFile) => string | undefined; named?: true };
  /** The session this write speaks for, where no turn's door says it: what it has not seen, the write files nothing under (reply-queued.ts waitingForWrite). */
  reader?: string;
  acts?: RequestActs | null;
  move?: { from?: string; outOf?: string; back?: true; sameDecision?: true } | null;
  /** He made this write himself: what it says is no news to him (thread-watch-stamp.ts). */
  his?: true;
  /** What the turn's card lines said of their replies (reply-said.ts): read only with the reply as the card in force. */
  said?: readonly SaidLine[] | null;
  /** The threads whose summary the node says in this write, new words or the same again: the file alone cannot tell the same words said again from a state that moved. */
  spoke?: ReadonlySet<string>;
  /** What the writing session's last ended turn had read (thread-requests-write.ts). */
  readTo?: string;
  /** Whose turn ends with this write (thread-requests-replies.ts AskedBy). */
  asked?: AskedBy;
  /** How the question a card only showed for its task ended, when this write takes it off (ask-threads.ts AskScope): said on that card. */
  over?: AskScope['over'];
  /** The ids its `supersedes` names (thread-requests-write.ts). */
  replaces?: { thread: string; ids: readonly string[] };
  /** What the write says of the decision it puts on a thread: the same as before or another (held-over.ts). */
  decides?: Decides;
  /** The id the question this write puts gets, where the task's report was told of it before the write (thread-report-ask.ts apartAhead). */
  newId?: string;
  /** What a door sets by id on one thread (thread-message-numbers.ts): set by the requests layer. */
  items?: ItemStamps | null;
  /** Gets the places of those words the write refused (thread-requests-said.ts), once it is down: the turn's end tells them. */
  saidOut?: SaidRefusal[];
  /**
   * Run last on the file as every wrapper left it (`read`: as the write read it), its answer drawn
   * from what it returns: his press recorded for its Undo, or that Undo put back, where no wrapper
   * reads it as a move of its own (thread-ack-undo.ts). May run again with the step.
   */
  last?: (read: ThreadsFile, made: ThreadsFile) => ThreadsFile;
  /**
   * The write's own change is a turn's marks only (turn-wrote.ts markTurnLines): `moved` is set when
   * the write changed anything else too (the requests layer filed a reply it held); only then is the
   * search index told (noteThreadsWritten), which reads no mark.
   */
  marksOnly?: { moved: boolean };
  /** This write's reply (or, with none, the one that stands) holds the replies up to here: they are no longer his to read (thread-covered.ts). */
  covers?: (file: ThreadsFile, at: string) => ThreadsFile;
  /** One message this write files beside all that stands on its thread (thread-requests-write.ts WithRequestsOpts.file). */
  file?: WithRequestsOpts['file'];
  /**
   * The door tells a merge, a move or a split of this write itself (its own `merged`, `moved` or
   * `split` event; a function: asked once the write is down). Otherwise a write that changed a
   * thread's identity is told as its own event (thread-identity-change.ts): a chat's lines follow it.
   */
  identityTold?: boolean | (() => boolean);
  /**
   * threads_chat_first: the write is his own message's filing or Walnut's own bookkeeping, so a chat-only
   * thread it changes keeps its mark. Any other write that changes one takes the mark off
   * (thread-chat-only-write.ts; every write that sets this: tests/core/org/chat-only-write-guard.test.ts).
   */
  keepsChatOnly?: true;
  /** Decisions he answered on a card of another task (endAnsweredThere). */
  there?: readonly AnswerThere[];
}

async function mutateThreads<R>(taskId: string, mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R }, opts: WriteOpts = {}): Promise<R> {
  leaderOnly();
  onOnly();
  // A write lands after the filings a send left pending on this node (thread-filings.ts), and after its older cards have their read marks.
  await filingsSettled(taskId);
  await oldReadsFirst(taskId);
  // Every write numbers what is new and files the replies and his acts it made
  // (thread-requests-write.ts), on the file as the write left it. The switch as last read (set at
  // boot and on every config change, like threads_feed_stable); the marks as the process holds them,
  // advanced inside the step (under the node's lock), kept on disk after.
  const itemsEnded = new Set<string>();
  // The lines' own word on their replies: a write no line spoke for passes [] (stored marks still act).
  const said = opts.said ?? [];
  // The places of the lines' words this write refused (thread-requests-said.ts): the last run of the step's, handed to `saidOut` once the write is down.
  let saidRefused: SaidRefusal[] = [], saidAnswered: string[] = [];
  await loadNumberMarks(taskId);
  const reqAt = new Date().toISOString();
  const keptMarks = numberMarksNow(taskId);
  // What his tasks ask is read before the lock: the step itself waits on nothing (undecided-write.ts endDecided).
  const points = eachMessageRead() && !opts.marksOnly ? await pointersOf(taskId, (await readThreads(taskId)).threads) : undefined;
  const standIn = !!ambientStandIn();
  // Its threads are about to change: no pointer of another node reads the copy kept of them.
  forgetPointerThreads(taskId);
  let out: R | undefined;
  let entered: OrgThread[] = [];
  // What an opening write says to him is stored once, whichever way opened it (thread-one-body.ts).
  if (!opts.move) {
    const opens = mutate;
    mutate = (cur) => { const r = opens(cur); const file = withOneBody(cur, r.file, reqAt); return file === r.file ? r : { ...r, file, out: freshOut(r.out, file) as typeof r.out }; };
  }
  // threads_chat_first: a chat-only thread this write changed is a card from now on, unless the write is
  // his message's filing or Walnut's bookkeeping (thread-chat-only-write.ts), so no turn end removes it.
  if (!opts.keepsChatOnly) {
    const followed = mutate;
    mutate = (cur) => { const r = followed(cur); return { ...r, file: chatOnlyAfterWrite(cur, r.file) }; };
  }
  // The node's parents as every write leaves them (thread-layers.ts parentsKept): a named parent from
  // before is a thread, and a closed parent with a thread under it is kept. Before the write's own step
  // too, so a named parent whose last thread this write takes out is a thread by then, and stays.
  // `hidden`: the stored threads the write does not see (stepCore), read for what holds a parent.
  const laidOut = mutate;
  let hidden: readonly OrgThread[] = [];
  mutate = (cur) => { const r = laidOut(parentsKept(cur, threadsLayersNow(), reqAt, hidden)); const file = parentsKept(r.file, threadsLayersNow(), reqAt, hidden); return file === r.file ? r : { file, out: freshOut(r.out, file) as R }; };
  // A code or a password never stays in a title, whoever wrote it (threads-model.ts credentialFreeTitle).
  const latestKept = mutate;
  const titleLang = await letterLang();
  mutate = (cur) => { const r = latestKept(cur); return { ...r, file: credentialFreeTitles(r.file, titleLang) }; };
  // Whoever put a thread under another parent, the parent it had is kept for the Undo (thread-branch-before.ts).
  const placed = mutate;
  mutate = (cur) => { const r = placed(cur); return { ...r, file: withBranchBefore(cur, r.file) }; };
  // reply_turn_threads: a session turn's door (turn-wrote.ts writtenByTurn) marks each thread it changed for him.
  const turn = await turnWritingNow();
  if (turn) {
    const titled = mutate;
    mutate = (cur) => { const r = titled(cur); const file = withTurnWrites(cur, r.file, turn); if (file !== r.file) noteTurnMarked(); return { ...r, file }; };
  }
  const marks = opts.marksOnly;
  // What the write did to its threads' identity, from the step's last run (told below unless the door tells it).
  let identity = null as IdentityChange | null;
  let written = null as ThreadsFile | null;
  // His answers this write filed or took back: what else asks him the same is told of them (sessions/decision-twins.ts).
  let answers = null as AnswersMoved | null, onCard = null as HeldOnCard | null;
  const step = (read: ThreadsFile): ThreadsFile => {
    const made = written = stepAll(read);
    if (marks) marks.moved = !onlyMarksMoved(read, made);
    identity = opts.identityTold === true ? null : identityChange(read, made);
    answers = standIn || opts.move ? null : answersMoved(read.threads, made.threads);
    onCard = standIn || opts.move ? null : heldOnCards(read.threads, made.threads);
    return made;
  };
  const changedIds = new Set<string>();
  // What an agent writes files nothing under a line of his it surely has not seen: one that still waits in a session's queue.
  // A status report's question is no turn's write, and says its session itself (`reader`).
  const waitingOn = await (await import('./reply-queued.js')).waitingForWrite(writerNow() ?? opts.reader, turnQueuedNow());
  const stepAll = (raw: ThreadsFile): ThreadsFile => {
    // The rules of a write go by the messages a card's words are, as every reader does (namedCopy).
    // A card's question and the message that asks it say one thing before any rule reads them (ask-words.ts); a write that only moves things leaves them.
    const had = namedCopy(raw), read = opts.move ? had : oneQuestions(had), waiting = waitingOn(read.threads);
    const made = waiting.size ? withLinesWaiting(waiting, () => stepOne(read)) : stepOne(read), named = namedFile(raw, read, made);
    if (named !== made) out = freshOut(out, named);
    const kept = untouchedAsStored(raw, read, named), before = new Set(raw.threads);
    for (const t of kept.threads) if (!before.has(t)) changedIds.add(t.id);
    return kept;
  };
  const stepOne = (read: ThreadsFile): ThreadsFile => {
    // A record of his press out of reach is dropped from what is stored, whichever thread the write changed (thread-ack-undo.ts).
    const filed = withoutStaleRecords(stepRequests(read));
    // News for him ends his Snooze, whichever door filed it (news-ends-snooze.ts); a write that only moves what is there brings none.
    const made = opts.move ? filed : withNewsEndingSnooze(read, filed, reqAt, opts.covers && opts.file?.thread);
    if (made !== filed) out = freshOut(out, made);
    // The answer may hold a dropped record: no reader is sent one out of reach (shownOut).
    if (!opts.last) return made;
    // Against the read as the write's own cleaning leaves it (a legacy reply time, a title with no code),
    // and its result cleaned the same: a press records, and an Undo puts back, only what the press changed.
    const final = credentialFreeTitles(opts.last(credentialFreeTitles(stampLegacyReplyAt(read), titleLang), made), titleLang);
    out = freshOut(out, final);
    return final;
  };
  const stepRequests = (read: ThreadsFile): ThreadsFile => {
    const made = stepCore(read);
    const r = withRequests(read, made, { node: taskId, marks: numberMarksNow(taskId), at: reqAt, acts: opts.acts ?? null, move: opts.move ?? null, said, asked: opts.asked ?? null, over: opts.over, spoke: opts.spoke, file: opts.file, replaces: opts.replaces, decides: opts.decides, apart: !!opts.newId, readTo: opts.readTo, items: opts.items ?? null, turn, standIn, twins: (live, before) => endTwins(live, before, reqAt, { standIn, there: opts.there }), ...(points ? { points } : {}) });
    advanceNumberMarks(taskId, r.marks);
    saidRefused = r.refused; saidAnswered = r.answered;
    // The write's answer is the thread as stored, its numbers and replies on it. A door that needs
    // the thread as it was before its own change keeps it from inside its mutate (moveThreadNow `left`).
    const stamped = new Date().toISOString();
    // What he has to read or decide opens a closed card, whichever door filed it (news-opens-card.ts), before what its close had
    // handled is his to read again (thread-close-handled.ts).
    const marked = withFiledIds(r.file, r.filed, turn), filed = opts.covers ? opts.covers(marked, stamped) : marked;
    const kept = withQuietRead(read, withCloseHandled(read, withNewsOpening(read, filed, stamped), stamped), stamped);
    const quiet = opts.move ? kept : stampWatchNews(read, kept, stamped, opts.his);
    out = freshOut(out, quiet);
    return quiet;
  };
  const stepCore = (read: ThreadsFile): ThreadsFile => {
    // ask_threads off: the threads no reader sees are unknown to the write too, and kept as they are
    // (ask-threads.ts askThreadsWriteView). Guard: tests/core/org/ask-threads-view-guard.test.ts.
    const { view, back, hidden: unseen } = askThreadsWriteView(read);
    hidden = unseen;
    // A summary from before replyAt gets its time before anything else moves (stampLegacyReplyAt).
    const cur = stampLegacyReplyAt(view);
    const res = mutate(cur);
    const made = withoutItems(res.file, itemsEnded);
    const over = itemsOver(cur, made, opts.decides);
    if (over.length) throw new ItemsOver(over);
    if (made !== res.file) { res.file = made; res.out = freshOut(res.out, made) as R; }
    out = res.out;
    entered = enteredNeeds(cur, res.file);
    // A decision id names the decision only while the thread asks it (thread-popup-rules.ts): the write that puts one up names its id
    // again, also the one the card had before; and a card its own session puts before him has one (card-decision.ts).
    // "Same" names a question only where exactly one waits (undecided.ts oneWaiting, read as `decision`): where none or several do, it names none.
    const one = opts.decision?.id(cur) ? opts.decision.on : undefined, decides = opts.decision && !one ? withoutSame(opts.decides, opts.decision.on) : opts.decides;
    // One card's write: the first id it needs is that one.
    let told = opts.newId; const mint = (): string => { const id = told ?? mintAskId(); told = undefined; return id; };
    const file = giveOwnCardsDecisions(cur, underItsId(cur, keepThreadDecisions(cur, res.file, mint, decides), opts.decision), mint);
    // A decision waiting on him gets its id, so a reply names the ask it answers (thread-popup.ts).
    return back(threadsPopUpNow() ? stampAskIds(cur, file, decides, one) : file);
  };
  const file = threadsFile(taskId), named = threadsNamed();
  let fileWritten = false;
  // A question of the card's own takes the place of the item it holds (held-over.ts): the write stops at it with nothing written, the item is ended, and it goes on.
  await endingItems(taskId, itemsEnded, (words) => new ThreadError('bad_input', 409, words), async () => {
    // false: the experiment went off before the database write began, so the file takes it.
    if (!((await useThreadsDb()) && (await dbMutateThreads(taskId, step, threadsDbOnNow, named)))) {
      await jsonReady(taskId);
      let same = false;
      try {
        await updateJsonFile<unknown>(file, null, (raw) => writeInSight(normalizeThreads(raw, taskId, titleLang), step, named), { onUnchanged: () => { same = true; } });
        fileWritten = !same;
      } finally {
        // The shared read goes now, not at the next stamp check. A write that changed no byte left the
        // file as it was, so readers keep their one object, and every view of it stands (the sweep writes every node).
        if (!same) forgetKeptJson(file);
      }
    }
  });
  if (fileWritten) noteThreadsWrite();
  // And once they changed: a read while the write ran kept the copy from before it, and a kept view
  // checked against that copy would hold over the write for as long as it is kept.
  forgetPointerThreads(taskId);
  // Once stored, not while the write ran: an index pass in between would take the note and read the card as it was.
  noteUnseenWritten(taskId, changedIds);
  if (!marks || marks.moved) noteThreadsWritten(taskId);
  // A snooze set, moved or taken off: the pass that wakes its session at its time plans by it.
  if (written) noteSnoozes(taskId, written);
  const told = typeof opts.identityTold === 'function' ? opts.identityTold() : opts.identityTold === true;
  if (identity && !told) emit({ taskId, ...identity });
  if (opts.saidOut) toldAnew(opts.saidOut, saidAnswered, saidRefused);
  if (answers || onCard) { const moved = answers ?? { given: [], back: [] }, held = onCard; void import('../sessions/decision-twins.js').then((m) => m.answersMovedOn(taskId, moved, held)).catch(() => {}); }
  const left = numberMarksNow(taskId);
  if (left.req > keptMarks.req || left.thread > keptMarks.thread) {
    // A lost mark only ever starts higher: the next write reads the highest number its threads hold too.
    await keepNumberMarks(taskId, left).catch((err) => log.task.warn('thread numbers not kept', { taskId, error: err instanceof Error ? err.message : String(err) }));
  }
  if (entered.length) {
    const threads = entered;
    // A push must never fail or slow the write that triggered it. A thread whose decision a task
    // already asks him buzzes nothing: that task's ask is the one he answers (thread-task-ask.ts).
    // The node's shared view as written now (node-view.ts): a thread in needs reads its pointer by itself and its tasks.
    // A view that cannot be read asks the push of every thread that entered: a miss buzzes a thread a
    // task already asks him, never leaves one unbuzzed.
    void import('./node-view.js').then((m) => m.nodeThreadsView(taskId, { carry: false, reader: 'push' }).then((v): ReadonlyArray<OrgThread & { askedIn?: unknown }> => v.threads, () => []))
      .then(async (read) => {
        // A thread holding a decision letter, or the sign-in card, buzzes nothing either: the letter's own push did (letter-thread-model.ts, sign-in-card.ts).
        const { isSignInCard } = await import('../human-inbox/sign-in-card.js');
        const own = threads.filter((t) => !read.find((r) => r.id === t.id)?.askedIn && !liveLetter(t) && !isSignInCard(t));
        if (own.length) await (await import('../push/thread-push.js')).onThreadsEnteredNeeds(taskId, own);
      })
      .catch(() => {});
  }
  return shownOut(out) as R;
}

/** What a write of Walnut's own changed: one thread, or a sweep over several. */
type WrittenFor = { kind: 'opened' | 'updated' | 'merged' | typeof THREADS_MARKED; threadId: string } | { kind: 'swept' };

/**
 * A write of Walnut's own that is no op of a node or of his (human-inbox/letter-threads.ts: the
 * thread that holds a decision letter): `mutate` under the lock, then one change event when it says
 * which thread changed.
 */
export async function writeThreadsFor<R>(taskId: string, mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R; changed?: WrittenFor }, opts: { marksOnly?: true; keepsChatOnly?: true; items?: ItemStamps; /** An Undo, which only moves what the threads hold (a merge taken back): the requests layer files no reply for it. */ move?: true; /** The write's one change, made after every wrapper so none reads it as a move of the thread (request-asks-fill.ts): WriteOpts.last. */ last?: WriteOpts['last'] } = {}): Promise<R> {
  let changed: WrittenFor | undefined;
  // `marksOnly`: told quietly (THREADS_MARKED) when the write changed nothing but marks, as any update when it changed more (WriteOpts.marksOnly).
  const marks = opts.marksOnly ? { moved: false } : undefined;
  const out = await mutateThreads(taskId, (cur) => {
    const r = mutate(cur);
    changed = r.changed;
    return r;
  }, { ...(marks ? { marksOnly: marks } : {}), ...(opts.keepsChatOnly ? { keepsChatOnly: true as const } : {}), ...(opts.items ? { items: opts.items } : {}), ...(opts.move ? { move: { back: true as const } } : {}), ...(opts.last ? { last: opts.last } : {}), identityTold: () => changed?.kind === 'merged' });
  if (changed) emit({ taskId, ...(changed.kind === THREADS_MARKED && (!marks || marks.moved) ? { ...changed, kind: 'updated' as const } : changed) });
  return out;
}

/**
 * He answered `said` on a card of another task: what cards of this one ask the same waits on him no more (undecided-write.ts endDecided),
 * and what an earlier answer of his ended says the one that stands now. Each that ended, with its question and the answer that did.
 * `first`: runs with those before any write, so what is owed for them is kept whatever happens after.
 */
export async function endAnsweredThere(taskId: string, said: readonly AnswerThere[], first?: (due: ReadonlyArray<{ id: string; ask: string; by: AnswerThere }>) => Promise<void>): Promise<Array<{ id: string; ask: string; by: AnswerThere }>> {
  const ends = (threads: readonly OrgThread[]) => threads.flatMap((t) => { const by = said.find((a) => endsBy(t, a)); return by ? [{ id: t.id, ask: endsBy(t, by)!, by }] : []; });
  // Nearly every task around asks nothing of it: read before any write, and written only when one does.
  const read = (await readThreads(taskId)).threads, due = ends(read), old = read.filter((t) => said.some((a) => holdsOldAnswer(t, a)));
  if (!due.length && !old.length) return [];
  if (due.length) await first?.(due);
  await mutateThreads(taskId, (cur) => ({ file: cur, out: undefined }), { there: said });
  const { threads } = await readThreads(taskId), done = due.filter((d) => { const t = threads.find((x) => x.id === d.id); return !!t && !endsBy(t, d.by); });
  const changed = [...new Set([...done.map((d) => d.id), ...old.map((t) => t.id)])];
  if (changed.length) emit({ taskId, kind: 'updated', ...(changed.length === 1 ? { threadId: changed[0]! } : {}) });
  return done;
}

/** He took his answer on a card of another task back: what it ended here waits on him again (undecided-write.ts takenBackThere). The cards. */
export async function reopenAnsweredThere(taskId: string, gone: readonly TakenThere[]): Promise<string[]> {
  const at = new Date().toISOString(), now = (await readThreads(taskId)).threads;
  if (takenBackThere(now, gone, at).every((t, i) => t === now[i])) return [];
  let ids: string[] = [];
  const last = (_read: ThreadsFile, made: ThreadsFile): ThreadsFile => {
    const threads = takenBackThere(made.threads, gone, at).map((t, i) => (t === made.threads[i] ? t : { ...t, updatedAt: at }));
    ids = threads.filter((t, i) => t !== made.threads[i]).map((t) => t.id);
    return ids.length ? { ...made, threads } : made;
  };
  await mutateThreads(taskId, (cur) => ({ file: cur, out: undefined }), { last });
  if (ids.length) emit({ taskId, kind: 'updated', ...(ids.length === 1 ? { threadId: ids[0] } : {}) });
  return ids;
}

/** The phone buzzed for this thread's move into needs (push/thread-push.ts). Quiet: nothing he sees changed. */
export async function markNeedsBuzzed(taskId: string, threadId: string, at: string): Promise<void> {
  if (isFollower()) return;
  await mutateThreads(taskId, (cur) => ({
    file: { ...cur, threads: cur.threads.map((t) => (t.id === threadId ? { ...t, needsBuzzedAt: at } : t)) },
    out: undefined,
  }), { keepsChatOnly: true });
}

/** Where a thread lives now: follows a moved thread's movedTo (a few hops at most) from `taskId`. */
export async function threadHolder(taskId: string, threadId: string): Promise<{ node: string; title?: string; thread: OrgThread } | null> {
  let node = taskId;
  let title: string | undefined;
  for (let hop = 0; hop < 4; hop++) {
    const file = await readThreads(node);
    // On the node it went to, it may be in another thread by now (a merge there, its words put back).
    const t = file.threads.find((x) => x.id === (hop ? threadIdNow(file, threadId) : threadId));
    if (!t) return null;
    if (!movedAway(t) || t.movedTo!.task === node) return { node, ...(title ? { title } : {}), thread: t };
    node = t.movedTo!.task;
    title = t.movedTo!.title;
  }
  return null;
}

export async function fileThreadMessage(taskId: string, input: FileMessageInput, hops = 0): Promise<FileMessageResult & { node: string }> {
  const lang = input.lang ?? await letterLang();
  // threads_choice_reads_box as it is set now: his choice on a decision reads its box alone (threads-model.ts fileMessage `chose`).
  await choiceReadsOn();
  // A Follow up on a thread that moved on (a card opened before the move): his words go to the
  // thread where it lives now, never a new thread here (thread-follow.ts). Judged under the lock,
  // on the file as it is then, so a move that lands while this write waits is seen.
  let movedTo: string | undefined;
  let mergedThere: string | undefined;
  // The task's own question as it stands before his message: his message answers it, and the needs
  // cards that certainly ask it settle in the same write (one-decision-answered.ts). Only a filing that can be his.
  const standing = !input.writer || input.writer === 'human' ? await standingAskOf(taskId) : null;
  const res = await mutateThreads(taskId, (cur) => {
    // The thread his words name as it is here now: an id a merge put under another thread names that one.
    const threadId = input.threadId ? threadIdNow(cur, input.threadId) : undefined;
    const there = threadId && hops < 3 ? cur.threads.find((t) => t.id === threadId) : undefined;
    if (there && movedAway(there) && there.movedTo!.task !== taskId) {
      movedTo = there.movedTo!.task;
      mergedThere = there.movedTo!.merged;
      return { file: cur, out: null };
    }
    const r = fileMessage(cur, { ...input, ...(threadId ? { threadId } : {}), lang });
    const was = cur.threads.find((t) => t.id === r.thread.id);
    // His own answer to a decision settles every other card that certainly asks it; no one else's (one-decision-answered.ts).
    return { file: fileAfterHisMessage(input, r, was, standing), out: r };
    // His message's own filing: a chat-only thread it opens or adds to keeps its mark (thread-chat-only-write.ts).
  }, { keepsChatOnly: true });
  // Its answer is read in the chat of the node holding it (thread-answers.ts), never this node's.
  if (movedTo) { const { sid: _sid, filedLate, ...rest } = input; return fileThreadMessage(movedTo, { ...rest, ...(filedLate ? { filedLate: {} } : {}), ...(mergedThere ? { threadId: mergedThere } : {}), lang }, hops + 1); }
  if (!res) throw new ThreadError('bad_input', 500, 'The message was not filed.');
  // His words from a card's Branch out (thread-branch-out.ts): filed as a Reply there, now their own
  // sub-thread. A screen hears of it once both writes are done, so it never reads them as a reply
  // that stayed between the two.
  const asksBranch = !res.duplicate && !res.created && !!input.threadId && asksBranchOut(input.reReplies);
  if (!res.duplicate && !asksBranch) emit({ taskId, kind: 'filed', threadId: res.thread.id, ...(res.created ? { opened: 1 } : {}) });
  const branched = asksBranch ? await branchOutFiled(taskId, res.thread.id, res.message.id, input) : null;
  if (asksBranch) emit({ taskId, kind: 'filed', threadId: res.thread.id });
  return { ...res, ...(branched ? { thread: branched } : {}), node: taskId };
}

/**
 * The second write of a Branch out from one reply (thread-branch-out.ts): the request his words were
 * just filed as goes into a sub-thread under its thread, with the id the node was told
 * (`newThreadId`, unused by a filing onto a named thread) and where it started. With threads_layers
 * off, or anything refused, his words stay a Reply in the thread (nothing is lost); null then.
 */
async function branchOutFiled(taskId: string, threadId: string, messageId: string, input: FileMessageInput): Promise<OrgThread | null> {
  if (!threadsLayersNow()) return null;
  const { branchFromOf, branchOutRequest, filedBranchOut } = await import('./thread-branch-out.js');
  const at = new Date().toISOString();
  const by = input.writer ?? 'human';
  try {
    const thread = await mutateThreads(taskId, (cur) => {
      const f = filedBranchOut(cur, threadId, messageId);
      if (!f) return { file: cur, out: null };
      const from = branchFromOf(f.t, f.m);
      const r = withLayerErrors(() => branchOutRequest(cur, threadId, messageId, by, at, { hang: true, ...(input.newThreadId ? { newId: input.newThreadId } : {}), ...(from ? { from } : {}), ...(input.lang ? { lang: input.lang } : {}) }));
      return { file: r.file, out: r.thread };
    }, { move: {} });
    if (thread) emit({ taskId, kind: 'split', threadId: thread.id });
    return thread;
  } catch (err) {
    log.task.warn('org thread branch out not made: his words stay a reply', { taskId, threadId, messageId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * Who writes a card: its author (a node's or a task's thread_create or thread_update, a card line of
 * its reply) is held to a wait that has a time (thread-wait-time.ts) and to a node's own reopens
 * (threads-model.ts UpdateOpts.author); Walnut's own writes never are (a letter's update filed on its
 * thread, a topic's thread, a thread moved with its work, an owed wait, a step aside).
 * tests/core/org/card-handed-doors.test.ts lists every caller of the store's doors by which it is.
 * `told`: hears what an Acknowledge named that was not read (patchThread). `placesOut`: takes a line for each
 * place of these words the store could not make (unnamed-answer.ts), for the write's own answer. `noteOut`: takes what that answer says of a reply filed beside a waiting decision.
 */
export interface ThreadDoor {
  author?: boolean; told?: (skipped: AckSkipped) => void; placesOut?: string[]; noteOut?: (note: string) => void; /** What `supersedes` named and did not end, for a door that gives no `placesOut`. */ idleOut?: (said: string) => void;
  /** WriteOpts.newId. */
  newId?: string | undefined;
  /** The end of the turn a closing line is of: that turn's answers are said with the close (threads-model.ts closeAskOf). */
  turnAt?: UpdateOpts['turnAt'];
  /** The write of his Unsnooze itself: what follows it is its caller's (unsnoozed). */
  unsnoozed?: true;
  /** Only while the thread is still open here, decided under the lock. */
  openOnly?: boolean;
  /** A card line's decision whose turn says something new on that card beside the question: that is its word on what he picked there (thread-return.ts pickUnheard). */
  spoke?: UpdateOpts['spoke'];
  /** As WriteOpts.reader. */
  reader?: string;
  /**
   * The question a turn's report asks, put on that turn's reply (ask-on-reply.ts): the end of that turn (ms). Refused
   * (`thread_changed`) once he wrote there after it, decided under the lock; else stored as a report's (OrgThread.reportAskedAt).
   */
  reportOf?: number;
  /**
   * The id of the decision this write puts on the card, from the threads as they are under the lock. In the same write: given in one after it, another
   * pass met the card between the two without its id, and the task's report kept an id that no card has (2026-12-29).
   */
  decision?: (cur: ThreadsFile) => string;
  /** The card line's word on its reply (reply-said.ts), handed to the requests layer (WriteOpts.said), and where its refused places go (WriteOpts.saidOut). */
  said?: readonly SaidLine[];
  saidOut?: SaidRefusal[];
  /** The numbers of his that a call's request names for its reply (request-call.ts replyPlace): it stands there and answers no other; none of them, it answers none. */
  names?: readonly number[];
  /** What was read of his messages before the turn whose line this is began; none given: before the session's last turn ended (reply-turn-read.ts readBefore). */
  readTo?: string;
  /** A line's apart= beside its under= (threads_apart_own_card): stored as the card's own reason when the branch places it (reply-card-apart.ts apartStays). */
  apartWhy?: string;
  /** His message holding the close's quoted words, read on the writer's own node (any task writes any thread): filed here first (threads-model.ts withHisWordsFrom). */
  hisWords?: Pick<ThreadMessage, 'at' | 'text' | 'via'>;
  /** He said until when in his own words, at this time: the patch's `snooze` is his (snooze-said.ts). */
  snoozeSaidAt?: UpdateOpts['snoozeSaidAt'];
  /**
   * Message fields set by id in the same write (the thread PATCH's `snooze_replies`, threads_conversation_status):
   * refused under the lock as the items door refuses them (thread-message-fields.ts itemsRefusal), so a
   * refused call stores nothing of the patch either.
   */
  items?: ItemStamps;
  /** Run last on the file (WriteOpts.last): what a merge leaves open is kept on that merge's record (thread-merge-left.ts). */
  last?: WriteOpts['last'];
}

/** An ask handed him on cited words that are not his in the record: 409 `user_kind` (cited-words.ts), or he would read as his own what he never said. */
async function refuseCitedWords(taskId: string, input: { user_kind?: unknown; user_kind_words?: unknown }): Promise<void> {
  const { citedWordsNotHis } = await import('./cited-words.js');
  const refusal = await citedWordsNotHis(taskId, taskId, { kind: input.user_kind, words: input.user_kind_words });
  if (refusal) throw new ThreadError('user_kind', 409, refusal.replace(/^Not sent to the user:/, 'Not handed to the user:'));
}

/** The node opens a thread itself (thread_create): its first post is what reached it. */
/**
 * `source`: the writer's own session, verified by the caller (the route reads it from the caller's
 * session record, never from the body); absent = an unknown writer (or the user, by 'human').
 */
/** How a node's open is written (ThreadDoor). */
export type OpenChecksOpts = {
  /** threads_layers: the thread or named parent it opens under, in the open's own write (refused there with nothing written). */
  branchUnder?: string;
} & ThreadDoor;

/** No open is refused for resembling another thread (2026-12-26): the door's answer lists the node's other open threads instead (threads-held.ts). */
export async function openNodeThread(taskId: string, input: OpenThreadInput, by: ThreadWriter, source?: ThreadTextSource, opts: OpenChecksOpts = {}): Promise<OrgThread> {
  const { replaced, elsewhere } = await openNodeThreadChecks(taskId, input, by, source, opts);
  const { applySupersedes, applyElsewhere } = await import('./thread-supersede.js');
  const at = new Date().toISOString();
  const opened: { parent: string | null } = { parent: null };
  const thread = await mutateThreads(taskId, (cur) => {
    const made = openThread(cur, input, by, at, source);
    const marked = opts.author ? withWaitTime(made.thread, by, at) : made.thread;
    const r = marked === made.thread ? made : { file: { ...made.file, threads: made.file.threads.map((t) => (t.id === marked.id ? marked : t)) }, thread: marked };
    // Its parent, in this same write: a refusal here writes nothing, so a retry never makes a second card.
    // A card Walnut closed opens again for the session's new sub-card under it (thread-layers.ts openedForBranch).
    const hung = opts.branchUnder ? openedForBranch(withLayerErrors(() => withBranch(r.file, r.thread.id, branchFor(r.file, r.thread.id, { id: opts.branchUnder!, via: by === 'human' ? 'moved' : 'said' }, by, at), { by, at })), r.thread.id, at) : null;
    const file = hung?.file ?? r.file;
    opened.parent = hung?.opened ?? null;
    return { file, out: opts.branchUnder ? file.threads.find((t) => t.id === r.thread.id)! : r.thread };
  });
  emit({ taskId, kind: 'opened', threadId: thread.id, opened: 1 });
  if (opened.parent) branchOpenedParent(taskId, thread.id, opened.parent, by);
  await applySupersedes(taskId, replaced, thread, by);
  await applyElsewhere(elsewhere, thread, by);
  return thread;
}

/**
 * Every refusal of openNodeThread, with nothing written: what it would step aside here (`replaced`)
 * and on other nodes (`elsewhere`). A caller that writes something else first for the same line
 * (reply-card-decision.ts openNewDecision) asks this before it, so a refused open leaves nothing
 * half done (review 2026-11-25: the old thread read answered while its new decision was refused).
 */
export async function openNodeThreadChecks(taskId: string, input: OpenThreadInput, by: ThreadWriter, source?: ThreadTextSource, opts: OpenChecksOpts = {}) {
  const needs = !input.quiet_summary?.trim() && (input.state ?? 'needs') === 'needs';
  // The thread's own refusals (a missing kind): a dry run on the file as it is.
  const dry = needs && by !== 'human' ? openThread(await readThreads(taskId), input, by, new Date().toISOString(), source).thread : null;
  // Words it cites as his are in his record (cited-words.ts).
  if (dry) await refuseCitedWords(taskId, input);
  // The task's other asks it names as replaced (thread-supersede.ts).
  const { ownSuperseded, namedElsewhere, tookNothingOff } = await import('./thread-supersede.js');
  const replaced = needs ? await ownSuperseded(taskId, by, input) : [];
  // An ask it names beyond its own (its lead's card, a card below it): stepped aside there, or refused by name.
  const elsewhere = needs ? await namedElsewhere(taskId, by, input.supersedes, replaced) : [];
  const idle = tookNothingOff(input.supersedes, [...replaced, ...elsewhere], needs);
  if (idle) opts.placesOut?.push(idle);
  return { replaced, elsewhere };
}

/**
 * `rest` with its acknowledged answers (ack_answer, ack_answers) turned into `close: 'acked'` when
 * they are the last unread entries of an answered thread (his Acknowledge of the card); one the thread does not answer, or one
 * filed anew since he saw it, is refused here (only when none of them can be read). Read before the
 * lock, so the write decides again from the card as it is then (thread-answer-ack.ts ackPatchNow):
 * the close, and the card back to working while it still owes him an answer.
 */
async function ackLastIsClose(taskId: string, id: string, rest: ThreadPatch, at: string, by: ThreadWriter, more: boolean, named?: readonly NamedReply[]): Promise<AckPlan | null> {
  const file = await readThreads(taskId);
  const cur = file.threads.find((t) => t.id === id);
  if (!cur) return null;
  // A question of the task's report on this card is a message of its own: reading the last answer beside it closes nothing (thread-decision-waits.ts; 2026-12-26).
  const asksHim = (t: OrgThread): boolean => waitingDecisions(t).asked.length > 0;
  // Holding words with real words are his own to read: a node's write leaves them out, told as
  // skipped (heldNamedOf); naming only them is refused unless the write carries more (ackSeenFor).
  // Replies named, and nothing the old marks can read with them: the press still ends a card it left nothing on.
  const byName = (): AckPlan => {
    const card = cardView(cur, sharedAnswers(file.threads), { reply: true });
    const closes = by === 'human' && !rest.close && cur.state === 'answered' && !cur.closed && !card.entries?.length && !owesHim(cur) && !asksHim(cur) && !leavesUnread(cur, named!);
    delete rest.ack_answer; delete rest.ack_answer_at; delete rest.ack_answers; delete rest.ack_skip_stale;
    if (closes) rest.close = 'acked';
    return { seen: [], fields: {}, closes, leaves: (t) => asksHim(t as OrgThread) || leavesUnread(t, named!) };
  };
  if (named?.length && !ackSeenOf(rest)?.length) return byName();
  const held = heldNamedOf(cur, rest, by);
  const seen = ackSeenFor(cur, rest, by, more);
  if (!seen) return held.length ? { seen: [], fields: {}, closes: false, skipped: held, none: true } : null;
  const own = ownBoxPress(by, rest);
  // How the press is read is decided here; nothing of it is written.
  delete rest.ack_skip_stale;
  const acked = ackAnswersOn(cur, seen, at, sharedAnswers(file.threads), own);
  if ((!acked.ok || acked.none) && named?.length) return byName();
  if (!acked.ok) throw new ThreadError(acked.code, acked.status, acked.message);
  const told = [...held, ...acked.skipped];
  const skipped = told.length ? { skipped: told } : {};
  // His press read nothing (its one entry filed anew since he saw it): nothing of it is written (patchThread).
  if (acked.none) return { seen, fields: {}, closes: false, own, ...skipped, none: true };
  const fields = { ...(rest.ack_answer !== undefined ? { ack_answer: rest.ack_answer } : {}), ...(rest.ack_answer_at !== undefined ? { ack_answer_at: rest.ack_answer_at } : {}), ...(rest.ack_answers !== undefined ? { ack_answers: rest.ack_answers } : {}) };
  // A press closes the card only when it leaves no reply unread, whichever box that stands in: the old marks know one answer
  // of each message. Asked of the card as the press leaves it, its replies marked as the write marks them (pressActsOn).
  const shared = sharedAnswers(file.threads);
  const leaves = (t: OrgThread): boolean => {
    if (asksHim(t)) return true;
    const read = ackAnswersOn(t, seen, at, shared, own);
    if (!read.ok) return leavesUnread(t, named ?? []);
    const entries = Object.fromEntries(seen.flatMap((s) => ((s.id === 'opener' || s.id === 'description') && s.at ? [[s.id, s.at]] : [])));
    const after = { ...t, messages: read.messages, entriesRead: { ...t.entriesRead, ...read.entriesRead, ...entries } };
    return leavesUnread(pressActsOn(t, after, seen, at, by !== 'human', () => shared, !!named?.length), named ?? []);
  };
  const closes = ackClosesCard(cur, acked) && !rest.close && !leaves(cur);
  if (closes) { delete rest.ack_answer; delete rest.ack_answer_at; delete rest.ack_answers; rest.close = 'acked'; }
  return { seen, fields, closes, own, ...skipped, leaves: (t) => leaves(t as OrgThread) };
}

/**
 * His `close: "acked"` on a card that still owes him an answer: the answers it draws, read, and no
 * close (owedCardAck). On one that owes him nothing: what the card drew when he pressed, for the
 * write to decide again under its lock (thread-answer-ack.ts cardCloseNow); null when nothing is left to decide.
 */
async function owedAckKeepsCard(taskId: string, id: string, rest: ThreadPatch): Promise<AckSeen[] | null> {
  const file = await readThreads(taskId);
  const cur = file.threads.find((t) => t.id === id);
  if (!cur || cur.closed) return null;
  const shared = sharedAnswers(file.threads);
  const seen = owedCardAck(cur, shared);
  if (!seen) return cardSeenOf(cardView(cur, shared, { reply: true }));
  if (!seen.length) throw new ThreadError('no_answer', 409, `Thread ${id} has a question of his still waiting for its answer (none yet, or only holding words) and no answer of the node to acknowledge: it stays open until the node answers it, or he closes it.`);
  delete rest.close;
  rest.ack_answers = [...(rest.ack_answers ?? []), ...seen];
  return null;
}

/** What his press named that was not read, and why (`thread_changed`: filed anew since he saw it). */
export type AckSkipped = NonNullable<AckPlan['skipped']>;

/**
 * `source`: as for openNodeThread; it is recorded only when the patch changes the summary (`reply`).
 * `ask_owner`: the task that already asks him this thread's decision (thread-task-ask.ts): stored
 * with that task's decision id and words now, and the task linked; such a write is a pointer, never
 * refused as a second ask. "" takes it off; a write that changes what the thread asks drops it
 * unless it still asks that decision (thread-task-ask.ts askOwnerKept).
 * `door.told`: told what an Acknowledge named that was not read, when anything was (the route and the
 * op say it: 2026-12-08 review R2, never a 200 that read nothing with no word).
 */
export async function patchThread(taskId: string, id: string, patch: ThreadPatch, by: ThreadWriter, source?: ThreadTextSource, door: ThreadDoor = {}): Promise<OrgThread> {
  await oneCardOn();
  if (patch.unack !== undefined) return undoAckPress(taskId, id, patch, by);
  if (by === 'human' && patch.snooze !== undefined && !patch.snooze.trim() && patch.snooze_undo === undefined && !door.unsnoozed) return unsnoozed(taskId, id, patch, source, door);
  // His press (an Acknowledge alone, whichever way it is filed below), while greyed cards stay: what it
  // changes is recorded for its Undo (thread-ack-undo.ts), after every wrapper of the write (`last`).
  const pressBoxes = by === 'human' ? pressBoxesOf(patch) : null;
  const recording = pressBoxes && await ackStaysOn() ? pressBoxes : null;
  const { ask_owner: ownerId, place, place_why: placeWhy, branch_of: branchTo, branch_name: branchName, branch_was: branchWas, ack_replies: namedReplies, ...asGiven } = patch;
  // One that waits beside the card's own, put again in its very words with the same choices and no id, is that one shown again, under its own id: a write repeated.
  const given = by === 'human' || (asGiven.decision !== undefined && asGiven.decision !== 'new' && asGiven.decision !== 'same') || !asGiven.ask?.trim() ? asGiven : await askedAgainAs(taskId, id, asGiven);
  const at = new Date().toISOString();
  // A summary (a reply with `covers`), or a plain reply beside a decision that waits, is one new message and no write of the card's own words: out of the patch before any reader of it.
  const coveredMod = given.covers !== undefined || (by !== 'human' && given.reply?.trim() && given.state === undefined) ? await import('./thread-covered.js') : null, coveredCard = coveredMod && (await readThreads(taskId)).threads.find((t) => t.id === id);
  const summed = coveredCard ? coveredMod!.takeSummary(coveredCard, given, by, at, source, door.said) : null, summary = summed?.summary, rest = summed?.rest ?? given;
  // A Request's Acknowledge names each reply it draws and its boxes too: what a box reads by its replies joins those.
  const byBox = await repliesOfPress(taskId, id, rest, by, { replies: !!namedReplies?.length, more: !!door.items || patchCarriesMore({ ...patch, ack_replies: undefined }) });
  const ackReplies = [...(namedReplies ?? []), ...(byBox?.replies ?? []).filter((x) => !namedReplies?.some((y) => replyBox(y) === replyBox(x)))];
  // threads_layers off: no parent is written (stored ones stay as they are).
  if ((branchTo !== undefined || branchWas !== undefined) && !await threadsLayersOn()) throw new ThreadError('bad_input', 409, THREADS_LAYERS_OFF);
  // What the write could not place, told on its answer: a line's by its turn's end, a thread_update's that several of his Requests wait (unnamed-answer.ts).
  const places: SaidRefusal[] = door.saidOut ?? [];
  let besideFiled = false, summaryWaits: WaitingSaid | null | undefined;
  // The thread a write with `covers` found, and what it is with that done: its answer says what is held (covers-scope.ts coveredNote).
  const covering: { from?: OrgThread; to?: OrgThread } = {};
  // The card line's word on its reply, else what this op's state says of its words (reply-said.ts saidOfPatch).
  const said = door.said ?? (by === 'human' || summary ? undefined : saidOfPatch(id, rest, rest.reply?.trim() ? door.names : undefined));
  // The node's decision on a thread he acknowledged (thread-ack.ts nodePlaced): checked before any write.
  const ackMod = place !== undefined || placeWhy !== undefined || (by !== 'human' && (rest.close || rest.state === 'pending')) ? await import('./thread-ack.js') : null;
  const placing = ackMod && (place !== undefined || placeWhy !== undefined) ? ackMod.checkPlace(by, place, placeWhy, rest) : null;
  // Placed in Closed: its close, with every close check (his pin, a reply on its way, nothing unseen).
  if (placing?.to === 'closed') rest.close = 'acked';
  // His Acknowledge of a card that still owes him an answer reads the answers
  // it draws and leaves it open (thread-answer-ack.ts owedCardAck, owesHim; review round 3, M3).
  const pressSeen = by === 'human' && rest.close === 'acked' ? await owedAckKeepsCard(taskId, id, rest) : null;
  // His Acknowledge by reply name is one act: the old read marks of the same words go with it, so the
  // phone, the counts and the tab dots agree with the retired request view (thread-requests-ack.ts).
  const namedSeen = ackSeenOf(rest);
  const named = ackReplies.length ? await withNamedRepliesSeen(taskId, id, ackReplies, rest, by) : null;
  // One answer read (thread-answer-ack.ts): the last unread entry of an answered thread is his
  // Acknowledge of the card, through that path below (and a node's, through every close check).
  // The write carries more than its Acknowledge (a state, a reply, a place...): what it may not read is skipped, the rest goes on.
  // Replies named beside it are marked whatever the old entries say.
  const carriesMore = () => patchCarriesMore(rest) || !!named?.replies.length || !!door.items || ownerId !== undefined || place !== undefined || placeWhy !== undefined || branchTo !== undefined || branchWas !== undefined || branchName !== undefined;
  let ackPlan = rest.ack_answer !== undefined || rest.ack_answers !== undefined || named?.replies.length ? await ackLastIsClose(taskId, id, rest, at, by, carriesMore(), named?.replies) : null;
  const told = [...(byBox?.skipped ?? []), ...(named?.skipped ?? []), ...(ackPlan?.skipped ?? [])];
  if (told.length) door.told?.(told);
  // A press that reads nothing (its one entry filed anew since he saw it; a node's naming only holding
  // words he has to read) writes nothing of it: with nothing else in the patch, no change, no
  // `updatedAt`, no event, the card as it is with what was skipped. Anything else in the patch goes on.
  if (ackPlan?.none || byBox?.none) {
    delete rest.ack_answer; delete rest.ack_answer_at; delete rest.ack_answers; delete rest.ack_skip_stale;
    ackPlan = null;
    const now = carriesMore() ? undefined : (await readThreads(taskId)).threads.find((t) => t.id === id);
    if (now) return now;
  }
  let owner: ThreadAskOwner | null | undefined;
  if (ownerId !== undefined) {
    if (typeof ownerId !== 'string') throw new ThreadError('bad_input', 400, 'ask_owner must be a task id, or "" to take it off.');
    const want = ownerId.trim();
    if (!want) owner = null;
    else {
      const all = await (await import('../task-manager.js')).listTasks();
      try {
        const { treeAround } = await import('../same-ask-tree.js');
        const node = all.find((t) => t.id === taskId) ?? { id: taskId };
        const task = askOwnerTask(want, node, treeAround(taskId, all).map((row) => row.task), all);
        // The question the card asks once this is written: another one in the same write is not the one whose id it holds.
        const card = (await readThreads(taskId)).threads.find((t) => t.id === id);
        const link = rest.decision !== undefined && rest.decision !== 'same' && rest.decision !== 'new' ? rest.decision : undefined;
        const own = rest.ask !== undefined && rest.ask.trim() !== card?.ask?.trim();
        // A question of its own beside the id of one the task does not ask now: the user is asked this one. A link would hide it (linkNotMade).
        const shown = own && !!rest.ask?.trim() && !!link && !!task && !asksNow(task, link);
        owner = shown ? undefined : askOwnerOf(want, node, task, by, at, own ? undefined : card, link);
        // It named the question of that task, not one of this card (threads-model.ts reads `decision` as this card's own).
        if (link) delete rest.decision;
      } catch (err) {
        throw new ThreadError('bad_input', 409, err instanceof Error ? err.message : String(err));
      }
      if (owner) rest.add_tasks = [...(rest.add_tasks ?? []), owner.task];
    }
  }
  let replaced: import('./thread-supersede.js').OpenAsk[] = [];
  let elsewhere: import('./thread-supersede.js').ElsewhereAsk[] = [];
  /** The card before a write that names what it replaces: what that ended is said from the card after it. */
  let naming: { was: OrgThread; waits: boolean } | undefined;
  if (by !== 'human' && !owner) {
    const cur = (await readThreads(taskId)).threads.find((t) => t.id === id);
    // A reopen of a card closed on its question hands it to him again, whatever state it names (thread-closed-by.ts).
    const hands = !!cur && patchHandsToUser(cur, closedUpdate(cur, rest) ?? rest);
    if (cur && hands) {
      // Its own refusals first (a missing kind, a return with no
      // word on his message): a dry run.
      const dry = updateThread(await readThreads(taskId), id, rest, by, new Date().toISOString(), source, { ...(door.author ? { author: true } : {}), ...(door.spoke ? { spoke: true } : {}) }).thread;
      await refuseCitedWords(taskId, rest);
      replaced = await (await import('./thread-supersede.js')).ownSuperseded(taskId, by, rest, id);
    }
    // The asks it names beyond its own, while this thread waits on him after the write (handed to him
    // now, or already there): stepped aside on their own node, or refused by name (thread-supersede.ts).
    if (cur && rest.supersedes?.length) {
      const mod = await import('./thread-supersede.js');
      const waits = hands || (!cur.closed && !rest.close && (rest.state ?? cur.state) === 'needs');
      if (waits && !hands) replaced = await mod.ownSuperseded(taskId, by, rest, id);
      if (waits) elsewhere = await mod.namedElsewhere(taskId, by, rest.supersedes, replaced, id);
      naming = { was: cur, waits };
    }
  }
  // His Acknowledge alone (experiment ack_means_known): read the open tasks it lists before the lock.
  const ack = by === 'human' && rest.close === 'acked' && Object.keys(rest).length === 1 ? await import('./thread-ack.js') : null;
  const ackOpen = ack ? await ack.ackOpenTasks(taskId, id) : null;
  const held: { reading?: import('./thread-ack-outcome.js').AckReading } = {};
  // A node's close that quotes him: the language a thread left behind is titled in (carryHisWords).
  const carryLang = rest.close && rest.user_words && by !== 'human' ? await letterLang() : null;
  const undone: ReturnType<typeof walnutPlacementsUndone> = [];
  const branched: string[] = [];
  // What the writing session's last ended turn read (reply-turn-read.ts): a full summary also answers his messages up to it.
  // Only with the reply as the card: off, the answers job files the chat reply as before (review r1, M1).
  const readTo = by !== 'human' && source?.sid ? door.readTo ?? readBefore(source.sid) : undefined;
  // A write that asks and says it holds what waits (`covers`) says which question it is, as "same" does (undecided.ts oneWaiting).
  const says = rest.decision ?? (rest.covers !== undefined && (rest.state === 'needs' || !!rest.ask?.trim() || (Array.isArray(rest.options) && rest.options.length > 0)) ? 'same' : undefined);
  const branchOpened: { parent: string | null } = { parent: null };
  const saidMod = door.snoozeSaidAt ? await import('./snooze-said.js') : null;
  const coverMod = rest.covers !== undefined ? await import('./thread-keep-one.js') : null, scopeMod = coverMod && await import('./covers-scope.js');
  // Alone, or with its summary, it writes no words of the card's: only what he has to read changes. Sent with no reply the thread keeps its time.
  const coversAlone = !!coverMod && Object.entries(rest).every(([k, v]) => k === 'covers' || v === undefined);
  const thread = await mutateThreads(taskId, (cur) => {
    branched.length = 0;
    branchOpened.parent = null;
    const before = cur.threads.find((t) => t.id === id);
    if (door.openOnly && (!before || before.closed || before.movedTo)) throw new ThreadError('thread_closed', 409, `Thread ${id} closed or moved before this write.`);
    if (door.reportOf !== undefined && before?.messages.some((m) => hisOwnMessage(m) && Date.parse(m.at) > door.reportOf!)) throw new ThreadError('thread_changed', 409, `He wrote on thread ${id} after the turn that asks.`);
    if (saidMod && before) saidMod.checkSnoozeWords(before, door.snoozeSaidAt!, nodeShared(cur.threads), Date.now());
    if (coverMod) {
      if ((coversAlone || summary) && before && (before.closed || before.movedTo || before.mergedInto)) throw new ThreadError('thread_closed', 409, `Thread ${id} is closed: nothing on it waits for him to read.`);
      // With no reply, the one that stands on the thread is the one that holds them.
      const holds = summary?.text ?? (rest.reply?.trim() ? rest.reply : before?.reply);
      if (!holds?.trim()) throw new ThreadError('bad_input', 400, 'covers says a reply holds what the unread ones say, and this thread has none: send it with reply.');
      // Words filed after a decision that waits are held by it all the same: the decision is what he reads last.
      if (before && before.state !== 'needs' && !summary && !rest.reply?.trim() && !(Date.parse(scopeMod!.coversSaid(rest.covers!).time) < Date.parse(before.replyAt ?? ''))) throw new ThreadError('bad_input', 400, `Without reply, covers names a reply from before the newest one (${before.replyAt}).`);
      covering.from = before;
      const no = before ? coverMod.coversRefusal(before, Date.now(), rest.covers!, holds) : null;
      if (no) throw new ThreadError(no.stale ? 'thread_changed' : 'bad_input', no.stale ? 409 : 400, no.message);
    }
    const itemsNo = door.items ? itemsRefusal(cur.threads, door.items) : null;
    if (itemsNo) throw new ThreadError(itemsNo.code, itemsNo.status, itemsNo.message);
    // His answers read, or his Acknowledge of the whole card, decided again from the card as it is
    // now (thread-answer-ack.ts ackPatchNow, cardCloseNow): a question of his filed since keeps it open.
    const acking = ackPlan ? ackPatchNow(before, sharedAnswers(cur.threads), rest, ackPlan, at)
      : pressSeen ? cardCloseNow(before, sharedAnswers(cur.threads), rest, pressSeen, at) : { patch: coversAlone ? {} : rest, closes: true };
    // He knows where it stands: it goes to Acknowledged and the node decides where it goes (thread-known.ts).
    // Acknowledged already by now (a double click, or the node just placed it): his ack closes it.
    if (ack && acking.closes && ackOpen && before && !before.closed && !ack.isKnown(before)) held.reading = ack.ackOutcome(before, ackOpen);
    // His words that close it, filed on another thread, go under it first (carryHisWords): no card of their own stays behind.
    if (door.hisWords && rest.user_words) cur = withHisWordsFrom(cur, id, rest.user_words, door.hisWords);
    if (carryLang) cur = carryHisWords(cur, id, rest.user_words, by, at, carryLang, (t) => !!closeAskOf(t, rest.user_words, door.turnAt));
    const r = held.reading ? ack!.ackKnown(cur, id, at)
      : Object.keys(acking.patch).length || !before ? updateThread(cur, id, acking.patch, by, at, source, { ...(door.author ? { author: true } : {}), ...(door.spoke ? { spoke: true } : {}), ...(door.turnAt ? { turnAt: door.turnAt } : {}), ...(door.snoozeSaidAt ? { snoozeSaidAt: door.snoozeSaidAt } : {}), ...(readTo ? { readTo } : {}), ...(door.names ? { names: door.names } : {}) }) : { file: cur, thread: before };
    let next = r.thread;
    if (ackMod) next = ackMod.nodePlaced(before, next, placing, at, by !== 'human' && rest.state === 'pending');
    if (owner) next = { ...next, askOwner: owner };
    else if (next.askOwner && (owner === null || !before || !askOwnerKept(before, next))) {
      const { askOwner: _gone, ...kept } = next;
      next = kept;
    }
    // The session's own word that it waits: it has a time (thread-wait-time.ts).
    // A summary says nothing of how the work stands, so it sets no time for it.
    if (summary && !(before && coveredMod!.saidAlready(before, summary).length)) next = { ...next, updatedAt: at };
    if (door.author && !(summary && rest.state === undefined)) next = withWaitTime(next, by, at, { was: before ?? undefined });
    if (door.reportOf !== undefined && next.needsAt) next = { ...next, reportAskedAt: next.needsAt };
    const file = next === r.thread ? r.file : { ...r.file, threads: r.file.threads.map((t) => (t.id === id ? next : t)) };
    // threads_layers: the thread it branched from, checked against the file as it is now;
    // what is below it goes with it (thread-layers.ts withBranch).
    if (branchTo === undefined) return { file, out: next };
    // Walnut's key (thread-layers.ts WALNUT_PLACES) goes only to a person's Undo of taking out a row
    // Walnut placed: the thread under no parent now, its no naming the parent it goes back to. Any
    // other `branch_was` naming Walnut (a session's, say) is written as the caller's own placement,
    // so it can neither pass a placement off as Walnut's nor clear his no.
    const now = file.threads.find((t) => t.id === id);
    const walnutsUndo = branchWas?.via === 'walnut' && by === 'human' && !now?.branchOf && !!branchTo && !!now?.branchRefused?.apart.includes(branchTo);
    const was = branchWas?.via === 'walnut' && !walnutsUndo ? undefined : branchWas;
    const actor: BranchActor = walnutsUndo ? { by, at, walnut: WALNUT_PLACES } : { by, at };
    // A card Walnut closed opens again for the session's new sub-card under it (thread-layers.ts openedForBranch).
    const hung = openedForBranch(withLayerErrors(() => withBranch(file, id, branchFor(file, id, { id: branchTo, ...(branchName ? { name: branchName } : {}), via: was?.via ?? (by === 'human' ? 'moved' : 'said'), ...(was ? { back: true } : {}) }, was?.by ?? by, was?.at ?? at), actor)), id, at);
    const laid = hung.file;
    branchOpened.parent = hung.opened;
    undone.push(...walnutPlacementsUndone(file.threads, laid.threads));
    // The thread Walnut opened for his message, put under a parent: that places it (thread-for-now.ts), its mark goes in this write.
    const placedUnder = laid.threads.find((t) => t.id === id && t.forNow && t.branchOf);
    if (placedUnder) branched.push(placedUnder.branchOf!.id);
    const placed = placedUnder ? { ...laid, threads: laid.threads.map((t) => (t === placedUnder ? withoutForNow(t) : t)) } : laid;
    const why = door.apartWhy ? withApartWhy(placed, id, door.apartWhy, by, at) : placed;
    // An agent took it out from under its parent: he can put it back (thread-undoable.ts `out`).
    const out = by !== 'human' && now?.branchOf ? takenOut(why, id, now.branchOf, by, at) : why;
    return { file: out, out: out.threads.find((t) => t.id === id) ?? next };
  }, {
    ...(by !== 'human' && rest.supersedes?.length ? { replaces: { thread: id, ids: rest.supersedes } } : {}),
    ...(says === 'same' || says === 'new' ? { decides: new Map([[id, says]]) } : {}), ...(says === 'new' && door.newId ? { newId: door.newId } : {}),
    ...(coverMod ? { covers: (file: ThreadsFile, now: string) => { const next = coveredMod!.withCovered(file, { thread: id, covers: rest.covers!, ...(summary ? { summary } : {}) }, now); covering.to = next.threads.find((t) => t.id === id); return next; } } : {}),
    ...(summary ? { file: { thread: id, put: (e: Edit) => { const put = coveredMod!.putSummary(e, summary, rest.covers ?? '', door.names, readTo); besideFiled = !!put && !rest.covers; summaryWaits = put?.waits; } } } : {}),
    ...pressActs(id, rest, by, at, named?.replies, namedSeen), ...(recording ? { last: recordOn(id, at, recording) } : door.last ? { last: door.last } : {}), ...(said ? { said } : {}), saidOut: places, ...(by !== 'human' && rest.reply?.trim() ? { spoke: new Set([id]) } : {}), ...(readTo && !door.said ? { readTo } : {}), ...(door.decision ? { decision: { on: id, id: door.decision, named: true as const } } : isDecisionId(rest.decision) ? { decision: { on: id, id: () => rest.decision!, named: true as const } } : says === 'same' ? { decision: { on: id, id: (cur: ThreadsFile) => oneWaiting(cur.threads.find((t) => t.id === id)) } } : {}), ...(door.reader ? { reader: door.reader } : {}), ...(door.items ? { items: door.items } : {}),
    // Walnut's own write never makes his held chat a card: only the agent's or his (review 2026-12-20 C14).
    ...(by === 'agent' ? { keepsChatOnly: true as const } : {}),
    ...(by === 'human' ? { his: true as const } : {}),
  });
  // Its question is the one another task asks: who waits on this card waits there.
  if (owner) await (await import('../sessions/pointer-follows.js')).pointersFollow(taskId, id);
  for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId, ...u, by });
  for (const parent of branched) log.task.info(ONE_MATTER_PLACED, { taskId, provisional: id, by: placerOf(by), writer: by, how: 'branch', kept: id, parent });
  emit({ taskId, kind: 'updated', threadId: id });
  if (branchOpened.parent) branchOpenedParent(taskId, id, branchOpened.parent, by);
  if (summaryWaits) places.push(waitsSaid(id, summaryWaits));
  if (!door.saidOut) door.placesOut?.push(...places.map((p) => p.text));
  // Its questions end as the write is filed (undecided-write.ts endReplaced), so the card is read again.
  const filed = naming && (await readThreads(taskId)).threads.find((t) => t.id === id);
  if (naming && filed) {
    const [{ tookNothingOff }, { endedOn }] = await Promise.all([import('./thread-supersede.js'), import('./asked-answer.js')]);
    const idle = tookNothingOff(rest.supersedes, [...replaced, ...elsewhere, ...endedOn(naming.was, filed, rest.supersedes)], naming.waits);
    if (idle) { door.placesOut?.push(idle); door.idleOut?.(idle); }
  }
  if (besideFiled) door.noteOut?.(coveredMod!.BESIDE_DECISION);
  if (covering.from && covering.to) door.noteOut?.(scopeMod!.coveredNote(covering.from, covering.to, rest.covers!, Date.now()));
  if (replaced.length) await (await import('./thread-supersede.js')).applySupersedes(taskId, replaced, thread, by);
  if (elsewhere.length) await (await import('./thread-supersede.js')).applyElsewhere(elsewhere, thread, by);
  if (ack && held.reading) await ack.rideToNode(taskId, id, ack.ackLine(thread, held.reading), true);
  return filed ?? thread;
}

/** What may ride with an Acknowledge that is recorded for its Undo: nothing that is not the press itself. */
const PRESS_KEYS: ReadonlySet<string> = new Set(['ack_answer', 'ack_answer_at', 'ack_answers', 'ack_skip_stale', 'ack_replies', 'close']);

/**
 * The boxes his press names (none: the card's own Acknowledge), or null when the patch is no
 * Acknowledge of his alone (one with a title or a state beside it is no press an Undo takes back).
 * An Acknowledge by reply name (`ack_replies`, the retired request view) names exactly its replies, in
 * the order sent, each as `#<req> <name>` (`<node>#<req> <name>` when another node numbered it:
 * thread-requests.ts replyBox), never the old entries the store reads with them: its Undo names
 * the same strings.
 */
function pressBoxesOf(p: ThreadPatch): string[] | null {
  if (Object.keys(p).some((k) => !PRESS_KEYS.has(k) && (p as Record<string, unknown>)[k] !== undefined)) return null;
  // A close of another kind (a drop) is no Acknowledge: nothing an Undo of his press takes back.
  if (p.close !== undefined && p.close !== 'acked') return null;
  const seen = ackSeenOf(p);
  if (p.ack_replies?.length) return [...(seen ?? []).map((x) => x.id), ...p.ack_replies.map(replyBox)];
  if (seen?.length) return seen.map((x) => x.id);
  return p.close === 'acked' ? [] : null;
}

/**
 * Why a write by `by` may not read a reply for him; his own press: never. A session's rests on his word: his words asking
 * for it, after the reply stood on his card (`filedAt`: what was filed since he cannot have seen), or, for an answer to
 * him, his reply on the card since. The node's own first post or summary is read on his words alone, as updateThread
 * asks for its entries. Holding words only his own act reads.
 */
function barredFor(file: ThreadsFile, t: OrgThread, by: ThreadWriter, words: string | undefined): (r: ThreadReply) => PressRefusal | undefined {
  if (by === 'human') return () => undefined;
  const asked = closeAskOf(t, words)?.at;
  return (r) => {
    // An answer that came by a card line is filed as a summary; the message it answers keeps the same words of the same
    // turn's end (two writes of one end differ by a moment).
    const kept = t.messages.find((m) => !!m.answer && sameEnd(m.answer.at, r.at) && says(m.answer.text, r.text))?.answer;
    if (heldReply(r) || heldForHisAct(kept)) return 'he_has_it';
    const stood = r.filedAt > r.at ? r.filedAt : r.at;
    return (asked && stood <= asked) || ((r.from === 'answer' || kept) && reactedSince(t, r)) ? undefined : 'not_reacted';
  };
}

/**
 * The replies a press reads by the box it names, whoever presses and however he names it (thread-press-replies.ts, the
 * one judge), and `rest` keeps what the old marks still read. A press none of whose names reads anything is refused
 * here, but his own on one box, which is taken and reads nothing (thread-answer-ack.ts ackAnswersOn `own`).
 */
async function repliesOfPress(taskId: string, id: string, rest: ThreadPatch, by: ThreadWriter, beside: { replies: boolean; more: boolean }): Promise<{ replies: NonNullable<ThreadPatch['ack_replies']>; skipped: AckSkipped; none?: true } | null> {
  const seen = ackSeenOf(rest);
  if (!seen?.length) return null;
  const file = await readThreads(taskId);
  const cur = file.threads.find((t) => t.id === id);
  if (!cur || (cur.closed && !seen.some((s) => namesReply(s.id)))) return null;
  const { answers, replies, refused = [] } = pressedReplies(cur, seen, sharedAnswers(file.threads), barredFor(file, cur, by, rest.user_words));
  const none = !replies.length && !answers.length;
  // The old marks refuse every name in the same words, and no reply says otherwise: their rule speaks, for it also knows what
  // is taken all the same (his own first post, an answered card with nothing left on it: thread-answer-ack.ts ackAnswersOn).
  if (none && refused.every((r) => r.message !== undefined)) return null;
  // Taken all the same: his own one box, a press that names replies beside it, and words that are his to read beside another change.
  const goesOn = beside.replies || (ownBoxPress(by, rest) && OWN_PRESS_TAKEN.has(refused[0]?.code as AckRefusal)) || (beside.more && refused.every((r) => r.code === 'he_has_it'));
  if (none && !goesOn) throw pressRefused(id, refused[0]!, rest.user_words);
  // Only the old marks read it: they say themselves what they skip.
  if (!replies.length && !none && !seen.some((s) => namesReply(s.id))) return null;
  delete rest.ack_answer; delete rest.ack_answer_at; delete rest.ack_answers;
  if (answers.length) rest.ack_answers = answers; else delete rest.ack_skip_stale;
  return { replies, skipped: refused.map(({ id: box, code }) => ({ id: box, code })), ...(none ? { none } : {}) };
}

/** A press that names what it may not read, or what is not there to read, in words. */
function pressRefused(threadId: string, no: NonNullable<Pressed['refused']>[number], words: string | undefined): ThreadError {
  const at = `${no.id} in thread ${threadId}`;
  if (no.message && no.code !== 'too_many') return new ThreadError(no.code, no.code === 'no_message' ? 404 : 409, no.message);
  switch (no.code) {
    case 'not_reacted': return notReacted('acknowledged', no.at ?? '', words);
    case 'he_has_it': return new ThreadError('he_has_it', 409, `Thread ${threadId}: the holding words named are his to read on his card; only his own Acknowledge or reply there reads them.`);
    case 'thread_changed': return new ThreadError('thread_changed', 409, `What stands at ${at} came after he saw it: it stays on his card for him to read.`);
    case 'no_message': return new ThreadError('no_message', 404, `No reply ${at}: name one as the thread lists it now.`);
    case 'no_answer': return new ThreadError('no_answer', 409, `${at} is a decision: his choice settles it, never an Acknowledge.`);
    default: return new ThreadError('already_read', 409, `The reply ${at} is read already: nothing is left to acknowledge on it.`);
  }
}

/** Greyed cards stay (threads_ack_stays): the only place his Undo is drawn, so the only time a press is recorded. */
async function ackStaysOn(): Promise<boolean> {
  try {
    const { getConfig } = await import('../config-manager.js');
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'threads_ack_stays');
  } catch {
    return false;
  }
}

/** His press on `id` at `at`, recorded against the thread as the write read it (recordPress). */
function recordOn(id: string, at: string, boxes: readonly string[]): NonNullable<WriteOpts['last']> {
  return (read, made) => {
    const before = read.threads.find((t) => t.id === id);
    const after = made.threads.find((t) => t.id === id);
    if (!before || !after) return made;
    const next = recordPress(before, after, at, boxes);
    return next === after ? made : { ...made, threads: made.threads.map((t) => (t.id === id ? next : t)) };
  };
}

/** The refusal of an Undo whose press has no record left (out of reach, taken back already, never filed) or nothing left to take back. */
export const UNDO_GONE = 'Too late to undo: that Acknowledge can no longer be taken back (it was taken back already, or everything it changed changed since).';

/** His Unsnooze, with what it makes of the card (thread-back-to-him.ts). */
async function unsnoozed(taskId: string, id: string, patch: ThreadPatch, source: ThreadTextSource | undefined, door: ThreadDoor): Promise<OrgThread> {
  const had = (await readThreads(taskId)).threads.find((t) => t.id === id)?.snoozed;
  const off = await patchThread(taskId, id, patch, 'human', source, { ...door, unsnoozed: true });
  if (!had || off.closed) return off;
  return (await import('./thread-back-to-him.js')).unsnoozedByHim(taskId, off);
}

/** Why an unread mark is not taken back. */
const MARK_STAYS = {
  not_yours: 'Another marked it unread: only the user, or the one that set the mark, takes it back.',
  new_words: 'Its words are other words now, which the user has not read: it stays unread.',
  no_was: 'The mark does not keep what the reply was, and no words of the user name that reply: nothing changed.',
} as const;

/**
 * His Undo of one press (thread-ack-undo.ts undoPress): only what that press changed goes back, as
 * it was, where it still stands as the press left it. It goes alone. Whoever sends it for him (his
 * page, his phone, an agent or a session acting for him) is answered the same and named in the log
 * (`by`): the press it names is his, the record says so, and a node's session that sends it takes
 * back his act just as his own click would (no refusal by role). Older than its record, it goes back by the
 * replies it read, and so do replies named with no time ("Mark unread"), those counted as
 * progress (`told`) too; named again while unread, nothing changes. One that left nothing to take back
 * (taken back already, never filed, or a thread merged or moved away since) is
 * refused `undo_gone`, nothing written; one whose every change was changed again since is refused the
 * same, its record dropped.
 * Put back last (mutateThreads `last`), after every wrapper, so none reads it as a move of its own:
 * no push, no new decision id, no new entry time. The node hears it once when it had been told of
 * what the press did (rideToNode).
 */
async function undoAckPress(taskId: string, id: string, patch: ThreadPatch, by: ThreadWriter): Promise<OrgThread> {
  const { unack, ...others } = patch;
  if (Object.keys(others).length) throw new ThreadError('bad_input', 400, `unack goes alone (it takes back one press as it was), not with ${Object.keys(others).join(', ')}.`);
  const target = unack as AckUndoTarget;
  const boxesOk = target?.boxes === undefined || (Array.isArray(target.boxes) && target.boxes.every((b) => typeof b === 'string'));
  const named = target?.at === undefined ? !!target?.boxes?.length : typeof target.at === 'string' && Number.isFinite(Date.parse(target.at));
  if (!boxesOk || !named || (target.undo !== undefined && (target.undo !== true || target.at !== undefined))) {
    throw new ThreadError('bad_input', 400, 'unack must be { "at": "<the press\'s time>", "boxes": ["tm-...", ...] } (boxes left out: the card\'s own Acknowledge), or { "boxes": ["rp-..." or "#3 A1", ...] } to mark those replies unread, whatever read them (with "undo": true, that mark taken back).');
  }
  const result = { undone: false, told: false, changed: false, already: false };
  const ms = Date.now();
  const last = (_read: ThreadsFile, made: ThreadsFile): ThreadsFile => {
    const t = made.threads.find((x) => x.id === id);
    const r = t ? undoPress(t, target, ms, by) : null;
    result.undone = !!r?.undone;
    result.told = !!r?.told;
    if (!r?.undone) return made;
    const { ackUndo: _a, ...was } = t!;
    const { ackUndo: _b, ...now } = r.thread;
    result.changed = JSON.stringify(was) !== JSON.stringify(now);
    // Everything it changed was changed again since: nothing to take back, said so after the write,
    // which drops only that record (no reader is offered its Undo again).
    return { ...made, threads: made.threads.map((x) => (x.id === id ? r.thread : x)) };
  };
  const thread = await mutateThreads(taskId, (cur) => {
    const t = cur.threads.find((x) => x.id === id);
    if (!t) throw new ThreadError('no_thread', 404, `No thread ${id}.`);
    const r = undoPress(t, target, ms, by);
    // Unread already: what was asked for stands, and nothing changes.
    result.already = !!r.already && target.at === undefined;
    if (r.refused) throw new ThreadError('undo_gone', 409, MARK_STAYS[r.refused]);
    if (!r.undone && !result.already) throw new ThreadError('undo_gone', 409, UNDO_GONE);
    return { file: cur, out: t };
  }, { last });
  if (result.already && !result.undone) return thread;
  emit({ taskId, kind: 'updated', threadId: id });
  if (!result.changed) throw new ThreadError('undo_gone', 409, UNDO_GONE);
  log.task.info('org thread acknowledge taken back', { taskId, threadId: id, by, at: target.at, boxes: target.boxes });
  if (result.told) await (await import('./thread-ack.js')).rideToNode(taskId, id, undoLine(thread, by));
  return thread;
}

/**
 * A press on a card as the requests layer keeps it (thread-requests-write.ts): the answers acknowledged,
 * or the whole card he acknowledged or closed. The write marks them only where it changed what a
 * press changes. One rule for his press and a session's (round 3, N6): the boxes an Acknowledge names
 * (`ack_answers`, `ack_answer`) mark their requests whether or not `ack_replies` rides with them; a
 * session's marks no holding words he must read himself (`agent`), and its close reads nothing of his. A known mark
 * (`known`: he went on from what was said) marks what it read as he read it, by his words.
 */
function pressActs(id: string, rest: ThreadPatch, by: ThreadWriter, at: string, replies?: ThreadPatch['ack_replies'], namedSeen?: AckSeen[] | null): WriteOpts {
  const human = by === 'human';
  const agent = human ? { pressed: true as const, at } : { agent: true as const };
  // Replies acknowledged by name on the retired request view: those alone, beside anything else the
  // patch named itself (`namedSeen`: never the old entries of the named replies, which would read more of their requests);
  // his Acknowledge that was the card's last read, its close: every request on it.
  if (replies?.length) return { acts: { thread: id, seen: rest.close === 'acked' && human ? 'all' : namedSeen ?? [], replies, ...agent } };
  const seen = ackSeenOf(rest);
  const known = rest.known !== undefined ? { known: true as const } : {};
  if (seen?.length) return { acts: { thread: id, seen, ...known, ...agent } };
  // A drop is no read of what it held; his Acknowledge of the card is.
  if (rest.close === 'acked' && human) return { acts: { thread: id, seen: 'all', ...agent } };
  return rest.known !== undefined ? { acts: { thread: id, seen: [], ...known, ...agent } } : {};
}

/** A write's answer as a reader gets it: a thread in it (by itself, as `thread`, or a file's) with its records shown (recordsShown). */
function shownOut<R>(out: R | undefined): R | undefined {
  if (!out || typeof out !== 'object') return out;
  const o = out as unknown as { id?: unknown; messages?: unknown; thread?: OrgThread; threads?: unknown };
  if (typeof o.id === 'string' && Array.isArray(o.messages)) return recordsShown(out as unknown as OrgThread) as unknown as R;
  if (o.thread && typeof o.thread === 'object' && o.thread.ackUndo) return { ...o, thread: recordsShown(o.thread) } as unknown as R;
  if (Array.isArray(o.threads) && typeof (o as { taskId?: unknown }).taskId === 'string') return shownFile(out as unknown as ThreadsFile) as unknown as R;
  return out;
}

/**
 * `ack_replies` (his Acknowledge by reply name): the old entries holding the same words, unread now,
 * join the patch's `ack_answers` (thread-requests-ack.ts), so one write reads both and every check of
 * an Acknowledge holds. Returns the replies the request layer marks and what it names that is not
 * read (`skipped`, said through `door.told`, never a 200 that read nothing with no word):
 * - his own press marks every reply a request holds under the name (a reply read already marks
 *   nothing, quietly: the second press of a double click); a name no request holds (a stale page, a
 *   request moved away, another node's number) or a decision is told `no_message` / `no_answer`, and a
 *   press none of whose names any request holds is refused 409 no_message (one naming only decisions
 *   is a 200 that writes nothing and tells them);
 * - a session's, on his word only (barredFor), marks each reply unread by its own act that is not holding
 *   words he must read himself; the rest is told (`he_has_it`, `already_read`, `not_reacted`, ...). Naming nothing it may read is refused: 409 he_has_it when it
 *   named his holding words, else 409 no_answer.
 */
async function withNamedRepliesSeen(taskId: string, id: string, named: NonNullable<ThreadPatch['ack_replies']>, rest: ThreadPatch, by: ThreadWriter): Promise<{ replies: NamedReply[]; skipped: AckSkipped }> {
  const file = await readThreads(taskId);
  const cur = file.threads.find((t) => t.id === id);
  const { namedRepliesRead } = await import('./thread-requests-ack.js');
  const human = by === 'human';
  // threads_conversation_status: his Acknowledge reads a question in words like any reply for him (thread-requests-ack.ts).
  const asksInWords = human && await (await import('./thread-status5-served.js')).conversationStatusOn();
  const reads: Array<import('./thread-requests-ack.js').NamedRead> = cur ? namedRepliesRead(cur, named, sharedAnswers(file.threads), { asksInWords }) : named.map((n) => ({ n, box: replyBox(n), code: 'no_message' as const }));
  const hisRead = (r: import('./thread-requests-ack.js').NamedRead) => !!r.reply && !r.other && (r.reply.kind !== 'ask' || !!r.ask || !!r.seen);
  // A session's, by the reply's own act as his is (never by the old mark of its message), on his word.
  const barred = cur ? barredFor(file, cur, by, rest.user_words) : undefined;
  const sessionNo = (r: import('./thread-requests-ack.js').NamedRead): PressRefusal | undefined => (r.held ? 'he_has_it' : !r.reply || r.other ? r.code ?? 'no_message' : actedOn(r.reply) ? 'already_read' : r.reply.kind === 'ask' && !r.seen ? 'no_answer' : barred?.(r.reply));
  const ok = reads.filter((r) => (human ? hisRead(r) : !sessionNo(r)));
  const skipped: AckSkipped = reads
    .filter((r) => !ok.includes(r) && !(human && hisRead(r)))
    .map((r) => ({ id: r.box, code: human ? r.code ?? 'already_read' : sessionNo(r) ?? r.code ?? 'already_read' }));
  // His press naming only decisions (held by a request, never read by an Acknowledge): a 200 that
  // says so in `skipped`, nothing written; one naming nothing any request holds is refused.
  if (human && !reads.some((r) => r.reply)) throw new ThreadError('no_message', 409, `No request on thread ${id} holds a reply named in ack_replies (${reads.map((r) => r.box).join(', ')}): reload the thread and acknowledge the replies it shows now.`);
  if (!ok.length && !human) {
    if (reads.some((r) => sessionNo(r) === 'he_has_it')) throw new ThreadError('he_has_it', 409, `Thread ${id}: the holding words named are his to read on his card; only his own Acknowledge or reply there reads them.`);
    const unmet = reads.find((r) => sessionNo(r) === 'not_reacted');
    if (unmet) throw notReacted('acknowledged', unmet.reply!.at, rest.user_words);
    throw new ThreadError('no_answer', 409, `None of the replies named in ack_replies is unread on thread ${id}: there is nothing of his to acknowledge.`);
  }
  const seen = ok.map((r) => r.seen).filter((x): x is NonNullable<typeof x> => !!x);
  const have = rest.ack_answers ?? [];
  const more = seen.filter((s) => !have.some((h) => h.id === s.id));
  if (more.length) rest.ack_answers = [...have, ...more];
  return { replies: ok.map((r) => (r.ask ? { ...r.n, ask: true as const } : r.n)), skipped };
}

/**
 * A write's answer with its threads as stored after the requests layer: a thread (by id), or an
 * answer that carries one (`thread`, and its `message` by id). Anything else as it was.
 */
function freshOut<R>(out: R | undefined, file: ThreadsFile): R | undefined {
  if (!out || typeof out !== 'object') return out;
  const byId = (t: unknown) => (t && typeof t === 'object' && typeof (t as OrgThread).id === 'string' && Array.isArray((t as OrgThread).messages) ? file.threads.find((x) => x.id === (t as OrgThread).id) : undefined);
  const same = byId(out);
  if (same) return same as unknown as R;
  const o = out as unknown as { thread?: unknown; message?: { id?: unknown } };
  const t = byId(o.thread);
  if (!t) return out;
  const message = o.message && typeof o.message.id === 'string' ? t.messages.find((m) => m.id === o.message!.id) : undefined;
  return { ...o, thread: t, ...(message ? { message } : {}) } as unknown as R;
}

/** A merge whose `when` found the file changed since its caller read it: nothing was written. */
export class ThreadChangedError extends ThreadError {
  constructor(threadId: string) { super('thread_changed', 409, `Thread ${threadId} changed since it was read: nothing merged. Read it again (thread_get) and decide on what it holds now.`); this.name = 'ThreadChangedError'; }
}

/**
 * `opts`: his words asking to combine them (`hisWords`: his message holding them, read on the writer's own node), and the session whose reply carries the merge (threads-model.ts MergeOptions).
 * `when`: read inside the lock before the merge; false leaves the file as it is and throws
 * ThreadChangedError (a merge decided on an earlier read, thread-for-now.ts). `first`: a change of the file made in the same write, before the merge (ask-named-again.ts).
 */
export async function mergeThread(taskId: string, fromId: string, intoId: string, by: ThreadWriter, opts: Pick<MergeOptions, 'userWords' | 'replyTurn' | 'lineToCome' | 'stateStays' | 'record' | 'carry' | 'sameDecision' | 'home'> & { when?: (cur: ThreadsFile) => boolean; first?: (cur: ThreadsFile, at: string) => ThreadsFile; hisWords?: ThreadDoor['hisWords']; asker?: string } = {}): Promise<OrgThread> {
  const at = new Date().toISOString();
  const lang = opts.userWords ? await letterLang() : undefined;
  // The question the node's own status asks now, by the id its place goes by ('' for none): the caller's "same" holds only a place
  // of that one (MergeOptions.ownAsk). Its report's only while no status is derived yet: a status that asks it not now (snoozed,
  // answered, left to another card) shows nothing in its place. A node with no task record says nothing of it.
  const node = opts.sameDecision ? await (await import('../task-manager.js')).getTask(taskId).catch(() => null) : null;
  const report = node?.status_report, ownAsk = node ? taskAskNow(node)?.id ?? (!node.user_status && asksOwn(report) ? report.ask_id ?? '' : '') : undefined;
  let joined = false;
  const thread = await mutateThreads(taskId, (cur) => {
    if (opts.when && !opts.when(cur)) throw new ThreadChangedError(fromId);
    if (opts.first) cur = opts.first(cur, at);
    // His words asking to combine them, read on the writer's own node: filed on the thread that goes first (withHisWordsFrom).
    if (opts.hisWords && opts.userWords) cur = withHisWordsFrom(cur, fromId, opts.userWords, opts.hisWords);
    // The thread Walnut opened for his message, joined by a session's or his own merge (Walnut's own judge logs its join itself, thread-for-now.ts).
    joined = by !== 'agent' && !!cur.threads.find((t) => t.id === fromId)?.forNow;
    const r = mergeThreads(cur, fromId, intoId, by, at, { ...(ownAsk !== undefined ? { ownAsk } : {}), ...(opts.userWords ? { userWords: opts.userWords } : {}), ...(opts.replyTurn ? { replyTurn: opts.replyTurn } : {}), ...(opts.lineToCome ? { lineToCome: true } : {}), ...(opts.stateStays ? { stateStays: true } : {}), ...(opts.record === false ? { record: false } : {}), ...(opts.carry ? { carry: true } : {}), ...(opts.sameDecision ? { sameDecision: true } : {}), ...(opts.home ? { home: opts.home } : {}) });
    // His words asking to combine them, filed on a third thread, go under the one that keeps (carryHisWords).
    const file = opts.userWords ? carryHisWords(r.file, intoId, opts.userWords, by, at, lang, undefined, opts.replyTurn) : r.file;
    return { file, out: file.threads.find((t) => t.id === intoId) ?? r.thread };
  }, { move: { ...(opts.sameDecision ? { sameDecision: true as const } : {}) }, identityTold: true });
  emit({ taskId, kind: 'merged', threadId: intoId });
  if (joined) log.task.info(ONE_MATTER_PLACED, { taskId, provisional: fromId, by: placerOf(by), writer: by, how: 'joined', kept: thread.id });
  return thread;
}

/** The row each placement of a thread Walnut opened for his message writes (thread-for-now.ts): his thread, who placed it, how, the thread kept. */
export const ONE_MATTER_PLACED = 'one matter: placed';

/** The row a card Walnut closed writes when a session's new sub-card under it opens it again (thread-layers.ts openedForBranch). */
export const BRANCH_OPENED_PARENT_LOG = 'thread layers: a card Walnut closed opened again for a sub-card under it';
function branchOpenedParent(taskId: string, threadId: string, parent: string, by: ThreadWriter): void {
  log.task.info(BRANCH_OPENED_PARENT_LOG, { taskId, threadId, parent, writer: by });
  emit({ taskId, kind: 'updated', threadId: parent });
}
/** The reason a line's under= with apart= placed `id` (ThreadDoor.apartWhy), stored once on the card it placed, under a parent now and with no reason of its own yet. Pure. */
function withApartWhy(file: ThreadsFile, id: string, why: string, by: ThreadWriter, at: string): ThreadsFile {
  const t = file.threads.find((x) => x.id === id);
  if (!t?.branchOf || t.apart || !why.trim()) return file;
  return { ...file, threads: file.threads.map((x) => (x === t ? { ...x, apart: { reason: why.trim().slice(0, 300), at, by, from: [t.branchOf!.id] } } : x)) };
}
/** Who placed it, as the row names it: a session, him, or Walnut. */
const placerOf = (by: ThreadWriter): 'session' | 'human' | 'walnut' => (by === 'human' ? 'human' : by === 'agent' ? 'walnut' : 'session');
const withoutForNow = (t: OrgThread): OrgThread => { const { forNow: _placed, chatOnly: _chat, ...rest } = t; return rest; };

/**
 * The thread that left `taskId` was merged into `into` where it went: its pointer here says so
 * (thread-tree-merge.ts), as a merge on one node's record does (thread-merged-record.ts `mergedInto`,
 * with the task it is on), so both read alike. `movedTo.merged` stays for an older release.
 */
export async function markMergedThere(taskId: string, threadId: string, into: { id: string; title: string; task: string; taskTitle: string }, by: ThreadWriter): Promise<void> {
  await mutateThreads(taskId, (cur) => {
    const t = cur.threads.find((x) => x.id === threadId);
    if (!t?.movedTo || (t.movedTo.merged === into.id && t.mergedInto?.id === into.id)) return { file: cur, out: null };
    const mergedInto = { id: into.id, title: into.title, at: new Date().toISOString(), by, task: into.task, taskTitle: into.taskTitle };
    return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? { ...t, movedTo: { ...t.movedTo!, merged: into.id }, mergedInto } : x)) }, out: null };
  }, { move: {} });
}

/** Ids of threads merged into this node's threads before a merge kept them, written into those threads (threads-model.ts keepMergedIds). */
export async function keepMergedIdsOn(taskId: string, joined: readonly MergedId[]): Promise<Array<{ id: string; into: string }>> {
  return mutateThreads(taskId, (cur) => {
    const r = keepMergedIds(cur, joined);
    return { file: r.file, out: r.added };
  }, { move: {} });
}

export interface SplitThreadOptions {
  /** Keep the source open even when nothing is left open on it (threads-model.ts SplitOptions). */
  keepOpen?: boolean;
  /** Move the message straight into this open thread instead of a new one (splitMessageInto). */
  mergeInto?: string;
  /** The reply moving it (a node's op mid-turn): his words of its turn are answered by it (mergedState). */
  replyTurn?: ReplyTurn;
  /**
   * Branch out the whole request the message belongs to (thread-branch-out.ts): its messages, his
   * reactions to it and its follow-ups, into a new thread under this one; the source stays open.
   * Refused whole (409) with threads_layers off. Never with mergeInto.
   */
  request?: boolean;
}

/**
 * One message out of a thread: into a new thread of its own, or with `mergeInto` straight into
 * another open thread, in one locked write. `closedFrom`: the source closed with it.
 */
export async function splitThread(taskId: string, threadId: string, messageId: string, by: ThreadWriter, opts: SplitThreadOptions = {}): Promise<{ thread: OrgThread; from: OrgThread; closedFrom: boolean; mergedInto?: string; already?: boolean; answerStayed?: boolean }> {
  const at = new Date().toISOString();
  const lang = await letterLang();
  const keep = { keepOpen: opts.keepOpen === true, ...(opts.replyTurn ? { replyTurn: opts.replyTurn } : {}) };
  const into = opts.mergeInto;
  const { splitWhereItIs } = await import('./thread-join-check.js');
  if (opts.request && !into) {
    const { branchOutRequest, BRANCH_NEEDS_LAYERS } = await import('./thread-branch-out.js');
    // A Branch out is a sub-thread or nothing: with threads_layers off it is refused whole, never
    // moved as a thread under no parent (the screen asks first too: web utils/server-sends.ts).
    if (!threadsLayersNow()) throw new ThreadError('bad_input', 409, BRANCH_NEEDS_LAYERS);
    const out = await mutateThreads(taskId, (cur) => {
      const r = withLayerErrors(() => branchOutRequest(cur, threadId, messageId, by, at, { hang: true, lang }));
      return { file: r.file, out: { thread: r.thread, from: r.from, closedFrom: false } };
    }, { move: {}, identityTold: true });
    emit({ taskId, kind: 'split', threadId: out.thread.id });
    return out;
  }
  const res = await mutateThreads(taskId, (cur): { file: ThreadsFile; out: { thread: OrgThread; from: OrgThread; closedFrom: boolean; mergedInto?: string; already?: true; answerStayed?: true } } => {
    // The subject check at filing may have taken it out already (thread-join-check.ts).
    const moved = splitWhereItIs(cur, threadId, messageId, into, by, at, lang);
    if (moved) return { file: moved.file, out: { thread: moved.thread, from: moved.from, closedFrom: false, already: true as const, ...(into ? { mergedInto: into } : {}) } };
    const r = into
      ? splitMessageInto(cur, threadId, messageId, into, by, at, lang, keep)
      : splitThreadMessage(cur, threadId, messageId, by, at, undefined, lang, keep);
    // threads_layers: a thread split out of another hangs under it, or under its parent (thread-layers.ts);
    // a message a merge brought in, split back out, undoes that merge: another matter, so it stands alone.
    const file = into || ('undo' in r && r.undo) ? r.file : splitBranch(r.file, r.thread.id, threadId, by, at);
    const thread = file.threads.find((t) => t.id === r.thread.id) ?? r.thread;
    const answered = (ts: readonly OrgThread[]): boolean => ts.some((t) => t.messages.some((m) => m.id === messageId && !!m.answer));
    return { file, out: { thread, from: r.from, closedFrom: r.closedFrom, ...(into ? { mergedInto: into } : {}), ...(answered(cur.threads) && !answered(file.threads) ? { answerStayed: true } : {}) } };
  }, { move: {}, identityTold: true });
  if (into || !('already' in res)) emit(into ? { taskId, kind: 'merged', threadId: into } : { taskId, kind: 'split', threadId: res.thread.id });
  return res;
}

/**
 * His tangent a reply line marks apart, out of `threadId` into a card of its own, with the record on
 * `threadId` that names it for that session's line (reply-card-apart.ts splitApartFile, re-checked
 * under the lock), in one locked write. Null when nothing leaves now.
 */
export async function splitApartOut(taskId: string, threadId: string, line: { title?: string | undefined; apart: string; sid: string }, turn: import('./thread-question.js').ReplyTurn, by: ThreadWriter): Promise<string | null> {
  const at = new Date().toISOString();
  const lang = await letterLang();
  const { splitApartFile } = await import('./reply-card-apart.js');
  const id = await mutateThreads(taskId, (cur) => splitApartFile(cur, threadId, line, turn, by, at, lang), { move: {}, identityTold: true });
  if (id) emit({ taskId, kind: 'split', threadId: id });
  return id;
}

export interface MoveThreadInput {
  from: MoveEnd;
  to: MoveEnd;
  threadId: string;
  by: ThreadWriter;
  why?: string;
  /** `work`: the follow rule moved it after its tasks; `hand`: a node or the user handed it on. */
  kind?: ThreadMoveKind;
  /** The thread goes back where it came from (thread-change-undo.ts): it says nothing there of the way it had, and leaves only a pointer here, never a second whole copy. */
  back?: true;
  /** A step of the source's own write before the thread leaves, on the file as it is then: a merge taken back there (thread-merge-back.ts). A throw leaves both nodes as they were. */
  after?: (from: ThreadsFile) => ThreadsFile;
  /** With `after`: the thread the messages were in until then, so each takes its own number back where it goes. */
  outOf?: string;
}

/** Moves run one at a time on this server: two movers of one thread never interleave their steps. */
let moveChain: Promise<unknown> = Promise.resolve();

/**
 * Move one open thread from one node's Threads to another's (thread-follow.ts). The copy goes in
 * first and the source closes after, pointing at it: a crash between the two leaves two open copies
 * (the next follow pass moves the source again, and the open copy keeps what it got meanwhile and
 * gains the source's new messages: moveThreadIn), never none. What he wrote into the source in
 * between joins the copy, and what was written to the copy meanwhile (his follow-up there, the new
 * node's summary) stays (addMovedMessages). A source he closed in between keeps his close: the copy
 * is undone only while nothing was written to it since it came in.
 */
export function moveThread(input: MoveThreadInput): Promise<OrgThread> {
  const run = moveChain.then(() => moveThreadNow(input));
  moveChain = run.catch(() => {});
  return run;
}

async function moveThreadNow(input: MoveThreadInput): Promise<OrgThread> {
  leaderOnly();
  const { from, to, threadId, by, why } = input;
  const kind = input.kind ?? 'work';
  if (from.task === to.task) throw new ThreadError('same_node', 409, `Thread ${threadId} is already on ${to.title}'s Threads.`);
  /** The way back is an Undo, on both nodes. */
  const undo = input.back ? { back: true as const } : {};
  const step = input.after ?? ((f: ThreadsFile) => f);
  const source = step(await readThreads(from.task)).threads;
  const cur = source.find((t) => t.id === threadId);
  if (!cur) throw new ThreadError('no_thread', 404, `No thread ${threadId} on this node.`);
  checkMovable(cur);
  const at = new Date().toISOString();
  let prior: OrgThread | undefined;
  // The threads merged into it go along as their records: each merge is taken back where the thread is.
  const records = recordsInto(source, threadId), recordIds = new Set(records.map((r) => r.id));
  let had: OrgThread[] = [];
  let moved = await mutateThreads(to.task, (f) => {
    const came = moveThreadIn(f, cur, from, by, at, why, kind);
    prior = came.prior;
    had = f.threads.filter((t) => recordIds.has(t.id));
    const r = records.length ? { ...came, file: { ...came.file, threads: recordsIn(came.file.threads, records, to.task, from.task) } } : came;
    if (!input.back) return { file: r.file, out: r.thread };
    // The way back is no move of its own: it is here again by the move that had brought it here, if any.
    const { movedFrom: _way, ...rest } = r.thread;
    const thread: OrgThread = { ...rest, ...moveStands(cur.movedFrom, to.task) };
    return { file: { ...r.file, threads: r.file.threads.map((t) => (t === r.thread ? thread : t)) }, out: thread };
  }, { move: { from: from.task, ...(input.outOf ? { outOf: input.outOf } : {}), ...undo }, identityTold: true });
  let left: OrgThread;
  // threads_pop_up: the move changes the owner; only a pointer stays behind (threadHolder follows it).
  const relocate = !!input.back || threadsPopUpNow();
  try {
    // `left` is the thread as it left (the messages he filed in between, his replies on their way),
    // kept from inside the write: the write's answer is the record stored, a pointer or closed copy
    // (review round 2, N1; round 3, R3-7).
    let leaving: OrgThread | undefined;
    await mutateThreads(from.task, (f) => {
      const r = (relocate ? relocateThreadOut : moveThreadOut)(step(f), threadId, to, by, at, why, kind);
      leaving = r.thread;
      return { file: records.length ? { ...r.file, threads: recordsOut(r.file.threads, records, to) } : r.file, out: r.thread };
    }, { move: undo, identityTold: true });
    left = leaving!;
  } catch (err) {
    // He closed it in between (a move of another server's is not possible: only the primary moves):
    // the source stays as he left it, and the copy goes back to what was there before, unless
    // something was written to it since (his follow-up there is never thrown away).
    const mark = (t: OrgThread) => [t.updatedAt, t.state, t.reply ?? '', t.closed?.at ?? '', t.messages.map((m) => `${m.id}:${m.answer?.at ?? ''}`).join(',')].join('|');
    const came = mark(moved);
    await mutateThreads(to.task, (f) => {
      const now = f.threads.find((t) => t.id === threadId);
      if (!now || mark(now) !== came) return { file: f, out: undefined };
      const rest = f.threads.filter((t) => t.id !== threadId && !(recordIds.has(t.id) && t.mergeKept));
      return { file: { ...f, threads: [...rest, ...(prior ? [prior] : []), ...had.filter((t) => !rest.some((x) => x.id === t.id))] }, out: undefined };
    }, { move: {}, identityTold: true });
    throw err;
  }
  // A close written on the source while the copy went in (his or a node's) goes with the copy too.
  if (left.closed && !cur.closed && !left.movedTo) {
    moved = await mutateThreads(to.task, (f) => {
      const next = { ...f, threads: f.threads.map((t) => (t.id === threadId && !t.closed ? { ...t, closed: left.closed } : t)) };
      return { file: next, out: next.threads.find((t) => t.id === threadId) ?? moved };
    }, { move: {}, identityTold: true });
  }
  if (left.messages.length !== cur.messages.length || left.messages.some((m, i) => m.id !== cur.messages[i]?.id)) {
    moved = await mutateThreads(to.task, (f) => {
      const next = addMovedMessages(f, left, at);
      return { file: next, out: next.threads.find((t) => t.id === threadId) ?? moved };
    }, { move: { from: from.task }, identityTold: true });
  }
  // His replies on their way go with it, to the session that owns it now (thread-reply-follow.ts).
  await (await import('./thread-reply-follow.js')).repliesFollowMove(from.task, to.task, threadId, left);
  // So do the tasks that left their own decision to it, before a status is read from the move.
  await (await import('../sessions/pointer-follows.js')).pointersFollow(from.task, threadId);
  emit({ taskId: to.task, kind: 'moved', threadId });
  emit({ taskId: from.task, kind: 'moved', threadId });
  return moved;
}

/**
 * His replies from a card above, on their way to this task's session (thread-reply.ts): `step`
 * returns a message's next delivery, or undefined to leave it. Only messages that carry one are
 * asked. `sid`: the session a claim or delivery here is for; each changed message names the session
 * its new delivery says (threads-model.ts deliverySid). Returns the changed messages with their
 * threads, as they are now.
 */
export async function updateReplyDeliveries(taskId: string, step: (t: OrgThread, m: ThreadMessage) => ThreadDelivery | undefined, opts: { sid?: string } = {}): Promise<Array<{ thread: OrgThread; message: ThreadMessage }>> {
  if (isFollower()) return [];
  const changed = await mutateThreads(taskId, (cur) => {
    const out: Array<{ thread: OrgThread; message: ThreadMessage }> = [];
    const threads = cur.threads.map((t) => {
      if (!t.messages.some((m) => m.delivery)) return t;
      let touched = false;
      const messages = t.messages.map((m) => {
        const next = m.delivery ? step(t, m) : undefined;
        if (!next) return m;
        touched = true;
        const { whole, ...settled } = next;
        const out: ThreadMessage = { ...m, delivery: whole && deliveryOpen({ delivery: next }) ? next : settled };
        const sid = deliverySid(m, next, opts.sid);
        if (sid) out.sid = sid;
        else delete out.sid;
        return out;
      });
      if (!touched) return t;
      const thread = { ...t, messages };
      for (const m of messages) if (m !== t.messages.find((x) => x.id === m.id)) out.push({ thread, message: m });
      return thread;
    });
    return { file: out.length ? { ...cur, threads } : cur, out };
  }, { keepsChatOnly: true });
  if (changed.length) emit({ taskId, kind: 'updated', ...(new Set(changed.map((c) => c.thread.id)).size === 1 ? { threadId: changed[0].thread.id } : {}) });
  return changed;
}

/**
 * His messages `ids`, filed on this task before their send (thread-reply.ts replyOnThread: from a card
 * above, pending, with no session), went to the node's session `sid` (a send the capture finds filed
 * under its key, thread-capture.ts; the relay stamps its claims in their own write, updateReplyDeliveries). That is the session they were sent
 * to (ThreadMessage.sid), so the turn that reads them moves the session's read mark (reply-turn-read.ts
 * noteRead) and the next turn's start is known, as for words typed in its chat. QA r28 (c), 2026-12-13:
 * no relayed reply carried a session, every turn's start was unknown, and a full answer never went
 * under an earlier message still owed one (reply-part.ts owedBefore). Quiet: nothing the user sees
 * changed. Guard: tests/core/org/sent-to-session-guard.test.ts.
 */
export async function noteSentToSession(taskId: string, ids: readonly string[], sid: string): Promise<void> {
  if (isFollower() || !ids.length || !sid) return;
  const want = new Set(ids);
  await mutateThreads(taskId, (cur) => ({ file: sentToSession(cur, want, sid), out: null }), { keepsChatOnly: true });
}

/** He took back the words sent as queue row `row` before this task read them: the decision they ended waits on him again (thread-take-back.ts). */
export async function noteWordsTakenBack(taskId: string, row: string): Promise<void> {
  if (isFollower() || !row) return;
  const at = new Date().toISOString();
  let ids: string[] = [];
  const last = (_read: ThreadsFile, made: ThreadsFile): ThreadsFile => {
    const file = pickStandsAgain(made, wordsTakenBack(made, row, at), at);
    ids = file.threads.filter((t, i) => t !== made.threads[i]).map((t) => t.id);
    return file;
  };
  await mutateThreads(taskId, (cur) => ({ file: cur, out: undefined }), { last, keepsChatOnly: true });
  if (ids.length) emit({ taskId, kind: 'updated', ...(ids.length === 1 ? { threadId: ids[0] } : {}) });
}

/** His Undo of his pick on the decision `askId` of this thread (thread-take-back.ts pickTakenBack), judged under the lock; null: it stands. */
export async function notePickTakenBack(taskId: string, threadId: string, askId: string): Promise<PickTakenBack | null> {
  if (isFollower()) return null;
  const at = new Date().toISOString();
  let out: PickTakenBack | null = null;
  const last = (_read: ThreadsFile, made: ThreadsFile): ThreadsFile => {
    out = pickTakenBack(made, threadId, askId, at);
    return out ? pickStandsAgain(made, out.file, at) : made;
  };
  await mutateThreads(taskId, (cur) => ({ file: cur, out: undefined }), { last, keepsChatOnly: true });
  if (out) emit({ taskId, kind: 'updated', threadId });
  return out;
}

/** Whether any of this task's threads holds a reply not yet in its session. */
export async function hasOpenDeliveries(taskId: string): Promise<boolean> {
  return (await readThreads(taskId)).threads.some((t) => t.messages.some(deliveryOpen));
}

/** The node was told these threads closed. Quiet: nothing the user sees changed. */
export async function noteClosesTold(taskId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length || isFollower()) return;
  await mutateThreads(taskId, (cur) => ({ file: markClosesTold(cur, ids), out: undefined }), { keepsChatOnly: true });
}

/** Walnut woke the node about these threads (thread-recheck.ts): the card's line names when. */
export async function noteThreadsRechecked(taskId: string, marks: ReadonlyMap<string, ThreadRecheck>): Promise<void> {
  if (!marks.size || isFollower()) return;
  await mutateThreads(taskId, (cur) => ({ file: markRechecked(cur, marks), out: undefined }), { keepsChatOnly: true });
  emit({ taskId, kind: 'updated', ...(marks.size === 1 ? { threadId: [...marks.keys()][0] } : {}) });
}

/** The time of these snoozes came: the cards are back with him by the clock alone, which no write says, so a page he keeps open is told to read them. */
export const tellSnoozesOver = (taskId: string, threadIds: readonly string[]): void => { for (const threadId of threadIds) emit({ taskId, kind: 'updated', threadId }); };

/** The time of these snoozes was dealt with (thread-snooze-wake.ts). Quiet: the pages were told as it came (tellSnoozesOver). */
export async function noteSnoozesEnded(taskId: string, ended: ReadonlyArray<{ id: string; until: string }>, mark: NonNullable<ThreadSnoozed['ended']>): Promise<void> {
  if (!ended.length || isFollower()) return;
  await mutateThreads(taskId, (cur) => ({ file: markSnoozesEnded(cur, ended, mark), out: undefined }), { keepsChatOnly: true });
}

/** The time of a wait nobody chose, given or moved (thread-wait-time.ts, thread-wait-settle.ts). No word of anyone's, so nothing else of the thread changes. */
export async function putDefaultWaits(taskId: string, next: (t: OrgThread) => ThreadSnoozed | undefined): Promise<void> {
  if (isFollower()) return;
  const moved = await mutateThreads(taskId, (cur) => {
    const file = putSnoozes(cur, next);
    return { file, out: file.threads.filter((t, i) => t !== cur.threads[i]).map((t) => t.id) };
  }, { keepsChatOnly: true });
  for (const threadId of moved) emit({ taskId, kind: 'updated', threadId });
}

/**
 * Answers Walnut read from the node's chat (thread-answers.ts), each onto its message. Returns how many
 * landed. `upTo`, `again`: setAnswers'. `since`: when the session's turn before the one these answers
 * are from ended: the hand-off requests held on the node's threads are read from their records then
 * (thread-handed-result.ts handOffLinks), so a result of one fills the question it held. A hand-off
 * whose requests were all settled before is read the same way (thread-handed-settle.ts readSettles).
 * `continued`: setAnswers' (the messages a line's continues named).
 */
export async function setThreadAnswers(taskId: string, answers: ReadonlyMap<string, ThreadAnswer>, opts: { upTo?: string; again?: string; own?: TurnOwn; since?: string; continued?: ReadonlySet<string>; said?: readonly SaidLine[]; saidOut?: SaidRefusal[]; asked?: AskedBy } = {}): Promise<number> {
  if (!answers.size || isFollower()) return 0;
  const { said, saidOut, asked, ...answerOpts } = opts;
  let skipped: AnswerSkip[] = [];
  const before = await readThreads(taskId);
  const links = opts.since && opts.upTo ? await (await import('./thread-handed-result.js')).handOffLinks(before, new Set(answers.keys())).catch(() => undefined) : undefined;
  // The hand-off rows whose requests are all settled say so first, so a result written now fills them (thread-handed-settle.ts).
  const settle = await import('./thread-handed-settle.js');
  const settles = await settle.readSettles(before).catch(() => new Map<string, import('./thread-handed-settle.js').HoldSettle>());
  const changed = await mutateThreads(taskId, (cur) => {
    // Each answer written is stamped with this leader's time now (ThreadAnswer.filedAt): when it reached his card.
    const now = new Date().toISOString();
    const r = setAnswers(settle.withSettles(cur, settles), answers, { ...answerOpts, filedAt: now, ...(links ? { links } : {}) });
    skipped = r.skipped.filter((k) => k.why !== 'kept_own');
    return { file: r.file, out: r.changed };
  }, { keepsChatOnly: true, ...(asked ? { asked } : {}), ...(said ? { said, ...(saidOut ? { saidOut } : {}) } : {}) });
  // An answer that went under none of the messages it was given for, and why (ids only): the next such case is seen.
  if (skipped.length) log.task.info('org threads: answers not filed', { taskId, skipped: skipped.slice(0, 40) });
  // One change for the whole read: a client reads the node's threads once, not once per thread.
  if (changed.length) emit({ taskId, kind: 'answered', ...(changed.length === 1 ? { threadId: changed[0] } : {}) });
  return changed.length;
}

/** `decides` without a "same" on card `id`. */
const withoutSame = (decides: Decides | undefined, id: string): Decides | undefined => (decides?.get(id) === 'same' ? new Map([...decides].filter(([k]) => k !== id)) : decides);

/** `patch` naming by its id the question of card `id` that waits beside the card's own (undecided.ts questionsOn) and that it puts again in its very words, with the same choices, or the card's own where that waits out of needs; `patch` itself where it puts none. */
async function askedAgainAs(taskId: string, id: string, patch: ThreadPatch): Promise<ThreadPatch> {
  const cur = (await readThreads(taskId)).threads.find((t) => t.id === id);
  if (!cur || cur.closed) return patch;
  const needs = cur.state === 'needs';
  if (needs && patch.decision === 'same') return patch;
  // Said to be new, it is another than any that waits, whatever its words (ask-id-words.ts, rule 1), or the very write that put one, sent twice.
  if (patch.decision === 'new') {
    const put = askPut(patch), twice = put && putTwice(cur, () => put);
    return twice ? { ...patch, decision: twice as `ask-${string}` } : patch;
  }
  const labels = (xs: readonly unknown[] | undefined): string => (xs ?? []).map((o) => (typeof o === 'string' ? o : String((o as { label?: unknown } | null)?.label ?? ''))).sort().join('\u0001');
  // Out of needs the card keeps no choices, and its own question may wait all the same: its message, by the card's id, has them.
  const open = questionsOn(cur), own = open.find((r) => !!r.askId && r.askId === cur.askId), its = own ? { ask: own.ask ?? own.text, options: choicesOf(own) } : cur;
  // Choices left out are the card's own kept (a line leaves out the ones the card has already), as the write keeps them.
  const options = (patch.options ?? its.options) as readonly unknown[] | undefined;
  // The card's own is meant where it has those words and choices too: of two that wait in the same words, no other.
  const owns = sameQuestionText(its, patch) && labels(its.options as readonly unknown[] | undefined) === labels(options);
  const again = open.filter((r) => !!r.askId && r.askId !== cur.askId && sameQuestionText(r, patch) && labels(choicesOf(r).map((c) => c.label)) === labels(options));
  // By its id where the card has another in the same words, answered or not: a card that comes back to needs drops the id, and the words then name either.
  // Not where it is the very write of one he answered: that one is asked again, which his pick there speaks to (thread-return.ts pickUnheard).
  const others = asksOn(cur).filter((r) => !!r.askId && r.askId !== own?.askId && sameQuestionText(r, patch));
  if (owns) return own && !needs && others.length && !others.some((r) => r.acted && sameWrite(r, patch)) ? { ...patch, decision: own.askId as `ask-${string}` } : patch;
  if (patch.decision === 'same') return patch;
  // Of several nothing says which: a question of its own, for one too many is seen, and words put under the wrong one are not.
  // The very write of one of them, sent again, is that one: each time it came he had one question more.
  const one = again.length === 1 ? again[0] : again.find((r) => sameWrite(r, patch));
  return again.length ? { ...patch, decision: one ? one.askId as `ask-${string}` : 'new' } : patch;
}

/** A task's own write on one of its threads; `fallback` when the thread refuses `patch` (a close he has not reacted to). */
/** `hisAt`: UpdateOpts.hisAt. */
export interface OwnThreadWrite { id: string; patch: ThreadPatch; fallback?: ThreadPatch; hisAt?: string }
/** A planned write the store did not make: its thread and patch, the store's reason (a ThreadError code, or `hands_to_user`), and its words. */
export interface OwnWriteRefused { id: string; patch: ThreadPatch; code: string; text: string }

/** The store's words for a status line's write that would reopen a thread or hand it to him (writeOwnThreads never makes one). */
const OWN_HANDS_TO_USER = 'a status line neither reopens a closed thread nor hands one to him';
/** What writeOwnThreads says of the writes it did not make (`refused`, set by each run of the write), and the places of the lines' words it refused (`said`, WriteOpts.saidOut). */
export interface OwnWritesOut { refused: OwnWriteRefused[]; said?: SaidRefusal[] }
/**
 * A subject the task opens itself, in the state its line says (a hidden one too). `reply`: the line's
 * own words that read on their own, its description. writeOwnThreads checks at run time: it opens
 * none in needs (a status line hands no thread to him), and one answered only with something to read
 * (thread-answered-readable.ts); with nothing, it opens working and says so (nothing_to_read).
 */
export interface OwnThreadOpen { title: string; text: string; state: ThreadState; reply?: string }

/**
 * A task's own writes on its threads from its status answer (sessions/status-threads.ts), in one
 * locked write: `plan` reads the threads as they are under the lock. Nothing here hands a thread to
 * the user (a write into needs, or a reopen, is dropped), so the same-ask check of patchThread and
 * openNodeThread has nothing to check. A write its thread refuses is left out. One change event.
 */
export async function writeOwnThreads(
  taskId: string, plan: (cur: ThreadsFile) => { writes: OwnThreadWrite[]; opens: OwnThreadOpen[] }, by: ThreadWriter,
  ask?: { ask: TaskAsk | null; named?: string; scope?: AskScope },
  /** Runs first under the same lock (the answer's splits, sessions/status-thread-split.ts): its threads, and the ids it changed. */
  pre?: (cur: ThreadsFile) => { file: ThreadsFile; out: string[] },
  /** Gets the writes the store did not make, with why, for the lines' outcomes (status-thread-line.ts withStoreRefusals). */
  out?: OwnWritesOut,
  /** The card lines' word on their replies (reply-said.ts), handed to the requests layer (WriteOpts.said). */
  said?: readonly SaidLine[],
): Promise<string[]> {
  const at = new Date().toISOString();
  const spoke = new Set<string>();
  // With no line's own word, each line says by its state whether its words only tell (reply-said.ts saidOfPatch).
  const saidNow: SaidLine[] | undefined = said ? undefined : [];
  const handsToUser = (p: ThreadPatch) => p.state === 'needs' || !!p.reopen;
  // threads_line_words_current: a line with news opens again a thread Walnut or an agent closed (thread-closed-by.ts opensForNews), as a
  // node's thread_update does (threads-model.ts updateThread), read as the thread is under the lock.
  // Any other reopen, and any needs, is still never made here.
  const reopensSettled = (file: ThreadsFile, id: string, p: ThreadPatch) => lineWordsCurrentNow() && !!p.reopen && p.state !== 'needs' && file.threads.some((t) => t.id === id && opensForNews(t));
  let opened = 0;
  const changed = await mutateThreads(taskId, (cur) => {
    opened = 0;
    const first = pre ? pre(cur) : { file: cur, out: [] };
    const own = writeOwn(first.file);
    const r = { file: own.file, out: [...new Set([...first.out, ...own.out])] };
    if (!ask) return r;
    // The report's ask goes on its thread in the same write, after the lines (thread-report-ask.ts).
    // The thread it names as it is now: a line above may have merged it under another.
    const placed = askThreadsPlaced(taskId, r.file, ask.ask, at, ask.named ? threadIdNow(r.file, ask.named) : undefined, ask.scope);
    if (placed === r.file) return r;
    return { file: placed, out: [...new Set([...r.out, ...threadsMoved(r.file, placed)])] };
  }, { spoke, over: ask?.scope?.over, said: said ?? saidNow, ...(said && out?.said ? { saidOut: out.said } : {}) });
  /** A line that says it waits has a time (thread-wait-time.ts). */
  function waitTimed(file: ThreadsFile, id: string, was?: OrgThread): ThreadsFile {
    return { ...file, threads: file.threads.map((t) => (t.id === id ? withWaitTime(t, by, at, { was }) : t)) };
  }
  function writeOwn(cur: ThreadsFile): { file: ThreadsFile; out: string[] } {
    const { writes, opens } = plan(cur);
    spoke.clear();
    if (saidNow) saidNow.length = 0;
    let file = cur;
    const done: string[] = [];
    // Each write its thread refuses (or a needs or reopen a line never makes) is left out, and said in `out`.
    const refused: OwnWriteRefused[] = [];
    for (const w of writes) {
      let why: Pick<OwnWriteRefused, 'code' | 'text'> | null = null;
      let made = false;
      for (const p of [w.patch, w.fallback]) {
        if (!p) continue;
        if (handsToUser(p) && !reopensSettled(file, w.id, p)) { why ??= { code: 'hands_to_user', text: OWN_HANDS_TO_USER }; continue; }
        // `line`: the state it moves is the answer's own (lineState), so a later answer may move it again.
        try {
          const was = file.threads.find((t) => t.id === w.id);
          file = waitTimed(updateThread(file, w.id, p, by, at, undefined, { line: true, ...(w.hisAt ? { hisAt: w.hisAt } : {}) }).file, w.id, was);
          if (p.reply?.trim()) { spoke.add(w.id); saidNow?.push(...saidOfPatch(w.id, p) ?? []); }
          done.push(w.id); made = true; break;
        } catch (err) {
          if (!(err instanceof ThreadError)) throw err;
          why = { code: err.code, text: err.message };
        }
      }
      if (!made && why) refused.push({ id: w.id, patch: w.patch, ...why });
    }
    if (out) out.refused = refused;
    // A new subject opens as said, even one titled like an open card: dedupe is the agent's job.
    for (const o of opens) {
      if (o.state === 'needs') continue;
      try {
        // A thread a node opens starts in his sight (openThread); it takes the task's state in the same write.
        const r = openThread(file, { title: o.title, text: o.text, from: 'node', state: 'answered', ...(o.reply?.trim() ? { reply: o.reply } : {}) }, by, at);
        // Answered only with something to read (thread-answered-readable.ts): else working, and the line is told.
        const empty = o.state === 'answered' && answeredEmpty(r.thread);
        if (empty) refused.push({ id: r.thread.id, patch: { state: 'answered' }, code: 'nothing_to_read', text: nothingToReadText(r.thread.id) });
        const state = empty ? 'working' : o.state;
        file = state === 'answered' ? r.file : waitTimed(updateThread(r.file, r.thread.id, { state }, by, at, undefined, { line: true }).file, r.thread.id);
        done.push(r.thread.id);
        opened++;
      } catch (err) { if (!(err instanceof ThreadError)) throw err; }
    }
    return { file: done.length ? file : cur, out: done };
  }
  if (changed.length) emit({ taskId, kind: 'updated', ...(changed.length === 1 ? { threadId: changed[0] } : {}), ...(opened ? { opened } : {}) });
  if (changed.length && ask?.ask) await endAskPlacedLate(taskId, ask.ask.id);
  return changed;
}

/** The task's ask placed on its thread on its own (`named`: on that one, if it can take it; `at`: when it was asked, else now), or (null) its places taken off (thread-report-ask.ts keepAskOnThread); true when it wrote. */
export async function placeTaskAsk(taskId: string, ask: TaskAsk | null, scope?: AskScope, named?: string, at = new Date().toISOString()): Promise<boolean> {
  if (isFollower()) return false;
  let opened = 0;
  const moved = await mutateThreads(taskId, (cur) => {
    const placed = askThreadsPlaced(taskId, cur, ask, at, named, scope);
    opened = placed.threads.length - placed.threads.filter((t) => cur.threads.some((c) => c.id === t.id)).length;
    return { file: placed, out: placed === cur ? [] : threadsMoved(cur, placed) };
  }, { over: scope?.over });
  if (moved.length) emit({ taskId, kind: opened ? 'opened' : 'updated', ...(moved.length === 1 ? { threadId: moved[0] } : {}), ...(opened ? { opened } : {}) });
  if (moved.length && ask) await endAskPlacedLate(taskId, ask.id);
  return moved.length > 0;
}

/** The threads a placement changed (its place, an ask thread opened or closed), by id. */
function threadsMoved(before: ThreadsFile, after: ThreadsFile): string[] {
  const was = new Map(before.threads.map((t) => [t.id, t] as const));
  return after.threads.filter((t) => was.get(t.id) !== t).map((t) => t.id);
}

/**
 * The task's ask placed on `file` (thread-report-ask.ts placeOnThreads): with `scope` (experiment
 * ask_threads, ask-threads.ts) a thread is opened for it when none takes it. Pure but for the new id.
 */
export function askThreadsPlaced(taskId: string, file: ThreadsFile, ask: TaskAsk | null, at: string, named: string | undefined, scope: AskScope | undefined): ThreadsFile {
  return placeOnThreads(file, ask, at, named, scope, (f, a) => openAskThreadIn(f, a, taskId, at));
}

/**
 * The thread Walnut opens for a task's question (ask-threads.ts): the question its title, the ask's
 * detail its first post (what else a close left is read beside it while it waits, never kept in the post), written as the task's own words; stored pending with no summary (it shows
 * nothing by itself, never in needs, so it buzzes nothing: enteredNeeds), marked for that decision,
 * and holding its place. Walnut's own open: none of a node's open checks run (the ask passed its own door).
 */
function openAskThreadIn(file: ThreadsFile, ask: TaskAsk, taskId: string, at: string): ThreadsFile {
  const r = openThread(file, { title: ask.ask, text: withoutLeftToo(ask.more)?.trim() || ask.ask, from: 'task', state: 'pending', quiet_summary: ask.ask, id: idToOpenUnder(taskId, file.threads) }, `task:${taskId}`, at);
  const { reply: _r, replyAt: _a, reply_by: _b, reply_sid: _s, reply_host: _h, ...opened } = r.thread;
  const thread: OrgThread = { ...opened, askThread: { id: ask.id, at }, reportAsk: askPlaceOf(ask, at) };
  return { ...r.file, threads: r.file.threads.map((t) => (t.id === r.thread.id ? thread : t)) };
}

/** Each node's closed threads in sight at the last pass (markClosedThreads). */
const closedInSight = new Map<string, ReadonlySet<string>>();

/**
 * The primary's pass over every node: what a closed thread holds or no longer holds is marked
 * (thread-layers.ts parentsKept, threads-db.ts markParents), so that one past its week is in sight
 * while a thread there hangs under it, and for a week after. Its listeners are told of a node where one
 * went out of sight since the last pass, so the search holds none nobody can open. Deletes nothing.
 * How many came back in sight.
 */
export async function markClosedThreads(now = Date.now()): Promise<number> {
  if (isFollower() || !threadsOnNow()) return 0;
  const db = await useThreadsDb();
  let marked = 0;
  for (const taskId of await threadTaskIds()) {
    const n = db ? await dbMarkParents(taskId, now) : 0;
    const closed = await mutateThreads(taskId, (cur) => ({ file: cur, out: new Set(cur.threads.filter((t) => t.closed).map((t) => t.id)) }));
    const went = [...closedInSight.get(taskId) ?? []].some((id) => !closed.has(id));
    closedInSight.set(taskId, closed);
    marked += n;
    if (n || went) emit({ taskId, kind: 'swept' });
  }
  return marked;
}
