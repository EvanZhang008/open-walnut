/**
 * The reply is the card, phase 2: every question of his keeps its own
 * answer, and the words of a reply marked for a thread are both the chat's and that thread's. So at
 * the turn's end a line's part (the reply's words above it, or the words the turn gave a line with
 * none: reply-card-earlier.ts) is filed as the `answer` under each message of his in that thread
 * the turn answered (reply-part.ts turnMessages), whole up to the cap a part has, with the session
 * that wrote it as its source. Several messages answered at once share it: one exchange.
 *
 * The whole reply Walnut reads from the chat (thread-answers.ts) is filed in either order: one rule
 * in threads-model.ts setAnswers keeps the part (a part takes the place of a whole reply filed
 * first; nothing that is not a part takes the place of a part). So a reply that spoke for two
 * threads never sits under both: each holds its own words, and no part is "one reply to this and
 * another thread". A part that names another thread is never his message's answer: a reply whose lines
 * name threads is no one's whole answer (thread-answer-rows.ts answerOfRow), and only its text outside
 * every part (after the last line) may still answer him: on his thread's line when that line has no
 * words of its own (reply-card-earlier.ts), else under the one message of his the turn left with no words (outsideAnswer). A line
 * with no words (the status path) and the switch off: filed as before.
 *
 * A line that holds the work (working, waiting) gives a holding part (ThreadAnswer.interim), and in the
 * turn that handed his request on the hand-off's row, with `handedTo` (thread-handed-on.ts handedThisTurn), as
 * does a line that says no state there (a merge line's words, handedByStatelessLine): his
 * question is still waiting, so the thread's next part takes its place under it, with every message
 * of his it answered since, as one exchange (2026-12-03: "on it" then the result in a later turn
 * read as q1 → "on it", then an update), but only while no newer message of his there still waits
 * (thread-answer-facts.ts mayFillHeld, read from the thread: review round 3, M1), and of questions
 * held in different turns only the newest group (S1). A summary that answers the thread replaces it
 * too (threads-model.ts updateThread); the chat's whole reply never does. A line in answered, done
 * or needs gives the real answer, which nothing replaces.
 *
 * Only open threads that are here: a merge line moves its thread, a close line closes it, and a
 * closed thread is never opened again by an answer filed late.
 *
 * A turn of several messages (`lines`, by message): a message of his a message's merge line brought
 * into the thread takes the words of that message or a later one, and one that was there before those
 * before that merge (partByMessage). With no
 * merge into the thread in the turn, every message takes the thread's line, the turn's newest, as
 * before (2026-12-03: a turn answered his first question in one message, then a second one, which
 * reached it during the turn in a thread of its own, in another that merged that thread in; the
 * second message's words were filed under both questions).
 *
 * threads_card_stream (review round 2, L4): a pair's words are its thread's whatever its line comes
 * to. When the turn's end reads his message as not seen only because a queue row of its thread is
 * still there (the row the turn took leaves the queue a moment after its words: heldBackAnswers), a
 * line that its words belong to is refused (he_wrote_since), and before, the words reached no card
 * at all. They are filed under his message of the turn there whose queue row the CLI took (as the
 * line says), or as holding words where that cannot be told, and never under one still in line (he
 * wrote it since: review round 3, H1); the line's state and latest stay refused.
 * Guard: tests/core/org/reply-part-answers-guard.test.ts.
 */
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import type { CardTag } from '../../lib/card-tag.js';
import { cutEnd } from '../text-cut.js';
import { actMarked, threadIdNow, type OrgThread, type ThreadAnswer, type ThreadMessage, type ThreadsFile, type ThreadTextSource } from './threads-model.js';
import { waitsForAnswer } from './thread-answer-facts.js';
import { continuedMessageIds } from './thread-requests-said.js';
import { beforeOwnReply, earlierTurnAnswer, type TurnOwn } from './thread-answer-write.js';
import { allPresses, endsMatter, heldFills, itsRequestOnly, owedBefore, partMessageIds, readInTurn, REPLY_PART_MAX, replyPartText, turnMessages } from './reply-part.js';
import { asksOwnAnswer, fullAnswer, lastFullAt, owedPlain } from './thread-answer-earlier.js';
import { closesNow } from './reply-card-decision.js';
import { questionsOn } from './asked-answer.js';
import { joined, turnPieces, type TurnLine, type TurnPiece } from './turn-words.js';
import { HANDED_TO_MAX, handedAsksOf, handedByStatelessLine, handedThisTurn } from './thread-handed-on.js';
import { cardStreamNow } from './card-stream-switch.js';
import { queueFateOf, queuedThreadIn, type QueuedLines } from './reply-queued.js';
import { log } from '../../logging/index.js';
import type { SaidLine } from './reply-said.js';
import type { AskedBy, CardReply } from './thread-requests-replies.js';
import type { SaidRefusal } from './thread-requests-said.js';
import { keptFromTask } from './thread-kept-from.js';
import type { LooseWords } from './reply-card-earlier.js';
import type { Arrived } from './turn-arrivals.js';

