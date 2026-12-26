/**
 * The chat's own answer to a message of his, filed under it (step `chat_answers` of thread-one-shape-run.ts). Until
 * 2026-12-26 a turn's words outside every card were filed nowhere (reply-part-answers.ts outsideAnswer), so a message of
 * his could stand on a card with nothing under it while its answer was in the chat alone. Each is named by hand after it was
 * read: the message, and the time of the chat message that answered it. The server reads those words from the chat of the
 * session the message went to, at that very time, and nothing else is guessed.
 *
 * It is filed as a reply of that time, read: he read it in the chat and went on. One answer is stored once, as a write of
 * the node stores it: under the newest of the messages it answers, naming the requests of the others (`for`); words that
 * stand on the card already are only linked to his message. The same answer is the same words of the same time: "Yes." to
 * another question is another answer, and stays as it is. Each message holds it as its answer too, so the card can close.
 * Nobody is told, and no word, act, read mark or time of anything else is written.
 *
 * Refused, and named with why: a message that is not on the thread, one with no number or with an answer already, one of
 * another node's numbering than the reply that would answer it, one the node took that answer off, one that would wait on (the words stand there as news of the work), one of no
 * known session, a time that is none or is before the message, a chat that cannot be read, and a time at which the chat
 * holds no words of the agent, two messages of it, or one whose lines name another card: some of its words are that card's.
 */
import { answerPage } from '../sessions/turn-end-transcript.js';
import { isReplyRow, turnNamesThreads, type AnswerRow } from './thread-answer-rows.js';
import { stripAboutTag } from './message-about.js';
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';
import { transcriptSource } from './thread-answers.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { waitsOn } from './thread-merged-back.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { cutEnd } from '../text-cut.js';
import { answerMark } from './answer-mark.js';
import { replyPlace } from './thread-requests.js';
import { norm } from './thread-text-stands.js';
import { fileAnswer } from './thread-answer-write.js';
import { newReplyId, type ThreadAnswer, type ThreadMessage } from './threads-model.js';

/** `at`: the time of the agent's chat message that answered `message`. */
export interface ChatAnswerItem { thread: string; message: string; at: string }
export const NOT_FILED = ['message_not_found', 'no_number', 'has_answer', 'another_node', 'taken_off', 'still_waits', 'no_session', 'bad_time', 'before_message', 'chat_not_read', 'no_words_then', 'two_then', 'names_another_card'] as const;
type Why = (typeof NOT_FILED)[number];
/** What the dry run found of one item, kept for the write: the words with their source, or why there are none. */
export interface ChatAnswerFound { message: string; at: string; text?: string; sid?: string; host?: string; why?: Why }
export interface ChatAnswers {
  made: Raw;
  /** `characters`: of the reply stored for it; 0 where the words stand on the card already, or were stored for another of these. */
  filed: Array<{ message: string; reply: string; characters: number }>;
  refused: Array<{ message: string; at: string; why: Why }>;
  /** How many replies were stored, how many characters more the thread holds (an answer stands on his message too), and how many of his messages wait no more. */
  stored: number; characters: number; ended: number;
}

const SECOND = 1000;
/** A reply is filed at its turn's end: this near the chat message's time it is that message's. */
const SAME_TURN_MS = 60 * SECOND;
const messageOf = (t: Raw, id: string): Raw | undefined => (Array.isArray(t.messages) ? t.messages as unknown[] : []).filter(isRaw).find((m) => m.id === id);
const nodeOf = (h: Raw): string => (typeof h.reqNode === 'string' ? h.reqNode : '');
const headsOf = (t: Raw): Raw[] => { const out: Raw[] = []; withHeads(t, (h) => { out.push(h); return h; }); return out; };
const names = (r: Raw, no: unknown): boolean => Array.isArray(r.for) && r.for.includes(no);
const answered = (t: Raw, m: Raw): boolean => isRaw(m.answer) || headsOf(t).some((h) => nodeOf(h) === nodeOf(m) && repliesIn(h).some((r) => (h.id === m.id && r.kind === 'answer') || names(r, m.req)));
/** Why nothing is filed under `m` of `t`, read from the thread alone. */
const whyNot = (t: Raw, m: Raw | undefined): Why | undefined => (!m ? 'message_not_found' : m.req === undefined ? 'no_number' : answered(t, m) ? 'has_answer' : undefined);

/** The chat's words at the time an item names, read now. Words are never told: only why there are none. */
export async function chatAnswerFor(t: Raw, { thread, message, at }: ChatAnswerItem): Promise<ChatAnswerFound> {
  const m = messageOf(t, message), ms = Date.parse(at), none = (why: Why): ChatAnswerFound => ({ message, at, why });
  const no = whyNot(t, m);
  if (no) return none(no);
  if (typeof m!.sid !== 'string' || !m!.sid) return none('no_session');
  if (Number.isNaN(ms)) return none('bad_time');
  if (ms <= Date.parse(String(m!.at))) return none('before_message');
  let rows: AnswerRow[];
  try { rows = (await answerPage(m!.sid, { since: new Date(ms - SECOND).toISOString(), before: new Date(ms + SECOND).toISOString() })).messages as AnswerRow[]; } catch { return none('chat_not_read'); }
  const then = rows.filter((r) => Date.parse(r.timestamp) === ms && isReplyRow(r));
  if (then.length !== 1) return none(then.length ? 'two_then' : 'no_words_then');
  if (turnNamesThreads(then, 0, thread)) return none('names_another_card');
  // The row's words are without Walnut's card lines already.
  return { message, at: then[0]!.timestamp, text: stripAboutTag(then[0]!.text).trim(), ...(await transcriptSource(m!.sid)) };
}

