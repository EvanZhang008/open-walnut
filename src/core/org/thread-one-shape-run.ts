/**
 * The one change of every stored thread to today's shape (thread-one-shape.ts), asked for by hand, never at a start:
 * first in numbers alone (`dry_run`), then written, and taken back node by node. The answer holds ids and numbers, never
 * a word of a thread.
 *
 * - A write follows a dry run of the last half hour, named by its time. A node changed since is counted anew; one that
 *   did not change and counts otherwise stops the whole write.
 * - Each node is copied first, as it is stored (database rows too), to org/threads-before-wip/, read back and compared.
 *   A copy is never written over. A node changed between its copy and its write begins again.
 * - A node is written whole or not at all, under the lock of every write, and only when every number adds up; then it is
 *   read back from the store and counted again. What he has to read is the same before and after, to the message.
 * - What was done to each node is kept in run.json there (thread-one-shape-notes.ts): a second run finds it done and changes nothing, a run cut short
 *   goes on where it stopped.
 * - What merges took from him is put back by a step of its own, named alone (`merged_replies`): its dry run looks for it
 *   (thread-merged-lost.ts) and keeps what it found, words too, beside the copies; the write puts back that and nothing else.
 * - `settled` is named alone too: its dry run is given a list of replies, by id, he has nothing left to read in, and keeps it
 *   there with a mark of their words; the write marks those and nothing else, and none whose words changed since. An item may
 *   say `unread` instead: an old rule marked it read, and it is his to read again.
 * - `questions` is named alone too: its dry run looks for what is gone of the decisions he settled (thread-questions-lost.ts) and
 *   keeps it there; the write adds those questions and choices and changes nothing that stands.
 * - `answered_by` is named alone too: its dry run is given a list of his messages, by id, that read as answered by nobody and are
 *   not (thread-answered-list.ts), and keeps it there; the write puts down which reply answers each, or that it asked for nothing.
 * - `earlier_notes` is named alone too: the copy of an older reply at the end of a newer one is cut, only where that text stands as a message of its own.
 * - `summary_reply` is named alone too: a card's summary that no message says gets a message of its own (thread-summary-said.ts).
 * - `reword` is named alone too: its dry run is given a list of messages of the node, by id, each with a few words and what they
 *   become (thread-reworded-list.ts), and keeps it there; the write puts those words otherwise and nothing else.
 * - `question_given` is named alone too: its dry run is given a list of decisions that wait, by id, each with its question as it
 *   stands in its words (thread-question-given.ts), and keeps it there; the write stores that question and nothing else.
 * - `posts_titled` is named alone too: its dry run is given a list of threads, by id, each with the title of its first post, which
 *   has none, as an agent wrote it (thread-posts-titled.ts).
 * - `one_of_two` is named alone too: its dry run is given pairs of messages, by id, that are one answer stored under two requests
 *   of his (thread-one-of-two.ts), and keeps them there; the write leaves one, which names every request the two answered.
 * - `chat_answers` is named alone too: its dry run is given a list of his messages, by id, each with the time of the agent's chat message
 *   that answered it, reads those words from the chat and keeps them there (thread-chat-answers.ts); the write files them, read.
 * - `placed` is named alone too: its dry run is given a list of replies, by id, each with the message of his it answers
 *   (thread-placed-list.ts), and keeps it there; the write puts each under that message's Request, as it is.
 * - `one_request` is named alone too: its dry run is given pairs of his messages, by id, whose two Requests are one question
 *   (thread-one-request.ts), and keeps them there, with what each was called; the write makes the two one, under the first's title.
 * - `old_texts` is named alone too: a first post or an answer that no message says gets a message of its own (thread-text-said.ts). Its
 *   report names, too, the messages two copies of which say other words. A message with no number yet gets the one the node's next write would give it, in the same change.
 * - `copies_joined` is named alone too: a message kept in two copies that differ is stored as the one text its readers are given (thread-copies-joined.ts).
 * - `asks_filed` is named alone too: a decision only its card shows gets the message that asks it (thread-ask-said.ts).
 * - `message_ids` is named alone too: a first post's copy stored with no id gets the post's (thread-message-ids.ts).
 * - `ask_ids` is named alone too: a decision stored with no id gets one, on its card and its message, and a card whose id is not its waiting question's takes that one (thread-ask-ids.ts).
 * - `merges_said` is named alone too: a merge made before each wrote its message gets it, at its own time and handled (thread-merges-said.ts).
 * - `follows_joined` is named alone too, and only counts: Requests on open cards now, and with every link an agent made one (thread-follows-joined.ts).
 * - `requests_untitled` is named alone too, and only counts: Requests on open cards with no title, and the AI's messages in none (thread-requests-untitled.ts).
 * - `read_unseen` is named alone too, and only counts: what his words or his press marked read that he had put aside, or that had just come (thread-read-unseen.ts), with what his typed answers did not mark read and the decisions stored as plain messages (thread-missed.ts).
 * - `decision_pairs` is named alone too: a decision and the answer beside it that were one block of one turn are one message (thread-decision-pairs.ts).
 * - `in_request` is named alone too: a card gets its Requests as records, and each message the id of the one it is in (request-records-step.ts).
 * - `last_word_id` is named alone too: a card gets the id of the message its words are (thread-last-id.ts); its dry run also counts the cards whose id and words no longer agree.
 * - A run can be given what it leaves out (`skip`): a task's threads are not read at all, a thread is passed by as it is and in no number. The dry
 *   run keeps the list, and the write that follows it is held to that one.
 * - `asked_time` is named alone too, with nothing to look for: a question put otherwise while he was waited on gets its own time.
 * - What each step left of each thread it changed is written down beside the copy (thread-one-shape-back.ts), before the write.
 * - Taken back from there, step by step from the last, after a dry run of its own: each message that still is as this change left it is what it was before; what
 *   was written on since, and everything new, stays (takenBack). One write alone, named by its time (`written`), the same way:
 *   what the writes before and after it did stays, and can still be taken back.
 * - What is written is the stored threads with only those messages put anew, never what a reader makes of them: a thread or
 *   a message no reader takes stays as it is, and is named.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeTextFile } from '../../utils/fs.js';
import fs from 'node:fs/promises';
import { yieldLoopTurn } from '../task-store-load.js';
import { added, countThread, COUNTED, isRaw, NO_COUNTS, same, storedReplies, takenBack, type Raw, type ShapeCounts, type ShapeFault } from './thread-one-shape.js';
import { copyHash, packCopies, readCopy, writeCopy, type Packed } from './thread-copies-file.js';
import { messagesIn, NOT_HERE, readStages, undosOf, UNLIKE, unlikeNow, writeStages, type Stage, type Undo, type Unlike } from './thread-one-shape-back.js';
import { foldRunNotes, readRunNotes, writeNodeNote, writeRunNotes } from './thread-one-shape-notes.js';
import { fromList, inShape, isByName, namedOn, SHAPE_STEPS as STEPS, stillMade, type InShape, type OnNode, type ShapeStep } from './thread-one-shape-steps.js';
import type { PutBack, PutMark } from './thread-merged-back.js';
import { wordsAt, type SettleItem } from './thread-settled-list.js';
import type { AnsweredItem, EarlyAnswer } from './thread-answered-list.js';
import type { Rewording, RewordItem } from './thread-reworded-list.js';
import type { PostTitle } from './thread-posts-titled.js';
import type { GivenItem } from './thread-question-given.js';
import type { OnePair, PairItem } from './thread-one-of-two.js';
import { chatAnswerFor, type ChatAnswerFound, type ChatAnswerItem } from './thread-chat-answers.js';
import type { OnePlaced, PlaceItem } from './thread-placed-list.js';
import type { CopiesLeft, CopyApart } from './thread-copies-joined.js';
import { lacksNumbers, numbersOf, type TextLeft, type TextPut } from './thread-text-said.js';
import type { AskLeft, AskPut } from './thread-ask-said.js';
import { pairsReportOf, type PairsReport } from './thread-decision-pairs.js';
import { recordsReportOf, type RecordsReport } from './request-records-step.js';
import { lastReportOf, type LastReport } from './thread-last-id.js';
import type { MergesSaid } from './thread-merges-said.js';
import type { IdsGiven } from './thread-message-ids.js';
import type { AskIdGiven } from './thread-ask-ids.js';
import type { ReadBy } from './thread-one-shape-once.js';
import type { LostDecision, Missed, TypedMissed } from './thread-missed.js';
import { BANDS, type UnseenRead } from './thread-read-unseen.js';
import { followsCounts, type FollowsCount, type FollowsOn } from './thread-follows-joined.js';
import { untitledCounts, writerState, type Untitled, type UntitledCounts, type WriterState } from './thread-requests-untitled.js';
import { advanceNumberMarks, keepNumberMarks, loadNumberMarks, numberMarksNow } from './thread-numbers.js';
import type { NumberMarks } from './thread-requests-write.js';
import { newStayKept, withTitles, type JoinItem, type OneJoined } from './thread-one-request.js';
import { mergedLost, type LostInput, type LostOf, type LostReport } from './thread-merged-lost.js';
import { mergedWords, type MergedWordsReport } from './thread-merged-words.js';
import { itemAnswer } from './thread-item-answers.js';
import type { LeftWhy } from './thread-questions-back.js';
import { questionsLost, type QuestionsOf, type QuestionsReport } from './thread-questions-lost.js';
import type { OrgThread } from './threads-model.js';
import { rewriteThreads, storedThreads, threadTaskIds } from './threads-store.js';
import { keptNamed, named } from './which-message-name.js';
import type { Rewritten, StoredThreads } from './threads-sync.js';

/** What a caller did wrong, or what stopped a run before it wrote anything. */
export class ShapeRefused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'ShapeRefused'; }
}

export const BEFORE_DIR = 'org/threads-before-wip';
/** Where the runs told in counts alone keep theirs (thread-one-shape-counts.ts). */
export const COUNTED_DIR = 'cache/threads-before-wip-here';
export const DRY_RUN_MS = 30 * 60_000;
/** Whether a write names the dry run made last, while it is fresh. */
export const follows = (named: string | undefined, dryAt: string, now: number): boolean => named === dryAt && now - Date.parse(dryAt) <= DRY_RUN_MS;
export const dryRunFirst = (): ShapeRefused => new ShapeRefused(409, 'dry_run_first', 'Read the numbers first: send dry_run true, then its `at` as dry_run_at within 30 minutes.');
/** How often a node may change under a copy before it is left for the next run. */
const TRIES = 5;
const LISTED = 50;
const SLICE_MS = 20;

/** Where the run under way keeps its copies, its way back and its notes (onItsOwn). */
let place: string = BEFORE_DIR;
const dir = (): string => path.join(WALNUT_HOME, place);
const hashOf = (stored: unknown): string => crypto.createHash('sha256').update(JSON.stringify(stored)).digest('hex');