/** A line in these states holds the work: its part is a holding answer (ThreadAnswer.interim), not the result. */
const HOLDING: ReadonlySet<string> = new Set(['working', 'waiting', 'pending']);

/** A part filed under the messages of one thread; `continued`: those of them its line's continues named (continuedOf). */
export interface PartAnswer { thread: string; messages: string[]; answer: ThreadAnswer; continued?: string[] }
/** A line's words filed under no message of his, and why (logged by filePartAnswers: ids only). */
export interface PartSkip { thread: string; messages?: string[]; why: 'no_message' | 'earlier_turn_answer' | 'no_thread' | 'closed' | 'moved' }

type PartLine = Pick<CardTag, 'thread' | 'part' | 'merge' | 'state' | 'words' | 'carriedState' | 'continues'>;
type CardLine = PartLine & Pick<CardTag, 'summary' | 'close'>;

/**
 * The messages of his on `t` that line `c`'s continues names (thread-requests-said.ts continuedMessageIds) and that still
 * wait for their answer: no answer, or holding words (waitsForAnswer), not a hand-off's row (its task's result fills it),
 * one the reply saw, up to the turn's end, that asks an answer of its own. The agent's own word that its reply is for
 * them, and the requests layer files the reply under the newest of them: so they take its words whatever the turn's window
 * read, and their holding words are filled though a newer message of his waited (setAnswers `continued`). 2026-12-20:
 * continues="#79" on a reply that answered #79 to #81 left #79 with its holding words, and the reminder never ended.
 * Only an answered or done line's (a result): a holding line's words fill nothing they would not fill anyway, and a
 * decision line names none (validateSaid refuses its continues). The live card does not read continues: a message
 * it names outside the turn's window takes the words at the swap to the stored card (web card-live-thread.ts). Pure.
 */
function continuedOf(t: OrgThread, c: PartLine, turn: { after?: string; upTo: string; read?: readonly string[] } | undefined, saw: (m: ThreadMessage) => boolean): Set<string> {
  if (!turn || !c.continues?.length || !endsMatter(c.state) || c.carriedState) return new Set();
  const ids = new Set(continuedMessageIds(t, c.continues));
  return new Set(t.messages.filter((m) => ids.has(m.id) && m.via !== 'letter' && m.at <= turn.upTo && saw(m) && asksOwnAnswer(m) && waitsForAnswer(t, m) && !m.answer?.handedTo).map((m) => m.id));
}

/** The pieces of one thread's words that go with some of his messages there, and the line they make. */
interface PieceGroup { line: PartLine; pieces: TurnPiece[] }

/**
 * The words that answer each of `ids` (messages of `t`), where a message of the turn merged a thread into `t`;
 * null when none did (then the thread's line speaks for all of them). They are the pieces the card has (turn-words.ts
 * turnPieces), so with one question to answer both hold one text. With several, each piece goes with one of them:
 * a thread's own words before its merge with the question it brought; any other with the questions that were there
 * by its message, the newest arrivals; and one from before them all with the first, so no piece is left out
 * (2026-12-24: interim words on the thread's line before the merge were on the card alone, and the answer stood
 * twice). A question none goes with shares the pieces of the arrivals before it, else of the first with any: one
 * answer to both, stored once. The newest piece's line gives the state. `owed`: older questions a full answer also
 * goes under, with the newest group's words. Groups in the order of the turn. Pure.
 */