/** `kept` with each answer found, once, on the messages it answers. Pure. */
export function chatAnswers(kept: Raw, found: readonly ChatAnswerFound[], read: ReadBy): ChatAnswers {
  const out: ChatAnswers = { made: kept, filed: [], refused: [], stored: 0, characters: 0, ended: 0 };
  // His read mark on the message; not where one old mark of the card reads all its answers: the first of these would end that one (thread-answer-ack.ts legacyReadMarks).
  const marks = !kept.known || !!kept.reactedAt || headsOf(kept).some((h) => h.readAt !== undefined);
  const refuse = (x: ChatAnswerFound, why: Why): void => { out.refused.push({ message: x.message, at: x.at, why }); };
  // The replies that stood here before: one filed for another time of the list is another answer.
  const before = new Set(headsOf(kept).flatMap((h) => repliesIn(h).map((r) => r.id)));
  const same = new Map<string, ChatAnswerFound[]>();
  for (const x of found) {
    const no = x.why ?? whyNot(kept, messageOf(kept, x.message));
    if (no || !x.text) refuse(x, no ?? 'no_words_then');
    else if (!same.get(x.at)?.some((y) => y.message === x.message)) same.set(x.at, [...(same.get(x.at) ?? []), x]);
  }
  for (const its of same.values()) {
    const heads = headsOf(out.made), place = (x: ChatAnswerFound): number => heads.findIndex((h) => h.id === x.message);
    const newest = its.reduce((a, b) => (place(b) > place(a) ? b : a));
    // Where those words stand on the card already, they are the answer; else they are stored under the newest of the messages.
    const asked = Math.max(...its.map((x) => Date.parse(String(messageOf(out.made, x.message)!.at))));
    const isIt = (r: Raw): boolean => { const ms = Date.parse(String(r.at)); return r.kind !== 'ask' && before.has(r.id) && ms > asked && Math.abs(ms - Date.parse(newest.at)) < SAME_TURN_MS && norm(String(r.text)) === norm(newest.text!); };
    const has = heads.find((h) => h.req !== undefined && repliesIn(h).some(isIt)), stands = has && repliesIn(has).find(isIt), on = has ?? heads[place(newest)]!;
    const reply = stands ?? newReply(out.made, on, newest);
    const answer = { text: String(reply.text), at: String(reply.at), ...(reply.sid ? { sid: reply.sid } : {}), ...(reply.host ? { host: reply.host } : {}), ...(reply.clipped ? { clipped: true } : {}) } as ThreadAnswer;
    // His message with that answer, by the one rule that files one (thread-answer-write.ts fileAnswer); the message itself where it may not.
    const answeredBy = (h: Raw): Raw => fileAnswer(h as unknown as ThreadMessage, answer, { filedAt: String(reply.filedAt ?? reply.at) }) as unknown as Raw;
    const mine = its.filter((x) => { const m = messageOf(out.made, x.message)!, no = nodeOf(m) !== nodeOf(on) ? 'another_node' : answeredBy(m) === m ? 'taken_off' : null; if (no) refuse(x, no); return !no; });
    if (!mine.length || (!stands && !mine.includes(newest))) { for (const x of mine) refuse(x, 'taken_off'); continue; }
    const others = [...new Set([...(Array.isArray(reply.for) ? reply.for as number[] : []), ...mine.map((x) => messageOf(out.made, x.message)!.req as number).filter((no) => no !== on.req)])].sort((a, b) => a - b);
    const put: Raw = others.length ? { ...reply, for: others } : reply;
    const mark = marks && isRaw(put.acted) ? { readAt: put.acted.at } : {};
    const made = withHeads(out.made, (h) => {
      const kids = Array.isArray(h.replies) ? h.replies as unknown[] : [];
      const under = h.id !== on.id || (h === out.made.opener) !== (on === out.made.opener) ? h : { ...h, replies: stands ? kids.map((r) => (r === stands ? put : r)) : [...kids, put] };
      return h !== out.made.opener && mine.some((x) => x.message === h.id) ? { ...answeredBy(under), answerFiled: answerMark(answer), ...mark } : under;
    });
    const left = waitsOn(made, read);
    if (mine.some((x) => left.has(x.message))) { for (const x of mine) refuse(x, 'still_waits'); continue; }
    out.made = !stands && typeof made.nextN === 'number' ? { ...made, nextN: made.nextN + 1 } : made;
    if (!stands) out.stored++;
    out.characters += String(put.text).length * (mine.length + (stands ? 0 : 1));
    for (const x of mine) out.filed.push({ message: x.message, reply: String(put.id), characters: stands || x !== newest ? 0 : String(put.text).length });
  }
  out.ended = waitsOn(kept, read).size - waitsOn(out.made, read).size;
  return out;
}

/** The words of `x` as the reply they are, for his message `on` of `t`. */
function newReply(t: Raw, on: Raw, { message, at, text, sid, host }: ChatAnswerFound): Raw {
  const words = text!.length > THREAD_ANSWER_MAX ? text!.slice(0, cutEnd(text!, THREAD_ANSWER_MAX)) : text!;
  const place = repliesIn(on).reduce((k, r) => Math.max(k, typeof r.name === 'string' ? replyPlace(r.name) : 0), 0) + 1;
  return {
    id: newReplyId(`${String(t.id)}|${message}|${at}|chat`), name: `${typeof on.round === 'string' ? on.round : 'A'}${place}`, at, filedAt: at, kind: 'answer', from: 'answer', text: words, acted: { at, how: 'legacy' },
    ...(sid ? { sid } : {}), ...(host ? { host } : {}), ...(words.length < text!.length ? { clipped: true } : {}), ...(typeof t.nextN === 'number' ? { n: t.nextN } : {}),
  };
}
