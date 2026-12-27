/**
 * One reply is one text, its newest (2026-12-27, counted on the user's cards: the same stored reply stood on a card twice, once as
 * it was and once as the node put it since). A reply's words are kept in two places: on the reply, and in the copy the card was
 * drawn from before every message had a reply (the first post's own text, the answer kept on his message). A rewrite of the reply
 * left the copy with the old words, and the card drew both. Which copy is of which reply is told by how they were written, never
 * by how alike they read: the first post by the reply's id; the answer by the mark that it was filed (`answerFiled`), at the time
 * that reply has, or by the one message of the session both came from. Read so where a thread is served to him and where its
 * messages are judged; nothing stored changes. Pure.
 */
import { answerMark } from './answer-mark.js';

type Reply = { id?: string; name?: string; at?: string; text?: string; kind?: string; from?: string; msgId?: string };
type Slot = { text: string; at: string; msgId?: string };
type Holder = { id?: string; at?: string; text?: string; round?: string; answer?: Slot; answerFiled?: string; replies?: Reply[] };

/**
 * The reply the first post is: the one marked as its copy, else the first of its request, when that says the post's very words (kept by a write that
 * did not know the post's own id, and drawn beside it).
 */
const replyOfPost = (post: Holder): Reply | undefined => {
  const rs = post.replies ?? [], copy = rs.find((r) => r.from === 'opener' || (r.kind === 'ask' && !!r.id && r.id === post.id));
  return copy ?? rs.find((r) => r.kind !== 'ask' && r.name === `${post.round ?? 'A'}1` && r.text === post.text);
};

/** The first post as its own reply says it: its copy gives it the newest words, a reply with the same words is its copy. */
function postNow(post: Holder): Holder {
  const own = replyOfPost(post);
  if (!own?.text?.trim()) return post;
  if (own.from === 'opener' || own.kind === 'ask') return own.text === post.text ? post : { ...post, text: own.text };
  return { ...post, replies: post.replies!.map((r) => (r === own ? { ...r, from: 'opener' } : r)) };
}

/** His message with the answer kept on it as the reply it was filed as says it. */
function answerNow(m: Holder): Holder {
  const a = m.answer;
  if (!a?.text || !m.replies?.length || m.replies.some((r) => r.text === a.text)) return m;
  const filed = m.answerFiled === answerMark(a);
  const own = m.replies.find((r) => !!r.text?.trim() && r.from === 'answer' && ((filed && r.at === a.at) || (!!a.msgId && r.msgId === a.msgId)));
  if (!own) return m;
  const answer = { ...a, text: own.text! };
  return { ...m, answer, ...(m.answerFiled ? { answerFiled: answerMark(answer) } : {}) };
}

/**
 * The time of the first post, when the card's summary is that very post, kept with the time the node wrote it again: a summary with the post's own
 * time is drawn as the post, one with another as an update beside it. None while the thread asks him: its summary is then the words of its question.
 */
function summaryOfPost(t: object, post: Holder): string | undefined {
  const { reply, replyAt, state } = t as { reply?: string; replyAt?: string; state?: string };
  const own = replyOfPost(post);
  return own && own.kind !== 'ask' && state !== 'needs' && !!replyAt && replyAt !== post.at && reply?.trim() === own.text?.trim() ? post.at : undefined;
}

/** `t` with every copy of a reply saying that reply's newest words; `t` itself when none says others. Pure. */
export function newestWords<T extends object>(t: T): T {
  const { opener, messages } = t as { opener?: Holder; messages?: Holder[] };
  if (!Array.isArray(messages)) return t;
  const post = opener && postNow(opener), said = messages.map(answerNow);
  const moved = said.some((m, i) => m !== messages[i]), at = post && summaryOfPost(t, post);
  return post === opener && !moved && !at ? t : { ...t, ...(post ? { opener: post } : {}), ...(moved ? { messages: said } : {}), ...(at ? { replyAt: at } : {}) };
}
