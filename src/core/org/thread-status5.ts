/**
 * The five statuses of his thread design (experiment threads_conversation_status; stage 2 of the
 * design, docs/reference/threads.md "The five statuses"). Every message has one of four, a thread one
 * of five, and the most urgent wins:
 *
 *   message   decide        the node's decision with choices, still standing (no Acknowledge reads it)
 *             read          the node's words for him he has not acted on
 *             wait          a message of the node he (or the node) snoozed, until its time
 *             acknowledged  acted on; his own messages and the node's holding words start here
 *   thread    decide > read > WIP > wait > done
 *
 * Inputs are only what is stored as acts: a reply's `acted`, its `snoozed`, its kind, whether its
 * decision stands (thread-requests.ts standingAsk) and where the node says the thread stands
 * (nodeStands). Only seeing changes nothing: on a numbered thread no read or seen mark
 * of the old layer (`readAt`, `known`, `entriesRead`, card seen marks) is read here
 * (tests/core/org/thread-status5-seen-guard.test.ts). An open snoozed thread (thread-view.ts snoozedNow) is
 * Wait until its time; what is below it says its own.
 *
 * A thread written before numbers reads through its derived requests (requestsOf), as every reader of
 * the requests does: there a reply's act is derived from the old layer's marks of his acts (`known`
 * among them: thread-requests.ts answerReply's `legacy`), exactly what its next write stores as that
 * reply's `acted`, so the thread reads the same before and after it is numbered.
 * Nesting: `status5Of` takes the children's statuses as given and walks no tree; `statusTree` walks it, once,
 * and keeps a thread's own status apart from the most urgent of everything below it. Browser-safe and pure.
 */
import { holdsItem, holdsItsAsk, liveHeld, type HeldKind, type HeldMark } from './held-marks.js';
import { answeredAsk } from './same-question.js';
import { decisionSettled, carriesWords, hisOwnAct, isPointerThread, isTold, postAsk, requestKey, requestsOf, standingAsk, validReplies, wasQuestion, type ReplyKind, type RequestThread, type ThreadReply } from './thread-requests.js';
import { isOpenerCopy, snoozeOf, type ReplySnooze } from './thread-message-fields.js';
import { atWork, nodeWorks, withTasks, workingByTaskOn, type WorkingTasks } from './thread-at-work.js';
import { isKnown, placedSinceAck, resultOver } from './thread-known.js';
import { eachMessageRead, statusReads } from './reads-nothing.js';
import { answerStands } from './request-groups.js';
import { standsAlone } from './undecided.js';
import { unrecordedOf } from './thread-unrecorded.js';
import { descriptionOf } from './thread-reply-view.js';
import { cardHost, hisOpener, keptReading, setHisByActs, snoozedNow, summaryAt, summaryUnread } from './thread-view.js';
import { reachedAt } from './thread-reply-standing.js';
import { asksAnswer, handOffOf, hasOwnAnswer, holdReplaced, personsReply } from './thread-answer-facts.js';
import { pickedIn } from './thread-picked.js';
import { summaryAnswers } from './answered-since.js';
import { isGroupThread, layerTree, standsHere, type LayerTree, type ThreadBranchOf } from './thread-layers-view.js';
import { answerTo, cardSays } from './thread-said.js';
import { answerMark } from './answer-mark.js';
import { keepsSummaryAt, messagesAt, messagesByName, namesStored, placesOn, summaryHead } from './which-message.js';

/** A message's status, most urgent first. */
export const MESSAGE_STATUSES5 = ['decide', 'read', 'wait', 'acknowledged'] as const;
export type MessageStatus5 = typeof MESSAGE_STATUSES5[number];

/** A thread's status, most urgent first: THE order the rule picks by. */
export const THREAD_STATUSES5 = ['decide', 'read', 'wip', 'wait', 'done'] as const;
export type ThreadStatus5 = typeof THREAD_STATUSES5[number];

export { STATUS5_WORDS } from './status-words.js';

/** The two statuses whose word is "Needs you": THE test every count, dot and list of what needs him asks. Pure. */
export const needsHim5 = (s: string | null | undefined): boolean => s === 'decide' || s === 'read';

/** The key a thread's own decision (one stored on the thread, with no reply of its own) is served under: the card's decision box. */
export const DECISION_KEY = 'decision';

/** One message as the rule reads it. */
export interface StatusItem {
  /** His own message, or the node's (a reply, the first post, the thread's decision). */
  author: 'him' | 'node';
  kind?: ReplyKind;
  /** A decision with choices that still stands: his to decide. */
  decision?: boolean;
  /** He acted on it (Acknowledge, a reply to it, a choice, a close), or it is history (a decision that no longer stands). */
  acted?: boolean;
  snoozed?: Pick<ReplySnooze, 'until'>;
}

/** One message's status at `now` (ms). Pure. */
export function messageStatus(item: StatusItem, now: number): MessageStatus5 {
  if (item.author === 'him') return 'acknowledged';
  const waits = !!item.snoozed && Date.parse(item.snoozed.until) > now;
  // A decision is settled only by its answer, which ends its standing: an Acknowledge never reads it.
  if (item.decision) return waits ? 'wait' : 'decide';
  if (item.acted) return 'acknowledged';
  return waits ? 'wait' : 'read';
}

/** A thread as this rule reads it. */
export type Status5Thread = RequestThread & { state: string; /** OrgThread.last. */ last?: string } & Pick<ChoicesThread, 'letter' | 'choice'>;

/** A message's status keyed by its id (his tm-, the node's rp-, the first post's own id, DECISION_KEY), with the thread's. */
export interface Status5 {
  thread: ThreadStatus5; messages: Record<string, MessageStatus5>; boxes: Record<string, BoxStatus5>;
  /** How each question that waits no more ended, by the same keys (its message, the first post's box): never told as Acknowledged, for he pressed no such thing. Absent when none did. */
  ended?: Record<string, AskEnd>;
  /** What a repair brought back and ended (thread-put-back.ts), by the same keys: handled, but by no press of his, so never told as Acknowledged. A question there is told by `ended`. Absent when none was. */
  putBack?: Record<string, true>;
  /**
   * His messages here that nobody answered yet (THE rule: coveredIn), absent when there are none. That is what the request's
   * and the thread's WIP says; a message has no such status (2026-12-25), so while the node is at work its box has no entry
   * in `boxes` nor in `messages`, never "acknowledged", whatever the node wrote since: a page or a phone from before reads a missing
   * one as still waiting.
   */
  unanswered?: string[];
  /**
   * The words of the node here that no message of the list holds (an older version stored them so), by where his Acknowledge
   * names them (`ack_answers`): his message's id, `opener` or `description`. Each with its own status, which its box's word does
   * not tell: a box says "read" for a reply in it too. Absent when every word is a message, so on nearly every thread (unrecordedWords).
   */
  unrecorded?: Record<string, MessageStatus5>;
}