/** `made`: which steps followed each copy, and when. */
interface NodeDone { at: string; steps: string[]; copies: string[]; made?: Record<string, { steps: readonly string[]; at: string }>; undone?: string }
/** A copy with no steps beside it is of the first run, which had the one. */
const madeOn = (d: NodeDone, copy: string): { steps: readonly string[]; at: string } => d.made?.[copy] ?? { steps: ['told'], at: d.at };
/** A step and those after it: the later ones stand on what it made. */
const stepsFrom = (step: ShapeStep): readonly string[] => STEPS.slice(STEPS.indexOf(step));
const stands = (d: NodeDone, step: ShapeStep): boolean => !d.undone && d.copies.some((c) => madeOn(d, c).steps.some((s) => stepsFrom(step).includes(s)));
/** When each write of `step` that still stands on a node was made: the `at` it answered. */
const writesOf = (d: NodeDone, step: string): string[] => (d.undone ? [] : d.copies.map((c) => madeOn(d, c)).filter((m) => m.steps.includes(step)).map((m) => m.at));
/** When each write on a node was made, one that changed nothing of it too, the last first. */
const writesOn = (d: NodeDone | undefined): string[] => (!d || d.undone ? [] : [...new Set([d.at, ...d.copies.map((c) => madeOn(d, c).at)])].sort().reverse());
/** Each write a way back from `step` with no write named would take from these nodes, its own and every later step's: when, and the steps it made. */
const writesFrom = (on: readonly NodeDone[], step: ShapeStep): Array<[string, string[]]> => {
  const by = new Map<string, string[]>();
  for (const s of stepsFrom(step)) for (const at of new Set(on.flatMap((d) => writesOf(d, s)))) by.set(at, [...(by.get(at) ?? []), s]);
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1));
};
interface Kept { version: 1; dry?: { at: string; steps?: readonly string[]; /** What it left out. */ skip?: readonly string[]; /** The file beside the copies with what it found or was given (Given). */ given?: string; nodes: Record<string, { hash: string; before: ShapeCounts }> }; /** The last step was taken back, and nothing was made since: the next one back is named, never guessed. */ taken?: ShapeStep; /** The last dry run of the way back, and its nodes. */ backDry?: { at: string; step: ShapeStep; /** That write alone. */ written?: string; nodes: string[] }; nodes: Record<string, NodeDone> }
const readKept = async (): Promise<Kept> => { const k = await readRunNotes<Kept>(dir()); return { version: 1, ...(k?.dry ? { dry: k.dry } : {}), ...(k?.backDry ? { backDry: k.backDry } : {}), ...(k?.taken ? { taken: k.taken } : {}), nodes: k?.nodes ?? {} }; };
const keep = (k: Kept): Promise<void> => writeRunNotes(dir(), k);
const keepNode = (k: Kept, node: string): Promise<void> => writeNodeNote(dir(), k, node);

export interface ThreadRef { node: string; thread: string }
export interface MessageRef extends ThreadRef { reply: string }
export type UnseenAt = ThreadRef & UnseenRead & { closed?: true };
export interface NotAdding extends ShapeFault { node: string; thread?: string }
interface Listed<T> { count: number; first: T[]; more: number }
const listed = <T,>(xs: readonly T[]): Listed<T> => ({ count: xs.length, first: xs.slice(0, LISTED), more: Math.max(0, xs.length - LISTED) });

export interface ShapeReport {
  dry_run: boolean; at: string; ms: number; backup: string; steps: string[];
  nodes: { all: number; to_write: number; written: number; done_before: number; refused: number; skipped: number };
  /** The nodes counted in `nodes.refused`, by id: not written, each with its copy (thread-shapes.ts tries them again). */
  refused_nodes: string[];
  /** Nodes written and then read back otherwise than written, by id (thread-shapes.ts takes them back). */
  unlike_nodes: string[];
  /** Nodes with a card a step left because its messages have no number yet, by id (thread-shapes.ts tries them again). */
  unnumbered_nodes: string[];
  /** Cards a step left as they are because the card, a Request of it, what is unread or what waits for him would stand otherwise (thread-step-check.ts standsOtherwise), by id; `what`: how many for each. */
  status_otherwise: Listed<ThreadRef & { step: ShapeStep; what: string }> & { what: Record<string, number> };
  /** Requests whose word changed because something he has to read or choose, on the card in none of them before, is in one now: "wip to read" and so on (requestAlike). The card's own word and numbers are the same. */
  into_request: Listed<ThreadRef & { step: ShapeStep; what: string }> & { what: Record<string, number> };
  before: ShapeCounts; after: ShapeCounts;
  not_adding_up: Listed<NotAdding>;
  /** Words and their decision made one (`reply`, with `gone` in it): all, and those whose words he had not read. */
  joined: Listed<MessageRef & { gone: string }>; joined_unread: Listed<MessageRef>;
  /** Words and a decision of one write that stay two, with why. */
  stay_two: Two;
  /** Words said twice that stay two because he wrote or pressed between them, or because the short one came after the longer one. Also when none. */
  his_between: Listed<MessageRef>; short_after_long: Listed<MessageRef>;
  /** What the step for words said twice did, for words and for questions apart. Also when none. */
  twice: { words: Twice; questions: Twice };
  /** Characters two joined texts both said, kept once. */
  said_twice: number;
  /** The same numbers for each step alone. */
  by_step: Partial<Record<ShapeStep, StepCounts>>;
  /** What was lost by merges, as this run looked for it (the dry run of `merged_replies` alone), and what of it is put back. */
  lost?: LostReport; back?: BackPut; /** What merges dropped, as this run found it in the history (the dry run of `merged_words_back` alone); `back` is what of it is put. */ merged_words?: MergedWordsReport;
  /** Of the list given to `settled`: those handled now, those made one with another, those his to read again, and those refused with why; of a thread no node has, too. */
  settled?: { marked: MessageRef[]; folded: Array<MessageRef & { gone: string }>; unread: MessageRef[]; /** Questions again. */ asks: MessageRef[]; refused: Array<Partial<ThreadRef> & { reply: string; why: string; also_unread?: string[] }> };
  /** Of the list given to `answered_by`: his messages a reply under another request answers, those that asked for nothing, and those refused with why. */
  answered_by?: { answers: Array<ThreadRef & { message: string; reply: string }>; no_answer: Array<ThreadRef & { message: string }>; /** The mark that it asks for nothing went; `waits`: thread-answered-list.ts. */ did_ask: Array<ThreadRef & { message: string; reply?: string; waits?: 'now' | 'by_meaning' | 'once_numbered' }>; /** `reply` is no answer to it any more; `again`: what waits again with that. */ not_by: Array<ThreadRef & { message: string; reply?: string; again?: string[] }>; /** Replies that still stand as the answer to what he asked after them, on open and closed threads: what `not_by` takes. */ early: Listed<ThreadRef & EarlyAnswer & { closed?: true }>; refused: Array<Partial<ThreadRef> & { message: string; reply?: string; why: string }> };
  /** Of the list given to `posts_titled`: the threads whose first post has its title now, and those refused with why. */
  posts_titled?: { titled: ThreadRef[]; refused: Array<Partial<ThreadRef> & { why: string }> };
  /** Of the list given to `question_given`: the decisions whose question is stored, `card` where the card took it too, and those refused with why. */
  given?: { stored: Array<ThreadRef & { reply: string; card: boolean }>; refused: Array<Partial<ThreadRef> & { reply: string; why: string }> };
  /** Of the list given to `reword`: the messages whose words are put otherwise, in which places, and those refused with why. */
  reword?: { changed: Array<ThreadRef & Rewording>; refused: Array<Partial<ThreadRef> & { reply: string; why: string }> };
  /** Of the pairs given to `one_of_two`: those that are one message now, and those that stay two with why. */
  one_of_two?: { made_one: Array<ThreadRef & OnePair>; refused: Array<Partial<ThreadRef> & { reply: string; other: string; why: string }> };
  /** Of the list given to `chat_answers`: his messages that have the chat's answer under them now, as which reply, and those refused with why. */
  chat_answers?: { filed: Array<ThreadRef & { message: string; reply: string; characters: number }>; refused: Array<Partial<ThreadRef> & { message: string; at: string; why: string }> };
  /** Of the list given to `placed`: the replies put under the message they answer, which of his messages wait again or no more by it, how many characters of copies in answer slots went (no word of a reply), and those refused with why. */
  placed?: { moved: Array<ThreadRef & OnePlaced>; waits_again: Array<ThreadRef & { message: string }>; waits_no_more: Array<ThreadRef & { message: string }>; copies: number; refused: Array<Partial<ThreadRef> & { reply: string; message: string; why: string }> };
  /** Of the pairs given to `one_request`: the Requests that are one now, by number, which of his messages wait no more by it, and the pairs refused with why. */
  one_request?: { joined: Array<ThreadRef & OneJoined>; waits_no_more: Array<ThreadRef & { message: string }>; refused: Array<Partial<ThreadRef> & { keep: string; join: string; why: string }> };
  /** The waiting questions `asked_time` put the time right of. */
  timed?: MessageRef[];
  /** Replies `earlier_notes` cuts the copy of an older one from, how many of them he has not read, on how many threads; those whose note stands nowhere else and stays; and those he has not read that keep it, for he may not have read the older one either. */
  notes?: { cut: Listed<MessageRef>; unread: number; threads: number; left: Listed<MessageRef>; left_unread: Listed<MessageRef> };
  /** Messages `summary_reply` makes of a summary no message says: how many he has not read, on open and on closed threads; and the threads whose summary stays without one, and why. */
  summaries?: { put: Listed<MessageRef>; unread: number; unread_closed: number; open: number; closed: number; left: Listed<{ node: string; thread: string; why: string }> };
  /**
   * Messages `old_texts` makes of a first post or an answer no message says (`under`: the first post or his message it stands on): how many
   * he has not read, on open and on closed threads, and how many are read by no mark of his own (`by`: TextPut); the texts left without one, with why and how long; and `copies_apart`, the messages whose two copies are not alike: by kind
   * (thread-text-said.ts ApartKind), on all and on open threads, how long each is stored and how long a reader is given it.
   */
  texts?: { /** Threads whose messages had no number and have theirs now; and of those, how many had a decision only the card showed, which got its message too. */ numbered: number; /** Those that have none still. */ unnumbered: number; decisions: number; put: Listed<MessageRef & Pick<TextPut, 'under' | 'characters' | 'by'>>; first_posts: number; answers: number; /** Cards that stood on words of his own no message of his said: those that have them as a message of his now, and those that have none still, with why. */ his_words: Listed<MessageRef & { open: boolean; characters: number }>; his_words_left: Listed<ThreadRef & TextLeft>; unread: number; unread_closed: number; open: number; closed: number; by: Record<string, number>; /** Every message made of a text with no mark of his: for a reader to say which of them he should have seen. */ no_mark: { open: Array<MessageRef & Pick<TextPut, 'by'>>; closed: Array<MessageRef & Pick<TextPut, 'by'>> }; left: Listed<ThreadRef & TextLeft> & { why: Record<string, number> }; copies_apart: Listed<ThreadRef & CopyApart> & { places: number; kinds: Record<string, number>; kinds_open: Record<string, number> } };
  /**
   * Messages `copies_joined` stored as the one text their readers are given: each with its kind and lengths, and in how many of its places the
   * words were put. `lines`: those of every text replaced; `lost`: how many of them stand nowhere now, always 0. `left`: cards that stay as they
   * are, with why, and how many messages of each are still in two copies.
   */
  copies?: { count: number; threads: number; open: number; places: number; kinds: Record<string, number>; lines: number; lost: number; characters: number; joined: Array<ThreadRef & CopyApart>; left: { count: number; why: Record<string, number>; threads: Array<ThreadRef & { why: CopiesLeft; lost?: number; messages: number }> } };
  /** Decisions `asks_filed` gave their message (`under`: the first post or his message it is under), on open threads; `left`: those that have none still, with why. */
  asks?: { put: Listed<ThreadRef & AskPut>; open: number; left: Listed<ThreadRef & { why: AskLeft }> & { why: Record<string, number> } };
  /**
   * Merges with a title `merges_said` found, the message each got (with the thread that came in; on open and on closed threads), and the messages that said
   * what a merge left open and got its mark. `named`: only a card's own words name it; `left`: threads that stay as they are, with why.
   */
  merges?: { found: number; written: Listed<ThreadRef & { reply: string; merged: string }>; open: number; closed: number; threads: number; characters: number; marked: Listed<ThreadRef & { reply: string; merged: string }>; named: number; left: Listed<ThreadRef & { why: NonNullable<MergesSaid['left']> }> };
  /**
   * What his words or his press marked read, unseen: put aside until later (`aside`), or come at most a minute before his act (`after`, `gap` in
   * seconds), each by id. `within`: how many came in the 10, 60 and 300 seconds before it, the shorter times in the longer.
   */
  read_unseen?: { aside: UnseenAt[]; after: UnseenAt[]; within: { s10: number; s60: number; s300: number } };
  /** Named by the same step: what an answer he typed in a decision's field did not mark read though his card had drawn it, and decisions stored as plain messages (thread-missed.ts). */
  typed_missed?: Array<ThreadRef & TypedMissed & { closed?: true }>;
  lost_decisions?: Array<ThreadRef & LostDecision & { closed?: true }>;
  /** What `follows_joined` counted on open cards: the 20 with the most Requests, and by id what to give `one_request` and what is left apart, with why. */
  follows_joined?: Omit<FollowsCount, 'would_end'> & { would_end_count: number; top: Array<ThreadRef & { requests: number; left: number }>; pairs: Array<ThreadRef & { keep: string; join: string }>; would_end: Array<ThreadRef & FollowsOn['would_end'][number]>; not_joined: Array<ThreadRef & FollowsOn['refused'][number]> };
  /** What `requests_untitled` counted on open cards, and where: all of it by id, for whoever writes the titles. */
  requests_untitled?: UntitledCounts & { /** The tasks they are on, and whether one can still write there: `open`, `finished`, `no_session` (none ever ran), `gone`. */ tasks: Array<{ node: string; state: WriterState; untitled: number; first_posts: number }>; where: { his: Array<ThreadRef & Untitled['his'][number]>; first_posts: Array<ThreadRef & { made_by: string }>; no_request: Array<ThreadRef & Untitled['loose'][number]> } };
  decision_pairs?: PairsReport;
  /** First posts' `copies` that `message_ids` gave the post's id; `unnamed`: other messages without one, which the next write of their card names. `left`: threads that stay as they are, with why. */
  ids?: { threads: number; copies: number; unnamed: number; left: Listed<ThreadRef & { why: NonNullable<IdsGiven['left']> }> };
  /** Cards whose waiting decision `ask_ids` gave an id, and those that stay with none, with why. */
  ask_ids?: { given: Listed<ThreadRef & { ask_id: string; was?: string }>; left: Listed<ThreadRef & { why: NonNullable<AskIdGiven['left']> }> };
  last_word_id?: LastReport;
  in_request?: RecordsReport;
  /** What this run was given to leave out: how many it named, and how many tasks and threads were passed by. */
  left_out?: { named: number; tasks: number; threads: number };
  /** What is gone of the decisions he settled, as this run looked for it (the dry run of `questions` alone), and what of it is put on its thread. */
  questions_lost?: QuestionsReport; questions?: QuestionsPut;
  /** Threads no reader takes: they stay as stored. */
  no_reader: Listed<ThreadRef>;
  /** Nodes the dry run did not count: not written. */
  skipped: Listed<string>;
}
/** What a step made by its name works from, kept beside the copies by its dry run for its write. By node, then thread. */
interface Given { lost?: LostOf; settle?: Record<string, Record<string, SettleItem[]>>; questions?: QuestionsOf; answered?: Record<string, Record<string, AnsweredItem[]>>; reword?: Record<string, Record<string, RewordItem[]>>; asks?: Record<string, Record<string, GivenItem[]>>; titles?: Record<string, Record<string, PostTitle[]>>; pairs?: Record<string, Record<string, PairItem[]>>; chat?: Record<string, Record<string, ChatAnswerFound[]>>; place?: Record<string, Record<string, PlaceItem[]>>; join?: Record<string, Record<string, JoinItem[]>> }
/** What each step works from, by node; none when the file holds nothing a step can use. */
const itsNodes = (g: Given): Record<string, unknown> | undefined => g.lost ?? g.settle ?? g.questions ?? g.answered ?? g.reword ?? g.asks ?? g.titles ?? g.pairs ?? g.chat ?? g.place ?? g.join;
/** Questions put on their threads, choices and his picks added to a question, by where they were read; those on an open thread, and each that is not put, with why. */
export interface QuestionsPut {
  asked: number; choices: number; picks: number; threads: number; by: Record<string, number>; asked_open: Array<MessageRef & { message: string }>;
  left: Listed<ThreadRef & { message?: string; reply?: string; why: LeftWhy }>; why: Record<string, number>;
}
/** Replies put back, by what they are to him and how that was told; those his to read on an open thread, all by id. */
export interface BackPut {
  replies: number; threads: number; mark: Record<PutMark, number>; by: Record<string, number>; closed: Record<PutMark, number>; /** An answer that came back as news, so the thread waits for what it waited for. */ as_news: number;
  unread_open: Array<MessageRef & { gone: string }>; acts: MessageRef[]; left: Array<MessageRef & { gone?: string; why: string; would?: string[] }>;
}
type Two = Listed<MessageRef & { why: string }> & { why: Record<string, number> };
export interface Twice { joined: Listed<MessageRef & { gone: string }>; joined_unread: number; stay_two: Two }
export interface StepCounts { joined: number; joined_unread: number; stay_two: number; why: Record<string, number> }
export interface BackReport {
  dry_run: boolean; at: string; ms: number; /** The step taken back, with those after it. */ step: ShapeStep; /** Only what that write did. */ written?: string; nodes: { all: number; taken_back: number; none: number };
  messages: { back: number; kept_as_now: number }; threads_gone_since: number; before: ShapeCounts; after: ShapeCounts;
  /** The way back as it is written down, of every node: how many copies have it, and how many got it now (made by the steps' code once more). */
  written_down: { nodes: number; copies: number; /** Nodes whose threads, copy or way back cannot be read. */ failed: string[] };
  /** Before anything is taken back: each message that is not as its copy and the way back say, with its node and why; those that may tell of a wrong way back first. */
  unlike: Listed<MessageRef & { what: Unlike }> & { nodes: string[]; what: Record<string, number> };
}

