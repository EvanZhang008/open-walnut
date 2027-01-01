/**
 * The steps of the one change of older threads, one after the other on one stored thread, each with the numbers it must
 * leave (thread-one-shape-run.ts writes them). A step added later is made on the nodes the earlier ones are done on. Pure.
 */
import { countThread, COUNTED, faultsOf, isRaw, refOf, repliesIn, same, shaped, storedReplies, takenBack, withHeads, type Joined, type Raw, type ShapeCounts, type ShapeFault } from './thread-one-shape.js';
import { putBack, type Lost, type PutBack } from './thread-merged-back.js';
import { questionsBack, type Questions, type QuestionsBack } from './thread-questions-back.js';
import { notesCut, type NotesCut } from './thread-notes-cut.js';
import { summarySaid, type SummarySaid } from './thread-summary-said.js';
import { copiesApart, copiesJoined, type CopiesJoined, type CopyApart } from './thread-copies-joined.js';
import { lacksNumbers, textsSaid, type TextsSaid } from './thread-text-said.js';
import { askSaid, type AskSaid } from './thread-ask-said.js';
import { decisionPairs, decisionsHold, type DecisionPairs } from './thread-decision-pairs.js';
import { questionWords, type QuestionWords } from './thread-question-words.js';
import { recordsPut, withoutRecords, type RecordsPut } from './request-records-step.js';
import { lastNamed, type LastNamed } from './thread-last-id.js';
import { mergesSaid, type MergesSaid } from './thread-merges-said.js';
import { missedOn, type Missed } from './thread-missed.js';
import { readUnseen, type ReadUnseen } from './thread-read-unseen.js';
import { followsOn, type FollowsOn } from './thread-follows-joined.js';
import { untitledOn, type Untitled } from './thread-requests-untitled.js';
import { idsGiven, type IdsGiven } from './thread-message-ids.js';
import { askIdsOn, type AskIdGiven } from './thread-ask-ids.js';
import { settleList, type Settled, type SettleItem } from './thread-settled-list.js';
import { answeredList, earlyAnswers, type Answered, type AnsweredItem, type EarlyAnswer } from './thread-answered-list.js';
import { rewordList, type Reworded, type RewordItem } from './thread-reworded-list.js';
import { postTitled, type PostsTitled, type PostTitle } from './thread-posts-titled.js';
import { questionsGiven, type GivenItem, type QuestionsGiven } from './thread-question-given.js';
import { chatAnswers, type ChatAnswerFound, type ChatAnswers } from './thread-chat-answers.js';
import { onePairs, pairsStand, type PairItem, type Pairs } from './thread-one-of-two.js';
import { placeList, type PlaceItem, type PlacedList } from './thread-placed-list.js';
import { joinRequests, type JoinItem, type RequestsJoined } from './thread-one-request.js';
import { standsOtherwise, type Stand } from './thread-step-check.js';
import { copiesStand, namedOn, saidOnce, type ReadBy, type WordsJoined } from './thread-one-shape-once.js';

/** Every step ever made, the first made first: what each did can be taken back (thread-one-shape-back.ts). */
export const SHAPE_STEPS = ['told', 'words_and_decision', 'said_once', 'merged_replies', 'settled', 'questions', 'asked_time', 'answered_by', 'earlier_notes', 'summary_reply', 'reword', 'one_of_two', 'chat_answers', 'placed', 'one_request', 'old_texts', 'copies_joined', 'asks_filed', 'merges_said', 'question_given', 'posts_titled', 'follows_joined', 'read_unseen', 'decision_pairs', 'message_ids', 'last_word_id', 'in_request', 'requests_untitled', 'ask_ids', 'question_words', 'moved_times'] as const;
export type ShapeStep = (typeof SHAPE_STEPS)[number];
/** Whether a step is still made. `words_and_decision` (a turn's words and the decision it put, one message) was made once on every node, 2026-12-24, and is stored so by every write since.
 * `moved_times` gave the one reply a line with no words had moved its first time back, 2027-01-01; no release ever wrote such a time. */
