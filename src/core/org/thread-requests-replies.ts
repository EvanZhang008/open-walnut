/**
 * Replies of the requests write layer (thread-requests-write.ts): the node's words a write put in a
 * thread become ONE reply under ONE request.
 *
 * - An answer slot on a message (or on a user reaction, for the request it reacts to) not marked filed
 *   (RequestFields.answerFiled) and whose words no reply of that request holds is a new reply, on any
 *   write that is no move: so an answer written while the switch was off, or by an older release, is
 *   filed at the next write. The mark, never the words, says it was
 *   filed, so a split or a merge never files it again.
 * - One answer on several requests is one reply under the newest, naming the others, also when its doors
 *   file it in several writes (storedOnce: every answer and summary a write files goes through it).
 * - The node's summary, when this write changed it and it is not made only of the summaries of the
 *   threads a merge or split in this write moved messages between (a carried note is no new words),
 *   under the thread's newest request; a longer summary over a reply the user
 *   acted on is a new reply.
 * - A decision put to the user (entered, changed, or kept by no reply yet) as an ask reply; the same question
 *   again while it is unanswered, that same reply; asked again in other words, a reply that
 *   replaces the old asking, which stays behind it, read, so it is never overwritten; a new
 *   decision after an answered one is a new reply, whatever its words.
 * - A reply never holds the card's earlier note: its older words are a reply already, or become one of
 *   their own before it (withoutNote, fileOlder).
 * - The first post's own words given again with it (thread-one-body.ts) are the first post: a decision
 *   takes the place of the post's copy, one reply; a result gives that copy its kind. Other words
 *   later never overwrite them: they are a reply of their own, and the old question is history (read).
 * - A different text is a reply of its own: nothing the node wrote is overwritten by what it wrote next
 *   (2026-12-23; a time window used to join them, and the first text was lost). THE ONE RULE
 *   below (`same`, `grewFrom`, `sameWrite`) says when two texts are one reply. Never an ask absorbing a
 *   result (finding 9), nor the answers to two of his messages each other.
 * - The kind: the agent's own word when the write carries its line's (reply-said.ts
 *   SaidLine; the reply is marked `said`), for the words this write put there (an answer slot it wrote,
 *   the summary it changed); else, and for a decision, the rule as before (answerSays). A guess never
 *   moves a said reply between holding words and news, nor a said word a result or a decision down.
 * - Under which message of the number: the one the answer is on (the last, when it is on several); words
 *   on none go under the last of his the node had read (thread-requests-edit.ts), never the first of the
 *   number. A reply so stored carries `placed`: it answers its message and those before it, and a later
 *   message of the number still waits (thread-status5.ts). One stored before has no mark and answers them all.
 * - The place: the request the line named (continues, replaces), as the server checked it
 *   (thread-requests-said.ts validateSaid), for those same words: under it, naming the other requests
 *   it continues (`for`), and the reply it corrects (`replaces`); a decision goes under the requests its line continues
 *   (2026-12-26: it stayed under his newest one, whatever it named). A place refused there, or none, is the rule as before.
 * Pure.
 */
import { withoutCredentials } from '../credential-text.js';
import { asksDecision, ofItem, oneWaiting, questionsOn } from './undecided.js';
import { choicesIn, choicesOf, type AskChoice } from './thread-ask-choices.js';
import { sameDecisionExactly } from './ask-alike.js';
import { endedMoot } from './held-marks.js';
import { endedInHisWords } from './his-ended-words.js';
import type { OrgThread } from './threads-model.js';
import { descriptionOf, earlierNoteOf, EARLIER_HEADS, EARLIER_LABEL, notesIn, ownWordsOf, splitEarlier } from './thread-reply-view.js';
import { CUT_MARK, fillsRoom } from './thread-answer-max.js';
import { THREAD_ANSWER_MAX } from './thread-answer-write.js';
import { answerMayAttach } from './thread-answer-off.js';
import { sameDoor, sameEnd, type FromWrite } from './one-reply.js';
import { actedOn, answerMark, answerSays, oldAnswerSays, decisionSettled, carriesWords, FIRST_ROUND, higherSays, hisOwnAct, isTold, sayingNow, TOLD, wasQuestion, requestKey, requestOn, splitRequestKey, standingAsk, validReplies, type ReplyKind, type ReplySays, type RequestThread, type ThreadReply } from './thread-requests.js';
import { pressesOn } from './thread-status5.js';
import { keepAsWaited, namedAlone, noteLeft, stillWaiting, toldAt, unnamedAnswer, type WaitingSaid } from './unnamed-answer.js';
import { passedInSilence, passedOver } from './thread-return.js';
import { saysNothingNew } from './ask-words.js';
import { recordsInto } from './thread-merged-record.js';
import { UNDO_SHOWN_MS } from './thread-undoable.js';
import { Edit, type HeadRef, type Msg } from './thread-requests-edit.js';
import { TELLS, type SaidLine, type StoredAt } from './reply-said.js';
import type { SaidPlace } from './thread-requests-said.js';
import { exchangesOf, summaryUnread, type ViewThread } from './thread-view.js';
import type { TurnWrite } from './turn-write-mark.js';
import { answersWithAsk, withWordings, wordingOf } from './ask-wordings.js';
import { oneMessage } from './thread-one-body.js';
import { plainLabels, unmarked } from '../../lib/card-question.js';
import { startsWithWords } from '../../lib/card-turn-join.js';
import { CUT_MIN, norm, sameQuestionText, says, standsIn, withoutAsk } from './thread-text-stands.js';
import { named } from './which-message-name.js';
import { isOfMessage, SUMMARY_PLACE, type WhichMessage } from './which-message.js';
import { lastMessageOf, markedAnswer } from './thread-said.js';
import { hisTimes, sameQuestion } from './thread-said-twice.js';
import { isOpenerCopy, withIdsOf } from './thread-message-fields.js';

interface ReplyEvent { at: string; text: string; kind: ReplyKind; told?: true; from: ThreadReply['from']; ask?: string; options?: string[]; choices?: AskChoice[]; askId?: string; userKind?: ThreadReply['userKind']; sid?: string; host?: string; msgId?: string; for?: number[]; replaces?: string; corrects?: true; said?: true; write?: string; acted?: ThreadReply['acted']; noAnswer?: true }
/** `now`: this write put the words there (an older slot only filed now is no door of it). `to`: the message of his they answer, when they are on one. `named`: the line named the requests they answer. */
export type Filing = ReplyEvent & { /** The write says it is another question than any that waits, whatever its words (ask-id-words.ts, rule 1). */ another?: true; now?: true; to?: number; named?: true; alone?: true; /** The words this write puts on the card. */ card?: true; /** Where else it puts them (ThreadReply.putOn). */ putOn?: string[]; /** When it was said, where `at` is when it was stored: its turn's end, which may be read again later (TurnWrite.at). */ saidAt?: string };

/**
 * The kind of words this write put on the thread: the line's word when it gave one (`said`), else
 * `guess`. A decision is always the rule's (the ask's own fields go with it), and a said result never
 * makes a decision; holding words (`interim`) the line calls a result are words the turn could not
 * place (reply-part-answers.ts, fate unsure): the rule's too. A result said done holds nothing new for
 * him: stored acknowledged, at the write's time `at`. Pure.
 */
export function kindSaid(said: SaidLine | null, guess: ReplySays, at: string, interim = false): ReplySays & { said?: true; acted?: ThreadReply['acted'] } {
  if (!said || said.ruled || said.kind === 'ask' || guess.kind === 'ask') return guess;
  // Done over words that only hold the work: no news for him either way.
  if (interim && said.kind === 'answer') return said.done ? { ...TOLD, said: true } : guess;
  return { kind: said.kind, ...(isTold(said) ? { told: true as const } : {}), said: true, ...(said.done ? { acted: { at, how: 'done' as const } } : {}) };
}

/**
 * Two words on one reply, as one kind: a guess between holding words and news never changes the kind
 * an agent said, and a said word changes a guessed one; a result or a decision is never lowered. Pure.
 */
function mergedSays(r: ReplySays & { said?: true }, ev: ReplySays & { said?: true }): ReplySays {
  if (ev.said && !r.said && r.kind === 'update') return ev;
  if (r.said && !ev.said && ev.kind === 'update') return r;
  return higherSays(r, ev);
}

/** The line's word on a reply another write filed before it, by the rule for two words on one reply (mergedSays). */
function saidLater(e: Edit, r: ThreadReply, says: ReplySays & { said?: true }): void {
  const now = sayingNow(r, mergedSays(r, says));
  const head = now === r ? undefined : e.keys().map((k) => e.head(k)).find((h) => h?.replies().includes(r));
  head?.set({ replies: head.replies().map((x) => (x === r ? { ...now, said: true as const } : x)) });
}

/**
 * THE ONE RULE for two texts, and where a reply stands. Pieces of text cannot say where a reply
 * belongs: a short answer to one question can be a prefix of the answer to another, and a summary that
 * goes on from an answer would take that answer away from the message it answers. So:
 *  - ACROSS the user's messages a name joins or moves, never words. Answers named to two messages are
 *    two replies, but the part and the whole of one chat message: its id (sameWrite) says they are one,
 *    and that the part stands in the whole confirms it. The reply then goes under the later message.
 *  - WITHIN one user message, in one session, a text that stands in a fuller one as whole sentences
 *    (thread-text-stands.ts standsIn) is that reply, whichever came first, and the fuller text is kept.
 *    Two doors of one write in other words are one reply too, the longer and what only the other says.
 *  - A write that names no message and begins with an unread reply of its session is that reply grown:
 *    it grows where it stands, whatever message that is.
 *  - A reply he acted on never grows: a fuller text is a new one he has not read.
 *  - Anything else is a reply of its own. Nothing the node wrote is lost: what goes stands in what stays.
 */
const same = (a: string, b: string): boolean => says(a, b) || says(b, a);
/** One of the two stands in the other. */
const partOf = (a: string, b: string): boolean => standsIn(a, b) || standsIn(b, a);
/** `text` begins with `was`, whole sentences of it, and goes on. */
const grewFrom = (was: string, text: string): boolean => norm(text).startsWith(norm(was)) && standsIn(was, text);

/** A decision on `t` stands: he has not made it. */
const asksHim = (t: OrgThread): boolean => t.state === 'needs' || [t.opener, ...t.messages].some((h) => !!standingAsk(validReplies((h as { replies?: unknown } | undefined)?.replies), t));

/** Every reply that answers each request on the thread: its own, and those stored under another naming it (`for`). One pass. */
function repliesByRequest(e: Edit): Map<string, ThreadReply[]> {
  const out = new Map<string, ThreadReply[]>();
  const add = (key: string, rs: readonly ThreadReply[]) => { const l = out.get(key); if (l) l.push(...rs); else out.set(key, [...rs]); };
  for (const k of e.keys()) {
    const rs = e.head(k)?.replies() ?? [];
    add(k, rs);
    const { node } = splitRequestKey(k);
    for (const r of rs) for (const n of r.for ?? []) add(requestKey(n, node || undefined), [r]);
  }
  return out;
}

/**
 * Words made only of these summaries (a merge's carried note: one card's words, or several joined by
 * the "Earlier on this card" label): no new words of the node.
 */
function onlyCarried(words: string, sources: readonly string[]): boolean {
  let rest = norm(words);
  for (const s of [...sources].map(norm).filter(Boolean).sort((a, b) => b.length - a.length)) rest = rest.split(s).join(' ');
  for (const label of Object.values(EARLIER_LABEL)) rest = rest.split(label).join(' ');
  return !/[\p{L}\p{N}]/u.test(rest);
}

/**
 * Answers what the agent is to be told of his Requests that still wait (unnamed-answer.ts whichText): null, none waits; undefined,
 * this write says nothing of it (it put no answer of the agent's on the thread, or each was told of before).
 * `carried`: the summaries of the threads this write moved messages in from or out to (a merge or
 * split inside any write): a summary made only of them is no new words; any other summary is filed
 * (review round 3, R3-2).
 */
