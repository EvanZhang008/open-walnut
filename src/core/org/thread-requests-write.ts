/**
 * The write side of requests and replies (thread-requests.ts): one pure
 * layer every write of a node's threads goes through (threads-store.ts mutateThreads), so no door is
 * missed. It reads what the write left (and the file before it) and:
 *
 * 1. numbers: a thread without a number gets T<n>, every message or first post not in a request yet
 *    joins the request before it (his lines sent in a row before any reply) or starts a new one
 *    (#<n>, the next round letter of its thread); his act on a reply (`act`, as an older release filed his thanks)
 *    and his choice on a decision are no request: they act on one (`reactsTo`). A thread written before the switch is
 *    numbered whole at its node's first write, oldest first, its answers becoming its replies. Numbers
 *    are per node and never given twice (the marks: thread-numbers.ts).
 * 2. replies (thread-requests-replies.ts), on any write that is no move, each of the kind its card
 *    line said when the door hands the lines' words (`said`; reply-said.ts), and
 *    under the request it named once the server checked that place (thread-requests-said.ts): a place
 *    refused is answered in `refused`, and the reply filed by the rule as before.
 * 3. acts: his reply typed in a box, his choice, his reaction, and (named by the door, `acts`) his
 *    Acknowledge or close mark the replies he acted on. Only a choice or a close answers a decision.
 *
 * A write that only moves things (a move between nodes, a merge, a split: `move`) files no reply and
 * no act: a message that arrives there is not new words. A message that arrives from another node
 * keeps its number, marked as that node's (`reqNode`), and its thread gets a number here.
 * 4. last, every message of a thread, his and the node's, gets its number in that thread and each
 *    reply its id (thread-message-numbers.ts), and what a door named by id (`items`) is set.
 * Pure: the caller hands the marks it holds and keeps the ones returned.
 */
import { mergeWrote, saidUnder } from './merge-wrote.js';
import { answeredAsk, joinsAfter, namesAnother, placeOf, typedAt } from './same-question.js';
import { askInWords } from './thread-status5.js';
import { asNamed, namedFirst, summaryNames, unsaidNow, withoutPutOn } from './which-message-name.js';
import { SUMMARY_PLACE } from './which-message.js';
import { actMarked, movedAway, type OrgThread, type ThreadsFile } from './threads-model.js';
import { cardView, exchangesOf, heldForHisAct, sharedAnswers, summaryUnread } from './thread-view.js';
import { says, standsIn } from './thread-text-stands.js';
import { sameEnd, twoTurns } from './one-reply.js';
import { descriptionOf, flat, splitEarlier } from './thread-reply-view.js';
import { decisionPick } from './choice-reads.js';
import { heldAskSeen, openedForAsk } from './held-marks.js';
import { sameDecisionId } from './ask-id-words.js';
import { closeTakenBack, endedByClose } from './thread-report-ask.js';
import { choicesAsked, withChoices } from './thread-ask-choices.js';
import { pickedIn, settledBy } from './thread-picked.js';
import { readTo } from './reads-nothing.js';
import { isDecisionAck } from './decision-ack.js';
import { hadBefore, handledBy } from './request-replied.js';
import { mayAnswer, personsReply } from './thread-answer-facts.js';
import { judged } from './asked-answer.js';
import { sameQuestion } from './thread-said-twice.js';
import { repeatsDecision } from './thread-card-boxes.js';
import { reworded, isOpenerCopy, type ItemStamps } from './thread-message-fields.js';
import { pickedAlone, pickOf, type RepickThread } from './thread-repick.js';
import { waitingDecisions } from './thread-decision-waits.js';
import { FIRST_ROUND, answeredByHim, isTold, answerMark, answerReply, actSettlesDecision, decisionSettled, askStands, carriesWords, isPointerThread, normalizeRequestFields, openerReply, postReplies, requestKey, requestOn, requestsOf, roundLetter, standingAsk, validTno, actedOn, type ReplyAct, type RequestFields, type RequestThread, type ThreadReply } from './thread-requests.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import type { Decides } from './held-over.js';
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { ASK_OVER, type AskOver } from '../ask-decision.js';
import type { ThreadMessage, ThreadWriter } from './thread-message-types.js';
import { fileCarried, fileReplies, fileSummary, wasAsked, type AskedBy } from './thread-requests-replies.js';
import { fileUnrecorded } from './thread-unrecorded-write.js';
import { fileAsks, releaseHeld } from './ask-unfiled.js';
import { placeWords, settlePlace, settleReport, standAgain } from './report-said.js';
import { plainLabels } from '../../lib/card-question.js';
import { endDecided, askSameOnce, askedUnderAgain, endReplaced, keepMoved, keepUndecided, leaveWaiting, type PointsThere } from './undecided-write.js';
import { eachMessageRead } from './reads-nothing.js';
import { leftOpen, questionsOn } from './undecided.js';
import { wasAnsweredThere, type TwinsEnd } from './answered-there.js';
import { wroteSinceNeeds } from './thread-return.js';
import { bareAskNote } from './ask-words.js';
import { joinedIds, type FiledIds, type TurnWrite } from './turn-write-mark.js';
import { saidFor, type SaidLine } from './reply-said.js';
import { waitsSaid } from './unnamed-answer.js';
import { newestOfChain, requestHomes, validateSaid, type RequestHomes, type SaidRefusal } from './thread-requests-said.js';
import { numberItems } from './thread-message-numbers.js';
import { recordsGoOn, recordsOf, seenIn, withRecords, type RecordsWrite } from './request-records.js';

/** The next numbers a node gives: a request's and a thread's. */
export interface NumberMarks { req: number; thread: number }
export const FIRST_MARKS: NumberMarks = { req: 1, thread: 1 };

/**
 * One reply he acknowledged by its name (`ack_replies`): its request's number, the node that gave it, the
 * name. `ask`: a question in words his Acknowledge reads (thread-requests-ack.ts namedRepliesRead); no
 * other decision is ever marked by an Acknowledge. `words`: the reply as his card drew it; one that says others now is not
 * read (thread-message-fields.ts reworded), asked again here under the lock.
 */
export interface NamedReply { req: number; node?: string; name: string; words?: string; ask?: true }

/**
 * His press on a card the door knows (an Acknowledge of some replies, or of the whole card). `replies`:
 * the replies he acknowledged by name on the retired request view, each marked alone, whatever the old
 * read marks say (his later message reads an answer there; a request keeps its own status).
 */
export interface RequestActs {
  thread: string; seen: ReadonlyArray<{ id: string; at?: string }> | 'all'; replies?: readonly NamedReply[];
  /** The write's known mark (`known`): what it read, he answered in his own words. */
  known?: true;
  /** A session's press on his word: it marks no holding words he must read himself (heldReply), as the old rules let it read none. */
  agent?: true;
  /** His own press of Acknowledge on this card (threads-store.ts pressActs): each reply it reads says so (ThreadReply.acted `by`). */
  pressed?: true;
  /** With `pressed`: the press's own time, which its acts take, so its Undo finds them by it at any age (thread-ack-undo.ts unreadAgain). */
  at?: string;
}

export interface WithRequestsOpts {
  /** The threads whose summary the node says in this write, new words or the same again. */
  spoke?: ReadonlySet<string>;
  /** What the last ended turn of the session that writes had read of his messages (reply-turn-read.ts readBefore), when known; a line of a turn's end has its own (SaidLine.readTo). */
  readTo?: string;
  /** One reply this write files as it is, beside all that stands there, on the thread it names (thread-covered.ts putSummary). */
  file?: { thread: string; put: (e: Edit) => void };
  /** The ids the agent's `supersedes` names on the card it writes: the questions of that card among them are over (undecided-write.ts endReplaced). */
  replaces?: { thread: string; ids: readonly string[] };
  /** What the write says of the decision it puts on a card: the one that waits there, or another (WriteOpts.decides). */
  decides?: Decides;
  /** The question it puts as a new one was told apart from the task's report's in the same words (ThreadDoor.newId). */
  apart?: boolean;
  /** The node whose file this is. */
  node: string;
  /** The marks the node holds (thread-numbers.ts). */
  marks: NumberMarks;
  /** The write's time. */
  at: string;
  acts?: RequestActs | null;
  /** The write only moves things; `from`: the node a thread or its messages came from; `outOf`: the thread there its messages were in, when that is another one; `back`: it is an Undo; `sameDecision`: a merge that says both cards are about one decision. */
  move?: { from?: string; outOf?: string; back?: true; sameDecision?: true } | null;
  /** What the card lines of the turn this write is for said of their replies, one per thread (the caller reads the switch). */
  said?: readonly SaidLine[] | null;
  /** How the question a card only showed for its task ended, when this write takes it off that card. */
  over?: { id: string } & AskOver;
  /** Whose turn ends with this write, and since when a decision it asked is that turn's (thread-requests-replies.ts AskedBy). */
  asked?: AskedBy | null;
  /** What a door sets by id on one thread (thread-message-numbers.ts ItemStamps: a reply's TL;DR, reply-to or snooze, the artifacts). */
  items?: ItemStamps | null;
  /** The session turn this write is for (turn-wrote.ts turnWritingNow), when known: its two doors are one reply. */
  turn?: TurnWrite | null;
  /** Whether a question of a card is only a pointer to one a task asks or asked him (node-view-compute.ts pointersOf). */
  points?: PointsThere;
  /** The request is no press of his (sessions/stand-in-client.ts): what it answers here ends no other card's question. */
  standIn?: boolean;
  /** Ends the questions he answered at another place, in this write or before it (answered-twins.ts endTwins). */
  twins?: TwinsEnd;
}