export const stillMade = (step: string): boolean => step !== 'words_and_decision' && step !== 'moved_times';
/** Made only when it is named, alone, and again whenever there is more: what merges took from him, put back (thread-merged-back.ts), a list of replies he has nothing left to read in (thread-settled-list.ts), what is gone of the decisions he settled (thread-questions-back.ts), the time of a question put otherwise (askedTime), a list of his messages that were answered under another request or asked for nothing (thread-answered-list.ts), the chat's own answers to a list of his messages (thread-chat-answers.ts), a list of replies put under the message each answers (thread-placed-list.ts), an id for a decision stored with none (thread-ask-ids.ts), a list of two Requests of his that are one question (thread-one-request.ts), a message for a text no message says (thread-summary-said.ts, thread-text-said.ts), a message kept in two copies stored as the one text its readers are given (thread-copies-joined.ts), the message of a merge made before each wrote one (thread-merges-said.ts), an id for a message stored with none (thread-message-ids.ts), a decision and the answer beside it that are one block of a turn (thread-decision-pairs.ts), the words a card shows over its waiting question put in that question's message (thread-question-words.ts), and the copy of an older reply at the end of a newer one, cut (thread-notes-cut.ts). */
export const isByName = (step: string | undefined): boolean => fromList(step) || step === 'asked_time' || step === 'earlier_notes' || step === 'summary_reply' || step === 'old_texts' || step === 'copies_joined' || step === 'asks_filed' || step === 'merges_said' || step === 'read_unseen' || step === 'decision_pairs' || step === 'follows_joined' || step === 'message_ids' || step === 'last_word_id' || step === 'in_request' || step === 'question_words' || step === 'requests_untitled' || step === 'ask_ids' || step === 'moved_times';
/** Of those, the ones whose dry run finds or is given what the write works from. */
export const fromList = (step: string | undefined): boolean => step === 'merged_replies' || step === 'settled' || step === 'questions' || step === 'answered_by' || step === 'reword' || step === 'one_of_two' || step === 'chat_answers' || step === 'placed' || step === 'one_request' || step === 'question_given' || step === 'posts_titled';
/**
 * Whether a card is changed only where it, each Request of it, what is unread and what waits for him stand as before (thread-step-check.ts
 * standsOtherwise). Not where a step is made from a list, or from what was lost: to change that is what it is for. Nor for `question_words`, which
 * went to every install with its own numbers: the card's words over a question counted as one more to read, and are in the question since.
 */
const asBefore = (step: ShapeStep): boolean => !fromList(step) && step !== 'question_words';
/** What a step needs to know of the thread's node. `named`: thread-one-shape-once.ts namedOn. `lost`: what each thread gets back, `there` the ids of every reply on the node. `settle`: what is settled of each. `questions`: what each gets back of its decisions. `answered`: which of his messages on each wait for no answer. */
export interface OnNode { named: ReadonlySet<string>; /** Its threads with the numbers their messages have not (thread-text-said.ts numbersOf), by the thread as stored. */ numbers?: ReadonlyMap<Raw, Raw>; lost?: Record<string, Lost>; there?: Set<unknown>; settle?: Record<string, readonly SettleItem[]>; questions?: Record<string, Questions>; answered?: Record<string, readonly AnsweredItem[]>; /** What is put otherwise of each, and how. */ reword?: Record<string, readonly RewordItem[]>; /** Of each, the questions its waiting decisions take. */ titles?: Record<string, readonly PostTitle[]>; asks?: Record<string, readonly GivenItem[]>; /** Of each, the pairs to be made one. */ pairs?: Record<string, readonly PairItem[]>; /** Of each, the chat's answers read for it. */ chat?: Record<string, readonly ChatAnswerFound[]>; /** Of each, the replies to be put under the message they answer. */ place?: Record<string, readonly PlaceItem[]>; /** Of each, the Requests to be made one. */ join?: Record<string, readonly JoinItem[]>; }