export function fileReplies(e: Edit, stood: OrgThread | undefined, madeHere: boolean, at: string, carried: readonly string[] | null = null, said: SaidLine | null = null, saidOn = false, place: SaidPlace | null = null, turn: TurnWrite | null = null, were: ReadonlyMap<string, OrgThread> = new Map(), asked: AskedBy | null = null, spoke = false, readTo?: string, saysNew = false): WaitingSaid | null | undefined {
  // What an ended turn read and left waiting is another question than what he asked since (unnamed-answer.ts).
  const before = stood && (said || spoke) ? noteLeft(e, stood, readTo, at) : stood;
  const t = e.t;
  // Done over a decision he has not made would end it unseen: its reply is his to read, as a result's is.
  if (said?.done && before && asksHim(before)) { const { done: _d, ...rest } = said; said = rest; }
  // The place the line named, checked (thread-requests-said.ts validateSaid): for the words this
  // write put there (a slot it wrote, the summary it changed); else today's rule. A decision corrects nothing.
  const placed = (ev: Filing): Filing => (place ? { ...ev, ...(place.replaces ? {} : { named: true as const }), ...(place.for ? { for: place.for } : {}), ...(place.replaces ? { replaces: place.replaces, corrects: true as const } : {}) } : ev);
  // The answer slots this write wrote (the line's words): an older slot filed now keeps the rule's kind.
  const slotBefore = new Map((before?.messages ?? []).map((m) => [m.id, m.answer?.text ? answerMark(m.answer) : '']));
  const wroteSlot = (m: Msg) => !!m.answer && slotBefore.get(m.id) !== answerMark(m.answer);
  const wrote = { now: true as const, ...(turn?.row ?? turn?.call ? { write: turn.row ?? turn.call } : {}) };
  const events = new Map<string, Filing[]>();
  // The older words the filed ones carried as the card's earlier note, by request.
  const notes = new Map<string, string[]>();
  const push = (key: string | null, whole: Filing) => {
    if (!key) return;
    const { ev, older } = withoutNote(whole);
    // A slot that says the note too is more than this message: which ones it is, is told where the card is named. The summary is its words without one.
    if (older.length && ev.putOn) ev.putOn = ev.putOn.filter((p) => p === SUMMARY_PLACE);
    (events.get(key) ?? events.set(key, []).get(key)!).push(ev);
    if (older.length) notes.set(key, [...(notes.get(key) ?? []), ...older]);
  };
  // The thread as he left it: which of his Requests waited before this write.
  const was = before && !said?.left ? (before as unknown as RequestThread) : undefined;
  let none = false, again = false, unheard = false;
  const words = descriptionOf(t), prev = before && descriptionOf(before);
  // The question that stood, put again with nothing beside it: the number of his message on its line is no answer to it (reply-card-decision.ts asksOverHim).
  if (place && !place.replaces && was && said?.kind === 'ask' && !said.alone && sameQuestionText(was as { ask?: string }, t) && saysNothingNew(was as unknown as OrgThread, words, [t.ask]) && passedInSilence(was as unknown as OrgThread)) place = null;
  // Answer slots not filed yet, grouped by the answer: one answer on several requests is one reply.
  const byAnswer = new Map<string, { keys: string[]; at: number[]; ev: Filing; placed?: true }>();
  const toPress = new Map<string, { i: number[]; key: string; ev: Filing }>();
  let presses: ReadonlySet<string> | undefined;
  /** The answers kept on these messages stand among the replies now. */
  const markFiled = (idx: readonly number[]): void => { for (const i of idx) e.setMessage(i, { answerFiled: answerMark(e.msgs[i]!.answer!) }); };
  const onPress = (id: string): boolean => (presses ??= pressesOn(was as never)).has(id);
  e.uniqueNames();
  // The reply this turn's line filed takes its own words and place first.
  const written = e.msgs.filter((m) => m.req !== undefined && !!m.answer?.text?.trim() && wroteSlot(m));
  if (asked?.replies.has(t.id)) placeCardReply(e, asked, written, place, at);
  else askToItsQuestions(e, written.filter((m) => m.answerFiled !== answerMark(m.answer!)), place, at, wrote.write);
  const known = repliesByRequest(e);
  // What each slot of the card says it is; one nobody named yet is named now.
  let slots: ReadonlyMap<string, { text: string; whichMessage?: WhichMessage }> | undefined;
  const slotNamed = (id: string) => (slots ??= new Map((named(t) as OrgThread).messages.flatMap((x) => { const a = markedAnswer(x); return a ? [[x.id, a] as const] : []; }))).get(id);
  /** The Request a message stands under, which may be another than one it answers too (`for`): its name is its own there alone. */
  const homeOf = (r: ThreadReply, near: string): string | undefined => { const has = (k: string): boolean => !!e.head(k)?.replies().some((x) => x === r || (!!r.id && x.id === r.id)); return has(near) ? near : e.keys().find(has); };
  // His messages and presses as they stand, read once, when a question is put.
  let times: readonly string[] | undefined;
  const hisNow = () => (times ??= hisTimes(e.msgs, e.keys().flatMap((k) => e.head(k)?.replies() ?? [])));
  // The slots that are a message filed already, told once all are read: `known` holds the messages as they stood.
  const slotsOf: [StoredAt, string][] = [];
  e.msgs.forEach((m, i) => {
    const own = m.req !== undefined ? requestKey(m.req, m.reqNode) : m.reactsTo ? requestKey(m.reactsTo.req, m.reactsTo.reqNode) : null;
    const a = m.answer;
    if (!own || !a?.text?.trim()) return;
    const here = !!place && wroteSlot(m);
    const key = here ? place!.key : own;
    const mark = answerMark(a);
    if (m.answerFiled === mark) return;
    if (said?.stored && wroteSlot(m)) { e.says.push(said.stored); e.setMessage(i, { answerFiled: mark }); slotsOf.push([said.stored, m.id]); return; }
    // Words that answer none of his are not this answer, though they are the same: said now, that message becomes it (fileOne).
    const have = (known.get(key) ?? []).filter((r) => !r.noAnswer);
    // Held (a slot from before the mark, or the words of another door): a reply already says it, whole.
    // Marked now, so a split or a merge never files it again.
    // An answer from before the mark that a longer reply holds was filed by an older build's rule: it stays
    // in its slot, marked, so a thread he has finished shows nothing new. Old data only, never a text this write put there.
    const old = m.answerFiled === undefined && !wroteSlot(m);
    const head = e.head(key);
    // Said for another message of his is not said for this one, but by one write.
    const forThis = (r: ThreadReply) => key !== own || !r.placed || !head?.replies().includes(r) || head.home(r) === i || sameWrite(r, { at: a.at, msgId: a.msgId, ...(wroteSlot(m) ? { write: wrote.write } : {}) });
    // Told before, and now the answer: a told word never holds one back (fileOne makes it the result).
    // Held by no line's word: the line said wip or snoozed (`interim`), but for a hand-off's row, whose turn said nothing (`handedTo`).
    const itSays = kindSaid(wroteSlot(m) ? said : null, !wroteSlot(m) ? oldAnswerSays(a) : !said && a.interim && a.handedTo === undefined ? TOLD : answerSays(a), at, !!a.interim);
    // Which message an older slot is, the slot says by id (which-message.ts), or by the name of one that has none yet; words this write put there are told by the text, once.
    const isIt = (w: NonNullable<typeof its>, r: ThreadReply): boolean => isOfMessage(w, r, r.id ? undefined : `${homeOf(r, key)} ${r.name}`);
    const its = old ? slotNamed(m.id) : undefined;
    const held = have.find((r) => (its ? isIt(its, r) : says(r.text, a.text)) && forThis(r) && !(wroteSlot(m) && isTold(r) && !isTold(itSays)));
    if (held || (its && have.some((r) => isIt(its, r)))) {
      e.setMessage(i, { answerFiled: mark });
      const home = held && homeOf(held, key);
      if (held && home) slotsOf.push([{ key: home, name: held.name }, m.id]);
      if (held && wroteSlot(m)) e.says.push({ key, name: held.name });
      if (held?.placed && key === own && head!.replies().includes(held) && i > head!.home(held)) head!.set({ replies: head!.replies() }, new Map([[held.name, i]]));
      // A hand-off's words, filed first by the same turn's write that said nothing of them: the line's word counts whichever
      // of the two came first. The same words of an older turn stay what they were (news he has not read is not quieted by a
      // later line), and so do words that hand nothing on: what those say is the rule of the write that filed them.
      if (held && a.handedTo !== undefined && itSays.said && sameEnd(held.at, a.at)) saidLater(e, held, itSays);
      return;
    }
    const sig = `${a.at}\u0001${a.text}`;
    // Said to a choice he pressed while a question of his waits: no answer to that one (unnamed-answer.ts).
    if (was && !here && wroteSlot(m) && !isTold(itSays) && onPress(m.id) && unnamedAnswer(was, true)) { toPress.set(sig, { i: [...(toPress.get(sig)?.i ?? []), i], key, ev: { at: a.at, text: a.text, ...itSays, from: 'answer', ...(a.sid ? { sid: a.sid } : {}), ...(a.host ? { host: a.host } : {}), ...(a.msgId ? { msgId: a.msgId } : {}), ...wrote } }); return; }
    // The slot was filed before with other words (the node rewrote its answer: a correction): the
    // new reply replaces the one filed from it, found by the time the old mark keeps.
    const had = m.answerFiled ? m.answerFiled.slice(0, m.answerFiled.lastIndexOf('#')) : null;
    const replaced = had ? have.find((r) => r.from === 'answer' && r.kind !== 'ask' && r.at === had) : undefined;
    const one = byAnswer.get(sig) ?? byAnswer.set(sig, { keys: [], at: [], ...(here ? { placed: true as const } : {}), ev: { at: a.at, text: a.text, ...itSays, from: 'answer', ...(a.sid ? { sid: a.sid } : {}), ...(a.host ? { host: a.host } : {}), ...(a.msgId ? { msgId: a.msgId } : {}), ...(replaced ? { replaces: replaced.name } : {}), ...(wroteSlot(m) ? wrote : {}) } }).get(sig)!;
    if (!one.keys.includes(key)) one.keys.push(key);
    one.at.push(i);
  });
  for (const [it, slot] of slotsOf) putIn(e, it, [slot]);

  for (const { keys, at: idx, ev, placed: named } of byAnswer.values()) {
    const last = keys[keys.length - 1]!;
    // A request with no head on this thread (his reaction split off alone) files nothing here, and its
    // slot stays unmarked, so it is filed once it is under its head again (R3-4).
    if (!e.head(last)) continue;
    // Under the last of his messages in that number the answer is on; a place the line named holds none of them: the last read.
    const to = idx.filter((i) => e.msgs[i]!.req !== undefined && requestKey(e.msgs[i]!.req!, e.msgs[i]!.reqNode) === last).pop();
    const on = named ? placed(to === undefined ? ev : { ...ev, to }) : to === undefined ? ev : { ...ev, to };
    push(...storedOnce(e, { ...on, putOn: idx.map((i) => e.msgs[i]!.id) }, keys));
    markFiled(idx);
  }
  for (const [sig, { i: idx, key, ev }] of toPress) {
    if (!e.head(key)) continue;
    // The same words are the answer of another message of the turn: they stand there.
    const had = filedBefore(e, ev), theirs = e.msgs.some((m, i) => !idx.includes(i) && !!m.answer && `${m.answer.at}\u0001${m.answer.text}` === sig);
    if (!theirs && (!had || had.r.noAnswer)) { none = true; push(...unnamedPlace(e, { ...ev, putOn: idx.map((i) => e.msgs[i]!.id) }, [], undefined, had?.key ?? key)); }
    markFiled(idx);
  }
  // The summary this write changed: under the line's checked place, else his newest request the node has read. Words another write
  // filed first (the chat's answer read) are never moved here: a line's word acts only with the reply as the card, whose
  // part is the line's own write (reply-said.ts). Those this very write filed are this answer (storedOnce).
  const base = before ?? (madeHere ? ({ messages: [] } as unknown as OrgThread) : null);
  const latest = e.latestRead();
  // The threads this write merged into it: the summary it has from one of them is that thread's words, a message the merge files (fileMergedWords, carryFirstPosts).
  const came = before ? (t.was ?? []).filter((id) => !before.was?.includes(id)).flatMap((id) => were.get(id) ?? []) : [];
  if (came.length) carried = [...(carried ?? []), ...[before!, ...came].flatMap((x) => [descriptionOf(x) ?? '', x.opener?.text ?? ''])];
  if (base && latest) {
    // A decision is filed as a reply like any other, so it always has a request: of the requests its line names, else of the one that waits, else of none of several.
    const askedAt = (given: Filing): [string, Filing] => {
      const ev: Filing = said?.alone ? { ...given, alone: true } : given;
      if (place && !place.replaces) return [place.key, { ...ev, ...(place.for ? { for: place.for } : {}) }];
      const its = answerOf(e, events, ev);
      if (its) return [its, ev];
      const unsaid = was && (!said || said.op || said.answeredNone || said.onPress) ? was : undefined, stands = unsaid ? unnamedAnswer(unsaid, said?.onPress, said?.placed) : null;
      const over = passes();
      if (over) unheard = true;
      if (over || stands?.which.length) none = true;
      return stands || over ? unnamedPlace(e, ev, over ? [] : stands!.to, undefined, latest) : [latest, ev];
    };
    // Asked again over words of his it says nothing to: it answers none of them, so they stay "No reply yet" and the write says so (2026-12-27).
    // So does a line whose words are only its question, though his words began its turn.
    const passes = (): boolean => !!was && (!said || said.op || said.answeredNone ? passedOver(was as unknown as OrgThread).length > 0 : !said.alone && saysNothingNew(was as unknown as OrgThread, words, [t.ask]) && passedInSilence(was as unknown as OrgThread));
    // His own words the card stood on, off it now (other words, or none) or under a question asked now: his message first, never that question's text.
    const own = before && !carried && hisOwnWords(before, t.messages), asksNow = t.state === 'needs' && before?.state !== 'needs';
    if (own && (asksNow || t.reply_by !== 'human' || summaryParts(t).head !== own) && !e.keys().some((k) => e.head(k)!.replies().some((r) => r.text === own))) {
      fileCarried(e.head(latest)!, e.round(latest, FIRST_ROUND), { ...summaryAsReply(before, own, 'update'), filedAt: at, placed: true });
    }
    // What this write takes off the card, whatever it puts there: other words, none, or a question asked now over his own words, which never shows what stood under them.
    if (before && !carried && (words !== prev || (own && asksNow))) {
      const stored = words !== prev && lastSaysAll(e, before, at);
      notes.set(latest, [...(notes.get(latest) ?? []), ...replacedWords(before, (words === prev && own ? own : words) ?? '', stored)]);
    }
    const put = !!words?.trim() && (t.reply !== base.reply || words !== prev) && !(carried && onlyCarried(words, carried));
    // The words it wrote before, said again: the line names now which they answer. A line of no words moves none and says nothing anew.
    const named = spoke && !!words && !put && !!place && namesNow(e, { at, text: words, kind: 'answer', from: 'summary', named: true, ...(t.reply_sid ? { sid: t.reply_sid } : {}) }, place, !!was && said?.kind === 'answer' && stillWaiting(was).some((w) => w.req !== undefined && requestKey(w.req, w.node) === place.key));
    if (said?.stored) e.says.push(said.stored);
    if (said?.stored && put) { marksCard(e, said.stored); putIn(e, said.stored, [SUMMARY_PLACE]); }
    if (words && !(said?.stored && put) && (put || named || (spoke && isResultNow(e, words, said, place?.key ?? latest)))) {
      // How an item nobody answers any more ended, in Walnut's own words, only tells.
      const guess: ReplySays = t.reply_by !== 'human' && endedMoot(base, t) ? TOLD : t.state === 'needs' ? { kind: 'ask' } : t.state === 'answered' ? { kind: 'answer' } : madeHere && TELLS.has(t.state) ? TOLD : { kind: 'update' };
      const told = kindSaid(said, guess, at);
      const kind = told.kind;
      // His own words (how he answered a letter or a Board choice: held-thread-model.ts) are never his to read and answer no question of his; a node's note under them is filed apart, with its own read mark (withoutNote, fileOlder).
      const his = t.reply_by === 'human' ? { by: 'human' as const, acted: { at: t.replyAt ?? at, how: 'reply' as const }, noAnswer: true as const } : {};
      // Named only now, they are said now: no words answer a question he asked after them.
      const ev: Filing = { at: named ? at : t.replyAt ?? at, text: words, ...told, ...his, from: 'summary', card: true, putOn: [SUMMARY_PLACE], ...wrote, ...(turn?.at ? { saidAt: turn.at } : {}), ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}), ...askOf(t, kind) };
      const restated = put && !place && said?.answeredNone && kind === 'answer' ? restatedAnswer(e, prev && splitEarlier(prev).head, splitEarlier(words).head) : null;
      if (place && kind !== 'ask') push(...storedOnce(e, placed(ev), [place.key]));
      else if (restated) push(restated.key, { ...ev, replaces: restated.name });
      else {
        // It names no message of his: a thread_update never does, nor a line whose turn answered none (unnamed-answer.ts).
        const stands = put && was && kind !== 'ask' && !isTold(told) && !his.acted && (!said || said.op || said.answeredNone || said.onPress) ? unnamedAnswer(was, said?.onPress, said?.placed) : null;
        if (stands?.which.length) none = true;
        const once = kind === 'ask' ? undefined : filedBefore(e, ev), its = kind === 'ask' ? undefined : answeredIn(events, ev) ?? (stands && once && (once.r.noAnswer || (isOpenerCopy(once.r) && stands.to.length)) ? undefined : once?.key);
        if (kind === 'ask') push(...askedAt(ev));
        else if (its || !stands) push(its ?? grownIn(e, latest, ev) ?? latest, ev);
        else push(...unnamedPlace(e, ev, stands.to, once ? undefined : grownIn(e, latest, ev), once?.key ?? latest));
      }
    }
    const asks = t.state === 'needs' && !t.closed && (!!t.ask || !!t.options?.length);
    // Asked now, or asked while nothing kept it (a thread numbered now, a decision put while the switch was off).
    const other = base.askId !== t.askId || base.ask !== t.ask || optionsSig(base) !== optionsSig(t);
    if (asks && !other && t.userKind && t.userKind !== base.userKind) kindFollows(e);
    if (asks && !sameAskRenamed(e, base, words === prev) && (base.state !== 'needs' || other || !holdsAsk(e))) {
      // A letter's or a Board choice's thread keeps no `needsAt`: asked when its first post was.
      // One he waited on already, put otherwise now, is asked by this write: `needsAt` keeps since when the thread waits on him.
      const anew = other && base.state === 'needs' && base.needsAt === t.needsAt;
      push(...askedAt({ ...(saysNew && !!t.askId && t.askId !== base.askId ? { another: true as const } : {}), at: anew ? at : t.needsAt ?? (before ? undefined : e.opener?.at) ?? at, text: (t.reply_by === 'human' && t.ask) || (words ?? t.ask ?? ''), kind: 'ask', from: 'ask', ...(put && words ? { card: true as const } : {}), ...(words && !(t.reply_by === 'human' && t.ask) ? { putOn: [SUMMARY_PLACE] } : {}), ...wrote, ...askOf(t, 'ask') }));
    }
    // The very words it holds already, sent as an answer or a decision again with no name: nothing is filed, and it is told so.
    again = spoke && !put && !place && !said?.stored && !!words && !events.size && (t.state === 'answered' || t.state === 'needs') && !t.closed && !(said && isTold(said));
    // The decision that stands there, asked again with nothing new in it, files nothing, and passes his words over all the same.
    if (asks && (again || said?.kind === 'ask') && passes()) unheard = true;
  }
  const filed: Array<{ key: string; name: string; keys: string[]; byLine: boolean }> = [];
  // The replaced words stand on the newest request whatever request the new ones are placed on.
  for (const [key, older] of notes) if (!events.has(key) && e.head(key)) for (const words of new Set(older)) fileOlder(e, key, words, at, at, were);
  for (const [key, evs] of events) {
    const head = e.head(key);
    const post = e.opener?.req !== undefined && requestKey(e.opener.req, e.opener.reqNode) === key ? e.opener : undefined;
    if (head) for (const words of new Set(notes.get(key) ?? [])) fileOlder(e, key, words, evs[0]!.at, at, were);
    if (head) for (const one of coalesce(evs)) {
      const ev = said?.owed && one.now && one.kind !== 'ask' ? answersNone(one) : one;
      const beside = ev.kind === 'ask' ? staysBeside(e, ev, before) : undefined;
      const asked = post && head.replies().find((r) => r.kind === 'ask' && oneMessage(post, r));
      const name = fileOne(e.head(key)!, e.round(key, FIRST_ROUND), ev, at, saidOn, hisNow, post, beside, (r) => answersWithAsk(e, key, r));
      // The first post and the question it asks are one message: put otherwise, both say so.
      const now = asked?.name === name ? e.head(key)!.replies().find((r) => r.name === name) : undefined;
      if (now?.wordedAt === at) e.replaceOpener({ ...e.opener!, text: now.text });
      if (ev.card) marksCard(e, { key, name });
      if (ev.putOn) putIn(e, { key, name }, ev.putOn);
      if (ev.now) e.says.push({ key, name });
      if (ev.now && !isTold(ev) && ev.acted?.how !== 'reply') filed.push({ key, name, keys: ev.noAnswer ? [] : [key, ...(ev.for ?? []).map((n) => requestKey(n, splitRequestKey(key).node))], byLine: !!ev.named && !said?.kept });
      if (beside) { saidAgain(e, key, name); askedHere(e, key, ev, at, beside, before); }
    }
  }
  if (place && !place.replaces && said?.kind === 'ask') askToItsPlace(e, place, at, filed);
  const apart = filed.some((f) => f.byLine);
  if (before) namedAlone(e, before as unknown as RequestThread, filed, at);
  if (before && filed.length) keepAsWaited(e, before as unknown as RequestThread, at, readTo, apart);
  // The agent says itself that his question is owed: it is told of none.
  return said?.owed ? undefined : tellWaiting(e, was, filed, { none, again, unheard, named: !!place && !none && !said?.kept, apart }, at, asked?.began);
}