/** `next` with its numbers, replies and acts (see the header), the marks it leaves, the places of the lines' words it refused, and the threads it put an answer of the agent's on (`answered`: what `refused` says of those that wait there takes the place of what was told before), and the ids of the replies its turn's words are, by thread (`filed`). Pure. */
export function withRequests(cur: ThreadsFile, next: ThreadsFile, o: WithRequestsOpts): { file: ThreadsFile; marks: NumberMarks; refused: SaidRefusal[]; answered: string[]; filed: ReadonlyMap<string, FiledIds> } {
  // A card whose words name no message yet (written by an older version since the last start) is named first: all below reads it.
  ({ cur, next } = namedFirst(cur, next));
  const curThreads = new Map(cur.threads.map((t) => [t.id, t]));
  // Where each message was before the write, and where it is after, among the live threads (a closed
  // moved-away copy may share ids with a live thread: R3-5): a message that changed threads was moved
  // by this write (a merge or split inside any write, not only the doors that say `move`).
  const liveRecord = (t: OrgThread) => !isPointerThread(t) && !movedAway(t);
  const curThreadOf = new Map<string, string>();
  for (const t of cur.threads) if (liveRecord(t)) for (const m of t.messages) curThreadOf.set(m.id, t.id);
  // The mark a live card here gives each message it holds (undefined: this node's own number).
  const heldHere = new Map<string, string | undefined>();
  for (const t of cur.threads) if (liveRecord(t)) for (const m of t.messages) heldHere.set(m.id, m.reqNode);
  const curMsgs = new Set<string>();
  const curAnswers = new Set<string>();
  for (const t of cur.threads) for (const m of t.messages) { curMsgs.add(m.id); if (m.answer) curAnswers.add(`${m.id} ${answerMark(m.answer)}`); }
  const nextThreadOf = new Map<string, string>();
  for (const t of next.threads) if (liveRecord(t)) for (const m of t.messages) nextThreadOf.set(m.id, t.id);
  const edits = next.threads.map((t) => new Edit(t));
  const live = edits.filter((e) => !isPointerThread(e.t));
  const touched = live.filter((e) => curThreads.get(e.t.id) !== e.t);
  /**
   * The node a thread came from in this write, or null. Only a live thread moves in (a closed copy a
   * move left here never does: R3-3), and only one that is new here, came back over its pointer or
   * closed copy, or gained messages this file never held: the door's `move.from`, else a `movedFrom`
   * whose time is new here.
   */
  const fromOf = (e: Edit): string | null => {
    if (movedAway(e.t)) return null;
    const was = curThreads.get(e.t.id);
    const back = !was || isPointerThread(was) || movedAway(was);
    if (o.move?.from && o.move.from !== o.node) return back || e.msgs.some((m) => !curMsgs.has(m.id)) ? o.move.from : null;
    const mf = e.t.movedFrom;
    if (!mf?.task || mf.task === o.node) return null;
    // A merge taken back brings the thread home as it was, its earlier move with it: it came from nowhere in this write.
    if (was?.mergeKept && was.mergeKept.from.movedFrom?.at === mf.at) return null;
    return back || was!.movedFrom?.at !== mf.at ? mf.task : null;
  };
  const movedIn = new Set<Edit>();
  /** Threads a merge or split in this write moved messages into or out of, with the summaries of the threads on the other side. */
  const reshaped = new Map<Edit, string[]>();
  const curById = new Map(cur.threads.map((t) => [t.id, t]));

  // His words a merge or a split brought onto a card that asks him, before anything below reads them (asked-answer.ts).
  if (!o.move?.back) for (const e of live) {
    const was = curThreads.get(e.t.id);
    if (was) e.msgs.forEach((m, i) => { const from = curThreadOf.get(m.id); if (from !== undefined && from !== e.t.id) { const now = judged(was, m); if (now !== m) e.replaceMessage(i, now); } });
  }
  for (const e of live) {
    // A malformed field (a hand edit, a bad sync) is taken off, never thrown on.
    e.msgs.forEach((m, i) => { const n = normalizeRequestFields(m); if (n !== m) e.replaceMessage(i, n); });
    if (e.opener) { const n = normalizeRequestFields(e.opener); if (n !== e.opener) e.replaceOpener(n); }
    if (e.t.tno !== undefined && !validTno(e.t.tno)) e.setThread({ tno: undefined });
    const was = curThreads.get(e.t.id);
    const others = new Set<string>();
    for (const m of e.msgs) { const c = curThreadOf.get(m.id); if (c !== undefined && c !== e.t.id) others.add(c); }
    if (was && liveRecord(was)) for (const m of was.messages) { const n = nextThreadOf.get(m.id); if (n !== undefined && n !== e.t.id) others.add(n); }
    if (others.size) {
      const sources = [...others, e.t.id].map((id) => curById.get(id)).filter((t): t is OrgThread => !!t).map((t) => descriptionOf(t) ?? '').filter(Boolean);
      reshaped.set(e, sources);
    }
    const from = fromOf(e);
    if (from) {
      movedIn.add(e);
      // From another node: its numbers stay that node's; the thread takes back its number here when it
      // had one (it comes back over its own pointer or closed copy), else gets a new one. A message a live
      // card here holds already keeps the mark it has there; any other is an arrival, the copy a move left
      // here included: its bare number is the other node's now (read as this node's, it made one Request
      // of two on a merge).
      e.msgs.forEach((m, i) => { const node = heldHere.has(m.id) ? heldHere.get(m.id) : from; if (node && m.req !== undefined && !m.reqNode) e.setMessage(i, { reqNode: node }); });
      const back = !was || isPointerThread(was) || movedAway(was);
      if (back && e.opener?.req !== undefined && !e.opener.reqNode) e.setOpener({ reqNode: from });
      if (back) {
        const own = was && validTno(was.tno) ? was.tno : undefined;
        if (e.t.tno !== own) e.setThread({ tno: own });
      }
    }
    // Back home: a number this node gave is its own again, never a foreign one of the same node (round 2, N8).
    e.msgs.forEach((m, i) => {
      if (m.reqNode === o.node) e.setMessage(i, { reqNode: undefined });
      if (m.reactsTo?.reqNode === o.node) e.setMessage(i, { reactsTo: { req: m.reactsTo.req } });
    });
    if (e.opener?.reqNode === o.node) e.setOpener({ reqNode: undefined });
  }

  const marks = threadNumbers(live, live, o);

  // A write that only moves things files no reply and no act: neither does a thread moved in by any door.
  const acting = (e: Edit) => !o.move && !movedIn.has(e);
  // An answer this write put under a message that was here is filed below by what the write says (fileReplies), never as an old one.
  const heldBefore = (e: Edit, m: Msg) => !acting(e) || !curMsgs.has(m.id) || (!!m.answer && curAnswers.has(`${m.id} ${answerMark(m.answer)}`));
  // Before his pick is read below: the choice he picked is one of them, with its id.
  if (!o.move) for (const e of live) if (acting(e)) keepChoices(e, curThreads.get(e.t.id));
  const reactions = numberRequests(live, marks, curThreads, heldBefore);
  // A decision only its card shows gets its message here, so all below treats it as any other; an Undo gives back what was.
  if (!o.move?.back) { fileAsks(touched, curThreads, o.at, (id) => !!o.apart && o.decides?.get(id) === 'new'); cur = { ...cur, threads: cur.threads.map((t) => curThreads.get(t.id) ?? t) }; }
  const holds = o.file && live.find((e) => e.t.id === o.file!.thread && acting(e));
  if (holds) o.file!.put(holds);
  const again: AskedAgain = (e, askId, since) => askedAgain(curThreads.get(e.t.id), askId, since);
  for (const e of live) if (acting(e)) { keepAnswered(e, curThreads.get(e.t.id), o.at); keepShut(e, curThreads.get(e.t.id), o.at); openShut(e, curThreads.get(e.t.id)); if (o.over) fileAskOver(e, curThreads.get(e.t.id), o.over, o.node, o.at); settlePlace(e, curThreads.get(e.t.id), placedElsewhere(e, live, o.over), o.at); }
  // His act on a card (a press, or words or a choice of his) reads what he acts on alone: words there with no reply of their own get one first.
  for (const e of live) if (acting(e) && curThreads.has(e.t.id) && (o.acts?.thread === e.t.id || e.msgs.some((m) => !curMsgs.has(m.id)))) fileUnrecorded(e);
  let sharedNow: ReadonlySet<string> | undefined;
  const shared = () => (sharedNow ??= sharedAnswers(next.threads));
  placeReactions(reactions, curMsgs, acting, shared, again);
  /** His answers to a decision: no request of their own, words of his all the same. */
  const chosen = new Set(reactions.flatMap((r) => (r.how === 'choice' ? [r.id] : [])));
  const refused: SaidRefusal[] = [], answered: string[] = [];
  // The lines whose places stand: one refused names no Request.
  const placedLines = new Set<string>();
  if (!o.move) {
    // Where the node's own numbers are now, read once, only when a line names one that is not on its thread.
    let homes: RequestHomes | null = null;
    const homesNow = () => (homes ??= requestHomes(live.map((x) => x.t)));
    for (const e of live) {
      if (!acting(e)) continue;
      const before = curThreads.get(e.t.id);
      const madeHere = !before && !e.t.movedFrom && e.t.messages.every((m) => !curMsgs.has(m.id));
      // A write of the card's own words ends what its task's report put under its question, before they are filed.
      settleReport(e, before, o.at);
      const line = saidFor(o.said, e.t.id);
      const checked = line ? validateSaid(e, line, before, homesNow) : null;
      if (checked) refused.push(...checked.refused);
      if (checked?.place) placedLines.add(e.t.id);
      const waits = fileReplies(e, before && !isPointerThread(before) ? before : undefined, madeHere, o.at, reshaped.get(e) ?? null, line, o.said != null, checked?.place ?? null, o.turn ?? null, curThreads, o.asked ?? null, !!o.spoke?.has(e.t.id), line?.readTo ?? o.readTo, o.decides?.get(e.t.id) === 'new');
      if (waits !== undefined) answered.push(e.t.id);
      if (waits) refused.push(waitsSaid(e.t.id, waits));
      const bare = before && e.t.by !== 'human' ? bareAskNote(before, e.t) : null;
      if (bare) refused.push({ thread: e.t.id, what: 'words', code: 'bare', text: bare });
    }
    for (const e of live) if (acting(e)) boxReplies(e, curThreads.get(e.t.id), curMsgs, shared, chosen);
    if (o.acts) {
      const e = live.find((x) => x.t.id === o.acts!.thread);
      const before = curThreads.get(o.acts.thread), pressAt = o.acts.at ?? o.at;
      if (e && acting(e) && o.acts.replies?.length) actOnNamed(e, o.acts.replies, pressAt, !!o.acts.pressed);
      if (e && acting(e) && o.acts.known) actOnKnown(e, !!o.acts.agent, shared);
      if (e && acting(e) && before) actOnPress(e, before, o.acts.seen, pressAt, !!o.acts.agent, shared, !!o.acts.pressed, !!o.acts.replies?.length);
    }
    for (const e of live) if (acting(e)) keepDecisions(e, curThreads.get(e.t.id), o.at);
    for (const e of live) if (o.replaces && e.t.id === o.replaces.thread) endReplaced(e, o.replaces.ids, o.at);
    for (const e of live) if (acting(e)) readWithDecision(e, curThreads.get(e.t.id), cur);
    for (const e of live) if (acting(e)) keepChoices(e, e.t);
  }
  if (!o.move?.back) for (const e of live) if (reshaped.has(e)) keepMoved(e, curThreads, curThreadOf, o.at, live);
  if (o.move?.back) for (const e of live) if (reshaped.has(e)) askedUnderAgain(e);
  const asOne = new Map<Edit, ReadonlySet<string>>();
  if (o.move?.sameDecision) for (const e of live) {
    const took = (e.t.was ?? []).filter((id) => !curThreads.get(e.t.id)?.was?.includes(id));
    if (took.length) asOne.set(e, askSameOnce(e, o.at, curThreads.get(e.t.id), took.flatMap((id) => curThreads.get(id) ?? [])));
  }
  // Last, on every write: a question he has decided, wherever it was asked, waits nowhere.
  endDecided(live, curThreads, o.at, { points: o.points, standIn: o.standIn, twins: o.twins });
  if (!o.move?.back) for (const e of live) leaveWaiting(e, curThreads.get(e.t.id), o.at, asOne.get(e));
  if (!o.move) for (const e of live) if (e.changed) releaseHeld(e, curThreads.get(e.t.id));
  for (const e of live) keepWords(e, curThreads, curThreadOf);

  // Each message's number in its thread and each reply's id, on everything the write left (a move too; a merge's closed record says where its first post went).
  numberItems(edits, cur, { node: o.node, at: o.at, acting, live: liveRecord, curThreadOf, curMsgs, stamps: o.items ?? null, filed: () => summariesSaid(live, curThreads, o.move?.back), ...(o.move?.outOf ? { outOf: o.move.outOf } : {}), ...(o.move?.back ? { back: true as const } : {}), ...(o.move?.sameDecision ? { sameDecision: true as const } : {}) });

  // Which message the words kept outside one are, by the ids just given.
  const names = o.move ? summaryNames(cur.threads) : undefined;
  for (const e of edits) { const was = curThreads.get(e.t.id); if (e.t !== was && !isPointerThread(e.t)) e.name(asNamed(e.t as never, was as never, names)); }
  // The Requests of each card this write left another, kept beside the older fields.
  const lineOf = (id: string): RecordsWrite['line'] => { const line = saidFor(o.said, id); return line && !line.ruled ? { kind: line.kind, ...(line.done ? { done: true } : {}), ...(placedLines.has(id) ? { reqs: line.reqs } : {}) } : null; };
  const earlier = recordsOf(cur.threads), seen = seenIn(cur.threads), goesOn = recordsGoOn(cur.threads, edits.map((e) => e.t)), kept = edits.map(({ t }) => { const was = curThreads.get(t.id); return was === t ? t : withRecords(t, { was, at: o.at, moves: !!o.move || !!o.acts, line: lineOf(t.id), ...(o.turn && !o.turn.op ? { turnEnd: o.turn.at } : {}), earlier, seen, goesOn }); });
  const filed = new Map(live.filter((e) => e.changed || e.says.length || curThreads.get(e.t.id) !== e.t).map((e) => [e.t.id, filedOn(e, o.turn ?? null)] as const).filter(([, ids]) => ids.replies || ids.beside));
  if (!edits.some((e, i) => e.changed || kept[i] !== e.t)) return { file: next, marks, refused, answered, filed };
  return { file: { ...next, threads: kept }, marks, refused, answered, filed };
}