/** One stored thread in today's shape (`made`), what it was in numbers and is, and what of it does not add up. */
export interface InShape {
  made: Raw; changes: boolean; before: ShapeCounts; after: ShapeCounts; faults: ShapeFault[]; read: boolean;
  /** A step left something of it for want of a number on its messages, or of Requests: it is made here once they are there. */
  waits?: true;
  /** What a step would have made of it changes where it or a Request of it stands, by what: it is as it was before that step. */
  otherwise?: Array<{ step: ShapeStep; what: Stand[] }>;
  /** Requests of it that say otherwise because something he has to read or choose, on the card in none of them before, is in one now. */
  into?: Array<{ step: ShapeStep; what: string }>;
  /** Each step that changed it, with what it left: the way back is written down from here (thread-one-shape-back.ts). */
  stages: Array<{ step: ShapeStep; made: Raw; joined: readonly Joined[] }>;
  joined: Joined[]; two: WordsJoined['two']; twice: number; /** What each step that joins found. */ by: Array<[ShapeStep, WordsJoined]>; /** What was put back, what was settled, what came back of his decisions, and which of his messages wait no more. */ back?: PutBack; settled?: Settled; questions?: QuestionsBack; answered?: Answered; /** The question whose time was put right. */ timed?: string; /** The copies of older replies cut from newer ones. */ notes?: NotesCut; summary?: SummarySaid; texts?: TextsSaid; copies?: CopiesJoined; merges?: MergesSaid; /** Replies stored as the answer to what he asked later (thread-answered-list.ts earlyAnswers), as the step leaves it. */ early?: EarlyAnswer[]; decided?: DecisionPairs; question?: QuestionWords; records?: RecordsPut; /** The message each card's words were found in. */ last?: LastNamed; ids?: IdsGiven; /** The decision that took an id, or why it stays (`ask_ids`). */ askIds?: AskIdGiven; /** Marked read though he had not seen it: counted, nothing changed. */ unseen?: ReadUnseen; /** Its Requests with no title, on an open card: counted alone. */ untitled?: Untitled | null; missed?: Missed; asked?: AskSaid; follows?: FollowsOn; titled?: PostsTitled; given?: QuestionsGiven; /** Messages two copies of which say other words, after the step `old_texts`. */ apart?: CopyApart[]; reworded?: Reworded; paired?: Pairs; chat?: ChatAnswers; placed?: PlacedList; requests?: RequestsJoined;
}

/** Where each Request stands is asked of it by itself (standsOtherwise), never of their number. */
const unlike = (was: ShapeCounts, is: ShapeCounts): ShapeFault[] =>
  COUNTED.filter((k) => k !== 'requests_wip' && is[k] !== was[k]).map((k) => ({ what: k, before: was[k], after: is[k] }));

/**
 * The question a thread waits on him with was written with the time of the first asking though another stood before it: it
 * takes the time it was filed (2026-12-25; thread-requests-replies.ts writes it so since). Told by the question filed
 * between: `needsAt` is that one's time, never this one's. Null: nothing to put right. Pure.
 */
function askedTime(t: Raw): { made: Raw; reply: string } | null {
  const since = t.needsAt;
  if (t.state !== 'needs' || t.closed || typeof since !== 'string') return null;
  const all = storedReplies(t);
  const late = (r: Raw): boolean => r.kind === 'ask' && !r.acted && !!r.askId && r.askId === t.askId && r.at === since
    && all.some((x) => !!x.askId && x.askId !== r.askId && String(x.filedAt) >= since && String(x.filedAt) < String(r.filedAt));
  const it = all.find(late);
  return it ? { reply: refOf(it), made: withHeads(t, (h) => (repliesIn(h).some(late) ? { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) && late(r) ? { ...r, at: r.filedAt } : r)) } : h)) } : null;
}

/** How many characters the messages put on `made` hold, as countThread counts them. */
function textsOf(made: Raw, put: ReadonlyArray<{ reply: string }>): number {
  const ids = new Set(put.map((x) => x.reply));
  return storedReplies(made).filter((r) => ids.has(String(r.id))).flatMap((r) => [r.text, r.ask]).reduce<number>((n, x) => n + (typeof x === 'string' ? x.length : 0), 0);
}