function partByMessage(file: ThreadsFile, t: OrgThread, lines: readonly TurnLine[], cards: readonly CardTag[], ids: readonly string[], owed: ReadonlySet<string>): { of: Map<string, PieceGroup>; groups: PieceGroup[] } | null {
  // The message whose merge line brought each thread into `t`: only a merge that happened (its thread is on `t` now; review answer-once r1, A M2).
  const mergedAt = new Map<string, number>();
  for (const { c, msg } of lines) if (c.merge && threadIdNow(file, c.merge) === t.id && threadIdNow(file, c.thread) === t.id && !mergedAt.has(c.thread)) mergedAt.set(c.thread, msg);
  if (!mergedAt.size) return null;
  const since = new Map(ids.filter((id) => !owed.has(id)).map((id) => [id, mergedAt.get(t.messages.find((m) => m.id === id)?.mergedFrom ?? '') ?? 0]));
  const starts = [...new Set(since.values())].sort((a, b) => a - b);
  const byStart = new Map<number, TurnPiece[]>();
  for (const p of turnPieces(file, lines, cards)) {
    if (p.to !== t.id) continue;
    const from = p.c.merge ? undefined : mergedAt.get(p.c.named ?? p.c.thread);
    const by = Math.max(p.msg, from ?? 0);
    const start = [...starts].reverse().find((x) => x <= by) ?? starts[0] ?? 0;
    byStart.set(start, [...(byStart.get(start) ?? []), p]);
  }
  // One line per group, so the messages of one group share one answer (partAnswers groups by line).
  const worded = [...byStart].sort(([a], [b]) => a - b).map(([start, pieces]) => {
    const { c } = pieces[pieces.length - 1]!;
    return { start, line: { ...(c.merge ? {} : c), thread: t.id, ...joined(pieces) } as PartLine, pieces };
  });
  if (!worded.length) return null;
  const of = new Map<string, PieceGroup>([...since].map(([id, start]) => [id, [...worded].reverse().find((g) => g.start <= start) ?? worded[0]!]));
  for (const id of owed) of.set(id, worded.at(-1)!);
  return { of, groups: worded };
}

/** The hand-off a part's words are the row of: with whom (`to`), and the reply requests it made (`asks`). */
interface PartHandOff { to: string[]; asks: string[] }

/**
 * Whether the words of line `s`, filed under his message `m` of `t`, are the row of a hand-off of his request, and
 * whose (thread-handed-on.ts), the one reading both doors here ask (partAnswers, heldBackAnswers):
 *  - a holding line (working, waiting) in the turn that handed `m` on (`inTurn`: `m` is the turn's own): with whom
 *    the turn handed it (handedThisTurn), never the card's description;
 *  - a line that says no state (a merge line's words on the thread his message is on now): as the whole reply reads,
 *    by every hand-off noted under `m` by the turn's end (handedByStatelessLine);
 *  - a line in a result state (answered, needs, done), or a close or decision line's words a merge left behind
 *    (`carriedState`): its own reading, no hand-off's.
 * A hand-off that named no task: the thread's own tasks. Pure but for the record.
 */
function partHandOff(t: OrgThread, s: Pick<PartLine, 'state' | 'carriedState'>, m: ThreadMessage, inTurn: boolean, turn: { after?: string; upTo: string; read?: readonly string[] } | undefined): PartHandOff | undefined {
  if (s.carriedState) return undefined;
  const holding = HOLDING.has(s.state ?? '');
  if (s.state && !holding) return undefined;
  const to = holding ? (inTurn ? handedThisTurn([m], turn) : undefined) : handedByStatelessLine(t, m, turn?.upTo);
  if (!to) return undefined;
  // The reply requests that hand-off made: the result of one fills this question later (thread-handed-result.ts).
  const asks = holding ? handedAsksOf([m], turn?.upTo, turn?.after) : handedAsksOf([m], turn?.upTo);
  return { to: (to.length ? to : [...(t.tasks ?? [])]).slice(0, HANDED_TO_MAX), asks };
}

/** Every message `ids` of `t` is his act (its mark: threads-model.ts actMarked). Pure. */
function actsOn(t: OrgThread, ids: readonly string[]): boolean {
  return ids.length > 0 && ids.every((id) => { const m = t.messages.find((x) => x.id === id); return !!m && actMarked(m); });
}

/** The line states whose words under his act hold no new result for him (ThreadAnswer.forAct): an answered line's words may. */
const NOTHING_NEW_FOR_ACT: ReadonlySet<string> = new Set(['done', 'working', 'waiting']);

/**
 * A part as filed: holding words for a holding line or a hand-off's row (`hand`), never for a close or decision line's
 * words, and for words whose message's queue row cannot be told (`unsure`, heldBackAnswers). Pure.
 */
function partAnswer(s: Pick<PartLine, 'state' | 'carriedState'>, kept: string, words: string, at: string, hand: PartHandOff | undefined, unsure = false, acts = false): ThreadAnswer {
  // The state the line gave says whether its words hold the work.
  // Words under his act alone (a thanks: actsOn) hold nothing he waits for (QA r31); those
  // of a done, working or waiting line add nothing new for him either (forAct), an answered line's may (review r31 r1, B3).
  const holds = unsure || (!s.carriedState && (HOLDING.has(s.state ?? '') || !!hand));
  const forAct = acts && !hand;
  const nothingNew = forAct && NOTHING_NEW_FOR_ACT.has(s.state ?? '');
  return {
    text: kept, at, part: true, ...(holds && !forAct ? { interim: true } : {}), ...(nothingNew ? { forAct: true } : {}),
    ...(hand ? { handedTo: hand.to } : {}), ...(hand?.asks.length ? { handedAsks: hand.asks } : {}), ...(kept.length < words.length ? { clipped: true } : {}),
  };
}