/** `ev` as words he reads while his question goes on waiting: they stand where they were said and answer no message. */
export const answersNone = ({ for: _for, ...ev }: Filing): Filing => ({ ...ev, noAnswer: true });

/** The words this write puts on the card are that message's (ThreadReply.onCard). */
function marksCard(e: Edit, at: StoredAt): void {
  const head = e.head(at.key);
  head?.set({ replies: head.replies().map((r) => (r.name === at.name ? { ...r, onCard: true } : r)) });
}

/** This write keeps that message's words there too (ThreadReply.putOn). */
function putIn(e: Edit, at: StoredAt, places: readonly string[]): void {
  const head = places.length ? e.head(at.key) : null;
  head?.set({ replies: head.replies().map((r) => (r.name === at.name ? { ...r, putOn: [...new Set([...(r.putOn ?? []), ...places])] } : r)) });
}

/** The line names what the decision it puts again answers (`place`): that decision goes there as filed, its id and its choices with it, where it stood under another request or answered none. */
function askToItsPlace(e: Edit, place: SaidPlace, at: string, filed: Array<{ key: string; name: string }>): void {
  const others = place.for ?? [], stands = (r: ThreadReply): boolean => r.kind === 'ask' && !r.acted && (!e.t.askId || r.askId === e.t.askId);
  const key = [...e.keys()].reverse().find((k) => e.head(k)?.replies().some(stands)), head = e.head(place.key);
  const r = key ? e.head(key)!.replies().filter(stands).pop() : undefined;
  if (!key || !r || !head || (key === place.key && !r.noAnswer && String(r.for ?? []) === String(others))) return;
  const { noAnswer: _none, ...ask } = r, last = head.last();
  // Asked before he wrote what it answers now, it is asked now: no words answer a question that came after them.
  moveReply(e, { key, r }, place.key, { ...ask, ...(e.msgs[last] && r.at < e.msgs[last]!.at ? { at } : {}), for: others }, last);
  const now = head.replies().filter(stands).pop();
  if (now && !filed.some((f) => f.key === place.key && f.name === now.name)) filed.splice(0, filed.length, ...filed.filter((f) => !(f.key === key && f.name === r.name)), { key: place.key, name: now.name });
}

/** His words as the agent is reminded of them: one short line. */
const quoteOf = (text = ''): string => { const s = withoutCredentials(text).replace(/\s+/g, ' ').trim(), c = Array.from(s); return c.length > 80 ? `${c.slice(0, 79).join('')}\u2026` : s; };

/** What the agent is told of the Requests that wait on `t` when it asked him over them, each in his own words; null: none waits. */
export function askedOver(t: RequestThread): WaitingSaid | null {
  const which = stillWaiting(t).map((w) => ({ ...w, words: quoteOf(t.messages.find((m) => m.id === w.id)?.text) }));
  return which.length ? { which, how: 'asked' } : null;
}

/** What the agent is told once its words are filed (WaitingSaid), noted on the replies that say them: a Request that waits is told of once, but words that answer none each time. */
export function tellWaiting(e: Edit, was: RequestThread | undefined, filed: ReadonlyArray<{ key: string; name: string; named?: boolean }>, is: { none: boolean; again: boolean; unheard?: boolean; named?: boolean; apart?: boolean; cardIs?: string | undefined }, at: string, began: string | undefined): WaitingSaid | null | undefined {
  if (!was || (!filed.length && !is.again && !is.unheard) || e.t.closed) return undefined;
  const now = e.t as unknown as RequestThread, which = stillWaiting(now, '', is.apart);
  if (!which.length) return null;
  const told = toldAt(was, began), fresh = stillWaiting(now, told, is.apart), mark = is.none || fresh.length ? at : told;
  const on = new Set<string>();
  for (const key of new Set(filed.map((f) => f.key))) {
    const its = filed.filter((f) => f.key === key), names = new Set(its.map((f) => f.name)), byName = new Set(its.filter((f) => is.named || f.named).map((f) => f.name)), head = e.head(key)!;
    head.set({ replies: head.replies().map((r) => (names.has(r.name) ? { ...r, othersWaited: mark, ...(byName.has(r.name) ? { byName: true as const } : {}) } : r)) });
    for (const r of head.replies()) if (names.has(r.name) && !r.noAnswer) for (const n of [...(r.for ?? []), splitRequestKey(key).req]) on.add(String(n));
  }
  if (is.unheard) return askedOver(now);
  if (is.none) return { which, how: 'none' };
  if (is.again) return { which, how: 'again' };
  return fresh.length ? { which: fresh, how: { on: [...on].map(Number), cardIs: is.cardIs ?? e.t.state } } : undefined;
}

/**
 * The line names a place for words the thread holds already (`ev`): those told of as waited beside, which stand for what it
 * names now, or, where it says them again for a Request that waits (`owed`), words no reply there says.
 */
function namesNow(e: Edit, ev: Filing, place: SaidPlace, owed: boolean): boolean {
  const had = filedBefore(e, ev)?.r;
  return !!had?.noAnswer || !!(had && unnamed(had)) || (owed && !(repliesByRequest(e).get(place.key) ?? []).some((r) => !r.noAnswer && says(r.text, withoutNote(ev).ev.text)));
}

/**
 * Where words that name none of his messages go: under the last of those they stand for (`to`), naming the requests of the
 * others; an answer they only go on from (`grown`) grows where it stands and names them. Standing for none, they are kept
 * under `kept`, his newest request or where they were said before, and answer nothing there (`noAnswer`).
 */
export function unnamedPlace(e: Edit, ev: Filing, to: readonly string[], grown: string | undefined, kept: string): [string, Filing] {
  const at = to.flatMap((id) => { const i = e.msgs.findIndex((m) => m.id === id), on = i < 0 ? undefined : requestOn(e.msgs[i]!), key = on && requestKey(on.req, on.reqNode); return key && e.head(key) ? [{ key, i }] : []; });
  const keys = [...new Set(at.map((x) => x.key))];
  // What he did on a request with no number of its own holds no words of the agent's: they stand under the last message there.
  const { i } = at.at(-1) ?? { i: -1 }, under = i >= 0 && e.msgs[i]!.req !== undefined ? { to: i } : {};
  if (!keys.length) return grown ? [grown, ev] : [kept, { ...ev, noAnswer: true }];
  // A decision was never filed before as an answer was (filedBefore): it stands under the last of them and names the others.
  if (ev.kind === 'ask') { const last = keys.at(-1)!, node = splitRequestKey(last).node, others = keys.slice(0, -1).filter((k) => splitRequestKey(k).node === node).map((k) => splitRequestKey(k).req); return [last, { ...ev, ...under, ...(others.length ? { for: others } : {}) }]; }
  return storedOnce(e, grown ? ev : { ...ev, ...under }, grown ? [...keys, grown] : keys);
}

/**
 * The request whose waiting message this very write answered with the summary's words (threads-model.ts updateThread fills
 * it): one reply, there. Under his newest message too, one thread_update stood on the thread twice, both his to read (2026-12-25).
 */
function answeredIn(events: ReadonlyMap<string, readonly Filing[]>, summary: Filing): string | undefined {
  const { text } = withoutNote(summary).ev;
  return [...events].filter(([, evs]) => evs.some((x) => x.now && x.from === 'answer' && x.at === summary.at && says(x.text, text))).pop()?.[0];
}

/** The request this very write answered with the words of its decision `ask` (a page that read the chat first filed them): that answer is the decision. */
function answerOf(e: Edit, events: ReadonlyMap<string, readonly Filing[]>, ask: Filing): string | undefined {
  const text = norm(withoutNote(ask).ev.text);
  const its = (x: ReplyEvent | ThreadReply): boolean => x.from === 'answer' && x.kind !== 'ask' && !x.noAnswer && !x.acted && sameWrite(x, ask) && norm(x.text) === text;
  return e.keys().filter((key) => events.get(key)?.some(its) || e.head(key)!.replies().some(its)).at(-1);
}

/** Words of the node that answered none of his, and that he has not read; short ones ("Done.") are said of many things. */
const saidOfNone = (r: ThreadReply): boolean => !!r.noAnswer && hisYet(r);
/** The same of words filed with no name while another Request of his waited: a line that says them again names the ones they answer. One a line named never leaves its Request. */
const unnamed = (r: ThreadReply): boolean => !!r.othersWaited && !r.byName && hisYet(r);
/** Those very words, short or not, that stand for none of his: the line that names now what they answer takes nothing from any other. */
const saysNow = (r: ThreadReply, ev: Filing): boolean => !!ev.named && !!r.noAnswer && !actedOn(r) && norm(r.text) === norm(withoutNote(ev).ev.text);
/** Not another session's; a state line's own words are stored with none (reply-card.ts writeCards). */
const mayBeIts = (r: { sid?: string }, ev: { sid?: string }): boolean => !r.sid || !ev.sid || r.sid === ev.sid;
const hisYet = (r: ThreadReply): boolean => (!actedOn(r) || r.acted?.how === 'done') && norm(r.text).length >= CUT_MIN;

/**
 * The reply of the thread, no decision and no first post, that this very write filed before with these words: one answer.
 * So is the part or the whole of them of one chat message (sameDoor), but for short words, which begin many answers. And so
 * are words that answered none of his, or went under one while another waited, which the agent says again with the ones they answer, as it was told to.
 * Else the first post, when this write opened the card with these very words (postCopy).
 */
function filedBefore(e: Edit, whole: Filing): { key: string; r: ThreadReply } | undefined {
  const { ev } = withoutNote(whole);
  const long = (x: ThreadReply) => Math.min(norm(x.text).length, norm(ev.text).length) >= CUT_MIN;
  for (const key of [...e.keys()].reverse()) {
    const r = e.head(key)!.replies().filter((x) => x.kind !== 'ask' && x.from !== 'opener' && (sameWrite(x, ev) || ((saidOfNone(x) || saysNow(x, ev) || (!!ev.named && unnamed(x))) && (ev.named ? mayBeIts(x, ev) : sameSession(x, ev)))) && (same(x.text, ev.text) || (long(x) && sameDoor(x, ev) && partOf(x.text, ev.text)))).pop();
    if (r) return { key, r };
  }
  return postCopy(e, ev);
}

/**
 * The first post's copy among the replies, when `ev` is that very message: the same words of the same write, or of the same
 * session a moment later, where he had asked what it answers by then (a card opened by a tool call, its answer filed at the turn's end:
 * two ids). What he asked after the post is another turn's to answer, in the same words or not.
 */
function postCopy(e: Edit, ev: Filing): { key: string; r: ThreadReply } | undefined {
  const o = e.opener, r = o?.req === undefined ? undefined : validReplies(o.replies).find(isOpenerCopy);
  if (!o || !r || norm(r.text) !== norm(ev.text)) return undefined;
  const asked = ev.to === undefined ? e.msgs : e.msgs.slice(ev.to, ev.to + 1);
  const its = sameWrite(r, ev) || (sameSession(r, ev) && sameEnd(r.at, ev.at) && asked.every((m) => m.at <= r.at));
  return its ? { key: requestKey(o.req!, o.reqNode), r } : undefined;
}