/** The replies on `e` that are the words of `turn`, by their ids: the line's own (Edit.says), and the others the turn filed there (`beside`), by its write key, or, where its end knew no row, by its session and very end. */
function filedOn(e: Edit, turn: TurnWrite | null): FiledIds {
  const write = turn?.row ?? turn?.call;
  if (!turn) return {};
  const all = e.keys().flatMap((key) => (e.head(key)?.replies() ?? []).map((r) => ({ key, r })));
  const ids = (of: (x: (typeof all)[number]) => boolean): string[] => all.flatMap((x) => (x.r.id && of(x) ? [x.r.id] : []));
  return joinedIds({ replies: ids(({ key, r }) => e.says.some((s) => (s.id ? s.id === r.id : s.key === key && s.name === r.name))) }, { beside: ids(({ r }) => (write ? r.write === write : r.sid === turn.sid && r.at === turn.at)) });
}

/** A number for each thread of `those` that has none, the oldest first; the marks the node's next numbers start at, past every one its threads hold. */
function threadNumbers(live: readonly Edit[], those: readonly Edit[], o: Pick<WithRequestsOpts, 'node' | 'marks'>): NumberMarks {
  const marks = { ...o.marks };
  for (const e of live) {
    if (e.t.tno !== undefined) marks.thread = Math.max(marks.thread, e.t.tno + 1);
    for (const x of [e.opener, ...e.msgs]) if (x?.req !== undefined && (!x.reqNode || x.reqNode === o.node)) marks.req = Math.max(marks.req, x.req + 1);
  }
  for (const e of those.filter((x) => x.t.tno === undefined).sort((a, b) => a.t.createdAt.localeCompare(b.t.createdAt))) e.setThread({ tno: marks.thread++ });
  return marks;
}

/**
 * What the node's next write would make of the messages of these threads that have no number (withRequests): their numbers, and an old
 * answer or first post under one as the reply it is, read or not as it was. Nothing else of that write, for the step that runs over stored
 * threads (thread-text-said.ts).
 * `leave`: threads that get none, whose own numbers count all the same.
 */
export function withNumbers(threads: readonly OrgThread[], o: Pick<WithRequestsOpts, 'node' | 'marks'> & { leave?: (id: string) => boolean }): { threads: OrgThread[]; marks: NumberMarks } {
  const edits = threads.map((t) => new Edit(t)), live = edits.filter((e) => !isPointerThread(e.t)), those = live.filter((e) => !o.leave?.(e.t.id));
  const marks = threadNumbers(live, those, o), was = new Map(threads.map((t) => [t.id, t]));
  placeReactions(numberRequests(those, marks, was, () => true), new Set(), () => false, () => new Set(), () => false);
  return { threads: edits.map((e) => withoutPutOn(e.t)), marks };
}

/**
 * No write leaves words of the node on a card that no message of it says: one that only moves things can change a summary, or
 * take the message that says it to another card (a split), and file no reply (a merge's words: thread-requests-replies.ts fileMergedWords). A summary no message said before this
 * write either stays as it is, for the step that takes a copy first (thread-summary-said.ts): on its thread, on one that
 * came whole from another task, and on one an Undo (`back`) gives back. Words over a decision that waits are its question.
 */
function summariesSaid(live: readonly Edit[], curThreads: ReadonlyMap<string, OrgThread>, back = false): void {
  if (back) return;
  const names = summaryNames([...curThreads.values()]);
  for (const e of live) {
    const before = curThreads.get(e.t.id);
    if (!before || before.movedTo || before.mergedInto || before === e.t || e.t.reply_by === 'human' || e.t.state === 'needs' || !unsaidNow(e.t, before, names)) continue;
    if (before.reply === e.t.reply && unsaidNow(before)) continue;
    // By its own id: an Undo that gives the words their message back takes this one off (withoutCarried).
    fileSummary(e, { carried: e.t.id, onCard: true, putOn: [SUMMARY_PLACE] });
  }
}

/**
 * A decision's standing across a write that moves its thread out of needs (askStands): his words on
 * another request (a write of his) keep each decision he has not answered open on its reply
 * (`keptOpen`); the node's own word on where the thread stands (its write to a state other than needs,
 * or one that takes the question off, or a result it filed in this write while the thread waits on
 * nothing: its answer pipeline alone, with no state write after it, round 3, N8) takes each such mark
 * off, so the decision asks nothing any more. So do his own words with
 * threads_answer_before_ask on: a reply that took the thread out of needs ended its decision (thread-return.ts).
 * With it on, a decision that ended either way is history, read (wasAsked).
 */
function keepDecisions(e: Edit, before: OrgThread | undefined, at: string): void {
  if (!before || isPointerThread(before) || e.t.closed) return;
  const his = e.t.by === 'human';
  keepUndecided(e, before, at, his, { words: (r) => (answerBeforeAskNow() ? answerOf(e, before, r.at, r.askId) : undefined), settle: settledBy });
  // The task's own question shows on the card by its place, not by the card's state: his words after it answer it all the
  // same (ask-threads.ts repliedSinceAsk), on the message that keeps it.
  const place = his && answerBeforeAskNow() && before.state !== 'needs' ? before.reportAsk : undefined, said = place && answerOf(e, before, place.at, place.id);
  if (said) for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const its = (r: ThreadReply) => r.kind === 'ask' && r.askId === place.id && !decisionSettled(r);
    if (replies.some(its)) head!.set({ replies: replies.map((r) => (its(r) ? settledBy(r, said) : r)) });
  }
  const leftNeeds = before.state === 'needs' && !before.closed && e.t.state !== 'needs';
  // A result the node wrote in this write (round 4, D3): an answer new on a message, not one stored
  // before and only filed now by a write of his, which leaves his other decisions kept open.
  const answered = e.t.state !== 'needs' && answerWritten(e, before) && e.keys().some((k) => e.head(k)?.replies().some((r) => r.kind === 'answer' && r.filedAt === at && r.from !== 'opener'));
  const nodeMoved = (!his && e.t.state !== 'needs' && (e.t.state !== before.state || (!!before.ask && !e.t.ask))) || answered;
  const takenOff = nodeMoved || (answerBeforeAskNow() && his && leftNeeds);
  if (!(his && leftNeeds) && !takenOff) return;
  // Words of his since it was asked, that left it open (about another message): the node's line answers those and takes nothing back.
  const history = answerBeforeAskNow() && leftNeeds && (his || !wroteSinceNeeds(before));
  // The words of his that ended it are his answer to it, whichever door they came through; his act on it is none, so it ends as history.
  const answer = history && his ? answerOf(e, before) : undefined;
  const waiting = history && !his ? requestsOf(before as unknown as RequestThread).flatMap((v) => standingAsk(v.replies, before) ?? []) : [];
  const waitedThere = (r: ThreadReply): boolean => waiting.some((w) => (w.id && r.id ? w.id === r.id : w.name === r.name && w.at === r.at));
  for (const key of e.keys()) {
    const head = e.head(key);
    const replies = head?.replies();
    if (!head || !replies?.length) continue;
    let changed = false;
    const next = replies.map((r) => {
      // One left open undecided is no longer the thread's own: keepUndecided's alone.
      if (r.kind !== 'ask' || r.undecided) return r;
      if (takenOff) {
        if (answer && !answer.onQuestion?.thanks && !r.keptOpen && askStands(r, before)) { changed = true; return settledBy(r, answer); }
        // It asks nothing any more, so it is no longer his to read either: a question the node took back, its choices
        // gone, must not still read "Need you to read" above the words that took it back.
        // Its task's report asks it on this card from now on (ask-named-again.ts): the message stays the one that does.
        if (!his && !!r.askId && r.askId === e.t.reportAsk?.id) return r;
        if (history && !r.acted && !r.keptOpen && askStands(r, before)) {
          // Only the question that waited is over. An older wording of it that no store ever marked says words he may not have read, and a state says nothing of those.
          if (!his && !waitedThere(r)) return r;
          changed = true; return wasAsked(r, at);
        }
        if (!r.keptOpen) return r;
        changed = true;
        // His words were for another question or message, and nothing here answered this one: it waits on by its own mark (undecided.ts).
        if (eachMessageRead() && askStands(r, before)) return leftOpen(r, at);
        const { keptOpen: _taken, ...rest } = r;
        return rest;
      }
      // Standing on the thread before his write, and not answered by it.
      if (r.keptOpen || !askStands(r, before) || decisionSettled(r)) return r;
      changed = true;
      return { ...r, keptOpen: at };
    });
    if (changed) head.set({ replies: next });
  }
}

/**
 * A decision that came with words waited on him before this write, and waits no more after it, with no act of his on it:
 * its words are his to read, whatever ended the question (a line, another question, a later answer, a merge). The last
 * look of every write, by the readers' own test (standingAsk). One that did not wait before is left as it was, and so is one that still waits
 * (undecided.ts questionsOn): standingAsk sees one question for each message of his, and the others beside it are no less his to decide.
 */
