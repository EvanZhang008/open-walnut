/**
 * One reply is one text, its newest (2026-12-27, counted on the user's cards: the same stored reply stood on a card twice, once as
 * it was and once as the node put it since). A reply's words are kept in two places: on the reply, and in the copy the card was
 * drawn from before every message had a reply (the first post's own text, the answer kept on his message). A rewrite of the reply
 * left the copy with the old words, and the card drew both. Which copy is of which reply is told by how they were written, never
 * by how alike they read: the first post by the reply's id; the answer by the mark that it was filed (`answerFiled`), or by the one
 * message of the session both came from, and always at the very time that reply of its Request has. Read so where a thread is served to him and where its
 * messages are judged; nothing stored changes. Pure.
 */
import { answerMark } from './answer-mark.js';

type Reply = { id?: string; name?: string; at?: string; text?: string; kind?: string; from?: string; msgId?: string };
type Slot = { text: string; at: string; msgId?: string };
type Holder = { id?: string; at?: string; text?: string; req?: number; reqNode?: string; reactsTo?: { req?: number; reqNode?: string }; round?: string; answer?: Slot; answerFiled?: string; replies?: Reply[] };

/**
 * The reply the first post is: the one marked as its copy, else the first of its request, when that says the post's very words (kept by a write that
 * did not know the post's own id, and drawn beside it).
 */
const replyOfPost = (post: Holder): Reply | undefined => {
  const rs = post.replies ?? [], copy = rs.find((r) => r.from === 'opener' || (r.kind === 'ask' && !!r.id && r.id === post.id));
  return copy ?? rs.find((r) => r.kind !== 'ask' && r.name === `${post.round ?? 'A'}1` && r.text === post.text);
};

/** He wrote after `from` and no later than `to`: what the agent says then is not what it said before. */
const heWroteBetween = (messages: readonly Holder[], from = '', to = ''): boolean => messages.some((m) => (m.at ?? '') > from && (m.at ?? '') <= to);

/** The first post as its own reply says it: its copy gives it the newest words, a reply with the same words is its copy. */
function postNow(post: Holder, messages: readonly Holder[]): Holder {
  const own = replyOfPost(post);
  if (!own?.text?.trim()) return post;
  if (own.from === 'opener' || own.kind === 'ask') return own.text === post.text ? post : { ...post, text: own.text };
  // Said again after words of his, the same words are another message.
  if (heWroteBetween(messages, post.at, own.at)) return post;
  return { ...post, replies: post.replies!.map((r) => (r === own ? { ...r, from: 'opener' } : r)) };
}

/** Of a turn's replies written at one moment, the one the kept answer was filed as: the turn's own answer, else the only one. */
const one = (rs: readonly Reply[]): Reply | undefined => (rs.length < 2 ? rs[0] : rs.filter((r) => r.from === 'answer').length === 1 ? rs.find((r) => r.from === 'answer') : undefined);

/**
 * His messages, each with the answer kept on it as the reply it was filed as says it. That reply is under the message itself, under another of its
 * Request, or in the Request the message only acts on (his choice there). One answer kept on several messages has its reply under one of them, and
 * they stay one answer: the copy of one alone rewritten, one Request was drawn as two (2026-12-27).
 */
function answersNow(post: Holder | undefined, messages: Holder[]): Holder[] {
  const all = [...(post ? [post] : []), ...messages], said = new Set(all.flatMap((h) => (h.replies ?? []).map((r) => r.text)));
  const left = messages.filter((m) => m.answer?.text && !said.has(m.answer.text));
  if (!left.length) return messages;
  const keyOf = (req?: number, node?: string): string | undefined => (req === undefined ? undefined : `${node ?? ''}#${req}`);
  const newest = new Map<string, string>();
  for (const m of left) {
    const a = m.answer!, key = keyOf(m.req, m.reqNode) ?? keyOf(m.reactsTo?.req, m.reactsTo?.reqNode);
    const there = [...new Set([m, ...(key ? all.filter((h) => keyOf(h.req, h.reqNode) === key) : [])])].flatMap((h) => h.replies ?? []).filter((r) => !!r.text?.trim() && r.from !== 'opener');
    const filed = m.answerFiled === answerMark(a), own = one(there.filter((r) => r.at === a.at && (filed || (!!a.msgId && r.msgId === a.msgId))));
    if (own) newest.set(answerMark(a), own.text!);
  }
  return newest.size === 0 ? messages : messages.map((m) => {
    const text = m.answer && newest.get(answerMark(m.answer));
    if (!text || said.has(m.answer!.text)) return m;
    const answer = { ...m.answer!, text };
    return { ...m, answer, ...(m.answerFiled ? { answerFiled: answerMark(answer) } : {}) };
  });
}

/**
 * The time of the first post, when the card's summary is that very post, kept with the time the node wrote it again: a summary with the post's own
 * time is drawn as the post, one with another as an update beside it. None while the thread asks him: its summary is then the words of its question.
 */
function summaryOfPost(t: object, post: Holder): string | undefined {
  const { replyAt, state } = t as { replyAt?: string; state?: string }, own = replyOfPost(post);
  return own && own.kind !== 'ask' && state !== 'needs' && replyAt !== post.at && replyOfSummary(t) === own ? post.at : undefined;
}

/** `t` with every copy of a reply saying that reply's newest words; `t` itself when none says others. Pure. */
export function newestWords<T extends object>(t: T): T {
  const { opener, messages } = t as { opener?: Holder; messages?: Holder[] };
  if (!Array.isArray(messages)) return t;
  const post = opener && postNow(opener, messages), said = answersNow(opener, messages);
  const moved = said.some((m, i) => m !== messages[i]), at = post && summaryOfPost(post === opener ? t : { ...t, opener: post }, post);
  return post === opener && !moved && !at ? t : { ...t, ...(post ? { opener: post } : {}), ...(moved ? { messages: said } : {}), ...(at ? { replyAt: at } : {}) };
}

/**
 * The reply the card's summary is: the newest one with those words, said no later than the summary was last written and with no word of
 * his since. Its row is that reply's whatever time passed between the two (2026-12-27: written again a minute later, it stood once as the reply and
 * once as an update). Pure.
 */
export function replyOfSummary(t: object): object | undefined {
  const { reply, replyAt, opener, messages } = t as { reply?: string; replyAt?: string; opener?: Holder; messages?: Holder[] }, words = reply?.trim();
  if (!words || !replyAt) return undefined;
  const own = [opener, ...(messages ?? [])].flatMap((h) => h?.replies ?? []).filter((r) => r.kind !== 'ask' && r.text?.trim() === words && (r.at ?? '') <= replyAt).reduce<Reply | undefined>((a, r) => (!a || (r.at ?? '') >= (a.at ?? '') ? r : a), undefined);
  return own && !heWroteBetween(messages ?? [], own.at, replyAt) ? own : undefined;
}