/**
 * ONE ANSWER IS STORED ONCE, whichever of its doors files it and however many of his messages wait for it: where `ev`,
 * the answer to the requests `keys` (in the thread's order), is filed, and what it says there. It stands under the newest
 * of the messages it answers and names the others (`for`). A door that filed it before under another of them (2026-12-26:
 * a line's continues="#125" put it there, the turn's end then under the two that came by a merge, and he had it twice to
 * read) has its reply moved here, as it is: its id, its acts and its time. One that corrects a reply stays by the reply
 * it corrects. Every message it was filed for is named, one with an earlier answer too: no door's word is dropped here. The
 * place a card's reply took for want of a better one is put right before, by its turn's end (placeCardReply). A request
 * another node numbered has no name in `for`. A message that answers none of his (`noAnswer`) says nothing of the one it is on,
 * nor does one whose line names now what it answers, as the agent was told to (`othersWaited`): the one it was under waits again.
 * The first post's copy (postCopy) is no answer to the request the post is: it goes under what he asked, with his act on it, and
 * the post counts as read with it (2026-12-26: one write stood under both, read in one place and his to read in the other).
 */
export function storedOnce(e: Edit, ev: Filing, keys: readonly string[]): [string, Filing] {
  const last = keys[keys.length - 1]!, order = e.keys();
  const keysOf = (r: { for?: number[] }, key: string): string[] => [...(r.for ?? []).map((n) => requestKey(n, splitRequestKey(key).node || undefined)), key];
  const was = filedBefore(e, ev);
  const anew = !!was && !!ev.named && unnamed(was.r), since = !!was && !!ev.named && (anew || was.r.noAnswer) && ev.at > was.r.at ? { at: ev.at } : {};
  const post = !!was && isOpenerCopy(was.r);
  const all = new Set([...keys, ...keysOf(ev, last), ...(was && !was.r.noAnswer && !anew && !post ? keysOf(was.r, was.key) : [])]);
  const newest = order.filter((k) => all.has(k)).pop() ?? last;
  const key = ev.replaces ? last : was?.r.replaces ? was.key : was ? newest : last;
  const node = splitRequestKey(key).node;
  const others = order.filter((k) => k !== key && all.has(k) && splitRequestKey(k).node === node).map((k) => splitRequestKey(k).req);
  const { for: _named, to, ...words } = ev;
  // The message it is on goes with it; under another request than its own slots', the last of his there.
  const now: Filing = { ...words, ...(to !== undefined && key === last ? { to } : {}), ...(others.length ? { for: others } : {}) };
  // Within its own request fileOne moves it, to a later message only.
  const off = post && key !== was!.key;
  if (was) moveReply(e, was, key, { ...was.r, ...since, ...(off ? { from: ev.from, placed: true as const } : {}), for: others }, was.key === key ? undefined : now.to ?? e.head(key)!.last());
  if (off && e.opener) e.setThread({ entriesRead: { ...e.t.entriesRead, opener: e.opener.at } });
  if (anew) for (const k of keysOf(was.r, was.key)) if (!all.has(k)) takeOff(e, k, was.r.text);
  return [key, now];
}

/** The answer slots of request `key` that hold `words`, which answer it no more: with them there, the store would take it for answered. */
function takeOff(e: Edit, key: string, words: string): void {
  e.msgs.forEach((m, i) => { if (m.req !== undefined && requestKey(m.req, m.reqNode) === key && m.answer && says(m.answer.text, words)) e.setMessage(i, { answer: undefined, answerFiled: undefined }); });
}

/** Puts the reply `was` under request `key`, saying `reply` there, on message `at` of his (none: where it stands). It is named anew under another request. */
export function moveReply(e: Edit, was: { key: string; r: ThreadReply }, key: string, reply: ThreadReply, at: number | undefined): void {
  const from = e.head(was.key)!;
  const { for: others, ...rest } = reply;
  const now = { ...rest, ...(others?.length ? { for: others } : {}) } as ThreadReply;
  if (key === was.key) {
    const on = at !== undefined && now.placed ? new Map([[now.name, at]]) : undefined;
    from.set({ replies: from.replies().map((r) => (r === was.r || r.name === was.r.name ? now : r)) }, on);
    return;
  }
  // The asking it replaced stays where it was put: `replaces` names a reply of that request alone.
  const { name: _n, replaces: _r, ...moved } = now;
  from.set({ replies: from.replies().filter((r) => r.name !== was.r.name) });
  const to = e.head(key)!;
  const { name } = fileCarried(to, e.round(key, FIRST_ROUND), moved);
  if (at !== undefined) to.set({ replies: to.replies() }, new Map([[name, at]]));
}

/**
 * `t` with its reply `id` under message `on` of his, of request `to`, moved as any write moves one (thread-placed-list.ts, by
 * hand): it answers that message, and the answer slot that held its words goes with it, where that message has none.
 */
export function placedUnder(t: OrgThread, from: string, to: string, id: string, on: string): OrgThread {
  const e = new Edit(t), r = e.head(from)!.replies().find((x) => x.id === id)!, i = e.msgs.findIndex((m) => m.id === on);
  const { noAnswer: _none, othersWaited: _told, byName: _named, ...said } = r;
  moveReply(e, { key: from, r }, to, { ...said, for: r.for?.filter((n) => requestKey(n, splitRequestKey(to).node || undefined) !== to) }, i);
  const slot = e.msgs.find((m) => m.req !== undefined && requestKey(m.req, m.reqNode) === from && m.answer && says(m.answer.text, r.text));
  if (slot && !e.msgs[i]!.answer && answerMayAttach(e.msgs[i]!, slot.answer!)) {
    const read = slot.readAt && !e.msgs[i]!.readAt ? { readAt: slot.readAt } : {};
    e.setMessage(i, { answer: slot.answer, answerFiled: slot.answerFiled ?? answerMark(slot.answer!), ...read });
  }
  takeOff(e, from, r.text);
  return e.t;
}

/**
 * The request where an answer he has not read stands that these words of the same session say whole and go on from: one
 * answer, grown there (fileOne), never a second beside it under his newest message (2026-12-25). Short words ("Done.") are
 * the start of many answers: they are known only by as many characters as a cut text is (CUT_MIN). The shorter words
 * once more are that answer too, and nothing new. His newest message, still with no answer, is what is answered now: it keeps them.
 */
function grownIn(e: Edit, latest: string, summary: Filing): string | undefined {
  const { ev } = withoutNote(summary);
  if (!(e.head(latest)?.replies() ?? []).some((r) => !isTold(r))) return undefined;
  const its = (r: ThreadReply): boolean => !actedOn(r) && r.kind === 'answer' && !isTold(ev) && sameSession(r, ev) && norm(r.text).length >= CUT_MIN && (grewFrom(r.text, ev.text) || grewFrom(ev.text, r.text));
  const at = (k: string): string => (e.head(k)?.replies() ?? []).filter(its).reduce((a, r) => (r.at > a ? r.at : a), '');
  return at(latest) ? latest : e.keys().map((k) => ({ k, at: at(k) })).filter((x) => x.at).sort((a, b) => a.at.localeCompare(b.at)).pop()?.k;
}

/**
 * The summary's words, told before under his last message there, are the result now: this write says them again, as one.
 * The later word on a message says what it is (2026-12-25); a state that moves with no words is no word on it (WriteOpts.spoke).
 */
function isResultNow(e: Edit, words: string, said: SaidLine | null, key: string): boolean {
  const { t } = e, head = e.head(key);
  if (!head || t.closed || (said ? said.kind !== 'answer' : t.state !== 'answered')) return false;
  const text = splitEarlier(words).head;
  return head.replies().some((r) => isTold(r) && says(r.text, text) && (!r.placed || head.home(r) === head.last()));
}

/** The very question the thread asks already, put again as another kind: the message that asks it is of that kind too. Nothing else of it moves. */
function kindFollows(e: Edit): void {
  const its = (r: ThreadReply): boolean => r.kind === 'ask' && !r.undecided && !decisionSettled(r) && r.askId === e.t.askId;
  for (const k of e.keys()) {
    const head = e.head(k);
    if (head?.replies().some(its)) head.set({ replies: head.replies().map((r) => (its(r) ? { ...r, userKind: e.t.userKind } : r)) });
  }
}

/**
 * This write only gave the decision he is asked its lasting id: a card's write mints one (card-decision.ts
 * giveOwnCardsDecisions), and the line's own mark then names the decision it carries (thread-report-ask.ts
 * markThreadDecision). The reply that asks it takes the id: filed again it stood twice under his request (2026-12-24).
 */
function sameAskRenamed(e: Edit, base: OrgThread, sameWords: boolean): boolean {
  const t = e.t;
  if (base.state !== 'needs' || !base.askId || !t.askId || base.askId === t.askId || !sameWords || base.ask !== t.ask || optionsSig(base) !== optionsSig(t) || base.needsAt !== t.needsAt) return false;
  const its = (r: ThreadReply): boolean => r.kind === 'ask' && r.askId === base.askId && !decisionSettled(r);
  let hit = false;
  for (const k of e.keys()) {
    const head = e.head(k);
    if (!head?.replies().some(its)) continue;
    head.set({ replies: head.replies().map((r) => (its(r) ? { ...r, askId: t.askId, ...(t.userKind ? { userKind: t.userKind } : {}) } : r)) });
    hit = true;
  }
  return hit;
}

/**
 * The numbers of two texts are the same (digit groups, leading zeros folded, read both ways: none
 * lost, none added). "9:30" and "9.30" hold the same groups. Pure.
 */
export function numbersKept(a: string, b: string): boolean {
  const nums = (s: string) => new Set((s.match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, '')));
  const [x, y] = [nums(a), nums(b)];
  return x.size === y.size && [...x].every((n) => y.has(n));
}

/**
 * The node's unread answer that the description held before this write, when the new words state
 * the same result: the same numbers, at least one (numbersKept), AND most of the
 * same words (sameWords: shared numbers alone, "Found 2 leaks" then "Fixed 2 leaks", are news; review
 * r1, M2). That answer said again, in a turn that answered no message of his there and named no place
 * (QA 2026-12-10: a corrected result re-sent in a later turn was filed as a second card under his
 * newest request, and the card drew it beside the corrected answer). It is filed under that answer's
 * request, replacing it, so one card says the node's current word. Unread means he neither acted on
 * the reply nor read it on the old card (thread-view.ts exchangesOf `known`: his read mark, his
 * Acknowledge, a later message of his; review r1, M1): words he read are never moved under Earlier.
 * Anything else is news: today's place. Pure.
 */
function restatedAnswer(e: Edit, prev: string | undefined, words: string): { key: string; name: string } | null {
  if (!prev?.trim() || !/\d/.test(words) || !numbersKept(prev, words) || !sameWords(prev, words)) return null;
  let out: { key: string; name: string; at: string } | null = null;
  let readWords: string[] | null = null;
  const read = (r: ThreadReply): boolean => {
    readWords ??= exchangesOf(e.t as unknown as ViewThread).flatMap((x) => (x.known && x.answer?.text ? [x.answer.text] : []));
    return readWords.some((w) => same(r.text, w));
  };
  for (const k of e.keys()) {
    const rs = e.head(k)?.replies() ?? [];
    for (const r of rs) {
      if (r.kind !== 'answer' || r.acted || !same(r.text, prev) || rs.some((x) => x.replaces === r.name) || read(r)) continue;
      if (!out || r.at > out.at) out = { key: k, name: r.name, at: r.at };
    }
  }
  return out && { key: out.key, name: out.name };
}

/** At least this many words of four letters or more are shared by a restatement. */
const SAME_WORDS_MIN = 4;
/**
 * Most of the same words: at least SAME_WORDS_MIN words of four letters or more (a plural folded),
 * and at least half of the shorter text's. Unsure is news (today's place, nothing moved). Pure.
 */