function keepWords(e: Edit, before: ReadonlyMap<string, OrgThread>, threadOf: ReadonlyMap<string, string>): void {
  // A thread the write did not touch asks what it asked.
  if (e.t.closed || e.t === before.get(e.t.id)) return;
  const waits = questionsOn(e.t), still = (r: ThreadReply) => waits.some((w) => (w.id && r.id ? w.id === r.id : w.name === r.name && w.at === r.at));
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const lone = replies.filter((r) => carriesWords(r) && !r.acted);
    if (!head || !lone.length) continue;
    const stands = standingAsk(replies, e.t);
    const over = lone.filter((r) => r !== stands && !still(r) && waited(r, e, before, threadOf));
    if (over.length) head.set({ replies: replies.map((r) => (over.includes(r) ? wasAsked(r, r.at) : r)) });
  }
}
/** That decision waited on him before the write, on the thread it was on; a closed one as it waited when it closed. */
function waited(r: ThreadReply, e: Edit, before: ReadonlyMap<string, OrgThread>, threadOf: ReadonlyMap<string, string>): boolean {
  return [...new Set([e.t.id, ...e.msgs.map((m) => threadOf.get(m.id))])].some((id) => {
    const t = id === undefined ? undefined : before.get(id), open = t && { ...t, closed: undefined };
    return !!open && requestsOf(open as unknown as RequestThread).some((v) => { const a = standingAsk(v.replies, open); return !!a && a.name === r.name && a.at === r.at && a.id === r.id; });
  });
}

/**
 * His reply or choice that ended the decision `before` waited on reads the decision's own words wherever
 * the thread holds them: the first post, and a summary, that only say it again (repeatsDecision, the rule
 * his answer reads the card's entries by), and the answer its box is drawn from (decisionPick). Left
 * unread, the first post of a decision asked in the same words said "Need you to read" once he had chosen.
 * The words the question was put on are that very message, so his answer is his act on it, in words of his own too.
 * Any other reply beside it stays his to read, and so does everything while the decision still stands.
 */
function readWithDecision(e: Edit, before: OrgThread | undefined, cur: ThreadsFile): void {
  if (!e.changed || !before || isPointerThread(before) || before.closed) return;
  const acted = decisionEnded(e, before);
  if (!acted) return;
  const by = e.msgs.find((m) => m.at === acted.at && m.drewTo !== undefined && !before.messages.some((x) => x.id === m.id));
  const card = cardView(before, sharedAnswers(cur.threads), { reply: true });
  const repeats = repeatsDecision(before, card);
  // The answer under his message that the decision's box is drawn from.
  const own = decisionPick(before, card)?.entry;
  const ownKeys = own?.kind === 'exchange' && own.ackId ? exchangeKeys(e, own.ackId) : [];
  // The message that asked it, with the words it was put on: a question no more, now that he answered (wasAsked).
  const asked = askingOf(new Edit(before));
  // A letter's or a Board choice's own words, whatever they say.
  const item = heldAskSeen(before);
  const ofItem = (r: ThreadReply) => item.some((s) => s.at === r.at && s.id === (isOpenerCopy(r) ? 'opener' : r.from === 'summary' ? 'description' : ''));
  for (const key of e.keys()) {
    const head = e.head(key);
    const replies = head?.replies();
    if (!head || !replies?.length) continue;
    const mine = (r: ThreadReply) => !actedOn(r) && r.kind !== 'ask' && r.at <= acted.at && (!by || hadBefore(before as never, r, by)) &&
      ((asked?.key === key && asked.r.name === r.name) || ofItem(r) || (isOpenerCopy(r) ? repeats('opener', r.text) : r.from === 'summary' ? repeats('description', r.text) : ownKeys.includes(key) && flat(r.text) === flat(own!.text)));
    const { pick: _asked, ended: _his, ...read } = acted;
    if (replies.some(mine)) head.set({ replies: replies.map((r) => (mine(r) ? { ...r, acted: read } : r)) });
  }
}

/** The message that asks the decision the thread waits on: the standing one with its id, else the one filed last. */
function askingOf(e: Edit): { key: string; r: ThreadReply } | null {
  const stand = e.keys().flatMap((key) => (e.head(key)?.replies() ?? []).filter((r) => askStands(r, e.t)).map((r) => ({ key, r })));
  const its = stand.filter(({ r }) => !!r.askId && r.askId === e.t.askId);
  return (its.length ? its : stand).reduce<(typeof stand)[number] | null>((a, b) => (a && a.r.filedAt > b.r.filedAt ? a : b), null);
}

/**
 * The decision the thread asks, or asked until this write, keeps its choices whole on its message (thread-ask-choices.ts):
 * from the thread (`asks`: as it was before this write, then as the write leaves it), whose own go with the question. So every door that asks is covered here, and an open one asked by
 * an older release gets them at its next write, his pick itself at the latest. That one message alone: an older question
 * with the same labels ("Yes", "No") may still read as standing, and would be given the details of another.
 */
function keepChoices(e: Edit, asks: OrgThread | undefined): void {
  const asked = !asks || asks.closed || isPointerThread(asks) ? null : choicesAsked(asks);
  if (!asked) return;
  const at = asks === e.t ? e : new Edit(asks!);
  const one = askingOf(at);
  const head = one && e.head(one.key), replies = head?.replies() ?? [];
  const next = replies.map((r) => (r.name === one!.r.name ? withChoices(r, asked) : r));
  if (next.some((r, i) => r !== replies[i])) head!.set({ replies: next });
}

/** How this write of his ended the decision `before` waited on: his choice on it, how he answered the letter or Board choice it held (no message of his: settleHeldThread) or, with threads_answer_before_ask on, any reply that took the thread out of needs (thread-return.ts); null while it stands. */
function decisionEnded(e: Edit, before: OrgThread): ThreadReply['acted'] | null {
  const was = new Edit(before);
  const chose = (r: ThreadReply) => r.kind === 'ask' && answeredByHim(r);
  for (const key of e.keys()) {
    const had = was.head(key)?.replies() ?? [];
    const now = e.head(key)?.replies().find((r) => chose(r) && !had.some((x) => x.name === r.name && chose(x)) && (!r.askId || !before.askId || r.askId === before.askId));
    if (now) return now.acted;
  }
  if (e.t.reply_by === 'human' && e.t.replyAt && e.t.state !== 'needs' && heldAskSeen(before).length) return { at: e.t.replyAt, how: 'reply' };
  if (!answerBeforeAskNow() || e.t.by !== 'human' || before.state !== 'needs' || e.t.state === 'needs') return null;
  const m = answerOf(e, before);
  return m ? { at: m.at, how: 'reply' } : null;
}

/** The words of his this write put on the thread since (`since`) the decision `before` waited on was asked. */
function answerOf(e: Edit, before: OrgThread, since = before.needsAt, id = before.state === 'needs' ? before.askId : undefined): Msg | undefined {
  const known = new Set(before.messages.map((m) => m.id));
  return e.msgs.find((x) => !known.has(x.id) && mayAnswer(x) && !x.inBox && !x.re && !(since && since > x.at) && !(id && namesAnother(x, id)));
}

/** Whether this write put an answer on a message of the thread that `before` did not hold. Pure. */
function answerWritten(e: Edit, before: OrgThread): boolean {
  const was = new Map(before.messages.map((m) => [m.id, m.answer] as const));
  return e.msgs.some((m) => !!m.answer && !sameAnswer(m.answer, was.get(m.id)));
}

/** A group of items that will be one new request. */
interface NewGroup { e: Edit; at: string; msgs: number[]; opener: boolean }

/**
 * His message that acts on a request instead of being one (reactsTo): placed once the requests have
 * their numbers. `ask`: for a choice in words (no ask_id), the decision reply his words picked, when
 * one is stored (its request and name).
 */
interface Reaction { e: Edit; id: string; how: 'choice' | 'reaction'; ask?: { key: string; name: string; askId?: string } | { askId?: string }; again?: true }

/** A decision open on a thread: its choices' labels, from when it was asked, and the reply that keeps it (none: the thread's own, not filed yet). */
interface OpenAsk { labels: string[]; at: string; reply?: { key: string; name: string }; askId?: string; ask?: string }

/**
 * The decisions open on a thread as this write finds them: each request's stored decision that still
 * stands (thread-requests.ts standingAsk, the rule the status reads: never a decision answered, replaced
 * or taken back, whose labels would swallow a new request), on the thread before the write or after
 * it, and the thread's own choices while it waits on him (a decision not filed as a reply yet: a
 * thread numbered now, or asked while the switch was off). Pure.
 */
function openAsks(e: Edit, before: OrgThread | undefined): OpenAsk[] {
  const out: OpenAsk[] = [];
  for (const key of e.keys()) {
    const replies = e.head(key)?.replies() ?? [];
    const r = (before ? standingAsk(replies, before) : null) ?? standingAsk(replies, e.t);
    if (!r?.options?.length) continue;
    out.push({ labels: r.options, at: r.at, reply: { key, name: r.name }, ...(r.askId ? { askId: r.askId } : {}), ...(r.ask ? { ask: r.ask } : {}) });
  }
  // The thread's own decision, unless a request holds it already (stored once: standing, it is above;
  // answered there, by his words in its own box, it asks nothing any more).
  const stored = e.keys().flatMap((key) => e.head(key)?.replies() ?? []).filter((r) => r.kind === 'ask');
  for (const t of [before, e.t]) {
    if (!t || t.state !== 'needs' || t.closed || !t.options?.length) continue;
    if (stored.some((r) => (t.askId ? r.askId === t.askId : !r.askId && decisionSettled(r)))) continue;
    out.push({ labels: t.options.map((o) => o.label), at: t.needsAt ?? t.createdAt, ...(t.askId ? { askId: t.askId } : {}), ...(t.ask ? { ask: t.ask } : {}) });
  }
  return out;
}

/**
 * The open decision his words pick: words that are, whole, the label of one of its choices (the click
 * on a choice sends its label, in a card answer's frame or not; typed words that name it; an agent's answer in his place), asked
 * before he wrote them. A stored decision reply first, the newest first. Words typed in a box
 * (`inBox`, its box kept or refused) pick nothing here: the old layer reads them as a question on
 * that box and keeps the decision waiting (threads-model.ts fileMessage keepsDecision), so only the
 * decision's own field (boxAsk) answers it (round 4, D1: a refused box drops `re`, and "Yes" typed in
 * #1's box would otherwise answer #2). Pure.
 */
function askNamedBy(m: Msg, asks: readonly OpenAsk[]): OpenAsk | null {
  if (m.inBox || m.answer || m.images?.length || !m.text?.trim()) return null;
  let hit: OpenAsk | null = null;
  for (const a of asks) {
    if (a.at > m.at || (a.askId && namesAnother(m, a.askId)) || !pickedAlone(m, a.labels, a.ask)) continue;
    if (!hit || (!!a.reply && !hit.reply) || (!!a.reply === !!hit.reply && a.at > hit.at)) hit = a;
  }
  return hit;
}