/** A question that waits no more: he answered it (`replied`: a choice, his words), or it was taken back or replaced with no answer of his (`history`). */
export type AskEnd = 'replied' | 'history';
/** How the question `r`, which stands no more, ended; none for one he acknowledged or closed himself. Pure. */
function askEnd(r: ThreadReply, messages: ReadonlyArray<Parameters<typeof answeredAsk>[0]>): AskEnd | undefined {
  const how = r.acted?.how;
  if (how === 'choice' || how === 'reply' || how === 'reaction') return 'replied';
  // Kept as read by the rules before his words were stored on the question they answered: the message of his that ended it says so.
  if (how === 'legacy' && r.askId && messages.some((m) => answeredAsk(m) === r.askId)) return 'replied';
  return how === 'ack' || how === 'close' ? undefined : 'history';
}

/**
 * What one conversation box of the card says: his message with the node's words for it, by his
 * message's id; the first post by OPENER_KEY; the decision that stands by DECISION_KEY, never also by
 * the box it was asked under: a first post that IS that decision's message (thread-requests.ts postAsk) has no box of its own
 * while it stands, and says how it ended after. The most urgent of its words; Wait on a thread
 * handed on while he waits for an answer there, and no entry while the node works on one (Status5.unanswered).
 */
export type BoxStatus5 = MessageStatus5;
/** A box as it is worked out: `works`, he waits for an answer the node is at work on, is served as no word. */
type Drawn5 = BoxStatus5 | 'works';
export const OPENER_KEY = 'opener';
export const SUMMARY_KEY = 'description';

type HeldChoices = HeldMark & { options?: ReadonlyArray<unknown> };
/** A thread's choices as this rule reads them: its own options, or those of the letter or the Board choice it holds. */
export interface ChoicesThread { options?: ReadonlyArray<unknown>; askId?: string; letter?: HeldChoices; choice?: HeldChoices }

const HELD_KINDS: readonly HeldKind[] = ['letter', 'choice'];
/** Whether the letter or the Board choice `t` still holds has buttons: its card asks him to pick one of them. */
const holdsChoices = (t: ChoicesThread): boolean => HELD_KINDS.some((k) => liveHeld(t, k) && !!t[k]?.options?.length);

/** Whether the node's decision `r` offers him choices: its own, those of what the thread holds, or the thread's for the same decision. Pure. */
export function askHasChoices(r: Pick<ThreadReply, 'options' | 'askId'>, t: ChoicesThread): boolean {
  if (r.options?.length || holdsChoices(t)) return true;
  return !!t.options?.length && (!r.askId || !t.askId || r.askId === t.askId);
}

/** A question of the node's in words (an ask with no choices): his to read, so his Acknowledge reads it like any reply (thread-requests-ack.ts). Pure. */
export const askInWords = (r: Pick<ThreadReply, 'kind' | 'options' | 'askId'>, t: ChoicesThread): boolean => r.kind === 'ask' && !askHasChoices(r, t);

/** The node's question `r`, standing (`stands`), is his to answer, with choices or in words: his Acknowledge of one in words ends it, one with choices only his choice. Pure. */
export const decidesNow = (r: Pick<ThreadReply, 'options' | 'askId' | 'acted'>, t: ChoicesThread, stands: boolean): boolean => stands && !(r.acted && !askHasChoices(r, t));

/** One message of a thread: the key it is served under (none for a reply written before ids) the boxes of the card its words are drawn in, whether he waits for an answer there (`owed`), and whether that message has yet to reach the node (`onItsWay`). */
export interface Served5 { key?: string; item: StatusItem; boxes?: readonly string[]; /** Of `boxes`, those that only have their answer in it: it is read in the others. */ elsewhere?: readonly string[]; owed?: boolean; /** A choice he pressed that the agent has done nothing about yet: never `owed`, for it asks for no words. */ picked?: true; onItsWay?: boolean; /** Of an `owed` one: the result of a task it was handed to has not come yet (handOffOf). */ withOthers?: boolean; /** How this question ended (askEnd). */ ended?: AskEnd; /** The first post's own id, when its message is kept under another. */ post?: string; /** The stored reply it is, with its request. */ reply?: { req?: number; node?: string; r: ThreadReply }; /** What it says, where no stored reply does. */ words?: string }

/**
 * Which messages of request `v` its reply `r` answers (`answers`) and the boxes it is drawn in
 * (`drawnIn`), by index in `ids`. Several messages of his can share the number: a reply stored by place
 * (ThreadReply.placed) answers its message and those before it, and is drawn from the last one with a
 * reply of its own on; any other (a thread stored before) answers and is drawn in all. Neither answers what he wrote after it.
 * A question put to him before an answer came off his message is none (besideTakenOff).
 * `byId`: the thread's messages, looked up once for all its requests. Pure.
 */
function placesOf(byId: ReadonlyMap<string, Status5Thread['messages'][number]>, v: { replies: readonly ThreadReply[] }, ids: readonly string[]): { answers: (r: ThreadReply, i: number) => boolean; drawnIn: (r: ThreadReply) => readonly string[] } {
  // By the reply's name, given once in a request: requestsOf may read one as more than it was stored (mergedReplies).
  const home = new Map<string, number>();
  if (ids.length > 1) ids.forEach((id, i) => { for (const r of validReplies((byId.get(id) as { replies?: unknown } | undefined)?.replies)) home.set(r.name, i); });
  const homes = [...new Set(v.replies.flatMap((r) => home.get(r.name) ?? []))];
  const placed = (r: ThreadReply) => (r.placed ? home.get(r.name) : undefined);
  return {
    // Words written before his message never answer it, wherever they are stored, nor do those that say they answer none.
    answers: (r, i) => { const m = byId.get(ids[i]!); return !r.noAnswer && i <= (placed(r) ?? ids.length) && !(r.at < (m?.at ?? '')) && !besideTakenOff(r, m); },
    drawnIn: (r) => {
      const at = placed(r);
      if (at === undefined) return ids;
      const from = Math.max(-1, ...homes.filter((h) => h < at));
      return ids.slice(from + 1, at + 1);
    },
  };
}

/** When the answer of his message was taken off it and none came since ('' for any other): thread-answer-off.ts. */
const takenOffAt = (m: Status5Thread['messages'][number] | undefined): string => (m as { answerOff?: { at: string } } | undefined)?.answerOff?.at ?? '';
/** `r` put him a question before the answer of `m` came off it: it stood beside that answer, and is none, whatever became of it since. */
const besideTakenOff = (r: ThreadReply, m: Status5Thread['messages'][number] | undefined): boolean => r.at <= takenOffAt(m) && wasQuestion(r);

const messagesById = (t: Status5Thread): Map<string, Status5Thread['messages'][number]> => new Map(t.messages.map((m) => [m.id, m]));

/**
 * His own words to a letter's decision wait as those to any other door's do, until the letter's own thread holds the answer (hasOwnAnswer)
 * or the node says something after them (coveredIn). A letter's other words are the letter's to tell, and an option said alone asks for an
 * act (2026-12-28: his typed answer to a letter lost "No reply yet" and its box went grey, with nobody having answered him). Pure.
 */
