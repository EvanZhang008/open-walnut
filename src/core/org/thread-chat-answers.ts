/**
 * The chat's own answer to a message of his, filed under it (step `chat_answers` of thread-one-shape-run.ts). Until
 * 2026-12-26 a turn's words outside every card were filed nowhere (reply-part-answers.ts outsideAnswer), so a message of
 * his could stand on a card with nothing under it while its answer was in the chat alone. Each is named by hand after it was
 * read: the message, and the time of the chat message that answered it. The server reads those words from the chat of the
 * session the message went to, at that very time, and nothing else is guessed.
 *
 * It is filed as a reply of that time, read: he read it in the chat and went on. Nobody is told, and no word, act, read
 * mark or time of anything else is written.
 *
 * Refused, and named with why: a message that is not on the thread, one with no number or with an answer already, one of no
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
import { replyPlace } from './thread-requests.js';
import { newReplyId } from './threads-model.js';

/** `at`: the time of the agent's chat message that answered `message`. */
export interface ChatAnswerItem { thread: string; message: string; at: string }
export const NOT_FILED = ['message_not_found', 'no_number', 'has_answer', 'no_session', 'bad_time', 'before_message', 'chat_not_read', 'no_words_then', 'two_then', 'names_another_card'] as const;
type Why = (typeof NOT_FILED)[number];
/** What the dry run found of one item, kept for the write: the words with their source, or why there are none. */
export interface ChatAnswerFound { message: string; at: string; text?: string; sid?: string; host?: string; why?: Why }
export interface ChatAnswers {
  made: Raw; filed: Array<{ message: string; reply: string; characters: number }>; refused: Array<{ message: string; at: string; why: Why }>;
  /** How many of his messages wait for an answer no more. */
  ended: number;
}

const SECOND = 1000;
const messageOf = (t: Raw, id: string): Raw | undefined => (Array.isArray(t.messages) ? t.messages as unknown[] : []).filter(isRaw).find((m) => m.id === id);
const answered = (m: Raw): boolean => isRaw(m.answer) || repliesIn(m).some((r) => r.kind === 'answer');
/** Why nothing is filed under `m`, read from the thread alone. */
const whyNot = (m: Raw | undefined): Why | undefined => (!m ? 'message_not_found' : m.req === undefined ? 'no_number' : answered(m) ? 'has_answer' : undefined);

/** The chat's words at the time an item names, read now. Words are never told: only why there are none. */
export async function chatAnswerFor(t: Raw, { thread, message, at }: ChatAnswerItem): Promise<ChatAnswerFound> {
  const m = messageOf(t, message), ms = Date.parse(at), none = (why: Why): ChatAnswerFound => ({ message, at, why });
  const no = whyNot(m);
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

/** `kept` with each answer found under its message. Pure. */
export function chatAnswers(kept: Raw, found: readonly ChatAnswerFound[], read: ReadBy): ChatAnswers {
  const out: ChatAnswers = { made: kept, filed: [], refused: [], ended: 0 };
  let next = typeof kept.nextN === 'number' ? kept.nextN : undefined;
  for (const { message, at, text, sid, host, why } of found) {
    const no = why ?? whyNot(messageOf(out.made, message));
    if (no || !text) { out.refused.push({ message, at, why: no ?? 'no_words_then' }); continue; }
    const words = text.length > THREAD_ANSWER_MAX ? text.slice(0, cutEnd(text, THREAD_ANSWER_MAX)) : text;
    const id = newReplyId(`${String(kept.id)}|${message}|${at}|chat`);
    out.made = withHeads(out.made, (h) => {
      if (h.id !== message || h === out.made.opener) return h;
      const place = repliesIn(h).reduce((k, r) => Math.max(k, typeof r.name === 'string' ? replyPlace(r.name) : 0), 0) + 1;
      const reply: Raw = {
        id, name: `${typeof h.round === 'string' ? h.round : 'A'}${place}`, at, filedAt: at, kind: 'answer', from: 'answer', text: words, acted: { at, how: 'legacy' },
        ...(sid ? { sid } : {}), ...(host ? { host } : {}), ...(words.length < text.length ? { clipped: true } : {}), ...(next !== undefined ? { n: next++ } : {}),
      };
      return { ...h, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), reply] };
    });
    out.filed.push({ message, reply: id, characters: words.length });
  }
  if (!out.filed.length) return out;
  if (next !== undefined) out.made = { ...out.made, nextN: next };
  out.ended = waitsOn(kept, read).size - waitsOn(out.made, read).size;
  return out;
}