/** He picked an option of `r` already, and `m` names none: only another pick takes its place. Ended by a sentence he adds later ("thanks, tell me when it is done"), the decision would read as answered with nothing chosen. Pure. */
const pickStands = (r: ThreadReply, m: Msg, before: OrgThread): boolean => r.acted?.how === 'choice' && !pickedIn(r, m) && !!pickOf(r, before as unknown as RepickThread);

/**
 * His words sent to a decision's own box (`re` with `reReplies` naming that request's decision reply:
 * the decision card's field): his answer to it, an option's label or his own
 * words, the first or a change of an earlier one (round 3, N2, N3). So do words typed in any box of the Request it waits in (request-replied.ts).
 * Once he picked there, his words are a further message of his and the pick stands (pickStands). Pure.
 */
function boxAsk(e: Edit, m: Msg, before: OrgThread | undefined): { key: string; name: string } | null {
  if (!m.re || m.answer || (!m.text?.trim() && !m.images?.length)) return null;
  const key = boxKey(e, m.re);
  const replies = key ? e.head(key)?.replies() ?? [] : [];
  // A card drawn before the decision was asked again names the old asking: the one that stands is answered.
  const named = replies.find((x) => x.kind === 'ask' && m.reReplies?.includes(x.name));
  const r = named && newestOfChain(replies, named);
  if (key && r && !(before && pickStands(r, m, before))) return { key, name: r.name };
  // The one whose option he names, else the card's own; any other there ends beside it (boxReplies).
  const asks = before ? handledBy(before, m).ends : [], waits = asks.find((w) => pickedIn(w.r, m)) ?? asks[0];
  return waits ? { key: requestKey(waits.q.no!, waits.q.node), name: waits.r.name } : null;
}

/** The question his words `m` were typed in the box of, or wrote on the question of (same-question.ts typedAt): his message there they are read under (`sameAs`, headsOf); none for a box of the node's own words, or once the agent said what they are. Pure. */
function askedIn(e: Edit, m: Msg): Pick<Msg, 'sameAs'> {
  const { re } = typedAt(e.msgs, m);
  const box = re && !m.sameAs && !m.followsTo && !m.apartFrom ? e.msgs.find((x) => x.id === re && x.id !== m.id && !x.reactsTo) : undefined;
  return box ? { sameAs: box.id } : {};
}

function sameAnswer(a: Msg['answer'], b: Msg['answer']): boolean {
  if (!a || !b) return !a && !b;
  return a.at === b.at && a.text === b.text;
}

function numberRequests(live: Edit[], marks: NumberMarks, curThreads: ReadonlyMap<string, OrgThread>, heldBefore: (e: Edit, m: Msg) => boolean): Reaction[] {
  const groups: NewGroup[] = [];
  const reactions: Reaction[] = [];
  for (const e of live) {
    const op = e.opener;
    if (op && op.req === undefined) groups.push({ e, at: op.at, msgs: [], opener: true });
    // The requests that hold a reply.
    const replied = new Set<string>();
    if (op?.req !== undefined && saidUnder(op)) replied.add(requestKey(op.req, op.reqNode));
    for (const m of e.msgs) if (m.req !== undefined && saidUnder(m)) replied.add(requestKey(m.req, m.reqNode));
    let pending: NewGroup | null = null;
    let asks: OpenAsk[] | null = null;
    e.msgs.forEach((m, i) => {
      if (m.req !== undefined || m.reactsTo) { pending = null; return; }
      // His words that name a choice of an open decision are his choice, whichever door filed them,
      // before any reading as his act: a click on "Yes", "OK" or "Done" is a choice. An agent's
      // words are neither his choice nor his reaction, whatever they say (threads-model.ts fileMessage).
      const agents = !personsReply(m) || (!!m.by && m.by !== 'human');
      const own = m.answers?.ask_id || !mayAnswer(m) || agents ? null : boxAsk(e, m, curThreads.get(e.t.id));
      if (own) { reactions.push({ e, id: m.id, how: 'choice', ask: own, again: true }); pending = null; return; }
      const named = m.answers?.ask_id || !mayAnswer(m) || agents ? null : askNamedBy(m, asks ??= openAsks(e, curThreads.get(e.t.id)));
      if (named) { reactions.push({ e, id: m.id, how: 'choice', ask: named.reply ? { ...named.reply, ...(named.askId ? { askId: named.askId } : {}) } : { ...(named.askId ? { askId: named.askId } : {}) } }); pending = null; return; }
      const how = agents ? null : reactionOf(m);
      if (how) { reactions.push({ e, id: m.id, how }); pending = null; return; }
      const prev = e.msgs[i - 1];
      // His words from one card of the retired request view (a Reply, a Follow up, a Branch out: `reReplies`)
      // are a request of their own, never the tail of another request before them (it may be one he has
      // no answer to yet): they say which request they follow up. His lines in a row on the same card
      // (the same box and replies) are one request, as his lines in a row always are.
      if (prev && prev.req !== undefined && joinsAfter(e.msgs, prev, m) && sameAnswer(prev.answer, m.answer) && (prev.answer || !replied.has(requestKey(prev.req, prev.reqNode)))) {
        e.setMessage(i, { req: prev.req, ...(prev.reqNode ? { reqNode: prev.reqNode } : {}) });
        return;
      }
      const last = pending ? e.msgs[pending.msgs[pending.msgs.length - 1]!]! : null;
      if (pending && last && joinsAfter(e.msgs, last, m) && sameAnswer(last.answer, m.answer)) { pending.msgs.push(i); return; }
      pending = { e, at: m.at, msgs: [i], opener: false };
      groups.push(pending);
    });
  }
  if (!groups.length) return reactions;
  // Oldest first, across the node: a thread written before the switch is numbered in the order he lived it.
  // Each thread's exchanges read once, found by message id (a long old thread stays linear).
  type Ex = ReturnType<typeof exchangesOf>[number];
  const xsOf = new Map<Edit, { opener?: Ex; byMsg: Map<string, Ex> }>();
  const exchanges = (e: Edit) => {
    let x = xsOf.get(e);
    if (!x) {
      x = { byMsg: new Map() };
      for (const y of exchangesOf(e.t)) { if (y.opener) x.opener = y; for (const m of y.messages) x.byMsg.set(m.id, y); }
      xsOf.set(e, x);
    }
    return x;
  };
  const roundsOf = new Map<Edit, { used: Set<string>; count: number }>();
  for (const g of [...groups].sort((a, b) => a.at.localeCompare(b.at))) {
    const no = marks.req++;
    const round = nextRound(g, roundsOf);
    const xs = exchanges(g.e);
    if (g.opener) {
      g.e.setOpener({ req: no, round, replies: postReplies(g.e.t as never, [openerReply(g.e.opener!, round, !!xs.opener?.known)]) });
      continue;
    }
    /** It holds the answer the first message of the group does. */
    const holds = (h: ThreadMessage): boolean => !!h.answer && heldBefore(g.e, h) && sameAnswer(h.answer, g.e.msgs[g.msgs[0]!]!.answer);
    g.msgs.forEach((i, k) => {
      const m = g.e.msgs[i]!;
      if (k > 0) { g.e.setMessage(i, { req: no, ...(holds(m) ? { answerFiled: answerMark(m.answer!) } : {}) }); return; }
      // An answer it already holds (a thread numbered now) is its first reply, read as the rules before read it. Each message of the group that holds it keeps its words.
      const x = xs.byMsg.get(m.id);
      const replies = m.answer && heldBefore(g.e, m) ? [{ ...answerReply(m.answer, round, !!x?.known, x?.messages.find((n) => n.readAt)?.readAt), putOn: g.msgs.map((j) => g.e.msgs[j]!).filter(holds).map((h) => h.id) }] : [];
      g.e.setMessage(i, { req: no, round, ...askedIn(g.e, m), ...(replies.length ? { replies, answerFiled: answerMark(m.answer!) } : {}) });
    });
  }
  return reactions;
}

/**
 * The round letter a new request takes in its thread: its place among the thread's requests (a first
 * post first), moved past any letter the thread already uses. Counted once per thread per write.
 */
function nextRound(g: NewGroup, roundsOf: Map<Edit, { used: Set<string>; count: number }>): string {
  let r = roundsOf.get(g.e);
  if (!r) {
    const used = new Set<string>();
    const keys = new Set<string>();
    const op = g.e.opener;
    if (op?.round) used.add(op.round);
    if (op?.req !== undefined) keys.add(requestKey(op.req, op.reqNode));
    for (const m of g.e.msgs) { if (m.round) used.add(m.round); if (m.req !== undefined) keys.add(requestKey(m.req, m.reqNode)); }
    r = { used, count: keys.size };
    roundsOf.set(g.e, r);
  }
  let k = g.opener ? 0 : r.count;
  while (r.used.has(roundLetter(k))) k++;
  const letter = roundLetter(k);
  r.used.add(letter);
  r.count++;
  return letter;
}

/**
 * His message is no request of its own when it is an act on what the node said: a choice on a decision, or one an older release marked as
 * his act on an answered card (ThreadMessage.act, read by actMarked), answered or not. What his words say is never read here: an "ok" is
 * his message as any other.
 */
function reactionOf(m: Msg): Reaction['how'] | null {
  // His Acknowledge of a decision settles that decision, as a choice does.
  if (isDecisionAck(m.text)) return 'choice';
  if (actMarked(m)) return 'reaction';
  return !m.answer && m.answers?.ask_id ? 'choice' : null;
}

type AskedAgain = (e: Edit, askId: string, since: string) => boolean;
/** The thread, as it was before the write, asked the decision `askId` after `since`: itself, or the task's own question it shows (its place is made anew then: placeAsk). */
const askedAgain = (t: OrgThread | undefined, askId: string, since: string): boolean => (t?.state === 'needs' && t.askId === askId && (t.needsAt ?? '') > since) || (t?.reportAsk?.id === askId && t.reportAsk.at > since);

/** The newest asking of the decision `askId` on the thread: the one his new pick is on, for one id may be asked with other choices. */
function newestAsk(e: Edit, askId: string): { key: string; r: ThreadReply } | undefined {
  let out: { key: string; r: ThreadReply } | undefined;
  for (const key of e.keys()) for (const r of e.head(key)?.replies() ?? []) if (r.kind === 'ask' && r.askId === askId && (!out || r.at >= out.r.at)) out = { key, r };
  return out;
}

/**
 * His pick on the task's own question the thread only showed (`reportAsk`: a read puts it on the card,
 * no reply holds it): the question and its choices are filed as the message they were, which his pick then answers. The
 * place goes once the task stops asking, and his pick stood alone under nothing (2026-12-25: 78 of them on one store).
 * Asked again under its id after he answered: the same question with the same choices is that message, which takes his new
 * pick (actOnAsk); in other words, with another explanation or with other choices it is a message of its own, for what he picked from stays as it was.
 */