const letterWordsWait = (m: HisMessage): boolean => m.via === 'letter' && answeredAsk(m as never) !== undefined && !(m as { picked?: true }).picked && !hasOwnAnswer(m as never) && asksAnswer({ ...m, via: 'follow-up' });

type RequestView = ReturnType<typeof requestsOf>[number];
type HisMessage = Status5Thread['messages'][number];
/** A message of his a request waits on, and which of its replies answer it. */
interface His { m: HisMessage; answers: (r: ThreadReply) => boolean; /** It acts on the request and is numbered in none (reactsTo). */ unnumbered?: true; /** A choice he pressed, with no words of his own beside it, or an answer the agent marked (ThreadMessage.quoted), which it has read and taken: it asks for an act, and for no answer in words. */ pick?: true }
/** His words are one line, in a thread's own box: a letter's own answer is told by the letter. */
const alone = (m: HisMessage): boolean => m.via !== 'letter' && !((m as { text?: string }).text ?? '').trim().includes('\n');
/** A choice he pressed with no words beside it, or an answer the agent marked: it asks for an act, and for no answer in words. Pure. */
const pressOnly = (m: HisMessage): boolean => !!(m as { quoted?: unknown }).quoted || (!!(m as { picked?: true }).picked && alone(m));
/** Words of the node's after a choice he pressed show it was taken up, though they answer no question of his (unnamed-answer.ts): the choice asked for none. Never the note of a merge, which nobody said to him. */
const tookUp = (r: ThreadReply, m: HisMessage): boolean => !!r.noAnswer && !r.mergeOf && (r as { by?: string }).by !== 'human' && r.at > m.at;
/**
 * His messages each request waits on: those numbered in it, and what he picked or wrote on a decision of it in the
 * decision's own field, which acts on the request and has no number (`reactsTo`): without it, a question typed there
 * would be owed by nobody, and the same decision would be asked again. Pure.
 */
function hisOf(t: Status5Thread, requests: readonly RequestView[]): ReadonlyMap<RequestView, readonly His[]> {
  const byId = messagesById(t), acts = new Map<string, HisMessage[]>();
  for (const m of t.messages) if (m.req === undefined && m.reactsTo && personsReply(m as never) && !(m as { delivery?: { withdrawn?: true } }).delivery?.withdrawn) {
    const key = requestKey(m.reactsTo.req, m.reactsTo.reqNode);
    acts.set(key, [...(acts.get(key) ?? []), m]);
  }
  return new Map(requests.map((v) => {
    const { answers } = placesOf(byId, v, v.messageIds);
    const numbered = v.messageIds.map((id, i): His => { const m = byId.get(id)!, pick = pressOnly(m); return { m, answers: (r) => answers(r, i) || (pick && tookUp(r, m)), ...(pick ? { pick: true } : {}) }; });
    const acted = (v.no === undefined ? [] : acts.get(requestKey(v.no, v.node)) ?? []).flatMap((m): His[] => {
      const asked = v.replies.filter((r) => r.kind === 'ask' && r.at <= m.at);
      const pick = pressOnly(m) || (alone(m) && asked.some((r) => pickedIn(r, m as never)));
      return asked.length ? [{ m, unnumbered: true, answers: (r) => (!r.noAnswer && r.at > m.at) || (pick && tookUp(r, m)), ...(pick ? { pick: true } : {}) }] : [];
    });
    return [v, [...numbered, ...acted]];
  }));
}

/** The choices he pressed on `t` and his answers the agent marked, by id, taken up or not: what was said to one is no answer in words to a question of his. Pure. */
export const pressesOn = (t: Status5Thread): ReadonlySet<string> => new Set([...hisOf(t, requestsOf(t)).values()].flat().flatMap((x) => (x.pick ? [x.m.id] : [])));

/**
 * The replies of its request that stand in the box of a message of his that has no number, once its answer slot is filed as one of
 * them (RequestFields.answerFiled): a card that draws no Requests has them there, so a press on that box names his message, and the
 * request's own box is not on it (his Acknowledge there read nothing here, the server read it, and the card left with no
 * Undo). The one the slot holds, and of those before it what the server reads with it (thread-requests-write.ts saidIn). Pure.
 */
function inSlotOf(t: Status5Thread, { m, unnumbered, answers }: His, replies: readonly ThreadReply[]): readonly ThreadReply[] {
  const slot = unnumbered && answerTo(m as never);
  if (!slot || (m as { answerFiled?: string }).answerFiled !== answerMark(slot)) return [];
  const said = replies.filter((r) => r.kind !== 'ask' && !isTold(r) && answers(r)), before = said.filter((r) => r.at <= slot.at);
  const own = before.at(-1) ?? said[0];
  return said.filter((r) => r === own || (r.at <= slot.at && (r.from === 'answer' || (r.from === 'summary' && !!keepsSummaryAt(t, m.id)))));
}

/** What the node's messages answer of his besides the request each is stored under (`also`: his messages by the reply), those he is through with (`heard`), and those with a task that has not answered yet (`others`). */
interface Covered { also: ReadonlyMap<ThreadReply, readonly string[]>; heard: ReadonlySet<string>; others: ReadonlySet<string> }
/** Every reply under a message of his that may answer one of his, with when that message was sent. A request read from a thread before numbers has its replies on no message. `none`: those that answer no question too. Pure. */
export function repliesUnderHis(t: Status5Thread, requests: readonly RequestView[], none = false): Array<{ r: ThreadReply; asked: string; under: string }> {
  const under = [
    ...t.messages.flatMap((m) => validReplies((m as { replies?: unknown }).replies).map((r) => ({ r, asked: m.at, under: m.id }))),
    ...requests.filter((v) => v.derived && v.messageIds.length).flatMap((v) => { const last = v.messageIds[v.messageIds.length - 1]!, asked = t.messages.find((m) => m.id === last)?.at ?? v.at; return v.replies.map((r) => ({ r, asked, under: last })); }),
  ];
  return none ? under : under.filter(({ r }) => !r.noAnswer);
}