function sameWords(a: string, b: string): boolean {
  const words = (s: string) => new Set((s.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((w) => w.replace(/s$/, '')));
  const x = words(a); const y = words(b);
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared >= SAME_WORDS_MIN && shared * 2 >= Math.min(x.size, y.size);
}

/**
 * What the reply a card's line wrote on its thread holds once its turn's answers are filed (reply-part-answers.ts
 * noteCardReply): `text`, under the messages `under` when their answers are filed now (none: where it stands). `ask`: the
 * line put a decision to him. `standing`: the line asked the decision that stood on the card already (reply-card-decision.ts
 * asksStanding: a thread_update of the turn put it), and its words, whole, went into that one: the line filed no reply, that decision is its reply.
 * `lineAsk`: the question that line names.
 */
export interface CardReply { ask: boolean; text: string; under: string[]; standing?: string; lineAsk?: string }
/**
 * The session whose turn ends, and which replies its card lines filed: one filed since `began` (the turn's end), a decision
 * since `since` (when a held reply's was stored, else `began`). `replies`: by thread, what that reply holds now.
 */
export interface AskedBy { sid: string; began: string; since: string; replies: ReadonlyMap<string, CardReply> }

/**
 * The reply a turn's line filed from its card's words is its question's answer. It was filed with all the turn's words
 * under the newest request there, before the answers were (reply-card.ts); a decision before his question of the same
 * turn joined the thread at all (thread-chat-first.ts joinBeforeLines). Now each piece of those words goes with one of his
 * messages, so that reply takes the words and the place it was given (`CardReply`), a decision with its id, its question
 * and its choices: the answer stands once, under its question. Which reply it is, is known by its turn (AskedBy), and what
 * it says by the turn's pieces: no text is compared. `written`: the answers of his this write put. A place the line named
 * (`place`) is where that reply was filed, and keeps it, as the answer to each of his lines there the turn answered
 * (2026-12-27: the older of two lines got the same words as a second reply).
 *
 * A decision the line's words went into (`CardReply.standing`) was put before the turn's end, under what he had asked on the
 * card by then: his new chat message joins it only at the end (2026-12-27: the words stood in that decision under the older
 * Request, and again as his new message's answer). It is known by its id, keeps its own words with the line's after them, and
 * goes under his message the same way: he reads the words where he decides, and that message has its answer. A Request it
 * leaves with no other answer is named by it (`for`), so it never waits again for having lost it.
 */
function placeCardReply(e: Edit, asked: AskedBy, written: readonly Msg[], place: SaidPlace | null, at: string): void {
  const mine = asked.replies.get(e.t.id);
  if (!mine) return;
  const { standing } = mine;
  // The decision that waits, by its id; one filed before it had its id has none yet. One that answers him with another block of the turn is never written over.
  const its = (r: ThreadReply): boolean => standing !== undefined ? r.kind === 'ask' && r.from !== 'opener' && !actedOn(r) && (!r.askId || !e.t.askId || r.askId === e.t.askId) : (r.kind === 'ask') === mine.ask && (r.from !== 'answer' || (mine.ask && norm(r.text) === norm(mine.text))) && r.from !== 'opener' && (!actedOn(r) || r.acted?.how === 'done' || (mine.ask && hisOwnAct(r.acted?.how) && norm(r.text) === norm(mine.text)))
    && (!r.sid || r.sid === asked.sid) && r.filedAt >= (mine.ask ? asked.since : asked.began);
  let was: { key: string; r: ThreadReply } | undefined;
  for (const key of e.keys()) (e.head(key)?.replies() ?? []).forEach((r) => { if (its(r) && (!was || r.filedAt > was.r.filedAt || (r.filedAt === was.r.filedAt && r.at >= was.r.at))) was = { key, r }; });
  if (!was) return;
  const text = standing !== undefined ? joinedAsk(was.r.text, standing, mine.text, e.t.ask) : mine.ask ? withCardWords(e, was.r, mine.text) : mine.text;
  const early = standing === undefined ? [] : dropEarly(e, asked, { text, ask: e.t.ask }, mine.lineAsk);
  if (early.length) was = { key: was.key, r: takesOver(e.head(was.key)!, was.r.name, early) };
  answerWith(e, was, text, written.filter((m) => mine.under.includes(m.id)), place, at, standing !== undefined);
}

/**
 * `text`, the turn's words for the decision `r`, with those the card shows over its question that no other message holds: he sees all he decides
 * by before he chooses, not once he has. Words of the turn that answer another message of his stand there, and are not said twice.
 */
function withCardWords(e: Edit, r: ThreadReply, text: string): string {
  return withShown(e.t as never, r, text, [e.opener?.text ?? '', ...e.msgs.map((m) => m.answer?.text ?? ''), ...e.keys().flatMap((k) => e.head(k)!.replies()).filter((x) => x.id !== r.id && saysToHim(x)).map((x) => x.text)]);
}
/** `p` is how a paragraph of `x` begins: the words of a long turn lose the end of the older ones on the card, with no mark (card-turn-join.ts within). */
const beginsOne = (p: string, x: string): boolean => p.length >= CUT_MIN && paragraphsOf(x).some((y) => startsWithWords(y, p));
/** Not a question another took the place of: he reads what that said only behind a press. */
const saysToHim = (r: ThreadReply): boolean => !(r.kind === 'ask' && r.acted?.how === 'legacy');

/** The two texts of one question in one message are no longer than this. */
const SHOWN_MAX = 2 * THREAD_ANSWER_MAX + 2;
/** That rule on a card as it is: `others` are the texts of its other messages. */
function withShown(t: OrgThread, r: { id?: string }, text: string, others: readonly string[]): string {
  if (t.state !== 'needs' || !r.id || lastMessageOf(t as never)?.id !== r.id) return text;
  const own = paragraphsOf(withoutAsk(splitEarlier(ownWordsOf(t as never)).head, t.ask)).filter((p) => standsIn(p, text) || !others.some((x) => standsIn(p, x) || beginsOne(p, x)));
  const whole = own.every((p) => standsIn(p, text)) ? text : wordsThenAsk(text, own.join('\n\n'));
  return whole.length <= SHOWN_MAX ? whole : text;
}

/** The answer of `m` is filed. Found by its id: a reply put on a message makes that message anew, so the one held from before is on the card no more. */
function filedNow(e: Edit, m: Msg): void {
  const i = e.msgs.findIndex((x) => x.id === m.id);
  if (i >= 0) e.setMessage(i, { answerFiled: answerMark(m.answer!) });
}

/** The reply `was` is what `his` messages are answered with: it says `text`, stands under the last of them, and names the others. `stood`: it was on the card before the turn. */
function answerWith(e: Edit, was: { key: string; r: ThreadReply }, text: string, all: readonly Msg[], place: SaidPlace | null, at: string, stood = false): void {
  const from = e.head(was.key)!;
  e.says.push({ key: was.key, name: was.r.name, id: was.r.id });
  // One that answers a message of his already goes on answering it.
  const first = was.r.from === 'answer' && !was.r.noAnswer ? e.msgs[from.home(was.r)] : undefined;
  // A reply names messages of one numbering alone (`for`): one of another keeps its own answer.
  const node = (first?.req !== undefined ? first : all.at(-1))?.reqNode ?? '', his = all.filter((m) => (m.reqNode ?? '') === node);
  // He answered it while the turn still ran: it stays where he answered it, with his act, and names what else it answers (2026-12-29: the
  // end of the turn gave him the same words again as an answer).
  if (was.r.kind === 'ask' && hisOwnAct(was.r.acted?.how)) {
    const at = splitRequestKey(was.key), its = all.filter((m) => (m.reqNode ?? '') === (at.node ?? '') && m.at <= was.r.at), others = [...new Set([...(was.r.for ?? []), ...its.map((m) => m.req!)])].filter((no) => no !== at.req);
    if (others.length) from.set({ replies: from.replies().map((r) => (r.name === was.r.name ? { ...r, for: others } : r)) });
    for (const m of its) filedNow(e, m);
    putIn(e, { key: was.key, name: was.r.name }, its.map((m) => m.id));
    return;
  }
  const on = first && first.req !== undefined && his.length && !his.includes(first) ? e.msgs.filter((m) => m === first || his.includes(m)) : his, last = on.at(-1);
  const key = last && !place ? requestKey(last.req!, last.reqNode) : was.key;
  const to = e.head(key);
  if (!last || place || !to) {
    // The place its line named holds more of his lines this turn answered: the one reply answers them all, under the newest.
    const here = last ? on.filter((m) => requestKey(m.req!, m.reqNode) === was.key) : [], newest = e.msgs.indexOf(here.at(-1)!);
    from.set({ replies: from.replies().map((r) => (r.name === was.r.name ? { ...r, text } : r)) }, newest > from.home(was.r) ? new Map([[was.r.name, newest]]) : undefined);
    for (const m of here.filter((x) => his.includes(x))) filedNow(e, m);
    putIn(e, { key: was.key, name: was.r.name }, here.filter((x) => his.includes(x)).map((m) => m.id));
    return;
  }
  // One answer to several of his requests is one reply, under the last, and says which others it answers.
  const left = splitRequestKey(was.key), alone = stood && !was.r.noAnswer && (left.node ?? '') === (last.reqNode ?? '') && !from.replies().some((r) => r.name !== was.r.name && !isTold(r));
  // Words that answer none, as their line said (owed="yes"), name none.
  const others = was.r.noAnswer && !stood ? [] : [...new Set([...(was.r.for ?? []), ...(alone ? [left.req] : []), ...on.filter((m) => (m.reqNode ?? '') === (last.reqNode ?? '')).map((m) => m.req!)])].filter((no) => no !== last.req);
  const { noAnswer: _none, ...ask } = was.r;
  // Asked before he wrote what it answers now, it is asked now (askToItsPlace).
  const reply = !stood ? was.r : { ...ask, ...(ask.at < last.at ? { at } : {}) };
  moveReply(e, was, key, { ...reply, text, for: others, putOn: [...new Set([...(reply.putOn ?? []), ...his.map((m) => m.id)])] }, e.msgs.indexOf(last));
  for (const m of his) filedNow(e, m);
}

/**
 * The line's decision was stored early, while its turn went on, and that turn's thread_update asked it anew: the first
 * asking, all of whose words stand in the one that waits (`now`), is that one, never a replaced question beside it. It is known by
 * its question too: the one that waits, or the one the line itself names (`lineAsk`). Another question over the same words was
 * replaced by this one, and stays on the card as such.
 */
function dropEarly(e: Edit, asked: AskedBy, now: { text: string; ask?: string }, lineAsk: string | undefined): ThreadReply[] {
  const gone: ThreadReply[] = [];
  const its = (x: ThreadReply): boolean => !x.ask || norm(x.ask) === norm(lineAsk ?? '') || sameQuestion(x, now);
  const goes = (x: ThreadReply): boolean => x.kind === 'ask' && x.acted?.how === 'legacy' && !!x.sid && x.sid === asked.sid && x.filedAt >= asked.since && x.filedAt < asked.began && standsIn(x.text, now.text) && its(x);
  for (const key of e.keys()) {
    const head = e.head(key)!, replies = head.replies();
    gone.push(...replies.filter(goes));
    if (replies.some(goes)) head.set({ replies: replies.filter((x) => !goes(x)) });
  }
  return gone;
}

/** The reply `name` of `head` took the place of those `gone`: it is found by their ids too. Answers it. */
function takesOver(head: HeadRef, name: string, gone: readonly ThreadReply[]): ThreadReply {
  head.set({ replies: head.replies().map((r) => (r.name === name ? withIdsOf(r, gone) : r)) });
  return head.replies().find((r) => r.name === name)!;
}

/**
 * A decision's own words and then the line's, `now`, each once. `whole`: all the line's words, which stand at the end of
 * `text` when they joined it: those that answer another message of his (a merge of the turn) are no part of `now` and leave it.
 */
function joinedAsk(text: string, whole: string, now: string, ask: string | undefined): string {
  const own = (whole && text.endsWith(whole) ? text.slice(0, text.length - whole.length) : text).trim(), words = withoutAsk(now, ask);
  return !own ? now : !words ? own : wordsThenAsk(own, words);
}

/**
 * The same for a write of another door, which knows no turn of the card's (placeCardReply): a decision whose words are
 * the answer to his messages (`written`, before the decision, both of one write) is that answer to all of them. One by one
 * it went from one of them to the next, and the one it left got the same words as a second reply (2026-12-28).
 */
function askToItsQuestions(e: Edit, written: readonly Msg[], place: SaidPlace | null, at: string, write: string | undefined): void {
  const bySlot = new Map<string, Msg[]>();
  for (const m of written) { const sig = answerMark(markedAnswer(m)!); bySlot.set(sig, [...(bySlot.get(sig) ?? []), m]); }
  for (const all of bySlot.values()) {
    const a = markedAnswer(all[0]!)!;
    // Same words alone never move a reply: only its own turn names it (sameWrite).
    const its = (r: ThreadReply): boolean => r.kind === 'ask' && (!r.acted || hisOwnAct(r.acted.how)) && sameWrite(r, { at: a.at, msgId: a.msgId, write }) && norm(r.text) === norm(a.text) && r.at >= all[0]!.at;
    for (const key of e.keys()) {
      const r = e.head(key)?.replies().filter(its).at(-1);
      if (!r) continue;
      answerWith(e, { key, r }, r.text, all.filter((m) => m.at <= r.at), place, at);
      break;
    }
  }
}

/**
 * A reply is its new words alone: the note a writer keeps under them in the summary ("Earlier on this
 * card", reply-earlier-of.ts) is taken off, its older words given apart, oldest first. The summary
 * itself keeps the note: older builds and the phone read it there.
 */
function withoutNote(whole: Filing): { ev: Filing; older: string[] } {
  const { head, note } = splitEarlier(whole.text);
  if (!head || !note) return { ev: whole, older: [] };
  return { ev: { ...whole, text: head }, older: notesIn(whole.text).reverse() };
}

/**
 * The words this write took off the card, oldest first: a reply of their own each when none says them (fileOlder), read or
 * not as they stood, as on a thread written before its replies were kept (2026-12-28: read ones were nowhere from then on). His own words there are filed as his (hisOwnWords). A card never
 * holds a copy of them under the new ones (2026-12-25: 95 replies stood on their cards twice). The words of
 * a decision that waits are its question, put otherwise now: that reply says it (ask-unfiled.ts), so only a note under them is told.
 * A note under them stands nowhere else, so it is kept read too, with the read mark it had (2026-12-28).
 */
function replacedWords(before: OrgThread, now: string, stored = false): string[] {
  const { head } = summaryParts(before), his = before.reply_by === 'human' ? head : undefined;
  return summaryWordsOf(before).filter((w) => w !== his && !(stored && w === head) && !standsIn(w, now));
}

/**
 * The card's own words, about to be replaced, are the message it names (thread-said.ts lastMessageOf), so no other is filed for them. The two can
 * differ: the turn's end puts its shorter words into the message the line had filed. Then that message takes the card's words whole, where it is
 * still his to read, or a decision he answered with these words before him. Such a decision that says other words keeps the card's behind Earlier,
 * read. False: they are filed as any others. A report's part under them is no word of the card's own.
 */
function lastSaysAll(e: Edit, before: OrgThread, at: string): boolean {
  const id = lastMessageOf(before as never)?.id, own = id ? splitEarlier(ownWordsOf(before)).head : '', head = own ? e.keys().map((k) => e.head(k)!).find((h) => h.replies().some((r) => r.id === id)) : undefined;
  if (!head) return false;
  if (standsOn(e, own)) return true;
  const r = head.replies().find((x) => x.id === id)!, part = norm(r.text).replace(/\u2026$/, '').trimEnd(), answered = r.kind === 'ask' && hisOwnAct(r.acted?.how);
  if (r.acted && !answered) return false;
  // One he has not answered may end in this very write: what he has not read of the card's words is filed unread, never inside it. While the card
  // asks, those words are the question's own and are filed nowhere else, so they stay with it.
  if (r.kind === 'ask' && !answered && before.state !== 'needs' && summaryUnread(before as unknown as ViewThread)) return false;
  if (part && norm(own).includes(part)) { head.set({ replies: head.replies().map((x) => (x.id === id ? { ...x, text: own } : x)) }); return true; }
  if (!answered) return false;
  fileCarried(head, e.round(head.key, FIRST_ROUND), { ...summaryAsReply(before, own, 'update'), noAnswer: true, filedAt: at, placed: true, acted: { at, how: 'legacy' }, stoodUnder: r.askId ?? before.id });
  return true;
}

/**
 * The words the card `t` stands on when they are the user's own (how he answered a letter or a Board choice, a summary he wrote) and none of his
 * `messages` says them. They are his, read or not, so a write that takes them off the card files them as his first: on a card from before replies were
 * kept they stood nowhere else, and the agent's next words took them away for good (2026-12-28). Pure.
 */
export function hisOwnWords(t: OrgThread, messages: OrgThread['messages'] = t.messages): string | undefined {
  const words = t.reply_by === 'human' ? summaryParts(t).head : '';
  return words && !messages.some((m) => standsIn(words, m.text) || endedInHisWords(t, m.text)) ? words : undefined;
}

/** The card's summary: its own words, and the note under them. */
const summaryParts = (t: OrgThread): ReturnType<typeof splitEarlier> => splitEarlier(descriptionOf(t) ?? '');
/** The words of the card's summary, oldest first: each note under it, then its own, but for a decision's (its question). */
function summaryWordsOf(t: OrgThread): string[] {
  const was = descriptionOf(t)?.trim();
  return was ? [...notesIn(was).reverse(), earlierNoteOf(t) ?? '', t.state === 'needs' ? '' : splitEarlier(was).head].filter(Boolean) : [];
}

/**
 * The summary words of `threads`, those a write made one thread, the kept one as it was among them, read or not: a merge
 * puts one card's words on top and keeps no copy of the other's under them (thread-merge-carry.ts), so all of them stand
 * on the kept thread `e` as messages (fileOlder files only what no message says), each under the newest message of its own
 * thread; the newest there for one that has none. For every write that merges, one that only moves too (thread-message-numbers.ts).
 * `back`: an Undo puts words back, and a message moved here alone (no other card in `threads`) joins no card's words: then what
 * the kept thread's summary says needs no message beside it, and one filed all the same is of no merge that stands.
 */
export function fileMergedWords(e: Edit, threads: readonly OrgThread[], at: string, were: ReadonlyMap<string, OrgThread>, back = false): void {
  const gone = back ? undefined : threads.find((t) => t.id !== e.t.id)?.id;
  const says = new Set(gone ? [] : summaryWordsOf(e.t).map(norm));
  for (const t of threads) {
    const m = [...e.msgs].reverse().find((x) => x.req !== undefined && t.messages.some((y) => y.id === x.id));
    const key = m ? requestKey(m.req!, m.reqNode) : e.latest();
    if (key && e.head(key)) for (const words of new Set(summaryWordsOf(t))) if (!says.has(norm(words))) fileOlder(e, key, words, at, at, were, { carried: gone && t.id !== e.t.id ? t.id : gone ?? e.t.id });
  }
}

/** Whether a reply is one a merge filed of a summary (fileMergedWords) that the summary of `t` says itself, read or unread as that reply is, once that merge stands no more: `threads` hold no record of it into `t`, or into a card merged into `t`. Pure. */
export function summarySaysCarried(t: OrgThread, threads: readonly OrgThread[]): (r: { carried?: unknown; text?: string; acted?: unknown }) => boolean {
  // The summary just came back to the card: which message it is, it says by its words until the write is done.
  const says = new Set(summaryWordsOf(t).map(norm)), unread = summaryUnread(named(t) as unknown as ViewThread);
  const stands = new Set(recordsInto(threads, t.id).map((x) => x.id));
  // One he acted on there reads the summary with it (withoutCarried); one that was read before the merge needs a summary that is.
  const same = (acted: { how?: string } | undefined): boolean => (acted ? acted.how !== 'legacy' || !unread : unread);
  return (r) => typeof r.carried === 'string' && !stands.has(r.carried) && says.has(norm(r.text ?? '')) && same(r.acted as { how?: string } | undefined);
}

/**
 * `t`, a thread a merge taken back leaves, without the messages that merge filed of its summary (fileMergedWords) where
 * the summary says them again; one he acknowledged there leaves the summary acknowledged (`plain`: without that act).
 * `named`: ids a reply on `threads` names, which stay, as the one the card names for its words does; so does one filed over a week before `at`: its merge's record is
 * swept by then and that merge stands for good, so a record missing says nothing of it. Pure.
 */
export function withoutCarried(t: OrgThread, threads: readonly OrgThread[], at: string, named: ReadonlySet<string> = repliedTo(threads)): { thread: OrgThread; plain: OrgThread; off: string[] } {
  const says = summarySaysCarried(t, threads), since = Date.parse(at) - UNDO_SHOWN_MS, off: ThreadReply[] = [];
  const left = <X extends object>(h: X): X => {
    const rs = validReplies((h as Partial<Msg>).replies), go = rs.filter((r) => says(r) && !(r.id && (named.has(r.id) || r.id === t.last)) && !(Date.parse(r.filedAt ?? '') < since));
    off.push(...go);
    return go.length ? { ...h, replies: rs.filter((r) => !go.includes(r)) } : h;
  };
  // His first post too: with every message of the card away, the merge taken back leaves its summary's message under it.
  const opener = t.opener && left(t.opener), messages = t.messages.map(left);
  if (!off.length) return { thread: t, plain: t, off: [] };
  const read = off.some((r) => r.acted && r.acted.how !== 'legacy') && t.replyAt ? { entriesRead: { ...t.entriesRead, description: t.replyAt } } : {};
  const plain = { ...t, ...(opener ? { opener } : {}), messages };
  return { thread: { ...plain, ...read }, plain, off: off.flatMap((r) => r.id ?? []) };
}

/** Every id a reply-to on `threads` names. Pure. */
export function repliedTo(threads: readonly OrgThread[]): Set<string> {
  type Ref = { replyTo?: { id: string }; replies?: Array<{ replyTo?: { id: string } }> };
  return new Set(threads.flatMap((t) => [t.opener, ...t.messages] as Array<Ref | undefined>).flatMap((h) => [h?.replyTo?.id, ...(h?.replies ?? []).map((r) => r.replyTo?.id)]).flatMap((id) => id ?? []));
}

/** A reply's own words, without the note one stored before 2026-12-23 may hold. */
export const ownText = (text: string): string => splitEarlier(text).head || text.trim();

/** `text` says the words of a note: they stand in it, or the note is its beginning, cut to the room the card had. */
export function saysNote(text: string, note: string): boolean {
  const cut = norm(note);
  return standsIn(note, text.replace(EARLIER_HEADS, '\n\n')) || (cut.endsWith(CUT_MARK) && cut.length > CUT_MIN && norm(text).startsWith(cut.slice(0, -CUT_MARK.length).trimEnd()));
}

/**
 * The last paragraph of a summary cut to the card's room stands in one of `texts`, from the start of a line there. A few
 * letters name nothing: they count with the paragraph before them, in one text (2026-12-26: two replies joined on the card
 * and cut inside the second came back as a third, unread). In doubt they stand nowhere, and the summary is kept. Pure.
 */
function lastWordsStand(note: string, parts: readonly string[], texts: readonly string[]): boolean {
  const last = parts.at(-1) ?? '';
  if (!fillsRoom(note) || !last.endsWith(CUT_MARK)) return false;
  let words = norm(last.slice(0, -CUT_MARK.length));
  if (words.length < CUT_MIN) words = norm(`${parts.at(-2) ?? ''} ${words}`);
  if (words.length < CUT_MIN) return false;
  return texts.some((t) => { const lines = t.split('\n').map(norm).filter(Boolean); return lines.some((_l, i) => lines.slice(i).join(' ').startsWith(words)); });
}

/** A message of the card says these words, or several say them together: a note an older thread carried is read so. */
function standsOn(e: Edit, note: string): boolean {
  const stand = [...(e.opener ? [e.opener.text] : []), ...e.keys().flatMap((k) => e.head(k)!.replies().map((r) => r.text))];
  const parts = paragraphsOf(note), stands = (p: string) => stand.some((w) => saysNote(w, p));
  return stands(note) || (parts.slice(0, -1).every(stands) && (stands(parts.at(-1)!) || lastWordsStand(note, parts, stand)));
}

/**
 * The older words a note carried are on the thread once: nothing when a stored reply or the first post
 * says them, else a reply of their own before the new one, with the time and his read mark they had
 * where they stood before this write (`were`: a reply, else a summary). Words found nowhere are the
 * node's own, typed under the label: new to him. A note the card's room cut keeps its mark, so it is known again.
 */
function fileOlder(e: Edit, key: string, note: string, newAt: string, at: string, were: ReadonlyMap<string, OrgThread>, more: Pick<ThreadReply, 'carried'> = {}): void {
  if (standsOn(e, note)) return;
  let found: Omit<ThreadReply, 'name' | 'filedAt'> | null = null;
  // This thread first, then another a merge took them from.
  const own = were.get(e.t.id);
  for (const t of [...(own ? [own] : []), ...[...were.values()].filter((x) => x !== own)]) {
    if (found) break;
    // Another card's first post, and the replies under it, are filed by the merge itself (thread-message-numbers.ts carryFirstPosts).
    if (t.id !== e.t.id && t.opener && [t.opener.text, ...validReplies((t.opener as Partial<Msg>).replies).map((r) => r.text)].some((w) => saysNote(w, note))) return;
    const held = [t.opener, ...t.messages].flatMap((m) => validReplies((m as Partial<Msg> | undefined)?.replies)).find((r) => saysNote(r.text, note));
    if (held) { found = { at: held.at, kind: held.kind === 'ask' ? 'update' : held.kind, ...(isTold(held) ? { told: true as const } : {}), text: held.text, from: held.from === 'opener' ? 'summary' : held.from, ...withoutUndef({ sid: held.sid, host: held.host, msgId: held.msgId, write: held.write, acted: held.acted }) }; continue; }
    const said = summaryParts(t);
    const text = saysNote(said.head, note) ? said.head : (said.note && saysNote(said.note, note)) || earlierNoteOf(t) === note ? note : null;
    // A note is older than the words it stood under, and not by who wrote those.
    if (text) { const its = summaryAsReply(t, text, t.state === 'answered' ? 'answer' : 'update'); found = text === note && text !== said.head ? { ...its, at: new Date((Date.parse(its.at) || Date.parse(at)) - 1).toISOString() } : its; }
  }
  const head = e.head(key)!;
  // Older words never settle the question that waits on him there (thread-requests.ts standingAsk).
  if (found?.kind === 'answer' && head.replies().some((r) => r.kind === 'ask' && !decisionSettled(r))) found = { ...found, kind: 'update' };
  // Older than the new words, by a moment: with the same time the two would read as one turn's (sameWrite) and join.
  const before = new Date((Date.parse(newAt) || Date.parse(at)) - 1).toISOString();
  fileCarried(head, e.round(key, FIRST_ROUND), { ...(found ?? { at: before, kind: 'update', text: note, from: 'summary' }), filedAt: at, placed: true, ...more });
}

/** The summary `text` of `t` as a message of its own: the time, the session and his read mark it has on the card. */
function summaryAsReply(t: OrgThread, text: string, kind: 'answer' | 'update'): Omit<ThreadReply, 'name' | 'filedAt'> {
  const since = t.replyAt ?? t.updatedAt;
  // His own words are never his to read, and answer no question of his (fileReplies `his`); a note under them is the node's.
  if (t.reply_by === 'human' && text === summaryParts(t).head) return { at: since, kind: 'update', text, from: 'summary', by: 'human', noAnswer: true, acted: { at: since, how: 'reply' } };
  return { at: since, kind, text, from: 'summary', ...withoutUndef({ sid: t.reply_sid, host: t.reply_host }), ...(summaryUnread(t as unknown as ViewThread) ? {} : { acted: { at: since, how: 'legacy' as const }, noAnswer: true as const }) };
}

/**
 * The card's summary filed as the message it is, where no message says it (thread-status5.ts summaryUnsaid): as old as it is
 * and read or not as it stands, under the last thing he had asked by then. A write files the summary it changes (fileReplies);
 * this one is for a summary that came with a write that only moves things, and for one written before the replies were kept
 * (thread-summary-said.ts). It is no answer to what stands over it: a question of his waits on as before. Null where it has nothing to put it under.
 */
export function fileSummary(e: Edit, more: Pick<ThreadReply, 'carried' | 'onCard' | 'putOn'> = {}): ThreadReply | null {
  const whole = descriptionOf(e.t) ?? '', text = (splitEarlier(whole).head || whole).trim();
  const reply = { ...summaryAsReply(e.t, text, 'update'), ...withoutUndef({ by: e.t.reply_by }) }, key = e.askedBy(reply.at);
  // It reached him when it was written, not now.
  return text && key ? fileCarried(e.head(key)!, e.round(key, FIRST_ROUND), { ...reply, noAnswer: true, filedAt: reply.at, placed: true, ...more }) : null;
}

/**
 * `ev` names by its id a question that waits on the card in these very words already: that one and no other, for the id is all that tells two of
 * the same words apart. Put by its id in words new to it, which another that waits has, it is one with that other: the agent says the two are one. Pure.
 */
const namesOne = (e: Edit, ev: ReplyEvent, before?: OrgThread | null): boolean => !!before && !!ev.askId && questionsOn(before, e.t).some((r) => r.askId === ev.askId && asksIt(r, ev));
/** That one is beside the card's own. Pure. */
const putsOther = (e: Edit, ev: ReplyEvent, before?: OrgThread | null): boolean => ev.askId !== before?.askId && namesOne(e, ev, before);
/**
 * The questions beside the one `ev` asks, where that is the question the card asked before it, put again: by its id, or its text. It took no other's
 * place, so none of them ends: he never answered them, and would not be asked again, though one of two put again
 * in new words is no answer to the other. One that is new to the card ends none either (staysBeside).
 */
function besideAsked(e: Edit, ev: ReplyEvent, before?: OrgThread | null): (r: ThreadReply) => boolean {
  const waits = new Set(before && namesOne(e, ev, before) ? questionsOn(before, e.t).map((r) => r.askId) : []), other = putsOther(e, ev, before);
  // By the ids where both have one: of two that wait in the same words, this one is told from the other by nothing else.
  const its = (r: Pick<ThreadReply, 'ask' | 'askId'>): boolean => (!!r.askId && r.askId === ev.askId) || (!other && !!before?.askId && r.askId === before.askId) || (!(r.askId && waits.has(r.askId)) && sameQuestionText(r, ev));
  const again = !!before && ((!!ev.askId && ev.askId === before.askId) || sameQuestionText(before, ev)) && e.keys().some((k) => e.head(k)!.replies().some((r) => r.kind === 'ask' && its(r)));
  return (r) => again && r.kind === 'ask' && !its(r);
}
/** `ev` puts the question `r` again, one of the card that is not its own (`before`): by its id, or word for word with its choices. Pure. */
const putsAgain = (ev: ReplyEvent, before?: OrgThread | null) => (r: ThreadReply): boolean => r.kind === 'ask' && r.askId !== before?.askId
  && ((!!r.askId && r.askId === ev.askId) || sameDecisionExactly({ ask: r.ask ?? r.text, options: choicesOf(r).map((c) => c.label) }, { ask: ev.ask ?? ev.text, options: choicesOf(ev).map((c) => c.label) }));
/**
 * `ev` puts another question while the card's own waits (in needs, or left open): that one waits on, for he has not answered it and the agent
 * did not say this one is it (its id, which the write then keeps: undecided.ts oneWaiting), nor puts it in the same words. Pure.
 */
function ownWaitsOn(e: Edit, ev: ReplyEvent, before?: OrgThread | null): boolean {
  if (!before || !asksDecision(before) || (sameQuestionText(before, ev) && !putsOther(e, ev, before))) return false;
  const own = ownIdOn(before);
  // Its message is asked only where the card names no question: an older one there may have this very text.
  return (!own || own !== ev.askId)
    && !(!before.ask?.trim() && e.keys().some((k) => e.head(k)!.replies().some((r) => r.askId === own && !decisionSettled(r) && asksIt(r, ev))));
}
/**
 * The questions `ev` leaves waiting beside it: the card's own where it puts another (ownWaitsOn), and each other that waited on the card before it
 * (undecided.ts questionsOn, in whatever state the card was) but the one it names, by its id or its very question; and, where it puts the card's
 * own again, any other asked there. Read before `ev` is filed, which ends an earlier asking under the same message. Pure.
 */
function staysBeside(e: Edit, ev: Filing, before?: OrgThread | null): (r: ThreadReply) => boolean {
  const one = (a: ThreadReply, b: ThreadReply) => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);
  const open = before ? questionsOn(before, e.t).filter((w) => !ofItem(w, before, e.t)) : [];
  // The card's own by its id: questionsOn names it only while each message of a card is read by itself (reads-nothing.ts eachMessageRead).
  const staysOn = (waits: readonly ThreadReply[], own: string | undefined) => (r: ThreadReply): boolean => r.kind === 'ask' && (waits.some((w) => one(w, r)) || (!!own && r.askId === own && !ofItem(r, before!, e.t)));
  // Said to be another than any of them, no word of it is compared: each waits on, the card's own too.
  if (ev.another) return staysOn(open, before && asksDecision(before) ? ownIdOn(before) : undefined);
  const beside = besideAsked(e, ev, before);
  const own = ownWaitsOn(e, ev, before) ? ownIdOn(before) : undefined;
  const byId = namesOne(e, ev, before);
  const waits = open.filter((w) => !(!!w.askId && w.askId === ev.askId) && !(!(byId && w.askId) && asksIt(w, ev)));
  const stays = staysOn(waits, own);
  return waits.length || own ? (r) => beside(r) || stays(r) : beside;
}
/** The id of the question `t` asks as its own: an older record may name it only on the message that asks it, the one that waits there. */
const ownIdOn = (t?: OrgThread | null): string | undefined => t?.askId ?? oneWaiting(t ?? undefined);
/** An older record of the question `ev` puts: its message has no id, says the very text, and has no other question of its own. Left beside it, one question would be asked twice. */
const olderRecord = (r: ThreadReply, ev: ReplyEvent): boolean => !r.askId && !!ev.askId && !(r.ask?.trim() && ev.ask?.trim()) && same(r.text, ev.text);
/** `ev` asks the question of `r` word for word; a record that keeps the question nowhere but in its text holds it there, whole. */
const asksIt = (r: ThreadReply, ev: ReplyEvent): boolean => r.kind === 'ask' && (sameQuestionText(r, ev) || (!r.ask?.trim() && !!ev.ask?.trim() && standsIn(ev.ask, r.text)) || olderRecord(r, ev));
/**
 * The decision asked now takes over each other asking of its own the user has not answered: the same decision under an older request (a question about it came between), and
 * one with another id, on any request, also when the new one has none (another task's line). Each stays, history, read (askStands ends it by its id too, but
 * only while the new id is on the thread). Both left open, one decision would count as two. `own`: the id of the
 * decision the thread asked before this one. A question it keeps open already, asked again word for word with its choices, is that one asked
 * once more: it takes its own earlier asking alone, and the thread's own (`before`) is left open beside it (undecided-write.ts
 * keepUndecided), for the agent put no other in its place.
 */