/**
 * What the reply the card's line `c` wrote on its thread holds once the turn's answers are filed (CardReply): the newest
 * group's words, under the messages those answer, with the pieces no answer took (`filed`: the messages each group's line
 * was filed under). Known by the pieces, never read back from a text. None for a line that wrote no words of the reply:
 * one with no state, or a decision with a summary of its own (needsPatch; any other line's summary is its latest line:
 * reply-part.ts partWords); nor when no answer is filed (the card's reply alone holds the words).
 */
function noteCardReply(replies: Map<string, CardReply>, c: CardLine, groups: readonly PieceGroup[], filed: ReadonlyMap<PartLine, readonly string[]>): void {
  if (!c.state || (c.state === 'needs' && c.summary?.trim()) || !filed.size) return;
  const newest = groups.at(-1)!;
  const under = filed.get(newest.line) ?? [];
  const kept = groups.filter((g) => g === newest || !filed.has(g.line)).flatMap((g) => g.pieces);
  const text = groups.length > 1 ? joined(kept).part! : replyPartText(newest.line.part);
  replies.set(c.thread, { ask: c.state === 'needs', text: text.slice(0, cutEnd(text, REPLY_PART_MAX)), under: [...under] });
}

/** A decision asked again whole (reply-card-decision.ts askedAgainWhole) says more than this turn did: its own words stay after the turn's. */
function keepAskedWords(replies: Map<string, CardReply>, file: ThreadsFile, cards: readonly CardTag[]): void {
  for (const [id, r] of replies) {
    const said = r.ask ? replyPartText(cards.find((c) => c.thread === id && c.state === 'needs')?.part) : '', whole = file.threads.find((t) => t.id === id)?.reply ?? '';
    if (said && whole.length > said.length && whole.startsWith(said)) replies.set(id, { ...r, text: r.text + whole.slice(said.length) });
  }
}

/**
 * A decision line with no words of its own, on the decision that stands there (`standing`): it says that decision, so the
 * decision's words are its part. His message of the turn has its answer in them, and is never left with none (2026-12-27). Pure.
 */
function sayingStanding(file: ThreadsFile, cards: readonly CardTag[], standing: ReadonlySet<string> | undefined): readonly CardTag[] {
  if (!standing?.size) return cards;
  return cards.map((c) => {
    const on = c.state === 'needs' && standing.has(c.thread) && !replyPartText(c.part) ? file.threads.find((t) => t.id === c.thread) : undefined;
    const whole = on && questionsOn(on).find((r) => !r.askId || r.askId === on.askId)?.text;
    if (!whole) return c;
    const { summary: _in, ...line } = c;
    return { ...line, part: whole };
  });
}

/** `c` with no words of the reply. */
const withoutPart = ({ part: _said, ...c }: CardTag): CardTag => c;

/** The cards whose decision line asked the decision that stands there already: that decision holds the line's words (CardReply.standing), wherever it was filed. */
function onStanding(replies: Map<string, CardReply>, cards: readonly CardTag[], standing: ReadonlySet<string> | undefined): void {
  for (const id of standing ?? []) {
    const r = replies.get(id), line = r?.ask ? cards.find((c) => c.thread === id && c.state === 'needs') : undefined;
    if (r && line) replies.set(id, { ...r, standing: replyPartText(line.part), ...(line.ask ? { lineAsk: line.ask } : {}) });
  }
}

/**
 * The parts of this turn's lines as answers. `saw`: the reply saw that message of his (reply-card.ts
 * sawMessage); `turn`: the turn that ends (thread-question.ts ReplyTurn); `at`: when it ended. A
 * thread spoken for by two lines takes the first line's words. `lines`: the turn's lines by
 * message (turn-words.ts turnLines; see the header). `replies` gets what each card line's own reply holds then (noteCardReply). `again`: this read is other words of a turn an earlier
 * end read, which filed its parts at that time: a message holding one is this turn's too (the caller
 * files these in their place). `own`: this turn's own chat messages; a message an earlier turn answered
 * keeps its answer, and gets no part (thread-answer-write.ts earlierTurnAnswer). Pure.
 */