/** The same thread, time, steps and node make the same. */
export function inShape(kept: Raw, read: ReadBy, now: number, steps: readonly string[], { named, numbers, lost, there, settle, questions, answered, reword, asks, titles, pairs, chat, place, join }: OnNode): InShape {
  const t = read(kept), before = countThread(kept, t, now);
  const out: InShape = { made: kept, changes: false, before, after: before, faults: [], read: !!t, stages: [], joined: [], two: [], twice: 0, by: [] };
  // A step's work: what it made, and what of its numbers is not as it should be. The way back is walked too, on what was made.
  // False: the card would stand otherwise (asBefore), so it stays as it is.
  const took = (step: ShapeStep, made: Raw, faults: (after: ShapeCounts) => ShapeFault[], joined: readonly Joined[] = []): boolean => {
    const [is, then] = asBefore(step) ? [read(out.made), read(made)] : [], { what, into } = is && then ? standsOtherwise(is, then, now) : { what: [], into: [] };
    if (what.length) { (out.otherwise ??= []).push({ step, what }); return false; }
    const after = countThread(made, read(made), now);
    out.faults.push(...faults(after));
    // The mark of the next number never goes back, or a number would be given twice.
    if (!same({ ...takenBack(made, out.made, made, joined).thread, nextN: undefined }, { ...out.made, nextN: undefined })) out.faults.push({ what: 'the way back' });
    if (into.length) (out.into ??= []).push(...into.map((w) => ({ step, what: w })));
    out.stages.push({ step, made, joined }); out.made = made; out.after = after; out.changes = true;
    return true;
  };
  if (steps.includes('told')) {
    const { made, changes } = shaped(kept);
    if (changes) took('told', made, (after) => faultsOf(kept, made, before, after));
  }
  const joins = (step: ShapeStep, w: WordsJoined, stand: (from: Raw) => boolean): void => {
    const from = out.made, was = out.after, want = { ...was, messages: was.messages - w.joined.length, characters: was.characters - w.twice };
    const made = w.joined.length > 0 && took(step, w.made, (after) => [...unlike(want, after), ...(stand(from) ? [] : [{ what: 'a text of a message' }])], w.joined);
    out.two.push(...w.two); out.by.push([step, made ? w : { ...w, joined: [], twice: 0 }]);
    if (made) { out.joined.push(...w.joined); out.twice += w.twice; }
  };
  if (steps.includes('said_once')) { const w = saidOnce(out.made, read, now, named); joins('said_once', w, (from) => copiesStand(from, w.made, w.joined)); }
  const itself = !isRaw(kept.mergedInto) && !isRaw(kept.movedTo);
  const mine = steps.includes('merged_replies') && itself ? lost?.[String(kept.id)] : undefined;
  if (mine) {
    const b = out.back = putBack(out.made, mine, read, now, there ?? new Set()), was = out.after;
    if (b.put.length || b.acts.length) {
      const want = { ...was, messages: was.messages + b.put.length, characters: was.characters + textsOf(b.made, b.put), unread: was.unread + (t?.closed ? 0 : b.put.filter((x) => x.mark === 'unread').length - b.acts.length - (b.summary ? 1 : 0)) };
      took('merged_replies', b.made, (after) => unlike(want, after));
    }
  }
  const list = steps.includes('settled') && itself ? settle?.[String(kept.id)] : undefined;
  if (list) {
    const s = out.settled = settleList(out.made, list, read, now, named), was = out.after;
    if (s.marked.length || s.unread.length || s.asks.length) {
      const want = { ...was, messages: was.messages - s.joined.length, characters: was.characters - s.twice, unread: was.unread - (t?.closed ? 0 : s.marked.length) + s.unread.length - s.aside - s.asksRead - s.joined.filter((x) => x.unread).length, decisions: was.decisions + s.asksMore, unanswered: was.unanswered - s.answered };
      took('settled', s.made, (after) => unlike(want, after), s.joined);
      out.joined.push(...s.joined);
    }
  }
  const gone = steps.includes('questions') && itself ? questions?.[String(kept.id)] : undefined;
  if (gone) {
    const q = out.questions = questionsBack(out.made, gone, read, now, there ?? new Set()), was = out.after;
    if (q.put.length || q.filled.length || q.picked.length) took('questions', q.made, (after) => unlike({ ...was, messages: was.messages + q.put.length, characters: was.characters + textsOf(q.made, q.put) }, after));
  }
  const timed = steps.includes('asked_time') && itself ? askedTime(out.made) : null;
  if (timed) { const was = out.after; if (took('asked_time', timed.made, (after) => unlike(was, after))) out.timed = timed.reply; }
  const waited = steps.includes('answered_by') && itself ? answered?.[String(kept.id)] : undefined;
  if (waited) {
    const a = out.answered = answeredList(out.made, waited, read, new Date(now).toISOString()), was = out.after;
    if (a.done.length) took('answered_by', a.made, (after) => unlike({ ...was, unanswered: was.unanswered - a.ended }, after));
  }
  if (steps.includes('answered_by') && itself) { const is = read(out.made); out.early = is ? earlyAnswers(is) : []; }
  if (steps.includes('earlier_notes') && itself) {
    const n = out.notes = notesCut(out.made), was = out.after;
    if (n.cut.length && !took('earlier_notes', n.made, (after) => unlike({ ...was, characters: was.characters - n.characters }, after))) out.notes = undefined;
  }
  if (steps.includes('summary_reply') && itself) {
    const s = out.summary = summarySaid(out.made, read, now), was = out.after, put = s.put;
    if (put && !took('summary_reply', s.made, (after) => unlike({ ...was, messages: was.messages + 1, characters: was.characters + put.characters }, after))) out.summary = undefined;
  }
  const otherwise = steps.includes('reword') && itself ? reword?.[String(kept.id)] : undefined;
  if (otherwise) {
    const w = out.reworded = rewordList(out.made, otherwise), was = out.after;
    if (w.done.length) took('reword', w.made, (after) => unlike({ ...was, characters: was.characters + w.characters }, after));
  }
  const unasked = steps.includes('question_given') && itself ? asks?.[String(kept.id)] : undefined;
  if (unasked) {
    const q = out.given = questionsGiven(out.made, unasked, read, now), was = out.after;
    if (q.done.length) took('question_given', q.made, (after) => unlike({ ...was, characters: was.characters + q.characters }, after));
  }
  const called = steps.includes('posts_titled') && itself ? titles?.[String(kept.id)] : undefined;
  if (called) {
    const p = out.titled = postTitled(out.made, called), was = out.after;
    if (p.done) took('posts_titled', p.made, (after) => unlike(was, after));
  }
  const twos = steps.includes('one_of_two') && itself ? pairs?.[String(kept.id)] : undefined;
  if (twos) {
    const p = out.paired = onePairs(out.made, twos, read, now, named), was = out.after, from = out.made;
    if (p.done.length) {
      const want = { ...was, messages: was.messages - p.done.length, characters: was.characters - p.characters, unread: was.unread - p.fewer };
      took('one_of_two', p.made, (after) => [...unlike(want, after), ...(pairsStand(from, p.made, p.done) ? [] : [{ what: 'a text of a message' }])], p.joined);
      out.joined.push(...p.joined);
    }
  }
  const said = steps.includes('chat_answers') && itself ? chat?.[String(kept.id)] : undefined;
  if (said) {
    const c = out.chat = chatAnswers(out.made, said, read), was = out.after;
    if (c.filed.length) took('chat_answers', c.made, (after) => unlike({ ...was, messages: was.messages + c.stored, characters: was.characters + c.characters, unanswered: was.unanswered - c.ended }, after));
  }
  const moves = steps.includes('placed') && itself ? place?.[String(kept.id)] : undefined;
  if (moves) {
    const p = out.placed = placeList(out.made, moves, read, now, named), was = out.after;
    if (p.done.length) took('placed', p.made, (after) => unlike({ ...was, characters: was.characters - p.copies, unanswered: was.unanswered + p.waits_again.length - p.waits_no_more.length }, after), p.joined);
  }
  const ones = steps.includes('one_request') && itself ? join?.[String(kept.id)] : undefined;
  if (ones) {
    const p = out.requests = joinRequests(out.made, ones, read, now), was = out.after;
    if (p.done.length) took('one_request', p.made, (after) => unlike({ ...was, unanswered: was.unanswered - p.waits_no_more.length }, after));
  }
  if (steps.includes('old_texts') && itself) {
    const s = out.texts = textsSaid(out.made, read, now, numbers?.get(out.made)), was = out.after, sum = (f: (x: (typeof s.put)[number]) => number) => s.put.reduce((n, x) => n + f(x), 0);
    if ((s.put.length || s.numbered) && !took('old_texts', s.made, (after) => unlike({ ...was, messages: was.messages + s.put.length + (s.asked ? 1 : 0), characters: was.characters + sum((x) => x.characters) + (s.asked?.characters ?? 0) }, after))) out.texts = undefined;
    const is = read(out.made);
    out.apart = is ? copiesApart(is) : [];
  }
  if (steps.includes('copies_joined') && itself) {
    const c = out.copies = copiesJoined(out.made, read, now), was = out.after;
    if (c.joined.length && !took('copies_joined', c.made, (after) => unlike({ ...was, characters: was.characters + c.characters }, after))) out.copies = undefined;
  }
  if (steps.includes('asks_filed') && itself) {
    const a = out.asked = askSaid(out.made, read, now), was = out.after, put = a.put;
    if (put && !took('asks_filed', a.made, (after) => unlike({ ...was, messages: was.messages + 1, characters: was.characters + put.characters }, after))) out.asked = undefined;
  }
  if (steps.includes('merges_said') && itself) {
    const m = out.merges = mergesSaid(out.made, read, now), was = out.after;
    if ((m.put.length || m.marked.length) && !took('merges_said', m.made, (after) => unlike({ ...was, messages: was.messages + m.put.length, characters: was.characters + m.characters }, after))) out.merges = undefined;
  }
  if (steps.includes('decision_pairs') && itself) {
    const p = out.decided = decisionPairs(out.made, read, now, named), was = out.after, from = out.made;
    if (p.done.length) {
      const want = { ...was, messages: was.messages - p.done.length, characters: was.characters - p.characters };
      if (took('decision_pairs', p.made, (after) => [...unlike(want, after), ...(decisionsHold(from, p.made, p.done) ? [] : [{ what: 'a text of a message' }])], p.joined)) out.joined.push(...p.joined);
      else out.decided = undefined;
    }
  }
  if (steps.includes('last_word_id') && itself) {
    const l = out.last = lastNamed(out.made), was = out.after;
    if (l.put && !took('last_word_id', l.made, (after) => [...unlike(was, after), ...(same({ ...l.made, last: undefined }, { ...out.made, last: undefined }) ? [] : [{ what: 'more than the id' }])])) out.last = undefined;
  }
  if (steps.includes('question_words') && itself) {
    const q = out.question = questionWords(out.made, read, now), was = out.after;
    if (q.put && !took('question_words', q.made, (after) => unlike({ ...was, characters: was.characters + q.put!.characters, unread: was.unread - q.put!.fewer }, after))) out.question = undefined;
  }
  if (steps.includes('in_request') && itself) {
    const q = out.records = recordsPut(out.made, read, now), was = out.after, from = out.made;
    if (q.made !== from && !took('in_request', q.made, (after) => [...unlike(was, after), ...(same(withoutRecords(q.made), withoutRecords(from)) ? [] : [{ what: 'more than the Requests' }])])) out.records = undefined;
  }
  if (steps.includes('message_ids') && itself) {
    const i = out.ids = idsGiven(out.made, read, now), was = out.after;
    if (i.copies && !took('message_ids', i.made, (after) => unlike(was, after))) out.ids = undefined;
  }
  if (steps.includes('ask_ids') && itself) {
    const a = out.askIds = askIdsOn(out.made, read, now), was = out.after;
    if (a.id && !a.left && !took('ask_ids', a.made, (after) => unlike(was, after))) out.askIds = undefined;
  }
  if (steps.includes('read_unseen') && itself) { out.unseen = readUnseen(out.made); out.missed = missedOn(out.made); }
  if (steps.includes('requests_untitled') && itself && t) out.untitled = untitledOn(t, now);
  if (steps.includes('follows_joined') && itself) out.follows = followsOn(kept, read, now) ?? undefined;
  // No number on its messages, or no Requests here: a message a step would store has nowhere to stand yet.
  if (out.texts?.unnumbered || out.asked?.left === 'requests_off' || ((out.summary?.left === 'no_message' || out.asked?.left === 'no_number') && lacksNumbers(out.made))) out.waits = true;
  return out;
}

export { namedOn };