interface Worked { stored: unknown; hash: string; next: Rewritten; before: ShapeCounts; after: ShapeCounts; made: Array<{ at: ThreadRef; is: InShape }>; faults: NotAdding[]; wrote?: true; /** Threads left out. */ passed: number; /** The numbers it gave: the node's next ones start after them. */ marks?: NumberMarks }
/** Before each node: a server that stops, or hands its home over, writes no more of it; the next run goes on from there. */
export function notStopping(): void { if (homeWritesStopped()) throw new ShapeRefused(503, 'stopping', 'This server is stopping: run it again when it is back. What was written stays, and is not made twice.'); }
const threadsIn = (stored: unknown): Raw[] => { const t = (stored as { threads?: unknown } | null)?.threads; return Array.isArray(t) ? t as Raw[] : []; };
const idOf = (t: unknown): string => String((t as { id?: unknown } | null)?.id);
/** Each thread by its id, a second one of the same id by its turn too: a file may hold an id twice. */
function keyed(threads: readonly Raw[]): Array<[string, Raw]> {
  const seen = new Map<string, number>();
  return threads.map((t) => { const id = idOf(t), n = seen.get(id) ?? 0; seen.set(id, n + 1); return [n ? `${id} ${n}` : id, t]; });
}
/** `f` over each, the loop let go between them: a node of hundreds of threads never holds it for all. */
async function sliced<T>(xs: readonly T[], f: (x: T) => void): Promise<void> {
  let since = performance.now();
  for (const x of xs) {
    if (performance.now() - since > SLICE_MS) { await yieldLoopTurn(); since = performance.now(); }
    f(x);
  }
}
/** One stored thread as a reader takes it; none when it takes it not at all. */
const readBy = (read: StoredThreads['read'], t: unknown): OrgThread | undefined => { try { return read(t); } catch { return undefined; } };

/** What a run leaves out: tasks and threads by id, or by the beginning of one (8 characters at least), in any case. */
const inList = (skip: readonly string[] | undefined, id: string): boolean => !!skip?.some((s) => id.toLowerCase() === s || (s.length >= SKIP_MIN && id.toLowerCase().startsWith(s)));
export const SKIP_MIN = 8;
/**
 * The list a run is held to, each name as an id is written. One that is of no task, and of no card on a task the run reads, stops it before
 * anything is read by a step (2026-12-28): taken in silence, the card it was meant for was changed and named in the report.
 */
async function leaveOut(names: readonly string[] | undefined, every: readonly string[]): Promise<readonly string[] | undefined> {
  if (!names?.length) return undefined;
  const list = [...new Set(names.map((x) => x.trim().toLowerCase()))];
  let open = list.filter((s) => !s || !every.some((n) => inList([s], n)));
  for (const n of every) {
    if (!open.length) break;
    if (inList(list, n)) continue;
    notStopping();
    const ids = await storedThreads(n).then((x) => threadsIn(x.stored).map(idOf), () => []);
    open = open.filter((s) => !s || !ids.some((id) => inList([s], id)));
    await yieldLoopTurn();
  }
  if (open.length) throw new ShapeRefused(404, 'unknown_skip', `Nothing was written. Named to be left out, and found on no task and on no card of a task that is read: ${open.slice(0, LISTED).map((x) => x || '(empty)').join(', ')}. A card of a task that is left out whole needs no name of its own.`);
  return list;
}

/** What of a card is not as it was with the steps' change, by its name; none when all is. */
export type Holds = (kept: Raw, made: Raw, read: ReadBy, now: number) => string | undefined;
/** One node brought to today's shape, in memory: the stored threads, those that change put anew. null: its file or rows cannot be read. */
async function work(node: string, now: number, steps: readonly string[], given?: Given, skip?: readonly string[], holds?: Holds): Promise<Worked | null> {
  let is: StoredThreads;
  // Why is never told: a parser's own words can hold a piece of the text.
  try { is = await storedThreads(node); } catch { return null; }
  const threads: unknown[] = [], ids = new Set<string>();
  const out: Worked = { stored: is.stored, hash: hashOf(is.stored), next: { file: { ...(is.stored as object | null), threads }, ids }, before: NO_COUNTS, after: NO_COUNTS, made: [], faults: [], passed: 0 };
  const threadsNow = threadsIn(is.stored).filter((t) => !inList(skip, idOf(t))), its = { lost: given?.lost?.[node], settle: given?.settle?.[node], questions: given?.questions?.[node], answered: given?.answered?.[node], reword: given?.reword?.[node], asks: given?.asks?.[node], titles: given?.titles?.[node], pairs: given?.pairs?.[node], chat: given?.chat?.[node], place: given?.place?.[node], join: given?.join?.[node] };
  const on: OnNode = { named: namedOn(threadsNow), ...its, ...(its.lost || its.questions ? { there: new Set(threadsNow.filter(isRaw).flatMap((t) => storedReplies(t).map((r) => r.id)).filter((id) => id !== undefined)) } : {}) };
  if (steps.includes('old_texts') && threadsNow.some((t) => isRaw(t) && lacksNumbers(t))) {
    await loadNumberMarks(node);
    const all: Array<{ kept: Raw; t: OrgThread }> = [];
    await sliced(threadsIn(is.stored).filter(isRaw), (kept) => { const t = readBy(is.read, kept); if (t) all.push({ kept, t }); });
    const { made, marks } = numbersOf(all, node, numberMarksNow(node), now, (id) => inList(skip, id));
    on.numbers = made; out.marks = marks;
  }
  await sliced(threadsIn(is.stored), (kept) => {
    // An empty place in the list is nobody's: it stays.
    if (!isRaw(kept)) { threads.push(kept); return; }
    if (inList(skip, idOf(kept))) { threads.push(kept); out.passed++; return; }
    // A step asks for one stored card many times over, before its change and after.
    const cards = new WeakMap<object, { is: OrgThread | undefined }>(), read: ReadBy = (t) => {
      let card = cards.get(t as Raw);
      if (!card) { const c = readBy(is.read, t); cards.set(t as Raw, card = { is: c && named(c, undefined, true) }); }
      return card.is;
    };
    const at = { node, thread: idOf(kept) }, x = inShape(kept, read, now, steps, on);
    out.made.push({ at, is: x });
    if (x.changes) ids.add(at.thread);
    const not = x.changes ? holds?.(kept, x.made, read, now) : undefined;
    out.faults.push(...x.faults.map((f) => ({ ...at, ...f })), ...(not ? [{ ...at, what: not }] : []));
    out.before = added(out.before, x.before); out.after = added(out.after, x.after);
    // A message put on the card, or taken into another, may be the words it keeps outside one (which-message.ts).
    const stands = x.changes ? read(x.made) : undefined;
    threads.push(stands ? keptNamed(x.made, stands) : x.made);
  });
  await yieldLoopTurn();
  return out;
}