function fileHeldAsk(e: Edit, held: NonNullable<OrgThread['reportAsk']>, m: Msg, at: string): void {
  // With the words it was asked with, which he decided on: the place says the next asking's from then on (report-said.ts placeWords).
  const text = (held.explainedAt ?? '') > m.at ? held.ask! : placeWords(held), now = { text, ask: held.ask }, choices = JSON.stringify(plainLabels(held.options ?? []));
  const last = newestAsk(e, held.id)?.r;
  if (last ? !decisionSettled(last) || (sameQuestion(last, now) && JSON.stringify(plainLabels(last.options ?? [])) === choices) : e.keys().some((k) => e.head(k)?.replies().some((r) => r.askId === held.id))) return;
  // Under what was asked before it, never the Request a pick stored with a number of its own opened.
  const own = m.req === undefined ? null : requestKey(m.req, m.reqNode);
  const key = [e.latestRead(), e.askedBy(held.at)].find((k) => k && k !== own) ?? e.latest(), head = key ? e.head(key) : null;
  if (!key || !head) return;
  fileCarried(head, e.round(key, FIRST_ROUND), { at: held.at, filedAt: at, kind: 'ask', text, from: 'ask', ask: held.ask, askId: held.id, ...(held.options?.length ? { options: [...held.options] } : {}), placed: true });
  // Another question took its place before his press: its words went behind Earlier then (settlePlace), and stand with it again.
  standAgain(e, held.id, text);
}

/**
 * The question a send of his, new in this write, says it answers (OnQuestion.named; `answers`) is kept with that answer: one the
 * card only showed as its task's, or shows no more, is filed as the message it was, and his words settle that one alone,
 * with the option he pressed or in words of his own. The option alone settles it as the act it is (placeReactions). A message
 * that stood here already and is named as his answer now (answer-said.ts) is new as an answer: it settles it here.
 */
function keepAnswered(e: Edit, before: OrgThread | undefined, at: string): void {
  const was = new Map((before?.messages ?? []).map((m) => [m.id, m] as const)), places = before?.reportAsk ? [before.reportAsk, ...(before.reportAsk.was ?? [])] : [];
  // A choice typed on the card, of the question the task asks knowing what was written there: no card takes that question off the report (card-decision.ts
  // needsThreadOf), so without its own record of the choice the report would go on asking it.
  const knowing = before?.reportAsk?.heard ? before.reportAsk.id : undefined;
  for (const m of e.msgs) {
    const stood = was.get(m.id), now = !!m.answers && !m.answers.stale, names = stood ? now && stood.answers?.ask_id !== m.answers!.ask_id : now || m.onQuestion?.named;
    const id = names ? answeredAsk(m) : !stood && m.picked && (!m.onQuestion?.askId || sameDecisionId(m.onQuestion.askId, knowing)) ? knowing : undefined;
    if (!id) continue;
    const held = places.find((p) => p.id === id && !!p.ask);
    if (held) fileHeldAsk(e, held, m, at);
    const its = (m.answers && !stood) || !personsReply(m) ? undefined : newestAsk(e, id);
    // Asked again since he answered it (its place is newer than his act): his words now are the answer it holds, as a press is.
    const anew = !!held && !!its?.r.acted && held.at > its.r.acted.at;
    if (its) actOnAskReply(e, its.key, its.r.name, m, anew || m.onQuestion?.pick !== undefined);
  }
}

/**
 * His close of a card, or a session's on his words (thread-report-ask.ts endedByClose), ends every question that stands on it as his answer does: each is kept as closed by him,
 * also one the task left there as it put another. Without that no record said he had ended it, and it went up again. The task's question on the card Walnut
 * opened for it is filed as the message it was. A card of something else may not have shown that one as he closed it: sessions/decision-twins.ts judges
 * that and writes the same (questionShut).
 */
function keepShut(e: Edit, before: OrgThread | undefined, at: string): void {
  const shut = e.t.closed;
  if (!before || before.closed || !shut || e.t.movedTo || e.t.mergedInto) return;
  for (const r of questionsOn(before)) if (r.askId && endedByClose(e.t, r.at)) markShut(e, r.askId, shut.at);
  const held = before.reportAsk;
  if (held?.ask && openedForAsk(e.t) === held.id && endedByClose(e.t, held.at)) fileShut(e, held, shut.at, at);
}

function fileShut(e: Edit, held: NonNullable<OrgThread['reportAsk']>, shut: string, at: string): void {
  fileHeldAsk(e, held, { at: shut } as Msg, at);
  markShut(e, held.id, shut);
}

/** The question `id` of the card, closed by him at `shut`; an act of his that stands on it stays. */
function markShut(e: Edit, id: string, shut: string): void {
  const its = newestAsk(e, id), head = its && e.head(its.key);
  if (head && !its.r.acted) head.set({ replies: head.replies()!.map((r) => (r === its.r ? { ...r, acted: { at: shut, how: 'close' as const } } : r)) });
}

/** `t`, which he closed at `shut` with the task's question `held` before him: that question filed on it, closed by him. Itself when it is open again. Pure. */
export function questionShut(t: OrgThread, held: NonNullable<OrgThread['reportAsk']>, shut: string, at: string): OrgThread {
  if (!held.ask || !endedByClose(t, held.at) || t.closed!.at !== shut || t.movedTo || t.mergedInto) return t;
  const e = new Edit(t);
  fileShut(e, held, shut, at);
  return e.t;
}

/**
 * He opens the card again himself, with no word said on it: his close of each question on it (keepShut) is taken back with it, so the
 * task asks it there again (thread-report-ask.ts closeTakenBack, askAgainIfTakenBack).
 */
function openShut(e: Edit, before: OrgThread | undefined): void {
  if (!before || !closeTakenBack(before, e.t)) return;
  const at = before.closed!.at;
  const his = (r: ThreadReply): boolean => r.kind === 'ask' && r.acted?.how === 'close' && !r.acted.ended && r.acted.at === at;
  for (const k of e.keys()) { const head = e.head(k)!; if (head.replies()?.some(his)) head.set({ replies: head.replies()!.map((r) => { if (!his(r)) return r; const { acted: _shut, ...open } = r; return open; }) }); }
}

/** Whether the task's question `id`, gone from the card `e`, is asked at another place now: on another card, or by a card as its own. Not by `e` itself once words of his ended it there (thread-return.ts endedReportAsk): it holds the id and asks nothing. */
const placedElsewhere = (e: Edit, live: readonly Edit[], over: WithRequestsOpts['over']) => (id: string): boolean =>
  (over?.id === id && over.why === ASK_OVER.elsewhere && !(e.t.askId === id && e.t.state !== 'needs')) || live.some((x) => x !== e && x.t.reportAsk?.id === id);

/**
 * The task's own question goes from a card that only showed it, and he did not answer it there: the card says why it is
 * asked no more, or it was gone with nobody telling him (open-ask-kept.ts). For him to know, not to read: it is handled.
 * A card opened for the question alone closes with the reason instead (ask-threads.ts closeEndedAskThreads).
 */
function fileAskOver(e: Edit, before: OrgThread | undefined, over: { id: string } & AskOver, node: string, at: string): void {
  const held = before?.reportAsk;
  if (!held?.ask || held.id !== over.id || e.t.reportAsk || e.t.closed || over.why === ASK_OVER.card || over.why === ASK_OVER.elsewhere || wasAnsweredThere(before!, held.id)) return;
  // The task ended it with its own reason, by its id: so does the message that asks it here, which then says that reason itself.
  if (!(Object.values(ASK_OVER) as string[]).includes(over.why)) {
    const asksIt = (r: ThreadReply): boolean => r.kind === 'ask' && r.askId === over.id && !decisionSettled(r);
    const on = e.keys().map((k) => e.head(k)!).filter((h) => h.replies()?.some(asksIt));
    for (const h of on) h.set({ replies: h.replies()!.map((r) => (asksIt(r) ? { ...wasAsked(r, at), voidWhy: over.why } : r)) });
    if (on.length) return;
  }
  const key = e.latestRead() ?? e.latest(), head = key ? e.head(key) : null;
  const text = `${held.ask}\n\n${/[\u4e00-\u9fff]/.test(held.ask) ? '\u8fd9\u4ef6\u4e8b\u4e0d\u518d\u95ee\u4f60\uff1a' : 'No longer asked: '}${over.why}`;
  if (key && head) fileCarried(head, e.round(key, FIRST_ROUND), { at, filedAt: at, kind: 'update', text, from: 'ask', by: (over.by ?? `task:${node}`) as ThreadWriter, placed: true, acted: { at, how: 'done' } });
}

/**
 * Each reaction names the request it acts on: a choice the request whose decision it answers (else the
 * newest before it), his act on a reply the request of the box it was typed in, else the newest before it
 * that holds a reply. A new one (`acting`) acts on that request's replies; one read from before the
 * switch, or brought by a move, only names it.
 */
function placeReactions(reactions: readonly Reaction[], curMsgs: ReadonlySet<string>, acting: (e: Edit) => boolean, shared: () => ReadonlySet<string>, again: AskedAgain): void {
  const byEdit = new Map<Edit, Reaction[]>();
  for (const r of reactions) (byEdit.get(r.e) ?? byEdit.set(r.e, []).get(r.e)!).push(r);
  for (const [e, list] of byEdit) {
    const ids = new Map(list.map((r) => [r.id, r] as const));
    const op = e.opener;
    const replied = new Set<string>();
    for (const m of e.msgs) if (m.req !== undefined && saidUnder(m)) replied.add(requestKey(m.req, m.reqNode));
    let newest: string | null = op?.req !== undefined ? requestKey(op.req, op.reqNode) : null;
    let newestReplied: string | null = newest && saidUnder(op) ? newest : null;
    e.msgs.forEach((m, i) => {
      if (m.req !== undefined) {
        const key = requestKey(m.req, m.reqNode);
        newest = key;
        if (replied.has(key)) newestReplied = key;
        return;
      }
      if (!ids.has(m.id)) return;
      const r = ids.get(m.id)!;
      let key: string | null = null;
      const askId = m.answers?.ask_id ?? (r.ask && 'askId' in r.ask ? r.ask.askId : undefined);
      if (r.ask && 'key' in r.ask) key = r.ask.key;
      else if (askId) {
        // Asked more than once under this id: the asking he had before him (placeOf), where the card draws his choice.
        const asked = placeOf(e.msgs, { ...m, answers: { ask_id: askId } });
        key = (asked && boxKey(e, asked)) || (e.keys().find((k) => e.head(k)?.replies().some((x) => x.kind === 'ask' && x.askId === askId)) ?? null);
      }
      const place = m.re ?? placeOf(e.msgs, m);
      if (!key && place) key = boxKey(e, place);
      if (!key) key = r.how === 'reaction' ? newestReplied ?? newest : newest;
      if (!key) return;
      const at = key.lastIndexOf('#');
      const node = key.slice(0, at);
      e.setMessage(i, { reactsTo: { req: Number(key.slice(at + 1)), ...(node ? { reqNode: node } : {}) } });
      if (!acting(e) || curMsgs.has(m.id)) return;
      if (r.how === 'choice') {
        if (r.ask && 'key' in r.ask) actOnAskReply(e, r.ask.key, r.ask.name, m, !!r.again);
        else actOnAsk(e, askId, m, again);
      }
      // Typed in the decision's own field it answers the decision and reads nothing else, as any words there do (fileMessage `chose`).
      else if (m.chose) return;
      // Said to the thread as a whole (box-ref.ts WHOLE_THREAD), or in a box the thread does not hold: it reads nothing, whatever its words.
      else if (m.inBox && !m.re) return;
      // His act typed in that box reads what a reply there reads (actOn): what the box said when he began it, never
      // words that came since. One anywhere else never acts on holding words with real words, which only his own act on
      // their box reads (heldReply), and reads as far as the card he typed it on had drawn, as the older marks do (readTo, hadBefore;
      // threads-model.ts recordReaction): typed in the chat, nothing.
      // On a question that waited it has that place alone, and reads nothing there.
      else if (readsNamed(e, m, 'reaction') || (!m.re && place)) return;
      else if (m.re && (m.re === 'description' || boxKey(e, m.re) === key)) actOn(e, [{ id: m.re, at: m.at }], m.at, 'reaction', shared);
      else if (readTo(m)) stampRequest(e, key, readTo(m), m.at, 'reaction', (x) => !heldReply(x) && hadBefore(e.t as never, x, m));
    });
  }
}

