/**
 * One reply is one text: the same stored reply must not stand on a card twice, once with its first words and once as the
 * node rewrote it. A reply's words are kept in two places: on the reply, and in the copy the card was
 * drawn from before every message had a reply (the first post's own text, the answer kept on the user's message). A rewrite of the
 * reply alone leaves the copy with the old words, and the card would draw both. Which copy is of which reply is told by how they were written, never
 * by how alike they read: the first post by the reply's id; the answer by the mark that it was filed (`answerFiled`), or by the one
 * message of the session both came from, and always at the very time that reply of its Request has. Read so where a thread is served and where its
 * messages are judged; nothing stored changes.
 *
 * No words are lost to it (`oneText`): the copy that holds every line of the other is the text, whichever is newer; else the reply's
 * own words are, with what only the older copy says under them as the card's earlier note. Pure.
 */
import { answerMark } from './answer-mark.js';
import { answerSays } from './thread-requests.js';
import { joinedNote, notesIn, redescribed, splitEarlier, type Described } from './thread-reply-view.js';
import { putOtherwise, summaryPutOtherwise, type NamingCard } from './which-message.js';

type Reply = { id?: string; name?: string; at?: string; text?: string; kind?: string; from?: string; msgId?: string };
type Slot = { text: string; at: string; msgId?: string; interim?: boolean };
type Holder = { id?: string; at?: string; text?: string; req?: number; reqNode?: string; reactsTo?: { req?: number; reqNode?: string }; round?: string; answer?: Slot; answerFiled?: string; replies?: Reply[] };

/** A text's own words, then each earlier note at its end. */
const partsOf = (text: string): string[] => [splitEarlier(text).head, ...notesIn(text)].filter(Boolean);
const linesOf = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean);
/** `whole` holds every line of `text`, word for word, in one of its parts. */
export function holdsLines(whole: string, text: string): boolean {
  const parts = partsOf(text), sets = partsOf(whole).map((w) => new Set(linesOf(w)));
  return parts.length > 0 && parts.every((p) => sets.some((has) => linesOf(p).every((l) => has.has(l))));
}

/** The one text of a reply kept twice, `old` in the copy and `now` on the reply. Pure. */
export const oneText = (old: string, now: string): string =>
  (holdsLines(old, now) ? old : partsOf(old).filter((p) => !holdsLines(now, p)).reduce(joinedNote, now));

/**
 * The reply the first post is: the one marked as its copy, else the first of its request, when that says the post's very words (kept by a write that
 * did not know the post's own id, and drawn beside it).
 */
const replyOfPost = (post: Holder): Reply | undefined => {
  const rs = post.replies ?? [], copy = rs.find((r) => r.from === 'opener' || (r.kind === 'ask' && !!r.id && r.id === post.id));
  return copy ?? rs.find((r) => r.kind !== 'ask' && r.name === `${post.round ?? 'A'}1` && r.text === post.text);
};

/** The user wrote after `from` and no later than `to`: what the agent says then is not what it said before. */
const heWroteBetween = (messages: readonly Holder[], from = '', to = ''): boolean => messages.some((m) => (m.at ?? '') > from && (m.at ?? '') <= to);

/** What each reply kept twice says, both copies as one (oneText), by the reply as stored. */
type Texts = Map<Reply, string>;

/** The first post with a reply of the same words marked as its copy; what the two say goes into `texts`. */
function postNow(post: Holder, messages: readonly Holder[], texts: Texts): Holder {
  const own = replyOfPost(post);
  if (!own?.text?.trim()) return post;
  if (own.from === 'opener' || own.kind === 'ask') { const text = oneText(post.text ?? '', own.text); if (text !== own.text) texts.set(own, text); return text === post.text ? post : putOtherwise(post as Holder & { text: string }, text); }
  // Said again after a message from the user, the same words are another message.
  if (heWroteBetween(messages, post.at, own.at)) return post;
  return { ...post, replies: post.replies!.map((r) => (r === own ? { ...r, from: 'opener' } : r)) };
}

/** `r` is of the kind the kept answer `a` was filed as, or a question the answer turned out to be: an update of the same moment is another message. */
const sameKind = (r: Reply, a: Slot): boolean => r.kind === 'ask' || r.kind === answerSays(a).kind;

/** Of a turn's replies of its kind written at one moment, the one the kept answer was filed as: the turn's own answer, else the only one. */
const one = (rs: readonly Reply[]): Reply | undefined => (rs.length < 2 ? rs[0] : rs.filter((r) => r.from === 'answer').length === 1 ? rs.find((r) => r.from === 'answer') : undefined);

/**
 * The user's messages, each with the answer kept on it as the reply it was filed as says it. That reply is under the message itself, under another of its
 * Request, or in the Request the message only acts on (a choice made there). One answer kept on several messages has its reply under one of them, and
 * they stay one answer: with the copy of one alone rewritten, one Request would be drawn as two.
 */