/**
 * THE rule for when a message of his stops waiting, with no answer of its own under it (statusItemsOf's `owed`):
 * - a reply stored under another request names its number (`for`): that is its answer too;
 * - he acted (Acknowledge, a choice, a reply) on the newest words under it: he has heard it, and what the node says later is new to read;
 * - the node handed the thread back (answered, or pending since) and its first full answer after those words, to a
 *   message he sent no earlier, stands for this one too. A question it asks him hands it back too (2026-12-25: six
 *   messages it had gone on from read as open for days beside its question); the question that waits on him is itself no
 *   such answer: it stands for no older message. While it is still at work one "on it" answers nothing. Where the card
 *   draws his questions as Requests (threads_request_response), only an answer in the same Request stands for it
 *   (request-groups.ts answerStands; 2026-12-26: a question lost its "No reply yet" by an answer in another Request, and nobody had answered it).
 * - the words that held it were replaced by the result of the hand-off they came from (holdReplaced), or the thread's summary
 *   answers it and no reply records that summary (an older writer's: summaryAnswers); never a question that needs an answer
 *   of its own Request: every summary written since is a reply, and says so where it answers none (unnamed-answer.ts).
 * None of it holds for one handed to a task whose result has not come: it waits, whatever he pressed or was answered
 * after it, until that task is done or an answer comes to it (2026-12-26: the node answered his next message and closed
 * the card, and the result came to a card he no longer sees).
 * One covered by an answer kept elsewhere is handled, whatever he has done with that answer (2026-12-25: 110 boxes said Needs
 * you with nothing in them to read or press): he is asked to read it in one place, the box it is kept in (Served5.elsewhere). A
 * message still on its way is covered by nothing. Pure.
 */
function coveredIn(t: Status5Thread, requests: readonly RequestView[], hisIn: ReturnType<typeof hisOf>, onItsWay: (id: string) => boolean): Covered {
  const also = new Map<ThreadReply, string[]>();
  const heard = new Set<string>(), others = new Set<string>();
  const naming = new Map<string, ThreadReply[]>();
  for (const v of requests) for (const r of v.replies) for (const no of r.for ?? []) {
    const key = requestKey(no, v.node);
    naming.set(key, [...(naming.get(key) ?? []), r]);
  }
  const back = t.state === 'answered' || t.state === 'pending' || t.state === 'needs';
  const fullAnswers = (back ? repliesUnderHis(t, requests, true) : []).filter(({ r }) => r.kind === 'answer' || (carriesWords(r) && (t.state !== 'needs' || !!r.acted))).sort((a, b) => a.r.at.localeCompare(b.r.at));
  const stands = answerStands(t);
  const under = (r: ThreadReply, id: string) => also.set(r, [...(also.get(r) ?? []), id]);
  let unrecorded: boolean | undefined;
  const alone = () => (unrecorded ??= summaryUnsaid(t, requests, true));
  for (const v of requests) {
    const his = hisIn.get(v)!;
    if (!his.length) continue;
    const names = v.no === undefined ? [] : naming.get(requestKey(v.no, v.node)) ?? [];
    for (const { m, unnumbered, pick, answers } of his) {
      const { id } = m;
      if (onItsWay(id)) continue;
      // An answer that names the request answers what he did on it before, never what he did there after.
      const named = unnumbered ? names.filter(answers) : names;
      const news = named.filter((r) => !isTold(r));
      for (const r of news) under(r, id);
      const said = [...v.replies.filter(answers), ...named];
      const hand = handOffOf(m as never);
      if (hand && !hand.settledAt && !said.some((r) => !isTold(r) && r.at > hand.at) && !holdReplaced(t as never, m as never)) { others.add(id); continue; }
      if (news.length || said.some((r) => !isTold(r))) continue;
      const last = said.reduce((a, r) => (r.at > a ? r.at : a), '');
      if (said.some((r) => hisOwnAct(r.acted?.how) && r.acted!.at >= last)) { heard.add(id); continue; }
      const since = [last || reachedAt(m as { at: string; arrivedAt?: string }), hand?.settledAt ?? '', takenOffAt(m)].sort().pop()!;
      // An act has no number for words to be filed under: those said after it may stand under a request he sent before. A choice asks for none, so any words after it show it was taken up.
      const answer = fullAnswers.find((x) => (unnumbered || x.asked >= m.at) && x.r.at > since && (pick ? !x.r.noAnswer || tookUp(x.r, m) : !x.r.noAnswer && stands(x.under, id)));
      if (answer) under(answer.r, id);
      else if (holdReplaced(t as never, m as never) || (!stands.own(id) && alone() && summaryAnswers(t as never, m as never))) heard.add(id);
    }
  }
  return { also, heard, others };
}

/**
 * The node said this answer was wrong and gave the right one in the same Request (`corrects`): it stays to be seen as
 * history, and only the newest asks to be read, so a wrong answer never asks beside its correction. Read off the correction each time, never
 * stored, so with the correction gone the answer asks again. Words that only tell how the work goes correct nothing.
 */
const corrected = (r: ThreadReply, replies: readonly ThreadReply[]): boolean => replies.some((x) => x !== r && !!x.corrects && x.replaces === r.name && !isTold(x));

const NOTHING_COVERED: Covered = { also: new Map(), heard: new Set(), others: new Set() };
const NO_PLACES: Pick<ReturnType<typeof placesOf>, 'drawnIn'> = { drawnIn: () => [] };