/** The request of a box his card drew: a message of his (its request), or the first post. */
function boxKey(e: Edit, box: string): string | null {
  if (box === 'description') return null;
  if (box === 'opener') return e.opener?.req !== undefined ? requestKey(e.opener.req, e.opener.reqNode) : null;
  const m = e.msgs.find((x) => x.id === box);
  const on = m && requestOn(m);
  return on ? requestKey(on.req, on.reqNode) : null;
}

const ownWords = (r: ThreadReply): string => flat(splitEarlier(r.text).head || r.text);

/**
 * His new words typed in a box: every reply of that Request he had before him is read (request-replied.ts handledBy). Where they
 * reply to no Request (his thanks, a Branch out, the summary's box), the one they name (readsNamed), else the words the box says (actOn).
 */
function boxReplies(e: Edit, before: OrgThread | undefined, curMsgs: ReadonlySet<string>, shared: () => ReadonlySet<string>, chosen: ReadonlySet<string>): void {
  for (const m of e.msgs) {
    if (curMsgs.has(m.id) || (m.reactsTo && !chosen.has(m.id))) continue;
    const { reads, ends } = before ? handledBy(before, m) : { reads: [], ends: [] };
    for (const q of reads) { const key = requestKey(q.no!, q.node); readsReplies(e, key, new Set((e.head(key)?.replies() ?? []).flatMap((r) => (hadBefore(before!, r, m) && !askStands(r, before!) ? [r.name] : []))), m.at, 'reply'); }
    // Typed in the card's own field with threads_answer_before_ask off, only a choice ends one.
    if (m.re || answerBeforeAskNow()) for (const { q, r } of ends) actOnAskReply(e, requestKey(q.no!, q.node), r.name, m);
    // The one he names he has seen, whatever its clock says, and under an option he typed there too.
    if (m.re && (!m.reactsTo || ends.length) && !readsNamed(e, m, 'reply') && !reads.length && !ends.length) actOn(e, [{ id: m.re, at: m.at }], m.at, 'reply', shared);
  }
}

/**
 * His words name what they reply to: the one reply he pressed Reply on or his box drew (`replyTo`, threads-model.ts
 * fileMessage), else the replies of the box's request (`reReplies`). Those are read and nothing else. A decision that waits is left as it is: only his answer ends it. False: they name none.
 */
function readsNamed(e: Edit, m: Msg, how: 'reply' | 'reaction'): boolean {
  const to = m.replyTo?.id;
  const one = to ? e.keys().find((k) => e.head(k)?.replies().some((r) => r.id === to)) : undefined;
  const key = one ?? (m.reReplies?.length && m.re ? boxKey(e, m.re) : null);
  if (!key) return !!m.reReplies?.length;
  readsReplies(e, key, new Set(one ? e.head(one)!.replies().flatMap((r) => (r.id === to && !askStands(r, e.t) ? [r.name] : [])) : m.drewTo === undefined ? m.reReplies : (e.head(key)?.replies() ?? []).flatMap((r) => (m.reReplies!.includes(r.name) && hadBefore(e.t as never, r, m) ? [r.name] : []))), m.at, how);
  return true;
}

/** The replies `names` of request `key` read, and where the same reply is filed too: the same words within a minute, which a card draws once, so it would come back as news. */
function readsReplies(e: Edit, key: string, names: ReadonlySet<string>, at: string, how: 'reply' | 'reaction'): void {
  const read = (e.head(key)?.replies() ?? []).filter((r) => names.has(r.name) && r.kind !== 'ask');
  actOnNamedKey(e, key, names, at, how);
  for (const k of e.keys()) {
    const same = (e.head(k)?.replies() ?? []).filter((r) => r.kind !== 'ask' && read.some((x) => sameEnd(x.at, r.at) && !twoTurns(x, r) && ownWords(x) === ownWords(r)));
    if (same.length) actOnNamedKey(e, k, new Set(same.map((r) => r.name)), at, how);
  }
}

/**
 * His choice in words picked this stored decision reply: it is answered. `again`: his words sent to
 * the decision's own box answer it even when answered before (boxAsk): his newest answer is
 * the one it holds (`acted.at`, the time of his message); the earlier one stays in the thread. His Acknowledge never: it closes
 * what waits, and changes nothing he answered (decision-ack.ts).
 */
function actOnAskReply(e: Edit, key: string, name: string, m: Msg, again = false): void {
  const head = e.head(key);
  const replies = head?.replies() ?? [];
  const hit = replies.findIndex((r) => r.name === name && r.kind === 'ask' && (again && !isDecisionAck(m.text) ? !(r.acted && r.acted.at >= m.at) : !decisionSettled(r)));
  if (head && hit >= 0) { replies[hit] = settledBy(replies[hit]!, m); head.set({ replies }); }
}

/**
 * The decision `askId` his message `m` names is answered. One he answered before, asked again under the same id, holds the
 * pick that stands: his newest (as actOnAskReply `again`), or none when he answered it in words of his own. A task's answer,
 * or a stale one, never takes the place of his, nor do words of his that name no choice when nothing was asked again.
 */
function actOnAsk(e: Edit, askId: string | undefined, m: Msg, again: AskedAgain): void {
  let done = false;
  if (askId) for (const key of e.keys()) {
    const head = e.head(key);
    const replies = head?.replies();
    if (!head || !replies?.length) continue;
    const hit = replies.findIndex((r) => r.kind === 'ask' && r.askId === askId && !decisionSettled(r));
    if (hit < 0) continue;
    replies[hit] = settledBy(replies[hit]!, m);
    head.set({ replies });
    done = true;
  }
  if (done) return;
  // It named a question that is over: no other one is closed by it.
  if (isDecisionAck(m.text) && (askId || m.onQuestion?.askId)) return;
  if (askId && personsReply(m) && (!m.answers?.stale || m.onQuestion?.named)) {
    const was = newestAsk(e, askId);
    if (was && was.r.acted!.at < m.at && (pickedIn(was.r, m) || again(e, askId, was.r.acted!.at))) actOnAskReply(e, was.key, was.r.name, m, true);
    if (was) return;
  }
  // A decision stored with no id: the newest one he has not answered.
  const key = e.latestRead();
  const head = key ? e.head(key) : null;
  const replies = head?.replies() ?? [];
  let hit = -1;
  for (let i = replies.length - 1; i >= 0; i--) if (replies[i]!.kind === 'ask' && !replies[i]!.askId && !decisionSettled(replies[i]!)) { hit = i; break; }
  if (head && hit >= 0) { replies[hit] = settledBy(replies[hit]!, m); head.set({ replies }); }
}

/**
 * His press reached the thread: the write changed what a press changes (a read mark on a message, a
 * first post or summary read, his Acknowledge or close). A press refused or that read nothing marks nothing.
 */
function pressWritten(before: OrgThread, after: OrgThread): boolean {
  if (!!before.closed !== !!after.closed || before.ackedAt !== after.ackedAt) return true;
  if (before.entriesRead?.opener !== after.entriesRead?.opener || before.entriesRead?.description !== after.entriesRead?.description) return true;
  const was = new Map(before.messages.map((m) => [m.id, m.readAt]));
  return after.messages.some((m) => was.has(m.id) && was.get(m.id) !== m.readAt);
}

/** What an agent's write may mark read on `t`: never holding words only he may read, nor a decision that waits on him, words it came with included (thread-decision-waits.ts; `at`: his act it goes by). */
function agentReads(t: OrgThread, at: string, never: (r: ThreadReply) => boolean = () => false): (r: ThreadReply) => boolean {
  const waits = waitingDecisions(t, at);
  return (r) => !heldReply(r) && !waits.is(r) && !never(r);
}

/**
 * His press on a card, as the requests layer keeps it: where the write changed what a press changes
 * (pressWritten), the replies he acted on are marked (actOn), a close of his as a close, else as an
 * Acknowledge. A session's press (`agent`) marks no holding words he must read himself (heldReply)
 * and its close reads as an Acknowledge. The ONE rule for a press the store names (`acts.seen`,
 * withRequests) and for one a write of Walnut's own makes on his word (pressActsOn).
 */
function actOnPress(e: Edit, before: OrgThread, seen: RequestActs['seen'], at: string, agent: boolean, shared: () => ReadonlySet<string>, pressed = false, named = false): void {
  if (!pressWritten(before, e.t)) return;
  actOn(e, seen, at, e.t.closed && !agent ? 'close' : 'ack', shared, agent ? agentReads(e.t, at, (r) => askInWords(r, e.t)) : undefined, pressed, named);
}

/**
 * The known mark of a write (a line's seen="yes", `known`): the answers it read (threads-model.ts: his own mark every one
 * up to it, the node's that one alone) have their replies marked acted on as a press marks them, with the way they were
 * read, `reply`: his words went on from them. Its read marks alone left them unread on his page (2026-12-24, a review).
 */
function actOnKnown(e: Edit, agent: boolean, shared: () => ReadonlySet<string>): void {
  const through = e.t.messages.findIndex((m) => m.id === e.t.known?.through);
  const one = e.t.messages[through]?.answer;
  e.t.messages.forEach((m, i) => {
    if (m.answer && m.readAt && (agent ? m.answer.at === one?.at && m.answer.text === one.text : i <= through)) actOn(e, [{ id: m.id, at: m.answer.at }], m.readAt, 'reply', shared, agent ? agentReads(e.t, m.readAt) : undefined);
  });
}

/**
 * `after` (a thread as a press at `at` left its read marks, `before` as it was) with the replies that
 * press read marked acted on, exactly as the store's own write marks them for `acts.seen`
 * (actOnPress): for a write that reads words outside the store's press door (the sweep's
 * "Acknowledge all before", thread-sweep-batch.ts pressOlder), so a request's status
 * (thread-requests.ts requestStatus) and the read marks say the same. A thread with no numbers yet
 * gets none here: its replies are filed, read marks and all, by the write's own numbering
 * (withRequests). `after` itself when no reply was marked. Pure but for the switch heldReply reads.
 */