/** What each of `steps` left of the threads it changed. */
const stagesOf = (w: Pick<Worked, 'stored' | 'made'>, steps: readonly string[]): Stage[] => {
  const at = new Map(w.made.map(({ at: { thread } }) => [thread, true])), keys = keyed(threadsIn(w.stored)).filter(([, t]) => isRaw(t) && at.has(idOf(t))).map(([key]) => key);
  return steps.map((step) => ({ step, threads: Object.fromEntries(w.made.flatMap(({ is }, i) => is.stages.filter((s) => s.step === step).map(({ made, joined }) => [keys[i]!, { made, joined }]))) }));
};

/**
 * The node as stored, kept beside the store: the name of the copy, one that was there with the same text or a new one.
 * Its copies before are told by their length first. 2026-12-29: each was read, parsed and hashed whole on the event loop at
 * every write, 42 of 5.6 MB for one node, and all of Walnut stood still for half a second at a time.
 */
async function copied(node: string, stored: unknown, hash: string): Promise<string> {
  const text = JSON.stringify(stored), bytes = Buffer.byteLength(text);
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${node}.json` : `${node}.${n}.json`, file = path.join(dir(), name);
    // Any error but "no such file" stops the run: a copy that cannot be read just now is a copy, never written over.
    // Known by its text (thread-copies-file.ts), hashOf's of what it holds, for JSON.stringify's own is what is written.
    const there = await copyHash(file, bytes);
    if (there !== undefined && there !== hash) continue;
    if (there === undefined) {
      await writeCopy(file, text);
      if (await copyHash(file, bytes) !== hash) throw new Error(`The copy of ${node} does not read back as it was.`);
    }
    return name;
  }
}

/** What happens beside a node's write, in a test: a session that writes, a stop. */
let atWrite: ((side: 'before' | 'after', node: string) => Promise<void>) | null = null;
export const _atNodeWriteForTesting = (fn: typeof atWrite): void => { atWrite = fn; };

/** One node copied, written and read back; what it was and is, or why it was left as it is. */
async function writeOne(node: string, now: number, todo: readonly string[], given: Given | undefined, skip: readonly string[] | undefined, holds: Holds | undefined, noted: (copy: string) => Promise<void>): Promise<Worked | string> {
  for (let i = 0; i < TRIES; i++) {
    const w = await work(node, now, todo, given, skip, holds);
    if (!w) return UNREADABLE;
    // Only a node that will be written is copied: one this changes nothing on is its own way back. Until 2026-12-30
    // every node was, each run, and most copies were of nodes no step had touched.
    if (w.faults.length || !w.next.ids.size) return w;
    const name = await copied(node, w.stored, w.hash);
    await writeStages(dir(), name, w.hash, stagesOf(w, todo), STEPS);
    await noted(name);
    let moved = false;
    await atWrite?.('before', node);
    await rewriteThreads(node, (stored) => { moved = hashOf(stored) !== w.hash; return moved ? null : w.next; });
    await atWrite?.('after', node);
    if (moved) continue;
    if (w.marks) { advanceNumberMarks(node, w.marks); await keepNumberMarks(node, w.marks); }
    // Counted from the store again. A thread a session wrote on since is that write's: it was counted as this one left it.
    const { stored, read } = await storedThreads(node);
    const kept = new Map(keyed(threadsIn(stored)));
    w.after = NO_COUNTS;
    await sliced(keyed(threadsIn(w.next.file)), ([key, t]) => {
      if (!isRaw(t) || inList(skip, idOf(t))) return;
      const is = kept.get(key), asLeft = !!is && is.updatedAt === t.updatedAt;
      if (asLeft && !same(is, t)) w.faults.push({ node, thread: idOf(t), what: 'stored otherwise than written' });
      const left = asLeft ? is : t;
      w.after = added(w.after, countThread(left, readBy(read, left), now));
    });
    w.wrote = true;
    return w;
  }
  return 'it kept changing under its copy';
}
const UNREADABLE = 'its threads cannot be read';

let running: Promise<unknown> | null = null;
let last: object | null = null;
/** One at a time, a repair in a file of its own too (thread-swept-back.ts); `last` is kept for a caller whose wait ran out. */
export function alone<T extends object>(run: () => Promise<T>): Promise<T> {
  if (running) throw new ShapeRefused(409, 'running', 'A run is under way: GET /api/v1/org/threads-one-shape says when it is done.');
  const p = run().then((r) => { last = r; return r; }, (err: unknown) => { last = { failed: err instanceof Error ? err.message : String(err) }; throw err; }).finally(async () => { await foldRunNotes(dir()); running = null; });
  running = p.catch(() => undefined);
  return p;
}
/** Older copies packed, about `maxBytes` of them at a time, in both folders runs keep them in, never beside a run; null when one is under way. */
export async function packShapeCopies(maxBytes: number): Promise<Packed | null> {
  if (running) return null;
  const p = (async () => {
    const all: Packed = { packed: 0, from_bytes: 0, to_bytes: 0, left: 0, failed: [] };
    for (const folder of [BEFORE_DIR, COUNTED_DIR]) {
      const x = await packCopies(path.join(WALNUT_HOME, folder), maxBytes - all.from_bytes);
      all.packed += x.packed; all.from_bytes += x.from_bytes; all.to_bytes += x.to_bytes; all.left += x.left; all.failed.push(...x.failed);
    }
    return all;
  })().finally(() => { running = null; });
  running = p.catch(() => undefined);
  return p;
}
/** A run made of these, under the one lock, with its copies in `folder`: what it answers is all that is kept of it. */
export const onItsOwn = <T extends object>(folder: string, run: (its: { run: typeof shapeRun; back: typeof shapeBack; /** The tasks its folder has a copy of. */ nodes: () => Promise<string[]>; /** When each write that stands on a task was made, the last first. */ writes: (node: string) => Promise<string[]> }) => Promise<T>): Promise<T> => alone(async () => { place = folder; try { return await run({ run: shapeRun, back: shapeBack, writes: async (n) => writesOn((await readKept()).nodes[n]), nodes: async () => Object.keys((await readKept()).nodes) }); } finally { await foldRunNotes(dir()); place = BEFORE_DIR; } });
export const oneShapeState = (): { running: boolean; report: typeof last } => ({ running: !!running, report: last });

type ShapeRun = { dryRun?: boolean; dryRunAt?: string; nodes?: readonly string[]; by?: string; /** The steps up to this one alone; one made by name: that one alone. */ step?: ShapeStep; /** For the dry run of `settled`. */ settle?: readonly SettleItem[]; /** For the dry run of `answered_by`. */ answered?: readonly AnsweredItem[]; /** For the dry run of `reword`. */ reword?: readonly RewordItem[]; /** For the dry run of `question_given`. */ asks?: readonly GivenItem[]; /** For the dry run of `posts_titled`. */ titles?: readonly PostTitle[]; /** For the dry run of `one_of_two`. */ pairs?: readonly PairItem[]; /** For the dry run of `chat_answers`. */ chat?: readonly ChatAnswerItem[]; /** For the dry run of `placed`. */ place?: readonly PlaceItem[]; /** For the dry run of `one_request`. */ join?: readonly JoinItem[]; /** A repository of the data folder's paths, for the dry run of `merged_replies` or `questions` to read in place of the folder's own history. */ history?: string; /** These together, named steps too, in one write. */ steps?: readonly ShapeStep[]; /** Tasks and threads to leave out (inList); the write takes its dry run's. */ skip?: readonly string[]; /** When it is made; now, when none is given. */ now?: number; /** What must be the same on a card, asked before anything is written; a card it names something of is not adding up. */ holds?: Holds; /** Waited for before each task is written, once `holds` was asked of every card of it that will be. */ noted?: () => Promise<void> };
export const runOneShape = (o: ShapeRun = {}): Promise<ShapeReport> => alone(() => shapeRun(o));
async function shapeRun(o: ShapeRun): Promise<ShapeReport> {
  if (o.step && !stillMade(o.step)) throw new ShapeRefused(409, 'step_is_over', `The step ${o.step} is made no more: it can only be taken back.`);
  const asked = o.steps ?? (isByName(o.step) ? [o.step!] : STEPS.slice(0, o.step ? STEPS.indexOf(o.step) + 1 : undefined).filter((s) => stillMade(s) && !isByName(s)));
  const t0 = o.now ?? Date.now(), at = new Date(t0).toISOString(), kept = await readKept();
  const every = (await threadTaskIds()).sort(), skip = await leaveOut(o.dryRun ? o.skip : kept.dry?.skip, every), all = every.filter((n) => !inList(skip, n));
  if (!o.dryRun && o.skip && !same(await leaveOut(o.skip, every), skip)) throw dryRunFirst();
  let nodes = o.nodes?.length ? all.filter((n) => o.nodes!.includes(n)) : all;
  let skipped: string[] = [];
  const unknown = o.nodes?.filter((n) => !all.includes(n)) ?? [];
  if (unknown.length) throw new ShapeRefused(404, 'unknown_node', `No threads are kept for: ${unknown.slice(0, LISTED).join(', ')}`);
  const dry = kept.dry;
  const byName = asked.find(fromList);
  let given: Given | undefined, found: Pick<ShapeReport, 'lost' | 'questions_lost' | 'merged_words'> = {}, givenFile: string | undefined, nowhere: SettleItem[] = [], noThread: AnsweredItem[] = [], unworded: RewordItem[] = [], ungiven: GivenItem[] = [], unpaired: PairItem[] = [], unsaid: ChatAnswerItem[] = [], unplaced: PlaceItem[] = [], unjoined: JoinItem[] = [];
  if (o.dryRun && byName) {
    if (byName === 'settled') { const on = await onTheirNodes(o.settle ?? [], nodes, wordsAt, skip); given = { settle: on.by }; nowhere = on.nowhere; }
    else if (byName === 'answered_by') { const on = await onTheirNodes(o.answered ?? [], nodes, (_t, x) => x, skip); given = { answered: on.by }; noThread = on.nowhere; }
    else if (byName === 'reword') { const on = await onTheirNodes(o.reword ?? [], nodes, (_t, x) => x, skip); given = { reword: on.by }; unworded = on.nowhere; }
    else if (byName === 'posts_titled') { const on = await onTheirNodes(o.titles ?? [], nodes, (_t, x) => x, skip); given = { titles: on.by }; ungiven = on.nowhere.map(({ thread }) => ({ thread, reply: 'opener', ask: '' })); }
    else if (byName === 'question_given') { const on = await onTheirNodes(o.asks ?? [], nodes, (_t, x) => x, skip); given = { asks: on.by }; ungiven = on.nowhere; }
    else if (byName === 'one_of_two') { const on = await onTheirNodes(o.pairs ?? [], nodes, (_t, x) => x, skip); given = { pairs: on.by }; unpaired = on.nowhere; }
    else if (byName === 'chat_answers') { const on = await onTheirNodes(o.chat ?? [], nodes, (_t, x) => x, skip); given = { chat: await fromChats(on.by) }; unsaid = on.nowhere; }
    else if (byName === 'placed') { const on = await onTheirNodes(o.place ?? [], nodes, (_t, x) => x, skip); given = { place: on.by }; unplaced = on.nowhere; }
    else if (byName === 'one_request') { const on = await onTheirNodes(o.join ?? [], nodes, withTitles, skip); given = { join: on.by }; unjoined = on.nowhere; }
    else {
      const look = lookOn(kept, all, nodes, o.history);
      if (byName === 'merged_words_back') { const { nodes: _n, ...of } = look, w = await mergedWords({ ...of, ...(o.nodes ? { nodes } : {}), now: t0 }); found = { merged_words: w.report }; given = { lost: w.lost }; }
      else if (byName === 'questions') { const q = await lookForQuestions(look); found = { questions_lost: q.report }; given = { questions: q.questions }; }
      else { const l = await lookForLost(look); found = { lost: l.report }; given = { lost: l.lost }; }
    }
    givenFile = `${byName.replaceAll('_', '-')}.${at.replace(/[:.]/g, '-')}.json`;
    await fs.mkdir(dir(), { recursive: true });
    await writeTextFile(path.join(dir(), givenFile), JSON.stringify({ version: 1, at, ...given }), { durable: true });
    const its = itsNodes(given);
    // With no list `answered_by` only looks, on every node: for the answers that came too early, and his messages only their words settle.
    if (byName !== 'answered_by' || o.answered?.length) nodes = nodes.filter((n) => its?.[n]);
  }
  if (!o.dryRun) {
    if (!dry || !follows(o.dryRunAt, dry.at, t0) || !same(dry.steps, asked)) throw dryRunFirst();
    if (byName) {
      const file = dry.given ? await readJsonFile<(Given & { at?: string }) | null>(path.join(dir(), dry.given), null, { readErrors: 'throw' }) : null;
      if (file?.at !== dry.at || !itsNodes(file)) throw dryRunFirst();
      given = file;
      if (!o.nodes?.length) nodes = nodes.filter((n) => dry.nodes[n]);
    }
    // Only what its numbers were read of: a dry run of one node allows no write of another.
    skipped = nodes.filter((n) => !dry.nodes[n]);
    nodes = nodes.filter((n) => dry.nodes[n]);
    // The same text must count the same, or what the numbers said is not what would be written.
    for (const n of nodes) {
      const was = dry.nodes[n]!;
      const w = await work(n, Date.parse(dry.at), [], undefined, skip);
      if (w && w.hash === was.hash && COUNTED.some((k) => w.before[k] !== was.before[k])) throw new ShapeRefused(409, 'counts_moved', `The numbers of ${n} moved with nothing written on it: nothing was written. Make a new dry run.`);
    }
  }
  const out: ShapeReport = { dry_run: !!o.dryRun, at, ms: 0, backup: BEFORE_DIR, steps: [...asked], nodes: { all: nodes.length, to_write: 0, written: 0, done_before: 0, refused: 0, skipped: skipped.length }, refused_nodes: [], unlike_nodes: [], unnumbered_nodes: [], status_otherwise: { ...listed([]), what: {} }, into_request: { ...listed([]), what: {} }, before: NO_COUNTS, after: NO_COUNTS, not_adding_up: listed([]), no_reader: listed([]), skipped: listed(skipped),
    joined: listed([]), joined_unread: listed([]), stay_two: { ...listed([]), why: {} }, his_between: listed([]), short_after_long: listed([]), twice: { words: noTwice(), questions: noTwice() }, said_twice: 0, by_step: {} };
  let passed = 0;
  const noReader: ThreadRef[] = [], threads: Worked['made'] = [], faults: NotAdding[] = [];
  const counted: NonNullable<Kept['dry']>['nodes'] = {};
  for (const n of nodes) {
    notStopping();
    const done = kept.nodes[n];
    // Taken back, a node begins anew: its copies stay on the disk, and are no longer its way back.
    const again = done && !done.undone ? done : undefined, copies = [...(again?.copies ?? [])];
    const made = Object.fromEntries(copies.map((c) => [c, madeOn(again!, c)]));
    const had = again?.steps ?? [], todo = asked.filter((s) => isByName(s) || !had.includes(s));
    const over = !todo.length;
    const w = over || o.dryRun ? await work(n, t0, todo, given, skip, o.holds) : await writeOne(n, t0, todo, given, skip, o.holds, async (c) => {
      await o.noted?.();
      if (copies.includes(c) && made[c]?.at === at) return;
      if (!copies.includes(c)) copies.push(c);
      // A copy an earlier step changed nothing on is this one's too: both are made on it again.
      made[c] = { steps: [...new Set([...(made[c]?.steps ?? []), ...todo])], at };
      // Before the write, so a run cut short between the two leaves the way back known.
      kept.nodes[n] = { at, steps: [...had], copies, made };
      await keepNode(kept, n);
    });
    if (!w || typeof w === 'string') { out.nodes.refused++; out.refused_nodes.push(n); faults.push({ node: n, what: w || UNREADABLE }); continue; }
    passed += w.passed;
    noReader.push(...w.made.filter((x) => !x.is.read).map((x) => x.at));
    counted[n] = { hash: w.hash, before: w.before };
    out.before = added(out.before, w.before);
    // Done once: words an older server or phone wrote since are read right as they are.
    if (over) { out.nodes.done_before++; out.after = added(out.after, w.before); continue; }
    faults.push(...w.faults);
    if (w.faults.length && w.wrote) out.unlike_nodes.push(n);
    if (w.faults.length && !w.wrote) { out.nodes.refused++; out.refused_nodes.push(n); out.after = added(out.after, w.before); continue; }
    out.after = added(out.after, w.after);
    threads.push(...w.made);
    if (w.made.some(({ is }) => is.waits)) out.unnumbered_nodes.push(n);
    if (w.next.ids.size) out.nodes.to_write++;
    if (o.dryRun) continue;
    if (w.next.ids.size) out.nodes.written++;
    kept.nodes[n] = { at, steps: [...new Set([...had, ...asked])], copies, made };
    delete kept.taken;
    await keepNode(kept, n);
  }
  if (o.dryRun) { await fs.mkdir(dir(), { recursive: true }); await keep({ ...kept, dry: { at, steps: asked, ...(skip ? { skip } : {}), nodes: counted, ...(givenFile ? { given: givenFile } : {}) } }); }
  tell(out, threads);
  Object.assign(out, found);
  const otherwise = threads.flatMap(({ at: on, is }) => (is.otherwise ?? []).map(({ step, what }) => ({ ...on, step, what })));
  out.status_otherwise = { ...listed(otherwise.map(({ what, ...x }) => ({ ...x, what: what.join(', ') }))), what: countOf(otherwise.flatMap((x) => x.what)) };
  const into = threads.flatMap(({ at: on, is }) => (is.into ?? []).map((x) => ({ ...on, ...x })));
  out.into_request = { ...listed(into), what: countOf(into.map((x) => x.what)) };
  if (byName === 'merged_replies' || byName === 'merged_words_back') out.back = putIn(threads);
  if (byName === 'settled') out.settled = settledOf(threads, nowhere);
  if (byName === 'questions') out.questions = questionsPut(threads);
  if (byName === 'answered_by') out.answered_by = answeredOf(threads, noThread);
  if (byName === 'posts_titled') {
    out.posts_titled = {
      titled: threads.flatMap(({ at: on, is }) => (is.titled?.done ? [on] : [])),
      refused: [...ungiven.map(({ thread }) => ({ thread, why: 'no_thread' })), ...threads.flatMap(({ at: on, is }) => (is.titled?.refused ?? []).map((x) => ({ ...on, ...x })))],
    };
  }
  if (byName === 'question_given') {
    out.given = {
      stored: threads.flatMap(({ at: on, is }) => (is.given?.done ?? []).map((x) => ({ ...on, ...x }))),
      refused: [...ungiven.map(({ thread, reply }) => ({ thread, reply, why: 'no_thread' })), ...threads.flatMap(({ at: on, is }) => (is.given?.refused ?? []).map((x) => ({ ...on, ...x })))],
    };
  }
  if (byName === 'reword') {
    out.reword = {
      changed: threads.flatMap(({ at: on, is }) => (is.reworded?.done ?? []).map((x) => ({ ...on, ...x }))),
      refused: [...unworded.map(({ thread, reply }) => ({ thread, reply, why: 'no_thread' })), ...threads.flatMap(({ at: on, is }) => (is.reworded?.refused ?? []).map((x) => ({ ...on, ...x })))],
    };
  }
  if (byName === 'one_of_two') {
    out.one_of_two = {
      made_one: threads.flatMap(({ at: on, is }) => (is.paired?.done ?? []).map((x) => ({ ...on, ...x }))),
      refused: [...unpaired.map((x) => ({ ...x, why: 'no_thread' })), ...threads.flatMap(({ at: on, is }) => (is.paired?.refused ?? []).map((x) => ({ ...on, ...x })))],
    };
  }
  if (byName === 'chat_answers') {
    out.chat_answers = {
      filed: threads.flatMap(({ at: on, is }) => (is.chat?.filed ?? []).map((x) => ({ ...on, ...x }))),
      refused: [...unsaid.map((x) => ({ ...x, why: 'no_thread' })), ...threads.flatMap(({ at: on, is }) => (is.chat?.refused ?? []).map((x) => ({ ...on, ...x })))],
    };
  }
  if (byName === 'placed') {
    const of = <T,>(f: (p: NonNullable<InShape['placed']>) => readonly T[]) => threads.flatMap(({ at: on, is }) => (is.placed ? f(is.placed).map((x) => ({ ...on, ...x })) : []));
    out.placed = {
      moved: of((p) => p.done), waits_again: of((p) => p.waits_again.map((message) => ({ message }))), waits_no_more: of((p) => p.waits_no_more.map((message) => ({ message }))),
      copies: threads.reduce((n, { is }) => n + (is.placed?.copies ?? 0), 0), refused: [...unplaced.map((x) => ({ ...x, why: 'no_thread' })), ...of((p) => p.refused)],
    };
  }
  if (byName === 'one_request') {
    out.one_request = {
      joined: threads.flatMap(({ at: on, is }) => (is.requests?.done ?? []).map((x) => ({ ...on, ...x }))), waits_no_more: threads.flatMap(({ at: on, is }) => (is.requests?.waits_no_more ?? []).map((message) => ({ ...on, message }))),
      refused: [...unjoined.map(({ thread, keep: a, join: b }) => ({ thread, keep: a, join: b, why: 'no_thread' })), ...threads.flatMap(({ at: on, is }) => (is.requests?.refused ?? []).map((x) => ({ ...on, ...x })))],
    };
  }
  if (asked.includes('earlier_notes')) {
    const its = threads.flatMap(({ at: on, is }) => (is.notes ? [{ on, ...is.notes }] : [])), cut = its.flatMap(({ on, cut: xs }) => xs.map((x) => ({ ...on, ...x })));
    out.notes = {
      cut: listed(cut.map(({ unread: _u, ...x }) => x)), unread: cut.filter((x) => x.unread).length, threads: its.filter((x) => x.cut.length).length,
      left: listed(its.flatMap(({ on, left }) => left.map((reply) => ({ ...on, reply })))), left_unread: listed(its.flatMap(({ on, unread }) => unread.map((reply) => ({ ...on, reply })))),
    };
  }
  if (asked.includes('summary_reply')) {
    const put = threads.flatMap(({ at: on, is }) => (is.summary?.put ? [{ on, ...is.summary.put }] : [])), unread = put.filter((x) => x.unread);
    out.summaries = {
      put: listed(put.map(({ on, reply }) => ({ ...on, reply }))), unread: unread.filter((x) => x.open).length, unread_closed: unread.filter((x) => !x.open).length,
      open: put.filter((x) => x.open).length, closed: put.filter((x) => !x.open).length,
      left: listed(threads.flatMap(({ at: on, is }) => (is.summary?.left ? [{ ...on, why: is.summary.left }] : []))),
    };
  }
  if (asked.includes('old_texts')) out.texts = textsOf(threads);
  if (asked.includes('copies_joined')) out.copies = copiesOf(threads);
  if (asked.includes('asks_filed')) out.asks = asksOf(threads);
  if (asked.includes('merges_said')) out.merges = mergesOf(threads);
  if (asked.includes('read_unseen')) { out.read_unseen = unseenOf(threads); out.typed_missed = missedOf(threads, 'typed'); out.lost_decisions = missedOf(threads, 'lost'); }
  if (asked.includes('follows_joined')) out.follows_joined = followsOf(threads);
  if (asked.includes('requests_untitled')) out.requests_untitled = await untitledOf(threads);
  if (asked.includes('decision_pairs')) out.decision_pairs = pairsReportOf(threads);
  if (asked.includes('message_ids')) out.ids = idsOf(threads);
  if (asked.includes('ask_ids')) out.ask_ids = askIdsOf(threads);
  if (asked.includes('last_word_id')) out.last_word_id = lastReportOf(threads);
  if (asked.includes('in_request')) out.in_request = recordsReportOf(threads);
  if (skip) out.left_out = { named: skip.length, tasks: every.length - all.length, threads: passed };
  if (asked.includes('asked_time')) out.timed = threads.flatMap(({ at: on, is }) => (is.timed ? [{ reply: is.timed, ...on }] : []));
  out.not_adding_up = listed(faults); out.no_reader = listed(noReader); out.ms = Date.now() - t0;
  log.task.info('org threads: brought to one shape', { by: o.by, dryRun: out.dry_run, ...out.nodes, joined: out.joined.count, notAdding: faults.length, ms: out.ms });
  return out;
}

/** The list by the node and thread each is on now, each item as `f` keeps it; `nowhere`: those of a thread no node has. */
async function onTheirNodes<T extends { thread: string }>(list: readonly T[], nodes: readonly string[], f: (t: Raw, x: T) => T, skip?: readonly string[]): Promise<{ by: Record<string, Record<string, T[]>>; nowhere: T[] }> {
  const left = new Map<string, T[]>(), by: Record<string, Record<string, T[]>> = {};
  for (const x of list) left.set(x.thread, [...(left.get(x.thread) ?? []), x]);
  for (const n of nodes) {
    if (!left.size) break;
    notStopping();
    let threads: Raw[];
    try { threads = threadsIn((await storedThreads(n)).stored); } catch { continue; }
    for (const t of threads) {
      const its = isRaw(t) && !isRaw(t.mergedInto) && !isRaw(t.movedTo) && !inList(skip, idOf(t)) ? left.get(idOf(t)) : undefined;
      if (its) { (by[n] ??= {})[idOf(t)] = its.map((x) => f(t, x)); left.delete(idOf(t)); }
    }
    await yieldLoopTurn();
  }
  return { by, nowhere: [...left.values()].flat() };
}

/** The chat's words for each message of the list, read one after another. */
async function fromChats(by: Record<string, Record<string, ChatAnswerItem[]>>): Promise<Record<string, Record<string, ChatAnswerFound[]>>> {
  const out: Record<string, Record<string, ChatAnswerFound[]>> = {};
  for (const [node, its] of Object.entries(by)) {
    const threads = new Map(threadsIn((await storedThreads(node)).stored).filter(isRaw).map((t) => [idOf(t), t]));
    for (const [id, items] of Object.entries(its)) for (const x of items) { notStopping(); ((out[node] ??= {})[id] ??= []).push(await chatAnswerFor(threads.get(id) ?? {}, x)); }
  }
  return out;
}

/** What became of the list on these threads. */
const settledOf = (threads: Worked['made'], nowhere: readonly SettleItem[]): NonNullable<ShapeReport['settled']> => ({
  marked: threads.flatMap(({ at, is }) => (is.settled?.marked ?? []).map((reply) => ({ reply, ...at }))),
  folded: threads.flatMap(({ at, is }) => (is.settled?.joined ?? []).map((j) => ({ reply: j.into, gone: j.gone, ...at }))),
  unread: threads.flatMap(({ at, is }) => (is.settled?.unread ?? []).map((reply) => ({ reply, ...at }))),
  asks: threads.flatMap(({ at, is }) => (is.settled?.asks ?? []).map((reply) => ({ reply, ...at }))),
  refused: [...nowhere.map((x) => ({ thread: x.thread, reply: x.reply, why: 'no_thread' })), ...threads.flatMap(({ at, is }) => (is.settled?.refused ?? []).map((x) => ({ ...at, ...x })))],
});

/** What became of the list of his messages on these threads. */
function answeredOf(threads: Worked['made'], nowhere: readonly AnsweredItem[]): NonNullable<ShapeReport['answered_by']> {
  const all = threads.flatMap(({ at, is }) => (is.answered?.done ?? []).map((x) => ({ ...x, ...at }))), done = all.filter((x) => !x.did_ask && !x.not_by);
  return {
    answers: done.flatMap(({ reply, ...x }) => (reply === undefined ? [] : [{ ...x, reply }])), no_answer: done.filter((x) => x.reply === undefined),
    did_ask: all.flatMap(({ did_ask, ...x }) => (did_ask ? [x] : [])), not_by: all.flatMap(({ not_by, ...x }) => (not_by ? [x] : [])),
    early: listed(threads.flatMap(({ at, is }) => (is.early ?? []).map((x) => ({ ...at, ...x, ...(isRaw(is.made.closed) ? { closed: true as const } : {}) })))),
    refused: [...nowhere.map((x) => ({ ...x, why: 'no_thread' })), ...threads.flatMap(({ at, is }) => (is.answered?.refused ?? []).map((x) => ({ ...at, ...x })))],
  };
}

/** The texts of these threads that got a message, and those that have none still. */
export function textsOf(threads: ReadonlyArray<{ at: ThreadRef; is: Pick<InShape, 'texts' | 'apart' | 'made'> }>): NonNullable<ShapeReport['texts']> {
  const put = threads.flatMap(({ at, is }) => (is.texts?.put ?? []).map((x) => ({ ...at, ...x }))), left = threads.flatMap(({ at, is }) => (is.texts?.left ?? []).map((x) => ({ ...at, ...x }))), count = (f: (x: (typeof put)[number]) => boolean): number => put.filter(f).length;
  const noMark = (open: boolean) => put.flatMap(({ node, thread, reply, by, ...x }) => (by && by !== 'his' && x.open === open ? [{ node, thread, reply, by }] : []));
  const apart = threads.flatMap(({ at, is }) => (is.apart ?? []).map((x) => ({ ...x, ...at, open: !isRaw(is.made.closed) })));
  return {
    numbered: threads.filter(({ is }) => is.texts?.numbered).length, unnumbered: threads.filter(({ is }) => is.texts?.unnumbered).length, decisions: threads.filter(({ is }) => is.texts?.asked).length,
    put: listed(put.map(({ node, thread, reply, under, characters, by }) => ({ node, thread, reply, under, characters, ...(by ? { by } : {}) }))), first_posts: count((x) => x.under === 'opener'), answers: count((x) => x.under !== 'opener' && x.by !== 'his'),
    his_words: listed(put.filter((x) => x.by === 'his').map(({ node, thread, reply, open, characters }) => ({ node, thread, reply, open, characters }))), his_words_left: listed(left.filter((x) => x.under === 'summary')),
    unread: count((x) => x.unread && x.open), unread_closed: count((x) => x.unread && !x.open), open: count((x) => x.open), closed: count((x) => !x.open), by: countOf(put.flatMap((x) => x.by ?? [])), no_mark: { open: noMark(true), closed: noMark(false) },
    left: { ...listed(left), why: whyOf(left) },
    copies_apart: { ...listed(apart.map(({ open: _open, ...x }) => x)), places: apart.reduce((n, x) => n + x.places, 0), kinds: countOf(apart.map((x) => x.kind)), kinds_open: countOf(apart.filter((x) => x.open).map((x) => x.kind)) },
  };
}

/** The decisions of these threads that got their message. */
function asksOf(threads: Worked['made']): NonNullable<ShapeReport['asks']> {
  const put = threads.flatMap(({ at, is }) => (is.asked?.put ? [{ ...at, ...is.asked.put }] : [])), left = threads.flatMap(({ at, is }) => (is.asked?.left ? [{ ...at, why: is.asked.left }] : []));
  return { put: listed(put), open: threads.filter(({ is }) => is.asked?.put && !isRaw(is.made.closed)).length, left: { ...listed(left), why: whyOf(left) } };
}

/** The first posts' copies of these threads that got an id, and the messages that have none. */
function idsOf(threads: Worked['made']): NonNullable<ShapeReport['ids']> {
  const its = threads.flatMap(({ at, is }) => (is.ids ? [{ at, i: is.ids }] : [])), given = its.filter(({ i }) => i.copies);
  return { threads: given.length, copies: given.reduce((n, { i }) => n + i.copies, 0), unnamed: its.reduce((n, { i }) => n + i.unnamed, 0), left: listed(its.flatMap(({ at, i }) => (i.left ? [{ ...at, why: i.left }] : []))) };
}

/** The cards whose decision got an id, and those that need one and stay. */
function askIdsOf(threads: Worked['made']): NonNullable<ShapeReport['ask_ids']> {
  const its = threads.flatMap(({ at, is }) => (is.askIds?.id || is.askIds?.left ? [{ at, a: is.askIds }] : []));
  return { given: listed(its.flatMap(({ at, a }) => (a.left ? [] : [{ ...at, ask_id: a.id!, ...(a.was ? { was: a.was } : {}) }]))), left: listed(its.flatMap(({ at, a }) => (a.left ? [{ ...at, why: a.left }] : []))) };
}

/** What `merges_said` wrote on these threads. */
function mergesOf(threads: Worked['made']): NonNullable<ShapeReport['merges']> {
  const its = threads.flatMap(({ at, is }) => (is.merges ? [{ at, m: is.merges, open: !isRaw(is.made.closed) }] : [])), sum = (xs: typeof its, f: (m: MergesSaid) => number): number => xs.reduce((n, x) => n + f(x.m), 0);
  const list = (f: (m: MergesSaid) => MergesSaid['put']) => listed(its.flatMap(({ at, m }) => f(m).map((x) => ({ ...at, ...x }))));
  return {
    found: sum(its, (m) => m.found), written: list((m) => m.put), open: sum(its.filter((x) => x.open), (m) => m.put.length), closed: sum(its.filter((x) => !x.open), (m) => m.put.length),
    threads: its.filter((x) => x.m.put.length).length, characters: sum(its, (m) => m.characters), marked: list((m) => m.marked), named: sum(its, (m) => m.named),
    left: listed(its.flatMap(({ at, m }) => (m.left ? [{ ...at, why: m.left }] : []))),
  };
}

const missedOf = <K extends keyof Missed>(threads: Worked['made'], k: K): Array<ThreadRef & Missed[K][number] & { closed?: true }> =>
  threads.flatMap(({ at, is }) => ((is.missed?.[k] ?? []) as Array<Missed[K][number]>).map((x) => ({ ...at, ...x, ...(isRaw(is.made.closed) ? { closed: true as const } : {}) })));

/** What `read_unseen` found on these threads: every one to be given back by name, so none is cut from the list. */
function unseenOf(threads: Worked['made']): NonNullable<ShapeReport['read_unseen']> {
  const all = (k: 'aside' | 'after') => threads.flatMap(({ at, is }) => (is.unseen?.[k] ?? []).map((x) => ({ ...at, ...x, ...(isRaw(is.made.closed) ? { closed: true as const } : {}) })));
  const after = all('after'), upTo = (s: number) => after.filter((x) => x.gap <= s);
  return { aside: all('aside'), after: upTo(BANDS[1]), within: { s10: upTo(BANDS[0]).length, s60: upTo(BANDS[1]).length, s300: after.length } };
}

/** What `follows_joined` found on these threads. */
function followsOf(threads: Worked['made']): NonNullable<ShapeReport['follows_joined']> {
  const its = threads.flatMap(({ at, is }) => (is.follows ? [{ at, f: is.follows }] : [])), { would_end, ...counts } = followsCounts(its.map((x) => x.f));
  return {
    ...counts, would_end_count: would_end,
    top: [...its].sort((a, b) => b.f.requests - a.f.requests).slice(0, 20).map(({ at, f }) => ({ ...at, requests: f.requests, left: f.left })),
    pairs: its.flatMap(({ at, f }) => f.pairs.map((x) => ({ ...at, ...x }))), would_end: its.flatMap(({ at, f }) => f.would_end.map((x) => ({ ...at, ...x }))), not_joined: its.flatMap(({ at, f }) => f.refused.map((x) => ({ ...at, ...x }))),
  };
}

/** What `requests_untitled` found on these threads. */
async function untitledOf(threads: Worked['made']): Promise<NonNullable<ShapeReport['requests_untitled']>> {
  const its = threads.flatMap(({ at, is }) => (is.untitled ? [{ at, u: is.untitled }] : [])), nodes = [...new Set(its.flatMap(({ at, u }) => (u.first || u.his.length ? [at.node] : [])))];
  const { listTasksByIds } = await import('../task-manager.js'), tasks = new Map((await listTasksByIds(nodes)).map((t) => [t.id, t]));
  const on = (node: string) => its.filter((x) => x.at.node === node).map((x) => x.u);
  return {
    ...untitledCounts(its.map((x) => x.u)),
    tasks: nodes.map((node) => ({ node, state: writerState(tasks.get(node)), untitled: on(node).reduce((n, u) => n + u.his.length, 0), first_posts: on(node).filter((u) => u.first).length })),
    where: {
      his: its.flatMap(({ at, u }) => u.his.map((x) => ({ ...at, ...x }))), first_posts: its.flatMap(({ at, u }) => (u.first ? [{ ...at, made_by: u.first }] : [])),
      no_request: its.flatMap(({ at, u }) => u.loose.map((x) => ({ ...at, ...x }))),
    },
  };
}

/** What `copies_joined` made one text of on these threads. */
function copiesOf(threads: Worked['made']): NonNullable<ShapeReport['copies']> {
  const its = threads.flatMap(({ at, is }) => (is.copies ? [{ at, c: is.copies, open: !isRaw(is.made.closed) }] : [])), done = its.filter((x) => x.c.joined.length), left = its.filter((x) => x.c.left), sum = (f: (c: (typeof its)[number]['c']) => number): number => done.reduce((n, x) => n + f(x.c), 0);
  const joined = done.flatMap(({ at, c }) => c.joined.map((x) => ({ ...x, ...at })));
  return {
    count: joined.length, threads: done.length, open: done.filter((x) => x.open).reduce((n, x) => n + x.c.joined.length, 0), places: joined.reduce((n, x) => n + x.places, 0), kinds: countOf(joined.map((x) => x.kind)), lines: sum((c) => c.lines), lost: sum((c) => c.lost), characters: sum((c) => c.characters), joined,
    left: { count: left.length, why: countOf(left.map((x) => x.c.left!)), threads: left.map(({ at, c }) => ({ ...at, why: c.left!, ...(c.lost ? { lost: c.lost } : {}), messages: c.apart ?? 0 })) },
  };
}

/** What came back of his decisions on these threads. */
function questionsPut(threads: Worked['made']): QuestionsPut {
  const each = threads.flatMap(({ at, is }) => (is.questions ? [{ at, q: is.questions, closed: isRaw(is.made.closed) }] : [])), count = countOf;
  const left = each.flatMap(({ at, q }) => q.left.map((x) => ({ ...at, ...x })));
  return {
    asked: each.reduce((n, { q }) => n + q.put.length, 0), choices: each.reduce((n, { q }) => n + q.filled.length, 0), picks: each.reduce((n, { q }) => n + q.picked.length, 0), threads: each.filter(({ q }) => q.put.length || q.filled.length || q.picked.length).length,
    by: count(each.flatMap(({ q }) => [...q.put, ...q.filled, ...q.picked].map((x) => x.source))),
    asked_open: each.filter((x) => !x.closed).flatMap(({ at, q }) => q.put.map(({ reply, message }) => ({ reply, message, ...at }))), left: listed(left), why: count(left.map((x) => x.why)),
  };
}

/** What was put back on these threads. */
function putIn(threads: Worked['made']): BackPut {
  const none = (): Record<PutMark, number> => ({ unread: 0, read: 0, told: 0 }), out: BackPut = { replies: 0, threads: 0, mark: none(), by: {}, closed: none(), as_news: 0, unread_open: [], acts: [], left: [] };
  for (const { at, is } of threads) {
    const b: PutBack | undefined = is.back, closed = isRaw(is.made.closed);
    if (!b) continue;
    if (b.put.length || b.acts.length) out.threads++;
    for (const { reply, gone, mark, by, as_news } of b.put) {
      out.replies++; out.mark[mark]++; out.by[by] = (out.by[by] ?? 0) + 1; if (as_news) out.as_news++;
      if (closed) out.closed[mark]++; else if (mark === 'unread') out.unread_open.push({ ...at, reply, gone });
    }
    out.acts.push(...b.acts.map((reply) => ({ ...at, reply }))); out.left.push(...b.left.map((x) => ({ ...at, ...x })));
  }
  return out;
}

const countOf = (xs: readonly string[]): Record<string, number> => xs.reduce<Record<string, number>>((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {});
const whyOf = (xs: ReadonlyArray<{ why: string }>): Record<string, number> => countOf(xs.map((x) => x.why));
const listedTwo = (two: ReadonlyArray<MessageRef & { why: string }>): Two => ({ ...listed(two), why: whyOf(two) });
const noTwice = (): Twice => ({ joined: listed([]), joined_unread: 0, stay_two: listedTwo([]) });
/** What the change made of these threads, by message. */
function tell(out: ShapeReport, threads: Worked['made']): void {
  const each = <T extends object>(f: (x: InShape) => ReadonlyArray<string | ({ reply: string } & T)>): Array<MessageRef & T> => threads.flatMap(({ at, is }) => f(is).map((r) => ({ ...at, ...(typeof r === 'string' ? { reply: r } : r) }) as MessageRef & T));
  const joined = each<{ gone: string }>((x) => x.joined.map((j) => ({ reply: j.into, gone: j.gone }))), two = each<{ why: string }>((x) => x.two.map(({ reply, why }) => ({ reply, why })));
  out.joined = listed(joined); out.joined_unread = listed(each((x) => x.joined.filter((j) => j.unread).map((j) => j.into)));
  out.stay_two = listedTwo(two);
  const stayed = (why: string) => listed(each((x) => x.two.filter((w) => w.why === why).map((w) => w.reply)));
  out.his_between = stayed('his_between'); out.short_after_long = stayed('short_after_long');
  const twice = (question: boolean): Twice => {
    const of = <T extends { question?: true }>(xs: readonly T[] | undefined): T[] => (xs ?? []).filter((x) => !!x.question === question);
    const once = (x: InShape) => x.by.find(([step]) => step === 'said_once')?.[1];
    return {
      joined: listed(each<{ gone: string }>((x) => of(once(x)?.joined).map((j) => ({ reply: j.into, gone: j.gone })))),
      joined_unread: threads.reduce((n, x) => n + of(once(x.is)?.joined).filter((j) => j.unread).length, 0),
      stay_two: listedTwo(each<{ why: string }>((x) => of(once(x)?.two).map(({ reply, why }) => ({ reply, why })))),
    };
  };
  out.twice = { words: twice(false), questions: twice(true) };
  out.said_twice = threads.reduce((n, x) => n + x.is.twice, 0);
  for (const { is } of threads) for (const [step, w] of is.by) {
    const n = out.by_step[step] ??= { joined: 0, joined_unread: 0, stay_two: 0, why: {} };
    n.joined += w.joined.length; n.joined_unread += w.joined.filter((j) => j.unread).length; n.stay_two += w.two.length;
    for (const t of w.two) n.why[t.why] = (n.why[t.why] ?? 0) + 1;
  }
}

/** One copy with its way back: its threads by key, and what each step did to one. */
interface Back { threads: Map<string, Raw>; undos: (key: string) => Undo[] }
/**
 * The way back of every copy a run still may be taken back to, as it was written down when the steps were made: no step is
 * made again to know it. A node whose copy or way back cannot be read is named, and stops only its own way back.
 */
async function writtenDown(kept: Kept): Promise<{ counts: BackReport['written_down']; nodes: string[]; of: (node: string, name: string) => Promise<Back> }> {
  const counts: BackReport['written_down'] = { nodes: 0, copies: 0, failed: [] }, nodes: string[] = [];
  // Known by its bytes, never parsed for it: a text that is another one, or cut short, is not the one written down.
  const stagesAt = async (node: string, name: string, hash?: string | null): Promise<Stage[]> => {
    hash ??= await copyHash(path.join(dir(), name));
    if (!hash) throw new Error(`The copy ${name} cannot be read: ${node} is as it was.`);
    const stages = await readStages(dir(), name, hash), not = madeOn(kept.nodes[node]!, name).steps.filter((s) => !stages?.some((x) => x.step === s));
    if (!stages || not.length) throw new ShapeRefused(409, 'not_written_down', `What ${not.join(', ')} made of the copy ${name} is not written down: ${node} is as it was.`);
    return stages;
  };
  for (const [node, d] of Object.entries(kept.nodes)) {
    if (d.undone || !d.copies.length) continue;
    notStopping();
    try { for (const name of d.copies) { await stagesAt(node, name); counts.copies++; await yieldLoopTurn(); } } catch { counts.failed.push(node); continue; }
    counts.nodes++; nodes.push(node);
  }
  return { counts, nodes, of: async (node, name) => {
    // A step taken back is in the file still: the next step on the same copy was made on the copy, not on what that one left.
    // So was a step made by its name: when an earlier one stands on the same copy, its change was gone from the text again.
    // The bytes the way back is known by are the ones that are parsed.
    const bytes = await readCopy(path.join(dir(), name));
    if (!bytes) throw new Error(`The copy ${name} cannot be read: ${node} is as it was.`);
    const stages = await stagesAt(node, name, crypto.createHash('sha256').update(bytes).digest('hex')), { steps } = madeOn(kept.nodes[node]!, name);
    await yieldLoopTurn();
    const stored = JSON.parse(bytes.toString('utf8')) as unknown;
    if (!threadsIn(stored).length) throw new Error(`The copy ${name} cannot be read: ${node} is as it was.`);
    const threads = new Map(keyed(threadsIn(stored)).filter(([, t]) => isRaw(t)));
    return { threads, undos: (key) => { 
      const t = threads.get(key), its = stages.filter((s) => steps.includes(s.step));
      return t ? [undosOf(t, key, its.filter((s) => !isByName(s.step))), ...its.filter((s) => isByName(s.step)).map((s) => undosOf(t, key, [s]))].flat() : [];
    } };
  } };
}

/**
 * Those nodes (`all`: every one written) with what a step did taken back, and what the steps after it did: they are then as
 * that step found them, what an earlier step made still made. `step` not named: the last one that stands on any node. Refused (409
 * `name_the_write`) where that is more than one write.
 * `written` (with its `step`): only what the write that answered this `at` did, and no other write of any step.
 * A message is known by how it reads: one a later write brought back to just what this one had made of it goes back too.
 */
interface ShapeBack { dryRun?: boolean; dryRunAt?: string; step?: ShapeStep; written?: string; by?: string }
export const takeOneShapeBack = (which: readonly string[] | 'all', o: ShapeBack = {}): Promise<BackReport> => alone(() => shapeBack(which, o));
async function shapeBack(which: readonly string[] | 'all', o: ShapeBack): Promise<BackReport> {
  const t0 = Date.now(), at = new Date(t0).toISOString(), kept = await readKept();
  const last = [...STEPS].reverse().find((s) => Object.values(kept.nodes).some((d) => stands(d, s)));
  // Asked again without a name it would go one step further back than the caller may think.
  if (!o.step && kept.taken && last) throw new ShapeRefused(409, 'name_the_step', `${kept.taken} is taken back already. To take back what still stands, name it: step: "${last}".`);
  const step = o.step ?? last ?? STEPS[0], { written } = o;
  // A step made by its name is a write of its own; the others of one write stand on each other.
  const back = written === undefined ? stepsFrom(step) : isByName(step) ? [step] : stepsFrom(step).filter((s) => !isByName(s));
  // With those the step was made on and changed nothing of: they have no copy of it (writeOne), are only read, and count in
  // the numbers, so what went from one since shows; and the step is taken off their notes, for its next make looks at them again.
  const unchanged = (d: NodeDone): boolean => !d.undone && (written === undefined ? d.steps.some((s) => back.includes(s as ShapeStep)) : d.at === written && d.steps.includes(step));
  const done = Object.keys(kept.nodes).filter((n) => (written === undefined ? stands(kept.nodes[n]!, step) : writesOf(kept.nodes[n]!, step).includes(written)) || unchanged(kept.nodes[n]!));
  if (written !== undefined && !done.length) {
    const all = [...new Set(Object.values(kept.nodes).flatMap((d) => writesOf(d, step)))].sort();
    throw new ShapeRefused(404, 'unknown_write', `No write of ${step} at ${written} stands: never made, or taken back already. Those that stand: ${all.slice(-LISTED).join(', ') || 'none'}.`);
  }
  let nodes = which === 'all' ? done : [...new Set(which)];
  const never = nodes.filter((n) => !done.includes(n));
  if (never.length) throw new ShapeRefused(404, 'nothing_to_take_back', `Never written, or taken back already: ${never.slice(0, LISTED).join(', ')}`);
  // Without a write named, the way back of one step takes every later write with it, of other steps too (2027-01-01: that of `message_ids`
  // took the Requests `in_request` had stored on each card). So more than one write is never taken back at once: each is named.
  // With no step named either, which one is meant is asked of every write there is: the last step of the list is not the last one made.
  const there = written === undefined ? writesFrom((o.step ? nodes : Object.keys(kept.nodes)).map((n) => kept.nodes[n]!), o.step ?? STEPS[0]) : [];
  // One that did not make the step named is another's: nothing of the step asked for stands.
  if (there.length > 1 || (o.step && there.length && !there[0]![1].includes(o.step))) {
    const more = there.length - LISTED, names = there.slice(-LISTED).map(([when, its]) => `${its.join(', ')} written "${when}"`).join('; ');
    throw new ShapeRefused(409, 'name_the_write', `${there.length > 1 ? 'More than one write stands' : `Nothing of ${step} stands here, but a later step does`}, so none was taken back. Name one, the last one first: step and written. They are: ${names}${more > 0 ? `; and ${more} older` : ''}.`);
  }
  if (!o.dryRun) {
    const dry = kept.backDry;
    if (!dry || !follows(o.dryRunAt, dry.at, t0) || dry.step !== step || dry.written !== written || (which !== 'all' && nodes.some((n) => !dry.nodes.includes(n)))) throw dryRunFirst();
    nodes = nodes.filter((n) => dry.nodes.includes(n));
  }
  const out: BackReport = { dry_run: !!o.dryRun, at, ms: 0, step, ...(written === undefined ? {} : { written }), nodes: { all: nodes.length, taken_back: 0, none: 0 }, messages: { back: 0, kept_as_now: 0 }, threads_gone_since: 0, before: NO_COUNTS, after: NO_COUNTS,
    written_down: { nodes: 0, copies: 0, failed: [] }, unlike: { ...listed([]), nodes: [], what: {} } };
  const down = await writtenDown(kept);
  out.written_down = down.counts;
  let unlike: Array<MessageRef & { what: Unlike }> = [];
  for (const n of down.nodes) {
    let today: unknown;
    try { today = (await storedThreads(n)).stored; } catch { out.written_down.failed.push(n); out.written_down.nodes--; continue; }
    const copies: Back[] = [];
    for (const name of kept.nodes[n]!.copies) { copies.push(await down.of(n, name)); await yieldLoopTurn(); }
    const now = keyed(threadsIn(today)), there = messagesIn(now.map(([, t]) => t));
    await sliced(now, ([key, t]) => {
      if (!isRaw(t)) return;
      const its = copies.flatMap((c) => { const k = c.threads.get(key); return k ? [{ kept: k, undos: c.undos(key) }] : []; });
      unlike.push(...unlikeNow(t, its, there).map((x) => ({ node: n, thread: idOf(t), ...x })));
    });
  }
  // A thread moved to another task, or merged into one there, took its messages with it.
  const missing = new Set(unlike.filter((x) => NOT_HERE.has(x.what)).map((x) => x.reply));
  const every = missing.size ? await threadTaskIds() : [];
  for (const n of every) {
    notStopping();
    try { const there = messagesIn(threadsIn((await storedThreads(n)).stored)); for (const id of missing) if (there({ ref: id, at: '', r: { id } })) missing.delete(id); } catch { continue; }
    if (!missing.size) break;
    await yieldLoopTurn();
  }
  unlike = unlike.filter((x) => !NOT_HERE.has(x.what) || missing.has(x.reply));
  unlike.sort((a, b) => UNLIKE.indexOf(a.what) - UNLIKE.indexOf(b.what));
  out.unlike = { ...listed(unlike), nodes: [...new Set(unlike.map((x) => x.node))], what: unlike.reduce<Record<string, number>>((all, x) => ({ ...all, [x.what]: (all[x.what] ?? 0) + 1 }), {}) };
  for (const n of nodes) {
    notStopping();
    // The newest copy first: of two, the older is what the node was before the run that was cut short.
    const { stored: isNow, read } = await storedThreads(n);
    const undos: Array<(key: string) => Undo[]> = [], had = new Set<string>();
    const d = kept.nodes[n]!, left: NodeDone = { at: d.at, steps: [], copies: [], made: {} };
    for (const name of [...d.copies].reverse()) {
      const { steps: made, at: madeAt } = madeOn(d, name), off = written === undefined || madeAt === written ? made.filter((s) => back.includes(s)) : [], stay = made.filter((s) => !off.includes(s));
      if (stay.length) { left.copies.unshift(name); left.made![name] = { steps: stay, at: madeAt }; }
      if (!off.length) continue;
      const c = await down.of(n, name);
      had.clear(); for (const key of c.threads.keys()) had.add(key);
      // Step by step, the last first: what one step joined, a later one may have taken out.
      undos.push((key) => c.undos(key).filter((u) => off.includes(u.step)).reverse());
    }
    left.steps = d.steps.filter((s) => !back.includes(s) || (written !== undefined && Object.values(left.made!).some((m) => m.steps.includes(s))));
    // The last write gone, the one before it is the last: a second way back by its time finds none.
    if (written === d.at && left.copies.length) left.at = Object.values(left.made!).map((m) => m.at).sort().at(-1)!;
    let moved = { back: 0, kept: 0 }, gone = 0, counts = { before: NO_COUNTS, after: NO_COUNTS };
    const undoing = (stored: unknown) => {
      moved = { back: 0, kept: 0 }; counts = { before: NO_COUNTS, after: NO_COUNTS };
      const now = keyed(threadsIn(stored)), there = new Set(now.map(([key]) => key)), ids = new Set<string>();
      gone = [...had].filter((key) => !there.has(key)).length;
      return { now, ids, one: ([key, t]: [string, Raw]): Raw => {
        if (!isRaw(t)) return t;
        let thread = t, stays = 0;
        for (const u of undos.flatMap((of) => of(key))) { const r = takenBack(thread, u.was, u.made, u.joined); if (r.back) { thread = u.step === 'one_request' ? newStayKept(r.thread, thread, u.was, u.made) : r.thread; ids.add(idOf(t)); } moved.back += r.back; stays = Math.max(stays, r.kept); }
        moved.kept += stays;
        // A message the change put there is gone again, or one is back: which of them the card's own words are is told anew.
        const stands = thread === t ? undefined : readBy(read, thread);
        if (stands) thread = keptNamed(thread, stands);
        const before = countThread(t, readBy(read, t), t0);
        counts = { before: added(counts.before, before), after: added(counts.after, thread === t ? before : countThread(thread, readBy(read, thread), t0)) };
        return thread;
      } };
    };
    // A dry run holds no lock, so it lets the loop go between two threads; the write is made in one go, under the node's lock.
    const undo = (stored: unknown): Rewritten | null => { const { now, ids, one } = undoing(stored), threads = now.map(one); return ids.size ? { file: { ...(stored as object), threads }, ids } : null; };
    if (o.dryRun) { const { now, one } = undoing(isNow); await sliced(now, one); } else {
      await rewriteThreads(n, undo);
      // One write whose change a later one covers is still to be taken back, once that later one is. With none later, what stays was changed since by others: it is done.
      const later = Object.values(left.made!).some((m) => m.at > written! || (m.at === written && m.steps.some((s) => stepsFrom(step).includes(s))));
      if (written === undefined || !moved.kept || !later) kept.nodes[n] = left.steps.length || left.copies.length ? left : { ...d, undone: at };
      await keepNode(kept, n);
    }
    if (moved.back) out.nodes.taken_back++; else out.nodes.none++;
    out.messages.back += moved.back; out.messages.kept_as_now += moved.kept; out.threads_gone_since += gone;
    out.before = added(out.before, counts.before); out.after = added(out.after, counts.after);
    await yieldLoopTurn();
  }
  if (o.dryRun) { await fs.mkdir(dir(), { recursive: true }); await keep({ ...kept, backDry: { at, step, ...(written === undefined ? {} : { written }), nodes } }); } else { kept.taken = step; await keep(kept); }
  out.ms = Date.now() - t0;
  log.task.info('org threads: one shape taken back', { by: o.by, dryRun: out.dry_run, step, written, ...out.nodes, ...out.messages, ms: out.ms });
  return out;
}

/** How long a look for what is gone may take, all in all. */
const LOOK_MS = 15 * 60_000;
/** Where a look for what is gone on `nodes` reads. */
const lookOn = (kept: Kept, all: readonly string[], nodes: readonly string[], history?: string): LostInput => ({
  all, nodes, deadline: Date.now() + LOOK_MS, stopping: notStopping, stored: async (n) => (await storedThreads(n)).stored, ...(history ? { history } : {}),
  copies: (n) => { const d = kept.nodes[n]; return (d?.copies ?? []).map((name) => ({ file: path.join(dir(), name), at: madeOn(d!, name).at })); },
});
/** What merges took from him (thread-merged-lost.ts), in numbers and to be put back. */
async function lookForLost(look: LostInput): Promise<{ report: LostReport; lost: LostOf }> {
  const r = await mergedLost(look);
  log.task.info('org threads: replies lost by a merge counted', { lost: r.report.lost.count, merges: r.report.merges.all, read: r.report.merges.read, notReached: r.report.nodes.not_reached.length, ms: r.report.ms });
  return r;
}
/** What is gone of the decisions he settled (thread-questions-lost.ts), the same way. */
async function lookForQuestions(look: LostInput): Promise<{ report: QuestionsReport; questions: QuestionsOf }> {
  const r = await questionsLost({ ...look, itemAnswer }), { picks, labels_only: labels, nodes, ms } = r.report;
  log.task.info('org threads: what is gone of his decisions counted', { picks: picks.all, noMessage: picks.no_message, labelsOnly: labels.all, noSource: picks.no_source.count + labels.no_source.count, notReached: nodes.not_reached.length, ms });
  return r;
}