export function partAnswers(
  file: ThreadsFile, cards: readonly CardTag[],
  saw: (t: OrgThread, m: ThreadMessage) => boolean, turn: { after?: string; upTo: string; read?: readonly string[] } | undefined, at: string,
  lines?: readonly TurnLine[], again?: string, own?: TurnOwn, skips?: PartSkip[], replies?: Map<string, CardReply>,
): PartAnswer[] {
  const out: PartAnswer[] = [];
  const done = new Set<string>();
  // Every thread a line of the turn names (a merge line's two too), and the turn's messages of his on a thread: heldFills reads both.
  const lined = new Set(cards.flatMap((c) => [c.thread, ...(c.merge ? [c.merge] : [])]));
  const hisOf = (x: OrgThread): ThreadMessage[] => turnMessages(x, turn, (m) => saw(x, m));
  for (const c of cards) {
    // A close files words only when it ends what the turn said there (CardTag `close` files): then on the thread it closed.
    const ends = closesNow(c) && c.close === 'files';
    if (c.merge || (closesNow(c) && !ends) || done.has(c.thread)) continue;
    const text = replyPartText(c.part);
    const t = file.threads.find((x) => x.id === c.thread);
    if (!text || !t || (t.closed && !ends) || t.movedTo) { if (text) skips?.push({ thread: c.thread, why: !t ? 'no_thread' : t.closed ? 'closed' : 'moved' }); continue; }
    // His messages this turn answered, and every earlier one whose holding words these may fill
    // (mayFillHeld: never while a newer message of his there still waits, whatever this turn's window held): one exchange.
    // The one rule the live card calls too (reply-part.ts partMessageIds); `his`, the turn's own, names a hand-off below.
    const his = hisOf(t);
    // A full answer (an answered or done line whose words read on their own) also goes under every message of his there
    // the session read that is still owed one (reply-part.ts owedBefore), with this line's words. So does a decision line with
    // threads_answer_before_ask: its words answer him before it asks, in
    // the turn of the note that asked for that answer too, or his question would stand unanswered above the buttons.
    const full = (endsMatter(c.state) || (c.state === 'needs' && answerBeforeAskNow())) && !c.carriedState && fullAnswer({ text });
    const owed = new Set(full ? owedBefore(t, turn, (m) => saw(t, m)).map((m) => m.id) : []);
    // A part on a thread where the turn answered none of his messages, while one of his still owed an answer waits elsewhere with
    // no line of its own, is that message's answer spoken on this card: it fills no holding words here (reply-part.ts heldFills,
    // the store's only; the live card keeps the fill while it streams).
    // The messages the line's continues names, whatever the window (continuedOf).
    const named = continuedOf(t, c, turn, (m) => saw(t, m));
    const also = again || named.size ? (m: ThreadMessage) => (!!again && !!m.answer?.part && m.answer.at === again) || named.has(m.id) : undefined;
    const messages = partMessageIds(t, turn, (m) => saw(t, m), also, full, heldFills(t, file.threads, lined, hisOf));
    // Logged only while the thread still owes a message of his an answer (thread-answer-earlier.ts owedPlain, the one rule of
    // what is owed, never a second reading of m.answer: thread-reply-standing-guard): a line on a thread that owes him nothing
    // is the normal case (review r1, m3).
    if (!messages.length) { const fullAt = lastFullAt(t); if (t.messages.some((m) => owedPlain(t, m, fullAt))) skips?.push({ thread: t.id, why: 'no_message' }); continue; }
    done.add(t.id);
    const older = new Set(messages.filter((id) => owed.has(id) && !his.some((m) => m.id === id)));
    const by = lines && older.size < messages.length && new Set(lines.map((l) => l.msg)).size > 1 ? partByMessage(file, t, lines, cards, messages, older) : null;
    const groups = new Map<PartLine, string[]>();
    for (const id of messages) { const s = by?.of.get(id)?.line ?? c; groups.set(s, [...(groups.get(s) ?? []), id]); }
    const filed = new Map<PartLine, string[]>();
    for (const [s, all] of groups) {
      const words = replyPartText(s.part);
      const kept = words.slice(0, cutEnd(words, REPLY_PART_MAX));
      // Never under a message an earlier turn answered (its own end, or the chat's read between
      // turns): that answer stays, and these words are the card's own (thread-answer-write.ts earlierTurnAnswer).
      // And only those of the Request these words answer (reply-part.ts itsRequestOnly), with what an earlier read of this turn filed.
      const its = itsRequestOnly(t, all, { own: (id) => his.some((m) => m.id === id), named: (id) => named.has(id), also: (id) => !!also?.(t.messages.find((m) => m.id === id)!), onPress: allPresses(t, his), readTo: turn?.after });
      const ids = its.filter((id) => !earlierTurnAnswer(t.messages.find((m) => m.id === id)?.answer, own, again));
      if (!ids.length) { skips?.push({ thread: t.id, messages: all, why: 'earlier_turn_answer' }); continue; }
      filed.set(s, ids);
      // Message by message (review handed-merge r1, F1): only a message the line's words are a hand-off's row for gets
      // `handedTo`; another one of the group keeps these words as its line says, so the part is split.
      const rows = new Map<string, { ids: string[]; hand?: PartHandOff }>();
      for (const id of ids) {
        const m = t.messages.find((x) => x.id === id);
        const hand = m ? partHandOff(t, s, m, his.some((x) => x.id === id), turn) : undefined;
        const key = hand ? JSON.stringify(hand) : '';
        rows.set(key, { ids: [...(rows.get(key)?.ids ?? []), id], ...(hand ? { hand } : {}) });
      }
      for (const { ids: group, hand } of rows.values()) {
        const continued = group.filter((id) => named.has(id));
        out.push({ thread: t.id, messages: group, answer: partAnswer(s, kept, words, at, hand, false, actsOn(t, group)), ...(continued.length ? { continued } : {}) });
      }
    }
    if (replies) noteCardReply(replies, c, by?.groups ?? [{ line: c, pieces: [] }], filed);
  }
  return out;
}