function askedHere(e: Edit, key: string, ev: ReplyEvent, at: string, other: (r: ThreadReply) => boolean, before?: OrgThread | null): void {
  let words = false;
  const own = ownIdOn(before), askedSo = (r: ThreadReply) => !!r.undecided && !decisionSettled(r) && putsAgain(ev, before)(r);
  // With other words under it, it may be another matter ("Shall I go on?"): the one kept is left open too, for asked once more is better than lost.
  const repeats = (r: ThreadReply) => askedSo(r) && ((!!r.askId && r.askId === ev.askId) || same(r.text, ev.text));
  // Left open here by a merge (undecided.ts): another matter's question, which this one does not replace.
  const apart = (r: ThreadReply) => !!r.undecided && !!r.askId && r.askId !== own && r.askId !== ev.askId && !repeats(r);
  for (const k of e.keys()) {
    const head = e.head(k);
    const replies = head?.replies() ?? [];
    const over = (r: ThreadReply) => r.kind === 'ask' && !decisionSettled(r) && !other(r) && !apart(r)
      && (r.askId && ev.askId ? k !== key || r.askId !== ev.askId : r.askId ? k !== key || !same(r.text, ev.text) : (k !== key && same(r.ask ?? r.text, ev.ask ?? ev.text)) || olderRecord(r, ev));
    words ||= replies.some((r) => over(r) && takesWords(r, ev));
    if (head && replies.some(over)) head.set({ replies: replies.map((r) => (over(r) ? wasAsked(r, at, ev) : r)) });
  }
  // One left open that is asked again is the thread's own question once more.
  const here = e.head(key), again = (x: ThreadReply) => x.kind === 'ask' && !!x.undecided && !other(x) && !apart(x);
  if (here?.replies().some(again)) here.set({ replies: here.replies().map((x) => { if (!again(x)) return x; const { undecided: _left, keptOpen: _open, ...asked } = x; return asked; }) });
  const head = words ? e.head(key) : undefined;
  head?.set({ replies: head.replies().map((r) => (r.kind === 'ask' && !r.acted && r.askId === ev.askId ? { ...r, from: 'answer' } : r)) });
}
/**
 * An asking that ended with no choice of his, taken over by a newer one or taken back: history, read. Words it came with
 * are settled by his own act on them alone, so they stay his to read whatever ended the question (2026-12-25); not when the
 * newer one takes them (`now`: takesWords): they are his to read there, once, and that one carries them from then on.
 */