/** Every message of `t`. `boxes` false: for the thread's own status alone, which no box changes, and which every list asks of every thread. Pure. */
export function statusItemsOf(t: Status5Thread, { boxes: withBoxes = true }: { boxes?: boolean } = {}): Served5[] {
  if (isPointer(t)) return [];
  const out: Served5[] = [];
  if (withBoxes) for (const m of t.messages) out.push({ key: m.id, item: { author: 'him' } });
  const opener = t.opener as (Status5Thread['opener'] & { id?: string; snoozed?: ReplySnooze }) | undefined;
  let standing = false;
  // The first post's own item, and the question it is one message with.
  let post: { asks: ThreadReply; item: Served5 } | undefined, postBox: Served5 | undefined;
  const wayOf = new Map(t.messages.map((m) => [m.id, (m as { delivery?: { state?: string } }).delivery?.state]));
  // A message of his the agent marked as asking nothing waits for nothing, whatever its words.
  const asks = new Set(withBoxes ? t.messages.filter((m) => (asksAnswer(m) || letterWordsWait(m)) && !(m as { asksNothing?: true }).asksNothing).map((m) => m.id) : []);
  const requests = requestsOf(t);
  const isOnItsWay = (id: string) => { const way = wayOf.get(id); return way === 'pending' || way === 'claimed'; };
  const hisIn: ReturnType<typeof hisOf> = withBoxes ? hisOf(t, requests) : new Map();
  const { also, heard, others } = withBoxes ? coveredIn(t, requests, hisIn, isOnItsWay) : NOTHING_COVERED;
  // The first post of a letter or a Board choice he has yet to answer is that decision, not words beside it.
  const item = holdsItem(t as Parameters<typeof holdsItem>[0]);
  const covered = new Set([...heard, ...[...also.values()].flat()]);
  // Whether he waits for the agent on a message of his: for an answer in words (`owed`), or for something done about a choice he pressed (`picked`).
  const waits = ({ m: { id }, answers, pick }: His, news: readonly ThreadReply[]): Served5 => {
    const still = (pick || asks.has(id)) && (others.has(id) || (!covered.has(id) && !news.some((r) => wayOf.get(id) === 'dropped' || answers(r)))), owed = still && !pick;
    return { item: { author: 'him' }, boxes: [id], owed, ...(still && pick ? { picked: true } : {}), ...(owed && isOnItsWay(id) ? { onItsWay: true } : {}), ...(owed && others.has(id) ? { withOthers: true } : {}) };
  };
  const byId = messagesById(t);
  for (const v of requests) {
  const stood = standingAsk(v.replies, t);
  const boxes = v.messageIds.length ? v.messageIds : [OPENER_KEY];
  const { drawnIn } = withBoxes ? placesOf(byId, v, boxes) : NO_PLACES, his = hisIn.get(v) ?? [];
  const slots = withBoxes ? his.flatMap((x) => { const on = inSlotOf(t, x, v.replies); return on.length ? [{ id: x.m.id, on }] : []; }) : [];
  // The boxes `r` is the answer of: those its words are drawn in, and those of his messages elsewhere it answers.
  const saidIn = (r: ThreadReply): Pick<Served5, 'boxes' | 'elsewhere'> => { const here = drawnIn(r), elsewhere = [...new Set([...(also.get(r) ?? []), ...slots.flatMap((s) => (s.on.includes(r) ? [s.id] : []))])].filter((id) => !here.includes(id)); return { boxes: [...here, ...elsewhere], ...(elsewhere.length ? { elsewhere } : {}) }; };
  const news = v.replies.filter((r) => !isTold(r));
  const its = opener && v === requests[0] && !hisOpener(opener) ? postAsk(v.round, v.replies, opener.from) : null;
  // Each box of his, before the node's words in it: he waits for an answer there until one says more than "on it", or he is through with it (coveredIn).
  // Words that are the decision's stand in its box; a first post with nothing else to say has no box of its own.
  // A first post filed beside the question of the same moment is in the question's own box while the thread itself asks it, where the
  // card draws the two as one message (thread-box-one-message.ts withFirstPost, by the same switch). Asked by the task's
  // item, or kept open while the thread stands elsewhere, the question has a box of its own words alone, and the post stands by itself: a message
  // he has read or not (2026-12-27: it said "Needs you" with no key, over the question's own choices).
  const apart = !!its && v.replies.some((r) => r !== its && isOpenerCopy(r)) && (its === stood || standsAlone(its, t)) && !(its === stood && t.state === 'needs' && !(t as { heldAsk?: unknown }).heldAsk && (item || eachMessageRead()));
  const decides = (r: ThreadReply): boolean => r === stood || standsAlone(r, t) || (isOpenerCopy(r) && !apart && (item || (!!its && its === stood)));
  const drawnAlone = v.messageIds.length > 0 || !v.replies.length || v.replies.some((r) => !decides(r));
  if (withBoxes && drawnAlone) boxes.forEach((b, i) => {
    const box: Served5 = v.messageIds.length ? waits(his[i]!, news) : { item: { author: 'him' }, boxes: [b], owed: false };
    out.push(box);
    if (b === OPENER_KEY) postBox = box;
  });
  for (const x of his) if (x.unnumbered) out.push(waits(x, news));
  for (const r of v.replies) {
    const reply = { ...(v.no !== undefined ? { req: v.no } : {}), ...(v.node ? { node: v.node } : {}), r };
    // The first post's copy among its replies is the first post: its id and its snooze are on the post.
    const copy = isOpenerCopy(r) || (r === its && r.name === `${v.round}1`);
    const key = r.id ?? (copy ? opener?.id : undefined);
    const snoozed = snoozeOf(r, opener, copy);
    if (r.kind === 'ask') {
      const stands = r === stood || standsAlone(r, t);
      if (stands) standing = true;
      // One that stands is his to answer; one that no longer stands is history.
      // The card Walnut opened for the task's question, put aside by him while the task still asks it: aside with it.
      // A snooze that ended puts nothing aside: the question then waits as one with none does, never news to read.
      const put = (t as { snoozed?: ReplySnooze & { ended?: unknown } }).snoozed;
      const aside = r === its && !stands && !r.acted && holdsItsAsk(t) && !put?.ended ? put : undefined;
      const said: Served5 = { key, reply, ...(r === its && !apart && opener?.id && opener.id !== key ? { post: opener.id } : {}), item: { author: 'node', kind: r.kind, decision: decidesNow(r, t, stands), acted: (!stands && !aside) || !!r.acted, ...(snoozed ?? aside ? { snoozed: snoozed ?? aside } : {}) }, ...(stands ? { boxes: [DECISION_KEY] } : saidIn(r)), ...(stands ? {} : { ended: askEnd(r, t.messages as never) }) };
      out.push(said);
      if (r === its) post = { asks: r, item: said };
      continue;
    }
    // Words the write that put the question filed beside it (stored before they were one): what the question says, they say.
    if (copy && its && isOpenerCopy(r) && !apart) {
      const stands = its === stood;
      const said: Served5 = { key, reply, item: { author: 'node', kind: its.kind, decision: decidesNow(its, t, stands), acted: !stands || !!its.acted }, boxes: [stands ? DECISION_KEY : OPENER_KEY], ...(stands ? {} : { ended: askEnd(its, t.messages as never) }) };
      out.push(said);
      post ??= { asks: its, item: said };
      continue;
    }
    // A first post he wrote himself is his own words: nothing to read, and its card draws no key for it.
    const author = copy && hisOpener(opener) ? 'him' : 'node';
    out.push({ key, reply, item: { author, kind: r.kind, acted: !!r.acted || decides(r) || corrected(r, v.replies), ...(snoozed ? { snoozed } : {}) }, ...(isTold(r) ? {} : decides(r) ? { boxes: [DECISION_KEY] } : saidIn(r)), ...(wasQuestion(r) && r.acted ? { ended: askEnd(r, t.messages as never) } : {}) });
  }
}
  // A decision held on the thread with no reply of its own (a task's held ask read onto it, an older
  // writer's choices): the node waits on his answer. One asked in a task is answered there.
  if (!standing && !t.closed && t.state === 'needs' && !(t.askedIn && !t.askedIn.answered)) {
    // His until he acts on that very question, whatever the stored state still says: a choice he made leaves the thread at work at
    // once. A task's own question asked again under its id is newer than his pick on it. One with no choices, or no record, on the thread is his just the same.
    const { heldAsk, needsAt } = t as { heldAsk?: { at?: string }; needsAt?: string }, asked = heldAsk?.at ?? needsAt ?? '';
    const over = requests.some((v) => v.replies.some((r) => r.kind === 'ask' && r.askId === t.askId && (hisOwnAct(r.acted?.how) || decisionSettled(r)) && r.acted!.at >= asked));
    if (!over) {
      out.push({ key: DECISION_KEY, item: { author: 'node', kind: 'ask', decision: true }, boxes: [DECISION_KEY] });
      // The same question by its id, held by the task's report while the node wrote on under it: its first post waits with it, in its box.
      // Never one he answered: asked again after that, the asking he answered is over (2026-12-27: it opened whole again, "Needs you", with its options off).
      if (post && post.asks.askId && post.asks.askId === t.askId && !decisionSettled(post.asks)) {
        const { item: said } = post;
        said.item = { ...said.item, decision: true };
        said.boxes = [DECISION_KEY];
        delete said.ended;
        if (postBox && !out.some((x) => x !== postBox && x.boxes?.includes(OPENER_KEY))) postBox.boxes = [];
      }
    }
  }
  // A summary no reply records has no act to go by: the old marks say whether he read it, as its box on the card does.
  const summary = unreadUnrecorded(t, requests);
  if (summary) out.push({ item: { author: 'node', kind: 'update' }, boxes: [SUMMARY_KEY], words: summaryText(t) });
  // So has a first post or an answer kept as words alone; one the summary says is that message.
  for (const u of unrecordedOf(t)) if (!u.read && !(summary && keepsSummaryAt(t, u.under))) out.push({ item: { author: 'node', kind: 'update' }, boxes: [u.under], words: u.text });
  return out;
}