/** The answers by message, as the store files them (threads-store.ts setThreadAnswers), each with the session that wrote it. Pure. */
export function byMessage(parts: readonly PartAnswer[], source?: ThreadTextSource): Map<string, ThreadAnswer> {
  const from = source ? { sid: source.sid, ...(source.host ? { host: source.host } : {}) } : {};
  const out = new Map<string, ThreadAnswer>();
  for (const p of parts) {
    const answer = { ...p.answer, ...from };
    for (const id of p.messages) if (!out.has(id)) out.set(id, answer);
  }
  return out;
}

/**
 * The parts no message took because the turn's end read the thread as still queued (see the header):
 * each card with words whose thread has a line in `queued` and got no part goes under one message of
 * his of the turn there with no answer, by what became of its queue row (reply-queued.ts
 * queueFateOf, the same rule that fenced it). A message whose row the CLI took (the turn saw it) takes the words as its line says;
 * when that cannot be told (no row reads as it), they go as holding words (interim), which his real
 * answer replaces; a message whose row is still in line (he wrote it since, unseen) gets nothing
 * (review round 3, H1). Of several, a taken one first, then the oldest (the newest when `turn.after`
 * is not known). Where the turn's messages are named (`turn.read`), only those. Pure.
 */
export function heldBackAnswers(file: ThreadsFile, cards: readonly PartLine[], filed: ReadonlySet<string>, queued: QueuedLines, turn: { after?: string; upTo: string; read?: readonly string[] } | undefined, at: string): PartAnswer[] {
  if (!turn) return [];
  const out: PartAnswer[] = [];
  for (const c of cards) {
    if (c.merge || closesNow(c) || filed.has(c.thread) || !queuedThreadIn(queued, c.thread) || out.some((p) => p.thread === c.thread)) continue;
    const words = replyPartText(c.part);
    const t = file.threads.find((x) => x.id === c.thread);
    if (!words || !t || t.closed || t.movedTo) continue;
    const open = t.messages.filter((m) => m.via !== 'letter' && waitsForAnswer(t, m) && m.at <= turn.upTo && readInTurn(m, turn));
    const fates = (turn.after ? open : [...open].reverse()).map((m) => ({ m, fate: queueFateOf(t, m, queued) }));
    const pick = fates.find((f) => f.fate === 'taken') ?? fates.find((f) => f.fate === 'unsure');
    if (!pick) continue;
    const kept = words.slice(0, cutEnd(words, REPLY_PART_MAX));
    // A hand-off of his request is read as partAnswers reads it (partHandOff; review handed-merge r1, F4).
    const hand = partHandOff(t, c, pick.m, true, turn);
    // Where the row's fate cannot be told, holding words, which his real answer replaces.
    out.push({ thread: t.id, messages: [pick.m.id], answer: partAnswer(c, kept, words, at, hand, pick.fate === 'unsure', actsOn(t, [pick.m.id])) });
  }
  return out;
}

/**
 * What the turn said under <walnut-answer> outside every card's words (reply-card-earlier.ts markedWords), under his messages of the turn no line
 * gave words to, when those stand on one thread no line with no words of its own names (such a line says itself whether it takes them): its agent says they are an answer, and they are kept nowhere but the chat else.
 * Whose they are is not said, so they are holding words, which his real answer replaces. Words with no such mark are the chat's alone: a sentence between
 * two tool calls stood under a message of his as its answer (2026-12-31). None where two threads wait, where a card took them (partsFromTurn), or
 * for a message that reached the turn after them (`arrived`). `filed`: the messages with words. Pure.
 */