export function wasAsked({ keptOpen: _open, undecided: _left, ...r }: ThreadReply, at: string, now?: Asking): ThreadReply { return carriesWords(r) && !takesWords(r, now) ? { ...r, kind: 'answer' } : { ...r, acted: { at, how: 'legacy' } }; }

/** The question `name` says again, whole, words of it that stood as his answer (staysHis): they stand in it once, not beside it too. What he acted on, marked unread or replied to stays. */
function saidAgain(e: Edit, key: string, name: string): void {
  const head = e.head(key)!, now = head.replies().find((r) => r.name === name), named = repliedTo([e.t]);
  const again = (r: ThreadReply): boolean => r.name !== name && r.kind === 'answer' && !!r.askId && r.askId === now!.askId && !r.acted && !r.unread && !(r.id && named.has(r.id)) && standsIn(r.text, now!.text);
  const gone = now ? head.replies().filter(again) : [];
  if (gone.length) { head.drop(again); takesOver(head, name, gone); }
}

/** The write puts the question `r` asks again. */
const putAgain = (r: ThreadReply, ev: ReplyEvent): boolean => !!r.askId && r.askId === ev.askId;
/** The words of the question `r` that answer him, now that it is put otherwise: a message, with what he did with it. */
const staysHis = ({ keptOpen: _open, undecided: _left, ...r }: ThreadReply): ThreadReply => ({ ...r, kind: 'answer', from: 'answer' });

type Asking = Pick<ReplyEvent, 'text' | 'ask' | 'askId'>;
/** `now` puts the decision `r` asks again, under its very question: its words are the decision's now, whole, and `r` is what it said before, one press behind them (ask-earlier.ts). His words between give it a new id, so the question alone tells. */
const putAnew = (r: ThreadReply, now: Asking): boolean => sameQuestionText(r, now);
/**
 * The newer question `now` carries the words he has not read of `r`, which came with words to him (`from`: carriesWords): it
 * says every one of them, or it is that decision put anew (2026-12-28: a letter's first draft stayed his to read beside the
 * second, which he was asked to approve).
 */
const takesWords = (r: ThreadReply, now: Asking | undefined): boolean => carriesWords(r) && !r.acted && !!now && (standsIn(r.text, now.text) || putAnew(r, now));

/** A reply on the thread keeps the decision it asks now (by its id, or an unanswered ask when it has none). */
export function holdsAsk(e: Edit): boolean {
  const all = e.keys().flatMap((k) => e.head(k)?.replies() ?? []);
  return all.some((r) => r.kind === 'ask' && (e.t.askId ? r.askId === e.t.askId : !decisionSettled(r)));
}

/** What he agrees to by a choice: its label and its detail. Which one is recommended is no part of it. */
const choiceSig = (c: { label: string; detail?: string }): string => JSON.stringify([c.label, c.detail ?? '']);
const optionsSig = (t: OrgThread) => choicesIn({ options: t.options }).map(choiceSig).join('\u0001');
/** The question a card asks, as its message keeps it. */
export function askOf(t: OrgThread, kind: ReplyKind): Partial<ReplyEvent> {
  if (kind !== 'ask') return {};
  return { ...(t.ask ? { ask: t.ask } : {}), ...(t.options?.length ? { options: t.options.map((x) => x.label), choices: choicesIn({ options: t.options }) } : {}), ...(t.askId ? { askId: t.askId } : {}), ...(t.userKind ? { userKind: t.userKind } : {}) };
}

export const paragraphsOf = (t: string): string[] => t.split(/\n[^\S\n]*\n/).filter((p) => p.trim());

/** The longer of two texts whole, then each paragraph of the other that does not stand in it: no word of either is lost, none is said twice. */
export function bothTexts(a: string, b: string): string {
  const [long, short] = norm(b).length > norm(a).length ? [b, a] : [a, b];
  return standsIn(short, long) ? long : inTurn(long, short);
}
const inTurn = (first: string, then: string): string => [first.trimEnd(), ...paragraphsOf(then).filter((p) => !standsIn(p, first))].join('\n\n');
/** The same for words and the decision they came with: the words first, then what he decides. */
export const wordsThenAsk = (words: string, ask: string): string => (standsIn(words, ask) ? ask : standsIn(ask, words) ? words : inTurn(words, ask));
/** One text of two replies, by what they are. */
const textOf = (a: { text: string; kind: ReplyKind }, b: { text: string; kind: ReplyKind }): string =>
  ((a.kind === 'ask') === (b.kind === 'ask') ? bothTexts(a.text, b.text) : a.kind === 'ask' ? wordsThenAsk(b.text, a.text) : wordsThenAsk(a.text, b.text));

/** The decision `r` says `words` already: in its text, but for its own question said again (2026-12-27: stored a second time under his message). */
const askSays = (r: ThreadReply, words: string): boolean => { const own = withoutAsk(words, r.ask); return !own || standsIn(own, r.text); };

/** Both texts fit in one reply: else they are two, for the cap would cut one. Words and the decision they came with always do: each is within the cap. */
const fits = (a: { text: string; kind: ReplyKind }, b: { text: string; kind: ReplyKind }): boolean => textOf(a, b).length <= ((a.kind === 'ask') !== (b.kind === 'ask') ? 2 * THREAD_ANSWER_MAX + 2 : THREAD_ANSWER_MAX);

/** Holding words ("On it") beside a result: a reply of their own, which draws no card, never a tail on the result. */
const heldBeside = (a: ReplySays, b: ReplySays): boolean => a.kind !== 'ask' && b.kind !== 'ask' && isTold(a) !== isTold(b);
/** One of the two answers him and the other answers nothing he asked (words written before his message came): joined, the older stood as his answer. */
const ofOne = (a: { noAnswer?: true | undefined }, b: { noAnswer?: true | undefined }): boolean => !a.noAnswer !== !b.noAnswer;
/** Where the words of one reply made of two came from: a decision that came with words to him says so (`answer`: carriesWords). */
const fromBoth = (a: ReplySays & { from: ThreadReply['from'] }, b: typeof a): ThreadReply['from'] =>
  ((a.kind === 'ask') === (b.kind === 'ask') ? (a.from === 'answer' ? a.from : b.from) : isTold(a) || isTold(b) ? (a.kind === 'ask' ? a : b).from : 'answer');

/**
 * The very same question put again: its words, its line to decide, its choices with their detail, in any order (a message
 * stored before 2026-12-25 may keep the labels alone, and is compared by them), its pick marked in the label or not. One
 * that had no choices is the same with its first ones, one that named no line to decide with its first one (2026-12-27). Anything else is a new message
 * with its own time, for he must see that it changed since he read it (2026-12-25, one question put four ways over seven
 * hours, each with the time of the first).
 */
const asksSame = (r: ThreadReply, ev: ReplyEvent): boolean => {
  const whole = !!r.choices && !!ev.choices;
  const list = (x: ThreadReply | ReplyEvent): string => (whole ? choicesOf(x).map((c) => choiceSig({ ...c, label: unmarked(c.label) })) : plainLabels(x.options ?? [])).sort().join('\u0001');
  return same(r.text, ev.text) && (!r.ask || same(r.ask, ev.ask ?? '')) && (!choicesOf(r).length || list(r) === list(ev));
};
/** The same question with words added: all it said stands in the new asking. One message, of the time it grew, as an answer that grows (2026-12-26). */
const asksMore = (r: ThreadReply, ev: ReplyEvent): boolean => !r.acted && standsIn(r.text, ev.text) && asksSame({ ...r, text: ev.text }, ev);
/**
 * The same question (its id, its line to decide, its choices) with another explanation, while it waits: an edit of that one message,
 * which keeps its id, since when it waits and what he did with it; what it said before is an earlier wording of it, for
 * only the newest says what is to be decided. Words that answer him are
 * no explanation alone, so unless the new ones hold them they stay a message (answersWithAsk, staysHis), and the asking after it is explained anew in place. So does one he wrote after: the new words may answer only what he wrote, and
 * the decision's box opens the ones before (ask-earlier.ts).
 */
const explainedAnew = (r: ThreadReply, ev: ReplyEvent): boolean => !r.acted && putAgain(r, ev) && asksSame({ ...r, text: ev.text }, ev);
/** Its question and each of its choices stand in the new asking: taking the new ones over them loses no word. */
function keepsAsk(r: ThreadReply, ev: ReplyEvent): boolean {
  return (!r.ask || standsIn(r.ask, ev.ask ?? '')) && plainLabels(r.options ?? []).every((o) => plainLabels(ev.options ?? []).includes(o));
}

/** It says its question and nothing else, and `ev` puts that very decision again: the question stays its `ask`, so no word is lost. */
const onlyAsks = (r: ThreadReply, ev: ReplyEvent): boolean => !!r.ask && !!r.askId && r.askId === ev.askId && norm(r.text) === norm(r.ask) && norm(ev.ask ?? '') === norm(r.ask) && !r.acted
  && JSON.stringify(plainLabels(r.options ?? []).sort()) === JSON.stringify(plainLabels(ev.options ?? []).sort());

/** One turn's write: the same stored time (a chat row's), or the same chat message or op call. THE test for "the same turn", never minutes. A decision is read by sameDoor alone: its time is when the thread began to wait, however often it is asked again. */
export const sameWrite = (r: FromWrite, ev: FromWrite): boolean => r.at === ev.at || sameDoor(r, ev);
type Asked = FromWrite & { filedAt: string };
/** `words` and the decision `ask` came in one write. A later asking keeps the time of the first (above), so a time tells it only of the one filed first: `asks`, all that carry a question. */
const cameWith = (words: FromWrite, ask: Asked, asks: ReadonlyArray<Pick<Asked, 'at' | 'filedAt'>>): boolean =>
  sameDoor(words, ask) || (words.at === ask.at && !asks.some((a) => a.at === ask.at && a.filedAt < ask.filedAt));
export { wasQuestion };

/**
 * A write's words on one request, from its several slots, as the replies they are: one for the words
 * two doors hold together (the highest kind), one more for each answer to another message of his and
 * each older slot filed only now.
 */
function coalesce(evs: Filing[]): Filing[] {
  const out: Filing[] = [];
  for (const ev of evs) {
    const here = (o: Filing) => o.to === undefined || ev.to === undefined || o.to === ev.to;
    let i = findLast(out, (o) => (o.now && ev.now ? partOf(o.text, ev.text) && (here(o) || sameWrite(o, ev)) : here(o) && same(o.text, ev.text)));
    if (i < 0) i = findLast(out, (o) => !!o.now && !!ev.now && here(o) && !heldBeside(o, ev) && fits(o, ev));
    const was = out[i];
    if (!was) { out.push(ev); continue; }
    const { told: _was, ...before } = was, { told: _ev, ...after } = ev;
    const says = mergedSays(was, ev);
    out[i] = {
      ...before, ...after,
      kind: says.kind,
      ...(isTold(says) ? { told: true as const } : {}),
      ...(was.said || ev.said ? { said: true as const } : {}),
      ...(was.putOn || ev.putOn ? { putOn: [...(was.putOn ?? []), ...(ev.putOn ?? [])] } : {}),
      text: textOf(was, ev),
      from: fromBoth(was, ev),
      at: was.from === 'answer' ? was.at : ev.at,
    };
  }
  return out;
}