function answersNow(post: Holder | undefined, messages: Holder[], texts: Texts): Holder[] {
  const all = [...(post ? [post] : []), ...messages], said = new Set(all.flatMap((h) => (h.replies ?? []).map((r) => r.text)));
  const left = messages.filter((m) => m.answer?.text && !said.has(m.answer.text));
  if (!left.length) return messages;
  const keyOf = (req?: number, node?: string): string | undefined => (req === undefined ? undefined : `${node ?? ''}#${req}`);
  const newest = new Map<string, string>();
  for (const m of left) {
    const a = m.answer!, key = keyOf(m.req, m.reqNode) ?? keyOf(m.reactsTo?.req, m.reactsTo?.reqNode);
    const there = [...new Set([m, ...(key ? all.filter((h) => keyOf(h.req, h.reqNode) === key) : [])])].flatMap((h) => h.replies ?? []).filter((r) => !!r.text?.trim() && r.from !== 'opener');
    const filed = m.answerFiled === answerMark(a), own = one(there.filter((r) => r.at === a.at && sameKind(r, a) && (filed || (!!a.msgId && r.msgId === a.msgId))));
    if (!own) continue;
    const text = oneText(a.text, own.text!);
    newest.set(answerMark(a), text);
    if (text !== own.text) texts.set(own, text);
  }
  return newest.size === 0 ? messages : messages.map((m) => {
    const text = m.answer && newest.get(answerMark(m.answer));
    if (!text || text === m.answer!.text || said.has(m.answer!.text)) return m;
    const answer = putOtherwise(m.answer!, text);
    return { ...m, answer, ...(m.answerFiled ? { answerFiled: answerMark(answer) } : {}) };
  });
}

/**
 * The time of the first post, when the card's summary is that very post, kept with the time the node wrote it again: a summary with the post's own
 * time is drawn as the post, one with another as an update beside it. None while the thread asks the user: its summary is then the words of its question.
 */
function summaryOfPost(t: object, post: Holder): string | undefined {
  const { replyAt, state } = t as { replyAt?: string; state?: string }, own = replyOfPost(post);
  return own && own.kind !== 'ask' && state !== 'needs' && replyAt !== post.at && replyOfSummary(t) === own ? post.at : undefined;
}

/** `h` with each of its replies saying its one text. */
const saying = <H extends Holder>(h: H, texts: Texts): H => (h.replies?.some((r) => texts.has(r)) ? { ...h, replies: h.replies.map((r) => (texts.has(r) ? { ...r, text: texts.get(r)! } : r)) } : h);

/**
 * `t` with a reply kept twice saying one text (oneText) wherever it is kept: on the reply, in its copy, and in the card's summary when that is this
 * reply. `t` itself when none says another. Pure.
 */
export function newestWords<T extends object>(t: T): T {
  const { opener, messages, state } = t as { opener?: Holder; messages?: Holder[]; state?: string };
  if (!Array.isArray(messages)) return t;
  const texts: Texts = new Map(), post = opener && postNow(opener, messages, texts), said = answersNow(opener, messages, texts);
  const moved = said.some((m, i) => m !== messages[i]), known = post === opener ? t : { ...t, opener: post }, at = post && summaryOfPost(known, post);
  if (post === opener && !moved && !at && !texts.size) return t;
  // The words of a question the user is asked are the question's, never that reply's. An older copy's words under it are that reply's to say, once.
  const summary = state === 'needs' ? undefined : texts.get(replyOfSummary(known) as Reply), own = summary && splitEarlier(summary).head;
  const made = { ...t, ...(post ? { opener: saying(post, texts) } : {}), ...(moved || texts.size ? { messages: said.map((m) => saying(m, texts)) } : {}) };
  const worded = !own || own === splitEarlier((t as Described).reply ?? '').head ? made : summaryPutOtherwise(t as unknown as NamingCard, redescribed(made as T & Described, own, own) as unknown as NamingCard) as unknown as T;
  return { ...worded, ...(at ? { replyAt: at } : {}) };
}

/**
 * The reply the card's summary is: the newest one with those words, said no later than the summary was last written and with no message
 * from the user since. Its row is that reply's whatever time passed between the two: a summary written again later would otherwise stand once as the
 * reply and once as an update. Pure.
 */
export function replyOfSummary(t: object): object | undefined {
  const { reply, replyAt, opener, messages } = t as { reply?: string; replyAt?: string; opener?: Holder; messages?: Holder[] }, words = reply?.trim();
  if (!words || !replyAt) return undefined;
  const own = [opener, ...(messages ?? [])].flatMap((h) => h?.replies ?? []).filter((r) => r.kind !== 'ask' && r.text?.trim() === words && (r.at ?? '') <= replyAt).reduce<Reply | undefined>((a, r) => (!a || (r.at ?? '') >= (a.at ?? '') ? r : a), undefined);
  return own && !heWroteBetween(messages ?? [], own.at, replyAt) ? own : undefined;
}