export function outsideAnswer(file: ThreadsFile, cards: readonly PartLine[], loose: readonly LooseWords[], filed: ReadonlySet<string>, saw: (t: OrgThread, m: ThreadMessage) => boolean, turn: { after?: string; upTo: string; read?: readonly string[] } | undefined, at: string, arrived: Arrived = () => 0): PartAnswer[] {
  const left = !loose.length ? [] : file.threads.filter((t) => !t.closed && !t.movedTo && !t.mergedInto && !cards.some((c) => c.thread === t.id && !c.merge && !replyPartText(c.part)))
    .map((t) => ({ t, his: turnMessages(t, turn, (m) => saw(t, m)).filter((m) => !filed.has(m.id) && !m.answer && asksOwnAnswer(m) && waitsForAnswer(t, m)) })).filter((x) => x.his.length);
  if (left.length !== 1) return [];
  const { t, his } = left[0]!, words = replyPartText(loose.filter((w) => his.some((m) => arrived(m) <= w.msg)).map((w) => w.text).join('\n\n'));
  if (!words || cards.some((c) => { const part = replyPartText(c.part); return !!part && (words.includes(part) || part.includes(words)); })) return [];
  return [{ thread: t.id, messages: his.filter((m) => loose.some((w) => arrived(m) <= w.msg)).map((m) => m.id), answer: partAnswer({}, words.slice(0, cutEnd(words, REPLY_PART_MAX)), words, at, undefined, true) }];
}

/**
 * The parts of a turn's lines filed under the messages of his they answered, with the session that
 * wrote them (reply-card.ts writeCards). `saw`: the reply saw that message (reply-card.ts sawMessage);
 * `queued`: his lines still in the queue at the turn's end (reply-queued.ts queuedLines). `again`:
 * other words of a turn an earlier end read (a fuller final text after a partial one), which filed
 * its parts then: these take their place (review round 1, S2). `own`: the turn's own chat messages
 * (thread-answer-write.ts earlierTurnAnswer).
 */
/**
 * The words of lines whose thread lives on another node now (a merge or a move took it there, with his
 * messages): filed as his answer on that node's thread by the same write as on this one (filePartAnswers
 * there; 2026-12-21: wherever the thread lives, the write lands there). A line whose id no node holds
 * stays filed nowhere, as before.
 */
async function fileWhereTheyLive(x: Parameters<typeof filePartAnswers>[0], skips: readonly PartSkip[]): Promise<void> {
  const away = new Set(skips.filter((k) => k.why === 'no_thread' || k.why === 'moved').map((k) => k.thread));
  const lines = x.cards.filter((c) => away.has(c.thread) && !c.merge && !closesNow(c) && replyPartText(c.part));
  if (!lines.length) return;
  const [{ holdersOf }, store] = await Promise.all([import('./thread-elsewhere.js'), import('./threads-store.js')]);
  const holders = await holdersOf(x.taskId, [...new Set(lines.map((c) => c.thread))]);
  const nodes = new Map<string, CardTag[]>();
  for (const c of lines) {
    const hit = holders.get(c.thread);
    // His answer filed there is no plain message: never on a thread kept from the writer's task (thread-kept-write.ts).
    if (hit && hit.node !== x.taskId && !(await keptFromTask(x.taskId, hit.node, hit.thread))) nodes.set(hit.node, [...(nodes.get(hit.node) ?? []), { ...c, thread: hit.thread.id }]);
  }
  // The lines' word goes with them (x.said): a place is read by thread id, so it applies only to a line that names one there.
  for (const [node, cards] of nodes) await filePartAnswers({ ...x, loose: undefined, elsewhere: undefined, taskId: node, file: beforeOwnReply(await store.readThreads(node), x.own, x.again), cards, lines: [], ...(x.said ? { said: x.said, ...(x.saidOut ? { saidOut: x.saidOut } : {}) } : {}) });
}