const withoutUndef = <T extends object>(x: T): T => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as T;
const sameSession = (a: { sid?: string }, b: { sid?: string }) => !!a.sid && a.sid === b.sid;
const findLastOf = <T>(xs: readonly T[], f: (x: T) => boolean): T | undefined => xs[findLast(xs, f)];
function findLast<T>(xs: readonly T[], f: (x: T) => boolean): number { for (let i = xs.length - 1; i >= 0; i--) if (f(xs[i]!)) return i; return -1; }

/**
 * `saidOn`: the lines' word is in force (the caller reads the switch). A stored reply's `said` mark acts
 * only then; with it off the mark is kept and ignored, so every kind follows today's rule. `post`: the
 * thread's first post, when this is its request. Answers the name of the message that says these words now.
 */
export function fileOne(head: HeadRef, round: string, filing: Filing, at: string, saidOn: boolean, his: () => readonly string[], post?: { text: string; at: string }, other: (r: ThreadReply) => boolean = () => false, answers: (r: ThreadReply) => boolean = () => false): string {
  // The same write read again (a turn's end, after a restart) says what its line said when it was stored: words that only told stay so.
  const saidThen = (r: ThreadReply): boolean => saidOn && !!r.said && isTold(r) && !!ev.said && ev.kind === 'update' && sameWrite(r, ev);
  const merged = (r: ThreadReply): ReplySays => (saidThen(r) ? r : mergedSays(saidOn ? r : { kind: r.kind, told: r.told }, ev));
  const { now, to, named: _named, alone, card: _card, putOn: _put, saidAt = filing.at, another: _another, ...whole } = filing;
  // Capped like an answer slot (the chat keeps the whole reply).
  // A decision holds two of them: its own words and what the task's report says under it (report-said.ts), neither cut for the other.
  const cap = whole.kind === 'ask' ? 2 * THREAD_ANSWER_MAX + 2 : THREAD_ANSWER_MAX;
  const ev = whole.text.length > cap ? { ...whole, text: whole.text.slice(0, cap) } : whole;
  // Done reads only its own write's reply: one of an earlier write he has not read stays unread, whatever joins it.
  const doneReads = (r: ThreadReply): boolean => !!ev.acted && r.kind !== 'ask' && (isTold(r) || sameWrite(r, ev));
  const replies = head.replies();
  const where = new Map<string, number>();
  const target = to ?? head.last();
  // A later message this write names takes the reply; one it names nothing for, never. A reply stored before places counts for its whole number, and stays.
  const move = (r: ThreadReply, back = false) => { if (to !== undefined && r.placed && (to > head.home(r) || back)) where.set(r.name, to); };
  // An answer that grew says something he has not seen: it is of the time it grew, so a press on what his card showed before never reads it.
  const grew = (r: ThreadReply, by: Filing | ReplyEvent): boolean => !!now && r.kind === 'answer' && by.kind === 'answer' && !same(r.text, by.text) && grewFrom(r.text, by.text);
  let into = '';
  const merge = (i: number) => {
    const r = replies[i]!;
    into = r.name;
    const text = r.kind === 'ask' && ev.kind !== 'ask' && askSays(r, ev.text) ? r.text : textOf(r, ev);
    const says = isTold(ev) && r.kind === 'update' && !r.acted && !sameWrite(r, ev) ? r : merged(r);
    const from = r.from !== 'opener' && (r.kind === 'ask' || ev.kind === 'ask') ? fromBoth(r, ev) : ev.from;
    // Words said now answer him, though those they go into did not; ones that answer none still do not where they were only told of before.
    const { noAnswer, askedOver, ...kept } = r, { noAnswer: none, ...answers } = ev;
    // A question put later than these words, by another write, with none of its own.
    const over = same(text, r.text) && (askedOver || (ev.kind === 'ask' && r.kind !== 'ask' && r.at < ev.at && !sameDoor(r, ev)));
    replies[i] = sayingNow({ ...kept, ...((noAnswer && (none || isTold(ev))) || (none && isTold(r)) ? { noAnswer: true as const } : {}), ...(over ? { askedOver: true as const } : {}), ...withoutUndef(answers), text, from, name: r.name, filedAt: r.filedAt, at: ev.from === 'answer' || grew(r, ev) ? ev.at : r.at }, says);
    // It answers whom it answered before as well: words that grew take no message's answer away.
    if (r.for && ev.for && !isTold(r)) replies[i] = { ...replies[i]!, for: [...new Set([...r.for, ...ev.for])].sort((x, y) => x - y) };
    // Merged into the reply it replaces (its words grew): no reply replaces itself, and it keeps the
    // one it corrected before (a line's second door resolves its replaces to the reply its first filed).
    if (replies[i]!.replaces === r.name) { const { replaces: _self, ...rest } = replies[i]!; replies[i] = r.replaces ? { ...rest, replaces: r.replaces } : rest; }
    if (ev.acted && !actedOn(r) && !doneReads(r)) { const { acted: _own, ...rest } = replies[i]!; replies[i] = sayingNow(rest, rest); }
    // Told of another message of his, now the result: it stands where the result is for.
    move(replies[i]!, isTold(r) && !isTold(replies[i]!));
  };
  const append = (more: { replaces?: string; at?: string; from?: 'answer' } = {}) => {
    into = `${round}${head.next()}`;
    replies.push(sayingNow({ name: into, filedAt: at, ...withoutUndef(ev), placed: true, ...more } as ThreadReply, ev));
    where.set(into, target);
  };
  const rewordsPost = (r: ThreadReply): boolean => !!post && oneMessage(post, r) && !partOf(r.text, ev.text);
  // The reply is on the message these words are for: the one they name, else the last read. One stored before places is on every one.
  const here = (r: ThreadReply): boolean => !r.placed || head.home(r) === target;
  // The decision put in the very words of an unread message before it, with nothing of his and no other answer since: that message, asking now.
  const itsText = (i: number): boolean => { const r = replies[i]!; return !actedOn(r) && same(r.text, ev.text) && !replies.slice(i + 1).some((x) => x.kind === 'answer') && !his().some((x) => x > r.filedAt); };
  // The words of the write that put the decision, filed apart from it: one message, which carries the choices. The answer before the "on it".
  const itsWords = (): number => {
    const asks = replies.filter(wasQuestion);
    const beside = (r: ThreadReply): boolean => !wasQuestion(r) && !isOpenerCopy(r) && !actedOn(r) && ((!alone && cameWith(r, { ...ev, filedAt: at }, asks) && fits(r, ev)) || itsText(replies.indexOf(r)));
    const news = findLast(replies, (r) => beside(r) && !isTold(r));
    return news >= 0 ? news : findLast(replies, beside);
  };
  if (ev.kind === 'ask') {
    // Asked again while he has not answered it: the same question is stored once, with its first time; one in other words
    // or with other choices stands alone, the old asking read (history) behind it. Any other: a reply of its own.
    const open = findLast(replies, (r) => r.kind === 'ask' && !decisionSettled(r) && !other(r) && (!r.askId || !ev.askId || r.askId === ev.askId));
    const first = open < 0 && post ? replies.findIndex((r, i) => isOpenerCopy(r) && !actedOn(r) && (oneMessage(post, ev) || itsText(i))) : -1;
    const was = replies[open];
    // Its words answer him, and the new ones do not hold them: they stay his, and the new asking carries its own alone.
    const stays = !!was && putAgain(was, ev) && !standsIn(was.text, ev.text) && !same(was.text, was.ask ?? '') && ((carriesWords(was) && !was.replaces) || answers(was)), words = !!was && !stays && takesWords(was, ev);
    const ended = (r: ThreadReply): ThreadReply => (stays ? staysHis(r) : wasAsked(r, at, ev));
    // Put again with another id, while it still waits and nothing of his came since: the same message. So is one the same chat message or call puts twice, with the choices of the second.
    const again = findLast(replies, (r) => r.kind === 'ask' && !r.acted && !other(r) && !rewordsPost(r) && (asksSame(r, ev) || (sameDoor(r, ev) && sameQuestion(r, ev) && fits(r, ev))) && !his().some((x) => x > r.filedAt));
    if (first >= 0) {
      merge(first);
      // Words he had not read before they asked him stay his to read once the question is over (wasAsked).
      if (!oneMessage(post!, ev)) replies[first] = { ...replies[first]!, from: 'answer' };
    }
    // The item put its question alone, and its node says why under it: that message, with its words now (2026-12-25, a Board choice).
    else if (was && onlyAsks(was, ev)) { merge(open); replies[open] = { ...replies[open]!, text: ev.text }; }
    else if (was && (asksSame(was, ev) || (!rewordsPost(was) && sameDoor(was, ev) && keepsAsk(was, ev) && fits(was, ev)))) merge(open);
    else if (was && !rewordsPost(was) && asksMore(was, ev)) { merge(open); replies[open] = { ...replies[open]!, at: ev.at }; }
    else if (was && !asksSame(was, ev) && !stays && explainedAnew(was, ev) && !his().some((x) => x > (was.wordedAt ?? was.filedAt))) { merge(open); replies[open] = withWordings({ ...replies[open]!, text: ev.text, at: was.at, wordedAt: at, ...(carriesWords(was) ? { from: 'answer' as const } : {}) }, [wordingOf(was, ev)]); }
    else if (again >= 0 && !replies.slice(again + 1).some((r) => r.kind === 'answer')) {
      if (was && open !== again) replies[open] = ended(was);
      const before = replies[again]!;
      merge(again);
      if (!asksSame(before, ev)) { const { options: _before, choices: _whole, ...asked } = replies[again]!; replies[again] = { ...asked, ...(ev.options ? { options: ev.options } : {}), ...(ev.choices ? { choices: ev.choices } : {}) }; }
      if (words && open !== again) replies[again] = { ...replies[again]!, from: 'answer' };
    } else {
      const its = itsWords(), over = was && { replaces: was.name, ...(words ? { from: 'answer' as const } : {}) };
      if (was) replies[open] = ended(was);
      if (its < 0) append(over && { ...over, at });
      else { merge(its); if (over) replies[its] = { ...replies[its]!, ...over }; }
    }
  } else {
    // A reply stored before 2026-12-23 may still hold the note under its words.
    const itsWordsAgain = (r: ThreadReply): boolean => (says(r.text, ev.text) || says(splitEarlier(r.text).head, ev.text)) && (to === undefined || here(r) || sameWrite(r, ev));
    // Words said after an answer was corrected are no copy of it: "it runs", "it stands still", "it runs" are three. Nor is a
    // correction one of the same words said before the answer it corrects. An old turn's end read again says nothing after them.
    const fix = (r: ThreadReply): ThreadReply | undefined => replies.find((x) => x !== r && !!x.corrects && x.replaces === r.name);
    const wrong = ev.corrects ? replies.find((r) => r.name === ev.replaces) : undefined;
    const since = (x: ThreadReply | undefined): boolean => !!x && (!!alone || saidAt > x.at);
    const before = (r: ThreadReply): boolean => !!wrong && r !== wrong && r.replaces !== wrong.name && since(wrong);
    let again = replies.findIndex((r) => itsWordsAgain(r) && !fix(r) && !before(r));
    if (again < 0) again = replies.findIndex((r) => itsWordsAgain(r) && !!fix(r) && !since(fix(r)));
    if (again >= 0) {
      // The same words again (a part filed twice): one reply; holding words may now be the result.
      let r = replies[again]!;
      // Said now as the answer they were not: that message answers him, read or not as it is.
      if (r.noAnswer && !ev.noAnswer && !isTold(ev)) {
        const { noAnswer: _none, ...rest } = r;
        replies[again] = r = rest;
        head.set({ replies: [...replies] });
      }
      // The node said done of them, and a later write says they are a result: his to read after all.
      if (r.acted?.how === 'done' && now && !ev.acted && !isTold(ev) && !sameWrite(r, ev)) {
        const { acted: _done, ...rest } = r;
        replies[again] = r = sayingNow(rest, rest);
        head.set({ replies: [...replies] });
      }
      if (actedOn(r) || r.kind === 'ask' || (!doneReads(r) && merged(r).kind === r.kind && isTold(merged(r)) === isTold(r) && ((saidOn && r.said) || !ev.said))) {
        // Said again for a later message of his: that one is answered too.
        move(r);
        if (where.size) head.set({ replies }, where);
        return r.name;
      }
      merge(again);
      if (isOpenerCopy(r) && post && oneMessage(post, ev)) replies[again] = { ...replies[again]!, from: r.from };
    } else {
      const open = (r: ThreadReply): boolean => (!actedOn(r) || (r.acted?.how === 'done' && sameWrite(r, ev))) && r.kind !== 'ask';
      const part = (r: ThreadReply): boolean => (here(r) ? partOf(r.text, ev.text) && (sameSession(r, ev) || sameWrite(r, ev))
        : to === undefined ? sameSession(r, ev) && grewFrom(r.text, ev.text) : sameWrite(r, ev) && partOf(r.text, ev.text));
      let i = alone ? -1 : findLast(replies, (r) => open(r) && part(r));
      // A correction is a reply of its own, beside the one it corrects and each before it, though one turn said them all.
      if (i < 0 && !alone) i = findLast(replies, (r) => !(ev.corrects && !r.corrects) && (r.kind === 'ask' ? !actedOn(r) && !isOpenerCopy(r) && (here(r) || !carriesWords(r)) : open(r) && here(r)) && sameWrite(r, ev) && !rewordsPost(r) && !heldBeside(r, ev) && !ofOne(r, ev) && fits(r, ev));
      if (i >= 0) merge(i);
      // The question that waits there says these words already (a line's words went into it): stored once.
      else {
        const waits = replies.find((r) => r.kind === 'ask' && !actedOn(r) && here(r) && sameSession(r, ev) && askSays(r, ev.text));
        if (waits) into = waits.name; else append();
      }
    }
  }
  head.set({ replies }, where);
  return into;
}

/**
 * Files `reply` as a reply of its own under `head` (named next in `round`),
 * never merged into one before it: the first post of a thread a merge ended, carried onto the kept
 * card (thread-message-numbers.ts). `under`: the message it goes under (-1: the first post); none: the last the node has read. Answers the reply as filed.
 */
export function fileCarried(head: HeadRef, round: string, reply: Omit<ThreadReply, 'name'>, under?: number): ThreadReply {
  const replies = head.replies();
  const place = head.next();
  const filed = { ...reply, name: `${round}${place}` } as ThreadReply;
  head.set({ replies: [...replies, filed] }, under === undefined ? undefined : new Map([[filed.name, under]]));
  return filed;
}