export function pressActsOn(before: OrgThread, after: OrgThread, seen: ReadonlyArray<{ id: string; at?: string }>, at: string, agent: boolean, shared: () => ReadonlySet<string>, named = false): OrgThread {
  const e = new Edit(after);
  actOnPress(e, before, seen, at, agent, shared, false, named);
  return e.changed ? e.t : after;
}

/**
 * Whether this write's numbering would give `t` a number (numberRequests): its first post or a
 * message of it is in no request yet and is no act on one (`reactsTo`). A thread written while the
 * switch was off, until its node's first write. Pure.
 */
export function numbersDue(t: OrgThread): boolean {
  if (isPointerThread(t) || movedAway(t)) return false;
  const opener = t.opener as RequestFields | undefined;
  return (!!opener && opener.req === undefined) || (t.messages as Msg[]).some((m) => m.req === undefined && !m.reactsTo);
}

/**
 * Mark the replies he acted on: `all` (the whole card), or each box he named: a message of his, `opener`
 * (the first post), `description` (the summary's replies); only replies said by the time he saw (`at`).
 * A message's box reads the words it shows, not all its request holds (saidIn): a reply to one answer must not mark the
 * update beside it, which would then say Acknowledged with no press. `named`: the press names its
 * replies too, so a box beside them reads what was said at that very time and nothing older: an Acknowledge of the newest
 * update must not read an unseen one on another item.
 */
function actOn(e: Edit, seen: RequestActs['seen'], at: string, how: ReplyAct, shared: () => ReadonlySet<string>, only?: (r: ThreadReply) => boolean, pressed = false, named = false): void {
  if (seen !== 'all' && !seen.length) return;
  // The requests whose replies answer another one too, looked for once: with every request read again for each name, a thousand names would hold the server for seconds.
  const linked = e.keys().filter((k) => e.head(k)?.replies().some((r) => r.for?.length));
  if (seen === 'all') { for (const key of e.keys()) stampRequest(e, key, undefined, at, how, only, pressed, linked); return; }
  // Marking a reply changes no exchange: they are worked out once for all he named.
  const all = exchangesOf(e.t);
  for (const s of seen) {
    const upTo = s.at || undefined;
    const said = saidIn(e.t, s.id, shared, all);
    // The very words he saw there, filed a moment later than the turn that said them ended: a time alone would leave them his to read.
    const seenWords = upTo && e.t.messages.find((m) => m.id === s.id && m.answer?.at === upTo)?.answer?.text.trim();
    const upToSeen = (r: ThreadReply): boolean => !upTo || (named ? r.at === upTo : r.at <= upTo) || (!!seenWords && r.text.trim() === seenWords);
    const home = s.id === 'description' ? null : boxKey(e, s.id);
    for (const key of s.id === 'description' ? e.keys() : exchangeKeys(e, s.id, all)) {
      const away = home !== null && key !== home;
      stampRequest(e, key, undefined, at, how, (r) => said(r, away) && upToSeen(r) && (!only || only(r)), pressed, linked);
    }
  }
}

/**
 * Whether a reply is what the box `box` of `t` says: its answer (the same reply by the one rule, standsIn), or older
 * words of the node there that no other box's answer says (holding words it took the place of). Words kept from another
 * place, a summary or the first post, only when they are that answer's own, or it is the summary now. An answer the write's read marks leave
 * unread (it changed after he saw it) stays his to read. One that stands on another thread's card (`shared`) has no box
 * here to read it by, so it is read with the rest. A close reads all of it. `away`: the reply is under another request
 * that one answer covered together with this box's: only that answer itself is read there, never its older words:
 * a line under one item must not read other answers under another, which would then fold away. Pure.
 */
function saidIn(t: OrgThread, box: string, shared: () => ReadonlySet<string>, all: ReturnType<typeof exchangesOf<OrgThread['messages'][number]>>): (r: ThreadReply, away?: boolean) => boolean {
  if (box === 'description') {
    // Up to the summary he saw: one that came while he typed was not on screen, so his words do not mark it read.
    const read = t.closed ? undefined : t.entriesRead?.description ?? '';
    return (r) => r.from === 'summary' && (read === undefined || r.at <= read);
  }
  if (t.closed) return () => true;
  const mine = all.find((x) => (box === 'opener' ? !!x.opener : !!x.answer && x.messages.some((m) => m.id === box)));
  if (!mine) return () => false;
  const own = mine.opener ?? mine.answer!, from = mine.opener ? 'opener' : 'answer';
  const elsewhere = (x: (typeof all)[number]): boolean => x.messages.some((m) => shared().has(m.id));
  const same = (a: string, b: string): boolean => standsIn(a, b) || standsIn(b, a);
  const inOther = (text: string) => all.some((x) => x !== mine && !!x.answer && same(text, x.answer.text) && !elsewhere(x));
  const read = mine.known || elsewhere(mine);
  // The same short words may be two answers ("Done."): the one said when another box's was is that box's.
  const ofOther = (r: ThreadReply) => r.at !== own.at && all.some((x) => x !== mine && x.answer?.at === r.at && same(r.text, x.answer.text) && !elsewhere(x));
  // The answer that is the card's summary reads what that one's Acknowledge does: the note it carries has no key of its own.
  const summary = !summaryUnread(t) && says(own.text, splitEarlier(descriptionOf(t) ?? '').head);
  return (r, away) => {
    if (r.from === 'summary' && summary && !away) return true;
    const its = says(r.text, own.text) || says(own.text, r.text) || (r.from === from && same(r.text, own.text));
    return its ? read && !ofOther(r) : !away && r.from === from && r.at <= own.at && !inOther(r.text);
  };
}

/**
 * Mark the replies he named acted on (his Acknowledge on the retired request view): exactly those, by
 * request and name. A decision is never read by an Acknowledge; a name no request holds, or one read
 * already, changes nothing.
 */
function actOnNamed(e: Edit, named: readonly NamedReply[], at: string, pressed: boolean): void {
  const byKey = new Map<string, { names: Set<string>; asks: Set<string> }>();
  for (const n of named) {
    const k = requestKey(n.req, n.node);
    if (reworded(n.words, e.head(k)?.replies()?.find((r) => r.name === n.name))) continue;
    const g = byKey.get(k) ?? byKey.set(k, { names: new Set(), asks: new Set() }).get(k)!;
    g.names.add(n.name);
    if (n.ask) g.asks.add(n.name);
  }
  for (const [key, g] of byKey) actOnNamedKey(e, key, g.names, at, 'ack', g.asks, pressed);
}

const NO_ASKS: ReadonlySet<string> = new Set();

/** Mark the replies of request `key` named `names` acted on (`how`), each one not acted on yet, or only by the node's word (`done`) when he replies to it: his own act goes over that, and a close undone never makes it unread again; never a decision but a question in words named in `asks`. */
function actOnNamedKey(e: Edit, key: string, names: ReadonlySet<string>, at: string, how: 'ack' | 'reply' | 'reaction', asks: ReadonlySet<string> = NO_ASKS, pressed = false): void {
  const head = e.head(key);
  const replies = head?.replies();
  if (!head || !replies?.length) return;
  let changed = false;
  const next = replies.map((r) => {
    // Handled by an agent's close alone (thread-close-handled.ts): his own act on it is his.
    const byClose = how !== 'reaction' && r.acted?.how === 'done' && r.acted.at === e.t.closed?.at && !!e.t.closed.unread?.includes((isOpenerCopy(r) ? e.t.opener?.id : r.id) ?? '');
    if (!names.has(r.name) || (actedOn(r) && !byClose && !(how === 'reply' && r.acted?.how === 'done' && !mergeWrote(r))) || (r.kind === 'ask' && !(asks.has(r.name) && askInWords(r, e.t)) && !(carriesWords(r) && !askInWords(r, e.t)))) return r;
    changed = true;
    return { ...r, acted: { at, how, ...(pressed ? { by: 'human' as const } : {}) } };
  });
  if (changed) head.set({ replies: next });
}

/**
 * The requests of the box `box` names: a box is one exchange (thread-view.ts exchangesOf), his messages
 * one answer covers, so an act on it stamps the request of every message there, as its read mark marks
 * every one of them (thread-answer-ack.ts ackAnswerOn), never only the named message's.
 */
export function exchangeKeys(e: Edit, box: string, all = exchangesOf(e.t)): string[] {
  // The one grouping (exchangesOf), so a message of his it folds into the exchange is stamped too; a
  // box with no answer yet is its own message.
  const x = all.find((y) => y.answer && y.messages.some((m) => m.id === box));
  const ids = x ? x.messages.map((m) => m.id) : [box];
  const keys = new Set<string>();
  for (const id of ids) { const key = boxKey(e, id); if (key) keys.add(key); }
  return [...keys];
}

/** News while the work goes on (thread-answer-facts.ts heldForHisAct), read from what the reply keeps: words that only tell are none. Pure but for the switch. */
export function heldReply(r: ThreadReply): boolean {
  return r.from === 'answer' && r.kind === 'update' && !isTold(r) && heldForHisAct({ interim: true, news: true, text: r.text, at: r.at, filedAt: r.filedAt });
}

/** An act that answers no decision still reads the words this one came with. One with no choices is one with its words: an Acknowledge alone reads it, whole. */
const readsWords = (r: ThreadReply, t: OrgThread, how: ReplyAct): boolean => carriesWords(r) && (how === 'ack' || !askInWords(r, t));

/**
 * Mark a request's replies acted on: those said by `upTo` (all when absent) that `only` keeps, the
 * replies stored under another request that answer this one too (ThreadReply.for) included. A
 * decision is read only by an act that answers it (a choice, a close): an Acknowledge, a reaction or a
 * box reply leaves it waiting on him (review 2026-12-08, finding 2). `linked`: the requests that hold such replies, when the caller found them. Words it came with are read as any words are
 * (readsWords): the decision waits on, and once it is over they are read still.
 */
function stampRequest(e: Edit, key: string, upTo: string | undefined, at: string, how: ReplyAct, only?: (r: ThreadReply) => boolean, pressed = false, linked: readonly string[] = e.keys()): void {
  const k = key.lastIndexOf('#');
  const node = key.slice(0, k);
  const no = Number(key.slice(k + 1));
  for (const other of new Set([key, ...linked])) {
    const head = e.head(other);
    const replies = head?.replies();
    if (!head || !replies?.length) continue;
    const mine = other === key;
    if (!mine && (other.slice(0, other.lastIndexOf('#')) !== node || !replies.some((r) => r.for?.includes(no)))) continue;
    let changed = false;
    const next = replies.map((r) => {
      const settles = r.kind === 'ask' && actSettlesDecision(how) && !decisionSettled(r);
      if ((actedOn(r) && !settles) || (upTo && r.at > upTo) || (only && !only(r)) || (!mine && !r.for?.includes(no))) return r;
      if (r.kind === 'ask' && !settles && !readsWords(r, e.t, how)) return r;
      changed = true;
      return { ...r, acted: { at, how, ...(pressed ? { by: 'human' as const } : {}) } };
    });
    if (changed) head.set({ replies: next });
  }
}