/**
 * Status5.unrecorded: a first post or an answer kept as words alone (thread-unrecorded.ts) and a summary no message says, read or
 * not, by the rule statusItemsOf counts the unread ones by, each under the id a press on it is taken by (thread-answer-ack.ts): a
 * summary that is an answer or the first post (cardHost) is that message there, never the summary. A read summary under a standing
 * question is not told: such words are that question's. `unread`: statusItemsOf counts the summary unread. Undefined: there are
 * none, or a message of the node's has no number yet: the next write makes its reply, and till then it could not be named here. Pure.
 */
function unrecordedWords(t: Status5Thread, unread: boolean, now: number): Record<string, MessageStatus5> | undefined {
  const post = t.opener as (NonNullable<RequestThread['opener']> & { by?: string }) | undefined;
  if ((post?.text?.trim() && post.req === undefined && !hisOpener(post as never)) || t.messages.some((m) => m.req === undefined && !!answerTo(m)?.text.trim())) return undefined;
  const out: Record<string, MessageStatus5> = {};
  for (const u of unrecordedOf(t)) out[u.under] = u.read ? 'acknowledged' : 'read';
  // His own words, as how he answered a letter, are none of the node's.
  if (unread || (t.reply_by !== 'human' && t.state !== 'needs' && !!cardSays(t)?.text.trim() && summaryUnsaid(t))) {
    const host = cardHost(t as never, now);
    if (!host) out[SUMMARY_KEY] = unread ? 'read' : 'acknowledged';
    else if (unread) for (const id of host.opener ? [OPENER_KEY] : host.messages.map((m) => m.id)) if (id in out) out[id] = 'read';
  }
  return Object.keys(out).length ? out : undefined;
}
/**
 * The open thread's summary says words none of its replies says, and he has not read it. No write makes one since 2026-12-26
 * (thread-requests-write.ts summariesSaid); those of before get their reply by the step `summary_reply` (thread-summary-said.ts).
 * It must stay until that step has run on every store, and while an Undo can still give back a card as it was before the step:
 * without it such a card would say nothing of words he has not read. Pure.
 */
function unreadUnrecorded(t: Status5Thread, requests: ReturnType<typeof requestsOf>): boolean {
  return !t.closed && summaryUnread(t as never) && summaryUnsaid(t, requests);
}
/**
 * The thread holds a summary, read or not, with words none of its messages says. One that is the answers to several of his
 * questions, joined for the card, is said by them together: each is his to read by itself, and the card's copy asks nothing more.
 * `asAnswer`: a message filed for it after the fact (ThreadReply.noAnswer) does not count, so the step that files one changes
 * nothing of what the summary answered. Pure.
 */
export function summaryUnsaid(t: Status5Thread, requests?: readonly RequestView[], asAnswer = false): boolean {
  if (!summaryHead(t) || (!asAnswer && namesStored(t, SUMMARY_KEY))) return false;
  const on = messagesByName(requests ?? requestsOf(t)), its = messagesAt(t, SUMMARY_KEY, on), last = t.last ? on.get(t.last) : undefined;
  // The decision the card names for its words (OrgThread.last), answered by him: they are that one, whatever its message says of them (2026-12-29: it came back as news).
  if (last?.kind === 'ask' && hisOwnAct(last.acted?.how) && !(asAnswer && last.noAnswer)) return false;
  if (!its.length) return true;
  // The same words may be an answer too, kept where they stand on a message of his: that place says which, and that it is the summary.
  return asAnswer && its.some((r) => r.noAnswer) && !placesOn(t).some((p) => p !== SUMMARY_KEY && !!keepsSummaryAt(t, p) && messagesAt(t, p, on).some((r) => !r.noAnswer));
}
/** With the task's question read onto the card (heldAsk), the summary leads with that question: only what the card's own summary says is a summary here. */
const summaryText = (t: Status5Thread): string => { const held = (t as { heldAsk?: { reply?: string } }).heldAsk; return (held ? held.reply : descriptionOf(t as Parameters<typeof descriptionOf>[0])) ?? ''; };

/**
 * The soonest time after `now` (ms) a message of `t` comes back from its snooze, or null: when its
 * status (and maybe its thread's) changes with no write at all, so a reader reads again then. Pure.
 */
export function nextWaitEnd(t: { messages?: ReadonlyArray<{ replies?: ReadonlyArray<{ snoozed?: { until: string } }> }>; opener?: { snoozed?: { until: string }; replies?: ReadonlyArray<{ snoozed?: { until: string } }> } }, now: number): number | null {
  let soonest: number | null = null;
  const see = (s: { until: string } | undefined) => {
    const end = s ? Date.parse(s.until) : NaN;
    if (end > now && (soonest === null || end < soonest)) soonest = end;
  };
  see(t.opener?.snoozed);
  for (const r of t.opener?.replies ?? []) see(r.snoozed);
  for (const m of t.messages ?? []) for (const r of m.replies ?? []) see(r.snoozed);
  return soonest;
}

const RANK: Record<ThreadStatus5, number> = Object.fromEntries(THREAD_STATUSES5.map((s, i) => [s, i])) as Record<ThreadStatus5, number>;
/** The most urgent of `a` and `b`. */
export const moreUrgent5 = (a: ThreadStatus5, b: ThreadStatus5): ThreadStatus5 => (RANK[b] < RANK[a] ? b : a);

const BOX_RANK: Record<Drawn5, number> = { decide: 0, read: 1, works: 2, wait: 3, acknowledged: 4 };
/** A box's status with one more of its words: the most urgent wins. */
const boxWith = (was: Drawn5 | undefined, says: Drawn5): Drawn5 => (was !== undefined && BOX_RANK[was] <= BOX_RANK[says] ? was : says);

/** What a message's status counts for its thread: an acknowledged one counts for nothing. */
const COUNTS: Record<MessageStatus5, ThreadStatus5 | null> = { decide: 'decide', read: 'read', wait: 'wait', acknowledged: null };

