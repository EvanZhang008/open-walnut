/**
 * The reply is the card, phase 2 (threads_reply_is_card): every question of his keeps its own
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
 * another thread". A message no line spoke for, a line with no words (the status path) and the
 * switch off: filed as before.
 *
 * Only open threads that are here: a merge line moves its thread, a close line closes it, and a
 * closed thread is never opened again by an answer filed late.
 * Guard: tests/core/org/reply-part-answers-guard.test.ts.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { cutEnd } from '../text-cut.js';
import type { OrgThread, ThreadAnswer, ThreadMessage, ThreadsFile, ThreadTextSource } from './threads-model.js';
import { REPLY_PART_MAX, replyPartText, turnMessages } from './reply-part.js';
import { closesNow } from './reply-card-decision.js';

/** A part filed under the messages of one thread. */
export interface PartAnswer { thread: string; messages: string[]; answer: ThreadAnswer }

/**
 * The parts of this turn's lines as answers. `saw`: the reply saw that message of his (reply-card.ts
 * sawMessage); `turn`: the turn that ends (thread-question.ts ReplyTurn); `at`: when it ended. A
 * thread spoken for by two lines takes the first line's words. Pure.
 */
export function partAnswers(
  file: ThreadsFile, cards: readonly Pick<CardTag, 'thread' | 'part' | 'merge' | 'state' | 'words'>[],
  saw: (t: OrgThread, m: ThreadMessage) => boolean, turn: { after?: string; upTo: string } | undefined, at: string,
): PartAnswer[] {
  const out: PartAnswer[] = [];
  const done = new Set<string>();
  for (const c of cards) {
    if (c.merge || closesNow(c) || done.has(c.thread)) continue;
    const text = replyPartText(c.part);
    const t = file.threads.find((x) => x.id === c.thread);
    if (!text || !t || t.closed || t.movedTo) continue;
    const messages = turnMessages(t, turn, (m) => saw(t, m)).map((m) => m.id);
    if (!messages.length) continue;
    done.add(t.id);
    const kept = text.slice(0, cutEnd(text, REPLY_PART_MAX));
    out.push({ thread: t.id, messages, answer: { text: kept, at, part: true, ...(kept.length < text.length ? { clipped: true } : {}) } });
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
