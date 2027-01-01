/**
 * How a thread reads while it holds the question of its task's report. The one rule for every reader: the lists he is
 * served (thread-report-ask.ts withHeldAsk) and a write that asks which decisions wait on him (thread-decision-waits.ts).
 * It stands alone because the threads' model asks it too: thread-report-ask.ts imports that model, so taking the rule
 * from there closed an import cycle (tests/core/dynamic-import-cycle-ratchet.test.ts).
 */
import type { TaskAsk } from './thread-report-ask.js';
import type { ThreadHeldAsk } from './thread-view.js';
import type { OrgThread } from './threads-model.js';
import { holdsItsAsk } from './held-marks.js';
import { standsIn } from './thread-text-stands.js';
import { cardSays, lastMessageOf } from './thread-said.js';
import type { ThreadReply } from './thread-requests.js';
import { putOtherwise, summaryPutOtherwise } from './which-message.js';

/** `copy` is `whole` on one line, cut short or not. */
const isCopyOf = (copy: string, whole: string): boolean => {
  const line = (s: string) => s.replace(/\s+/g, ' ').trim();
  return line(whole).startsWith(line(copy).replace(/\u2026$/, '').trimEnd());
};

/**
 * The card's own words were said before the question `id` was put, and are a message of the card (its id is kept, OrgThread.last): they
 * stand there, read or not, and are no part of the question. Joined to it, an older answer would
 * read as part of what is asked now. A card that names no such message, or one that says less, keeps them with the
 * question, or they would stand nowhere.
 */
const saidBefore = (t: OrgThread, id: string, at: string | undefined): boolean => {
  const is = lastMessageOf<ThreadReply>(t), put = t.reportAsk?.id === id ? t.reportAsk.at : at;
  return !!is && !!put && is.askId !== id && is.explains !== id && is.at < put && standsIn(cardSays(t)?.text ?? '', is.text);
};

/** `t` reading as it holds `ask`: needs, the ask's id and words, its summary leading with the question, and `heldAsk` (`at`: when it was asked; `decision`: its report's, when its item has another id). Pure. */
export function heldOn<T extends OrgThread>(t: T, ask: TaskAsk, at: string | undefined, decision = ask.id): T & { heldAsk: ThreadHeldAsk } {
  // What the task's own card says under the question (the ask's detail) comes with it: the card that
  // takes the ask's place reads question, detail, then the thread's summary (2026-11-29: one showed its question and nothing else).
  // On the card Walnut opened for it, that detail is the first post (openAskThreadIn): one message with the question
  // (thread-requests.ts postReplies), so the post's own text is read, whole, where the item's is a copy on one line and cut
  // short. A detail the report worded otherwise since stands beside it: no text is lost.
  const post = holdsItsAsk(t) ? t.opener : undefined;
  // What the card has from its report (report-said.ts sayOnPlace), so every reader says what is stored on it: read from the status, new
  // words stood under the question a moment before the card was written, and its own older ones beside them in a box. One from before keeps none.
  const kept = t.reportAsk?.explained, said = kept?.trim() ? kept : ask.more;
  const more = !said?.trim() ? undefined : post && isCopyOf(said, post.text) ? post.text : said;
  // The agent's own last words may be the very ones its report says under the question: said once, there. The message they are stays as he left it, read or not.
  const own = saidBefore(t, ask.id, at) ? undefined : cardSays(t)?.text, reply = own?.trim() && !(more && standsIn(own, more)) ? own : undefined;
  // The other way round, the detail has said more since: the post reads as it, so no card says one text twice.
  const grown = post && more && more !== post.text && isCopyOf(post.text, more) ? { opener: putOtherwise(post, more) } : {};
  const heldAsk: ThreadHeldAsk = { id: ask.id, ask: ask.ask, ...(more ? { more } : {}), ...(reply ? { reply } : {}), was: t.state, ...(at ? { at } : {}) };
  // Never his to read apart from the question.
  const held = { ...t, state: 'needs' as const, askId: decision, ask: ask.ask, reply: [ask.ask, more, reply].filter(Boolean).join('\n\n'), heldAsk, ...(ask.options ? { options: ask.options } : {}), ...(post ? { entriesRead: { ...t.entriesRead, opener: post.at } } : {}), ...grown };
  // The words that stood there may be cut by then (THREAD_REPLY_MAX): they name the message they did.
  return reply ? summaryPutOtherwise(t, held) : held;
}