/** Who works now: the tasks he reads as Working, and the task that backs its own threads (thread-at-work.ts, as the groups read them). */
export interface Work5 { working?: WorkingTasks; backing?: string }

/**
 * Where the node says the thread stands, its messages aside: Done (closed, or a result he has read),
 * Wait (handed to someone, its decision asked in a task, or a task's work that nobody does now), else
 * WIP. One he acknowledged while its work went on is still the node's work, until the node says
 * otherwise. The groups Working, Waiting and Done read the same (thread-groups.ts; the guard:
 * tests/core/org/thread-status5-groups-guard.test.ts). Pure but for the at-work switch.
 */
export function nodeStands(t: Status5Thread, { working, backing }: Work5): ThreadStatus5 {
  if (t.closed) return 'done';
  if (t.askedIn && !t.askedIn.answered) return 'wait';
  // One question with no answer, and it is not over: acknowledging every readable message must not show Done over an unanswered question.
  if (resultOver(t)) return !questionOwed(t) ? 'done' : unansweredOf(t).every((id) => withOthers(t).includes(id)) ? 'wait' : 'wip';
  const live = atWork(t, working);
  if (t.state !== 'pending') return !live && !!working && workingByTaskOn() && withTasks(t) && !nodeWorks(t, working, backing) && t.state !== 'needs' && t.state !== 'answered' ? 'wait' : 'wip';
  const goesOn = isKnown(t) && (placedSinceAck(t)?.to ?? (t.ackedResult === false ? 'working' : 'waiting')) === 'working';
  return goesOn || (live && placedSinceAck(t)?.to !== 'waiting') ? 'wip' : 'wait';
}

/** The messages a thread's own status is of (statusItemsOf without boxes), kept per thread: the list, its groups and its counts each ask it. No time is in them. */
const OWN_ITEMS = { of: (t: Status5Thread): readonly StatusItem[] => statusItemsOf(t, { boxes: false }).map((x) => x.item), kept: new WeakMap<object, { switches: string; out: readonly StatusItem[] }>() };

const boxesOf = (is: (x: Served5) => boolean | undefined) => ({ of: (t: Status5Thread): readonly string[] => { const ids = new Set(statusItemsOf(t).flatMap((x) => (is(x) ? x.boxes ?? [] : []))); return ids.size ? t.messages.flatMap((m) => (ids.has(m.id) ? [m.id] : [])) : []; }, kept: new WeakMap<object, { switches: string; out: readonly string[] }>() });
const OWED = boxesOf((x) => x.owed), PICKED = boxesOf((x) => x.picked), WITH_OTHERS = boxesOf((x) => x.withOthers);
/** Of unansweredOf, those handed to a task whose result has not come. Pure. */
export const withOthers = (t: Status5Thread): readonly string[] => keptReading(t, WITH_OTHERS);
/**
 * THE judge of what he still waits for an answer to: his messages on `t` that nobody answered (coveredIn), by id, oldest first.
 * What the card says (Status5.unanswered), what an agent's read counts and what a close is refused for are this one list
 * (2026-12-26: a second judge refused the close of a card that said nobody waits). A closed thread's too: who asks knows it is closed. Pure.
 */
export const unansweredOf = (t: Status5Thread): readonly string[] => keptReading(t, OWED);
/**
 * The choices he pressed on `t`, and his answers the agent marked, that the agent wrote nothing after, by the same rule and oldest first. They ask for no answer in
 * words, so no card says one is missing; the decision he pressed them on is owed an act before it is asked again (thread-return.ts). Pure.
 */
export const pickedOf = (t: Status5Thread): readonly string[] => keptReading(t, PICKED);
/** A question of his on `t` has no answer yet: it keeps in progress a thread that would else be Done. Pure. */
export const questionOwed = (t: Status5Thread): boolean => unansweredOf(t).length > 0;

const isPointer = (t: Status5Thread): boolean => !!t.movedTo || !!t.mergedInto || (isPointerThread(t) && !unreadUnrecorded(t, []));

/** Where the node says `t` stands (`s`) with what its messages and what is below it say. */
function withAll(t: Status5Thread, s: ThreadStatus5, messages: readonly MessageStatus5[], now: number, children: readonly ThreadStatus5[]): ThreadStatus5 {
  // A closed thread is Done by itself, whatever in it he has not read: its messages keep their own status.
  if (!t.closed) for (const m of messages) { const c = COUNTS[m]; if (c) s = moreUrgent5(s, c); }
  for (const c of children) s = moreUrgent5(s, c);
  // Set aside by the agent, a question he has not answered is his all the same (thread-view.ts snoozedNow).
  return !isPointer(t) && !t.closed && snoozedNow(t, now) ? 'wait' : s;
}

/** Status5.putBack: each message, and each box with nothing else of the node's in it, whose mark is the repair's. */
function putBackIn(t: Status5Thread, items: readonly Served5[], says: Readonly<Record<string, string>>, ended: Readonly<Record<string, AskEnd>>): { putBack?: Record<string, true> } {
  const back = (t as { putBack?: { at: readonly string[]; boxes?: readonly string[]; summary?: readonly string[] } }).putBack;
  if (!back) return {};
  // A first post and a summary filed since have a mark of their own time.
  const by = (r: ThreadReply): boolean => !!r.acted && (back.at.includes(r.acted.at) || (r.acted.how === 'legacy' && (r.from === 'opener' ? !!back.boxes?.includes(OPENER_KEY) : r.from === 'summary' && !!back.summary?.includes(r.at))));
  const out: Record<string, true> = {}, others = new Set<string>(), its = new Set<string>();
  for (const { key, post, item, reply, boxes = [] } of items) {
    if (item.author === 'him') continue;
    const mine = !!reply && by(reply.r);
    if (mine) for (const k of [key, post]) if (k) out[k] = true;
    for (const b of boxes) (mine ? its : others).add(b);
  }
  for (const b of its) if (!others.has(b)) out[b] = true;
  const summary = summaryAt(t as never);
  for (const k of [...(back.boxes ?? []), ...(summary && back.summary?.includes(summary) ? [SUMMARY_KEY] : [])]) if (!others.has(k)) out[k] = true;
  const told = Object.keys(out).filter((k) => says[k] === 'acknowledged' && !ended[k]);
  return told.length ? { putBack: Object.fromEntries(told.map((k) => [k, true as const])) } : {};
}

/**
 * The thread's status and each message's at `now` (ms): the most urgent of its messages, the node's
 * own word (nodeStands), and `children` (what is right below it: statusTree). In this order: a closed
 * thread is Done, whatever he has not read in it; then `children`, so a decision below it is never hidden;
 * then an open thread snoozed now is Wait. A thread record that holds no conversation here (a
 * merge's or a move's pointer) is Done. Pure.
 */