export async function filePartAnswers(x: {
  taskId: string; sessionId: string; file: ThreadsFile; cards: readonly CardTag[];
  saw: (t: OrgThread, m: ThreadMessage) => boolean; queued: QueuedLines;
  /** The same for the words outside every line, where `saw` leaves out what the lines' words cannot answer (answered-in-turn.ts: a decision's words answer nothing he wrote to it). */
  read?: (t: OrgThread, m: ThreadMessage) => boolean;
  turn: { after?: string; upTo: string; read?: readonly string[] }; /** What it said under <walnut-answer> outside its lines, and where his messages reached it. */ loose?: readonly LooseWords[]; arrived?: Arrived; lines: readonly TurnLine[]; again?: string; own: TurnOwn;
  /** The session, and since when a decision it asked is this turn's (thread-requests-replies.ts AskedBy). */
  asked?: Omit<AskedBy, 'replies'>;
  /** When the session's turn before this one ended: a hand-off request settled since is this turn's (thread-handed-result.ts). */
  since?: string;
  /** The lines' word on their replies (reply-said.ts), handed to the store's write; `saidOut` gets the places it refused. */
  said?: readonly SaidLine[];
  saidOut?: SaidRefusal[];
  /**
   * Threads whose decision a decision line asks again: the words above it say that decision (reply-card-decision.ts
   * asksStanding put them in it), so it holds them (thread-covered.ts).
   */
  saidByAsk?: ReadonlySet<string>;
  /** Threads a line only asks on again, over words of his (reply-card-decision.ts asksOverHim): it holds no answer to them. */
  overHim?: ReadonlySet<string>;
  /** Given: takes the write of the words whose thread lives on another node, for after the caller's one write of this node (thread-filings.ts writtenAsOne). */
  elsewhere?: (write: () => Promise<void>) => void;
}): Promise<void> {
  const { taskId, sessionId, turn, again, own } = x, cards = sayingStanding(x.file, x.cards, x.saidByAsk).map((c) => (c.state === 'needs' && x.overHim?.has(c.thread) ? withoutPart(c) : c));
  const skips: PartSkip[] = [];
  const replies = new Map<string, CardReply>();
  const parts = partAnswers(x.file, cards, x.saw, turn, turn.upTo, x.lines, again, own, skips, replies);
  if (skips.length) log.task.info('reply card lines: words filed under no message of his', { taskId, sessionId, skips });
  const held = cardStreamNow() ? heldBackAnswers(x.file, cards, new Set(parts.map((p) => p.thread)), x.queued, turn, turn.upTo) : [];
  if (held.length) log.task.info('reply card lines: words of threads read as still queued, filed under his message', { taskId, sessionId, threads: held.map((p) => p.thread) });
  for (const p of held) { const c = cards.find((y) => y.thread === p.thread && !y.merge && !closesNow(y)); if (c) noteCardReply(replies, c, [{ line: c, pieces: [] }], new Map([[c, p.messages]])); }
  keepAskedWords(replies, x.file, cards);
  onStanding(replies, cards, x.saidByAsk);
  const outside = outsideAnswer(x.file, cards, x.loose ?? [], new Set([...parts, ...held].flatMap((p) => p.messages)), x.read ?? x.saw, turn, turn.upTo, x.arrived);
  if (outside.length) log.task.info('reply card lines: words outside every card filed under his message', { taskId, sessionId, threads: outside.map((p) => p.thread) });
  const all = [...parts, ...held, ...outside];
  const elsewhere = (): Promise<void> => fileWhereTheyLive(x, skips);
  if (x.elsewhere) x.elsewhere(elsewhere);
  else await elsewhere();
  if (!all.length) return;
  const source = await (await import('./thread-answers.js')).transcriptSource(sessionId);
  const continued = new Set(all.flatMap((p) => p.continued ?? []));
  const kept = await (await import('./threads-store.js')).setThreadAnswers(taskId, byMessage(all, source), { upTo: turn.upTo, own, ...(continued.size ? { continued } : {}), ...(again ? { again } : {}), ...(x.since ? { since: x.since } : {}), ...(x.asked ? { asked: { ...x.asked, replies } } : {}), ...(x.said ? { said: x.said, ...(x.saidOut ? { saidOut: x.saidOut } : {}) } : {}) });
  // Where the turn's words were parted among his messages, those the decision does not hold are his to read.
  const parted = new Set(all.filter((p) => replies.has(p.thread) && !p.messages.every((id) => replies.get(p.thread)!.under.includes(id))).map((p) => p.thread));
  const onAsk = all.filter((p) => x.saidByAsk?.has(p.thread) && !parted.has(p.thread));
  await (await import('./thread-covered.js')).writeSaidByAsk(taskId, onAsk.map((p) => ({ thread: p.thread, at: p.answer.at })));
  log.task.info('reply card lines: parts filed as answers', { taskId, sessionId, threads: all.map((p) => p.thread), kept });
  // A card whose act just got a reply that adds nothing new (forAct) settles now, its turn
  // over: the settle pass of the turn's end held it while that reply was not filed yet (thread-settle.ts actAwaitsReply).
  const acted = [...new Set(all.filter((p) => p.answer.forAct).map((p) => p.thread))];
  if (acted.length) await (await import('./thread-settle-run.js')).settleActsReplied(taskId, acted, turn.upTo);
}
