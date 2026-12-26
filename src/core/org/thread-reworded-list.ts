/**
 * A few words of one stored message of the node put otherwise, each named one by one (step `reword` of
 * thread-one-shape-run.ts; 2026-12-26: a rule's opening line was put into his language as a job of his, on jobs the agent
 * had done). `from` becomes `to` in that message, and in every other place of the thread that keeps the same message: his
 * message's answer slot, the card's summary (whole, cut, or with an older note under it), a TL;DR, the latest line, the
 * first post, the description. So the page and the phone say one thing. Nothing else moves: no time, no act, no status, no order. What
 * knows those words by a mark of theirs (a slot already filed, a summary a merge brought, what was combined or told)
 * gets the mark of the new ones, or it would take them for news. Pure.
 *
 * A decision keeps its id, its question (`ask`), its choices and since when it waits on him: only the words around them change.
 *
 * Refused, and named with why: a thread or a message that is not there, words of his own, a decision on a card that holds one
 * of a report, a letter or a Board choice (the same words stand there too: HELD), `from` that does not stand in the message exactly once, a change that changes nothing, and one
 * that some place has no room for. Items are taken in the order of the list, each on what the one before it left.
 */
import { answerMark } from './answer-mark.js';
import { THREAD_DESCRIPTION_MAX } from './threads-model-facts.js';
import { latestFits } from '../../lib/thread-latest.js';
import { ITEM_TLDR_MAX } from './thread-message-fields.js';
import { isRaw, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import { clipTo, THREAD_ANSWER_MAX, THREAD_REPLY_MAX } from './thread-answer-max.js';
import { replyKeyOf, splitEarlier } from './thread-reply-view.js';
import { says } from './thread-text-stands.js';

export interface RewordItem { thread: string; reply: string; from: string; to: string }
export const REWORD_MAX = 50;
export const NOT_REWORDED = ['reply_not_found', 'his_words', 'decision', 'not_there', 'more_than_once', 'same_words', 'no_room'] as const;
type Why = (typeof NOT_REWORDED)[number];
/** `places`: what was changed. `still`: the short lines beside the message that say `from` in words of their own, left as they are. */
export interface Rewording { reply: string; places: string[]; still: string[] }
export interface Reworded { made: Raw; done: Rewording[]; refused: Array<{ reply: string; why: Why }>; /** How many more characters the counted texts hold. */ characters: number }

export function rewordList(kept: Raw, items: ReadonlyArray<Omit<RewordItem, 'thread'>>): Reworded {
  const out: Reworded = { made: kept, done: [], refused: [], characters: 0 };
  for (const x of items) {
    const one = reworded(out.made, x);
    if (typeof one === 'string') { out.refused.push({ reply: x.reply, why: one }); continue; }
    out.made = one.made; out.characters += one.characters; out.done.push({ reply: x.reply, places: one.places, still: one.still });
  }
  return out;
}

/** What says a card's decision is held in another record too: its task's report (or the one of the task it names), a letter, a Board choice. One that is over (`done`: a card that began as a letter he answered) holds nothing of what is asked now. */
const HELD = ['reportAsk', 'askThread', 'heldAsk', 'askOwner', 'letter', 'choice'] as const;
const holds = (x: unknown): boolean => x !== undefined && !(isRaw(x) && x.done === true);
const isText = (x: unknown): x is string => typeof x === 'string';
const ownOf = (text: string): string => splitEarlier(text).head;
/** The same message: the same words, or one the store's own cut of the other. An older note under either is no part of it. */
const sameMessage = (a: string, b: string): boolean => says(ownOf(a), ownOf(b)) || says(ownOf(b), ownOf(a));

function reworded(t: Raw, { reply, from, to }: Omit<RewordItem, 'thread'>): { made: Raw; places: string[]; still: string[]; characters: number } | Why {
  const post = isRaw(t.opener) ? t.opener : undefined, all = storedReplies(t);
  const isPost = post?.id === reply, r = isPost ? post! : all.find((x) => x.id === reply);
  if (!r) return Array.isArray(t.messages) && t.messages.some((m: unknown) => isRaw(m) && m.id === reply) ? 'his_words' : 'reply_not_found';
  const text = isText(r.text) ? r.text : '', onPost = isPost || r.from === 'opener';
  if (r.by === 'human' || (r.from === 'summary' && t.reply_by === 'human' && r.at === t.replyAt)) return 'his_words';
  const asks = r.kind === 'ask' || !!r.ask;
  if (asks && HELD.some((k) => holds(t[k]))) return 'decision';
  const at = text.indexOf(from);
  if (at < 0) return 'not_there';
  if (text.indexOf(from, at + 1) >= 0) return 'more_than_once';
  if (from === to) return 'same_words';

  const places = new Set<string>();
  let characters = 0, noRoom = false;
  // The same words said by another message of the same time as the place: that one's, not this one's.
  const others = all.filter((x) => x !== r && !(onPost && x.from === 'opener') && isText(x.text) && sameMessage(x.text, text));
  const mine = (when: unknown): boolean => when === r.at || !others.some((x) => x.at === when);
  /** `was` with the new words, when it is this message and holds them. */
  const put = (place: string, was: unknown, fits: (s: string) => boolean, counted: boolean, cut?: (s: string) => string): string | undefined => {
    if (!isText(was) || !sameMessage(was, text)) return undefined;
    const i = was.indexOf(from);
    // Cut before those words, or they stand in the older note alone.
    const end = was === text ? was.length : was.length - was.trimStart().length + ownOf(was).length;
    if (i < 0 || i + from.length > end) return undefined;
    const whole = was.slice(0, i) + to + was.slice(i + from.length), now = cut ? cut(whole) : whole;
    // A place that was over its cap already is no worse for words that are no longer.
    if (!fits(now) && now.length > was.length) noRoom = true;
    places.add(place);
    if (counted) characters += now.length - was.length;
    return now;
  };
  const upTo = (max: number) => (s: string): boolean => s.length <= max;
  const now = text.slice(0, at) + to + text.slice(at + from.length), marks = [replyKeyOf(text), replyKeyOf(now)] as const;
  /** Its mark as unread by him, whose undo knows the words it was put on (thread-ack-undo.ts). */
  const unreadMark = ({ unread: u }: Raw): Raw => (isRaw(u) && isRaw(u.was) && u.was.words === marks[0] ? { unread: { ...u, was: { ...u.was, words: marks[1] } } } : {});
  const answers = new Map<string, string>();
  const head = (h: Raw): Raw => {
    const next = { ...h };
    if (h === post && onPost) {
      const [words, tldr] = [put('first post', h.text, upTo(THREAD_ANSWER_MAX), true), put('tldr', h.tldr, upTo(ITEM_TLDR_MAX), false)];
      if (words !== undefined) next.text = words;
      if (tldr !== undefined) next.tldr = tldr;
    }
    if (repliesIn(h).some((x) => x === r || (onPost && x.from === 'opener'))) {
      next.replies = (h.replies as unknown[]).map((x) => {
        if (!isRaw(x) || !(x === r || (onPost && x.from === 'opener'))) return x;
        const [words, tldr] = [put('message', x.text, upTo(THREAD_ANSWER_MAX), true), put('tldr', x.tldr, upTo(ITEM_TLDR_MAX), false)];
        return { ...x, ...(words !== undefined ? { ...unreadMark(x), text: words } : {}), ...(tldr !== undefined ? { tldr } : {}) };
      });
    }
    if (isRaw(h.answer) && mine(h.answer.at)) {
      const words = put('answer', h.answer.text, upTo(THREAD_ANSWER_MAX), true);
      if (words !== undefined) {
        next.answer = { ...h.answer, text: words };
        answers.set(answerMark(h.answer as { at: string; text: string }), answerMark(next.answer as { at: string; text: string }));
      }
    }
    return next;
  };
  let made = withHeads(t, head);
  // A slot that is already a message is known by its words; one that names another's answer by that one's.
  made = withHeads(made, (h) => (isText(h.answerFiled) && answers.has(h.answerFiled) ? { ...h, answerFiled: answers.get(h.answerFiled) } : h));

  if (mine(t.replyAt)) {
    const whole = put('summary', t.replyWhole, upTo(THREAD_ANSWER_MAX), false);
    if (whole !== undefined) made.replyWhole = whole;
    // The head the store cut of the whole is cut of the new whole.
    const headOf = isText(t.replyWhole) ? (s: string): string => clipTo(t.reply === clipTo(t.replyWhole as string, THREAD_REPLY_MAX) && whole !== undefined ? whole : s, THREAD_REPLY_MAX) : undefined;
    const summary = put('summary', t.reply, upTo(THREAD_REPLY_MAX), true, headOf);
    if (summary !== undefined) {
      const [was, now] = [replyKeyOf(t.reply as string), replyKeyOf(summary)];
      made.reply = summary;
      for (const k of ['replyKey', 'seenNote']) if (t[k] === was) made[k] = now;
      if (isRaw(t.replyJoined) && t.replyJoined.key === was) made.replyJoined = { ...t.replyJoined, key: now };
    }
  }
  const latest = put('latest', t.latest, latestFits, false);
  if (latest !== undefined) made.latest = latest;
  // The post that opened a thread is written from its description (thread-explicit-open.ts).
  const description = t.descriptionBy === 'human' ? undefined : put('description', t.description, upTo(THREAD_DESCRIPTION_MAX), true);
  if (description !== undefined) made.description = description;
  if (noRoom) return 'no_room';
  marksOf(made, t, String(r.at), ...marks);

  const its = isPost ? made.opener as Raw : storedReplies(made).find((x) => x.id === reply)!;
  const choices = asks ? [its.options, its.choices].flatMap((x) => (Array.isArray(x) ? x : [])).flatMap((c: unknown) => (isRaw(c) ? [c.label, c.detail] : [c])) : [];
  const still = ([['question', asks ? [its.ask, made.ask].find((s) => isText(s) && s.includes(from)) : undefined], ['choices', choices.find((s) => isText(s) && s.includes(from))], ['tldr', its.tldr], ['latest', made.latest], ['title', made.title], ['description', made.description], ['earlier note', isText(made.reply) ? splitEarlier(made.reply).note : undefined]] as const).filter(([, s]) => isText(s) && s.includes(from)).map(([k]) => k);
  return { made, places: [...places], still, characters };
}

/** The marks of a message's words where the thread keeps them: of those that were combined on the card, and of the newest one its node was told of. */
function marksOf(made: Raw, t: Raw, at: string, was: string, now: string): void {
  if (isRaw(t.compact) && Array.isArray(t.compact.parts) && t.compact.parts.some((p: unknown) => isRaw(p) && p.at === at && p.h === was)) {
    made.compact = { ...t.compact, parts: t.compact.parts.map((p: unknown) => (isRaw(p) && p.at === at && p.h === was ? { ...p, h: now } : p)) };
  }
  const told = isRaw(t.unseenTold) && isText(t.unseenTold.batch) ? t.unseenTold : undefined;
  if (told && (told.batch as string).endsWith(`@${at}#${was}`)) made.unseenTold = { ...told, batch: `${(told.batch as string).slice(0, -was.length)}${now}` };
}