export function status5Of(t: Status5Thread, now: number, children: readonly ThreadStatus5[] = [], work: Work5 = {}): Status5 {
  const messages: Record<string, MessageStatus5> = {};
  const pointer = isPointer(t);
  let s: ThreadStatus5 = pointer ? 'done' : nodeStands(t, work);
  const drawnAs: Record<string, Drawn5> = {}, waits = new Set<string>(), told = new Set<string>();
  const over: Record<string, AskEnd> = {}, byId = messagesById(t);
  const items = pointer ? [] : statusItemsOf(t).map((x) => ({ ...x, m: messageStatus(x.item, now) }));
  // Where a box he waits on stands: with the node, or with whom it handed the thread to; on a closed thread nothing is waited on.
  const waitsOn: Drawn5 = s === 'wip' ? 'works' : s === 'wait' ? s : 'acknowledged';
  for (const { key, post, boxes: drawn, elsewhere, owed, onItsWay, withOthers, m, ended, reply } of items) {
    for (const k of [key, post]) if (k) messages[k] = m;
    if (ended && m === 'acknowledged') { for (const k of [key, post]) if (k) over[k] = ended; if (drawn?.includes(OPENER_KEY)) over[OPENER_KEY] ??= ended; }
    // A message still on its way is work to come, whatever the node said before it.
    const says: Drawn5 = owed ? (t.closed ? waitsOn : onItsWay ? 'works' : withOthers ? 'wait' : waitsOn) : m;
    for (const b of drawn ?? []) { drawnAs[b] = boxWith(drawnAs[b], elsewhere?.includes(b) ? 'acknowledged' : says); if (owed && !t.closed) waits.add(b); if ((m === 'read' || m === 'decide') && !reply?.r.noAnswer && !(reply && besideTakenOff(reply.r, byId.get(b)))) told.add(b); }
  }
  s = withAll(t, s, items.map((x) => x.m), now, children);
  // A message of his that opened no request (an ok, a choice) asks for nothing.
  if (!pointer) for (const m of t.messages) drawnAs[m.id] ??= 'acknowledged';
  const boxes = Object.fromEntries(Object.entries(drawnAs).filter(([, x]) => x !== 'works')) as Record<string, BoxStatus5>;
  if (over[OPENER_KEY] && boxes[OPENER_KEY] !== 'acknowledged') delete over[OPENER_KEY];
  // One whose box says a word of the node's has that word for its answer; words that say they answer none are none, for a question that needs its own.
  const { own } = answerStands(t);
  const unanswered = (waits.size ? t.messages.map((m) => m.id) : []).filter((b) => waits.has(b) && ((boxes[b] !== 'read' && boxes[b] !== 'decide') || (own(b) && !told.has(b))));
  // What nobody answered (unansweredOf: `waits`, on an open card) is never served as handled, whatever the node wrote since: it is the
  // work going on, not a message he is through with.
  for (const m of t.messages) if (waits.has(m.id) && messages[m.id] === 'acknowledged') delete messages[m.id];
  const unrecorded = pointer ? undefined : unrecordedWords(t, items.some((x) => x.boxes?.includes(SUMMARY_KEY)), now);
  return { thread: s, messages, boxes, ...(unrecorded ? { unrecorded } : {}), ...(Object.keys(over).length ? { ended: over } : {}), ...putBackIn(t, items, { ...messages, ...boxes, ...unrecorded }, over), ...(unanswered.length ? { unanswered } : {}) };
}

/** The thread's status alone, the one status5Of gives it, without the boxes: every list and count asks it of every thread. Pure. */
export function threadStatus(t: Status5Thread, now: number, children: readonly ThreadStatus5[] = [], work: Work5 = {}): ThreadStatus5 {
  if (isPointer(t)) return withAll(t, 'done', [], now, children);
  return withAll(t, nodeStands(t, work), keptReading(t, OWN_ITEMS).map((x) => messageStatus(x, now)), now, children);
}

/**
 * A message on `t` is still his: a decision that stands, words he has not acted on, or one snoozed until later.
 * Every door that closes a card without an act of his asks this first, so none counts unread by a rule of its
 * own (2026-12-25: they read the old answer field alone, and a card closed over numbered replies he never saw). Pure.
 */
export const holdsForHim = (t: Status5Thread, now: number): boolean => !isPointer(t) && keptReading(t, OWN_ITEMS).some((x) => messageStatus(x, now) !== 'acknowledged');

// What his view lists is what needs him by this rule (thread-view.ts shownToHim): one answer for the list, the group and the word.
setHisByActs((t, now) => {
  if (!statusReads()) return undefined;
  const own = t as unknown as Status5Thread;
  return !isPointer(own) && keptReading(own, OWN_ITEMS).some((x) => needsHim5(messageStatus(x, now)));
});

/** A thread's two statuses: its own, which every list, group and count reads, and the most urgent of itself and everything below it, said only where what is below is in sight. */
export interface TreeStatus5 { own: Status5; tree: ThreadStatus5 }

/**
 * Both statuses of every thread at `now` (ms), read over the node's whole list. One pass over the tree,
 * bottom up, each thread judged by itself: with something more urgent right below it, it says that.
 * Only one that waits is judged once more, with that as `children`: put aside, it waits whatever is
 * below it (status5Of), and nothing else in its own answer tells which wait it is. A snooze is on the
 * card he pressed, never on what hangs under it: each thread below says its own, and the threads above
 * the snoozed one count them past it. A parent that only groups (isGroupThread) has nothing of its own:
 * Done, or what is below it.
 * `judge` answers nothing for a record it cannot read, which then counts only for what is below it.
 * Pure but for `judge`.
 */
export function statusTree<T extends Status5Thread & { id: string; group?: unknown; branchOf?: ThreadBranchOf }>(
  threads: readonly T[], now: number, work: Work5 = {}, { up, order }: Pick<LayerTree, 'up' | 'order'> = layerTree(threads),
  judge: (t: T, children: readonly ThreadStatus5[]) => Status5 | undefined = (t, children) => status5Of(t, now, children, work),
): Map<string, TreeStatus5> {
  const byId = new Map(threads.map((t) => [t.id, t] as const));
  const out = new Map<string, TreeStatus5>();
  // The most urgent thing under each parent, so far.
  const below = new Map<string, ThreadStatus5>();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]!;
    const t = byId.get(id)!;
    // Only a thread that is here has a place in the Tree (standsHere): what hangs under a pointer stands at the top there, so no thread above says it.
    const here = standsHere(t);
    const under = (here && below.get(id)) || 'done';
    const group = isGroupThread(t);
    const own: Status5 | undefined = group ? { thread: 'done', messages: {}, boxes: {} } : judge(t, []);
    const tree = !own || group ? under : RANK[under] >= RANK[own.thread] ? own.thread : own.thread === 'wait' ? judge(t, [under])?.thread ?? 'wait' : under;
    if (own) out.set(id, { own, tree });
    const parent = up.get(id)?.id;
    // What is below goes on up whatever this one says of it: a snoozed one hides nothing from those above it.
    if (parent && here) below.set(parent, moreUrgent5(below.get(parent) ?? 'done', moreUrgent5(tree, under)));
  }
  return out;
}
