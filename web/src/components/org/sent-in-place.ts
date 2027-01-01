/**
 * THE ONE RULE of where just-sent words are: where they were sent from, from the press on, until the card is
 * drawn anew, pictures and all. A Request draws them as a sent message in it, at the place a reload gives them: from its
 * Reply in the room the field had (thread-box-reply.tsx), from the card's own field by their time (foot-sent.ts); and the box
 * they are filed as stands in that Request (`run`, drawn-open.ts firstDrawn), never in one of its own at the card's end. Any other
 * message's Reply, a decision's too, shows them in its field's place, all of them in the order sent; the answer to a decision stays in its field, the last of the options (stay-said.tsx HeldField).
 * Sent words stand once and nothing on the card moves: a second box at the card's end would repeat them once filed,
 * and taking them from their place would shift the message under them up. The place stays; who says the
 * words is the card's to decide, from the boxes it draws: the place says them while nothing came on them, and their box
 * is left out; the moment that box has more to say (an answer, one being written, "on it") it is drawn, and
 * the place only says they were sent. In the Time view, and for the answer to a decision, the place goes on saying them, and it is their box that leaves them out,
 * so that answered words do not stand twice.
 *
 * ONE RECORD PER SEND: if the card's slot, the Reply, the foot and the line each matched the message by its words, the same
 * words sent in two Requests would draw the second answer in the first. A send is one SentInPlace for as long as a card
 * of its thread is on the page: where it was sent from, what went with it, and which stored message it became. That message is found in
 * one place, `sendOf`, once, and never two sends for one message; every reader asks the record (`filedAs`).
 */
import { useEffect } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ImageAttachment } from '@/api/chat';
import { flat } from '../../../../src/core/org/thread-card-boxes';
import { saidUnder } from '../../../../src/core/org/merge-wrote';
import { answeredAsk } from '../../../../src/core/org/same-question';
import { personsReply } from '../../../../src/core/org/thread-answer-facts';
import { optionAndWords } from './option-words';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';
import { isLocalWords, localId } from './thread-drawn-now';

/** Where he sent it: from a message's Reply, from the card's own field as a message of the card (foot-sent.ts), from the lighter card's, where it stands in that field's place (`thread`, thread-light-reply.tsx), from that field said in the line under it, or as his answer, in the decision's own field (stay-said.tsx). */
export type SentFrom = 'reply' | 'foot' | 'thread' | 'line' | 'answer';

/** One send of his. The object is the send: it is changed in place as it settles, never copied. */
export interface SentInPlace {
  /** Its own key, the id of his words as the page draws them before the server names them. */
  readonly key: string;
  readonly thread: string; readonly from: SentFrom; readonly words: string;
  /** When he sent it. */
  readonly at: string;
  /** The messages the thread had as he sent it: the same words of his from before are another message. */
  readonly had: ReadonlySet<string>;
  /** The message he replied to, and the replies there his send names, by name and by id (box-ref.ts BoxRef). */
  readonly re?: string; readonly replies?: readonly string[]; readonly reply?: string; readonly drewTo?: string;
  /** The questions of the thread it leaves open (held-press.ts LeavesOpen). */
  readonly leaves?: readonly string[];
  /** The question it answers, and that question's own id, where it has one. */
  readonly asked?: string; readonly askId?: string;
  /** The pictures its place draws, and how many it says went with the words. */
  readonly images?: readonly ImageAttachment[]; readonly count: number;
  /** Pictures went with it which its place does not draw (one line of text): their box is drawn as soon as it is there. */
  readonly pictures: boolean;
  /** The room the field had. */
  readonly height: number;
  /** How much taller he made that room, to read all of it (sent-whole.tsx). */
  more?: number;
  /** The Request it is a message of while he is on the card (drawn-open.ts firstDrawn). */
  run?: string;
  state: 'waiting' | 'taken' | 'failed';
  /** The ids his message has had here: its key, the list's guess of it, and the stored one (`filed`). */
  readonly ids: Set<string>;
  filed?: string;
  /** When the thread has that message as said: its place among what is said after it (RequestCard.tsx). */
  filedAt?: string;
  /** The card he sent it from held the stored message once: moved to another card or taken away later, it never comes back from here (foot-sent.ts). */
  held?: true;
  /** What the thread said as the server took it (thread-sending.tsx). */
  news?: string;
}

export const NONE_SAID: ReadonlySet<SentInPlace> = new Set();
type Said = Pick<OrgThreadMessage, 'id' | 'text'> & Partial<Pick<OrgThreadMessage, 'at' | 're' | 'delivery'>> & Parameters<typeof answeredAsk>[0];
interface Sends { cards: number; all: SentInPlace[] }
/** Every send of each thread on the page, in the order he made them. */
const sends = new Map<string, Sends>();
const of = (thread: string): Sends => sends.get(thread) ?? sends.set(thread, { cards: 0, all: [] }).get(thread)!;

/** Keeps the sends of `thread` while a card of it is on the page: one drawn anew in another group comes in the commit this one goes in. */
export function useSends(thread: string): void {
  useEffect(() => {
    const d = of(thread);
    d.cards++;
    return () => { d.cards--; queueMicrotask(() => { if (!d.cards && sends.get(thread) === d) sends.delete(thread); }); };
  }, [thread]);
}

/** He sends `words` on `t`: its record. */
export function sentNow(t: { id?: string; messages?: ReadonlyArray<{ id: string }> }, words: string, how: { from: SentFrom; height?: number; pictures?: boolean; images?: readonly ImageAttachment[] | undefined; count?: number; re?: string | undefined; replies?: readonly string[] | undefined; drewTo?: string | undefined; reply?: string | undefined; run?: string; asked?: string; askId?: string | undefined; leaves?: readonly string[] }): SentInPlace {
  const { from, height = 0, pictures = false, images, count = images?.length ?? 0, re, replies, reply, drewTo, run, asked, askId, leaves } = how, { all } = of(t.id ?? '');
  let at = new Date().toISOString();
  while (all.some((s) => s.at === at)) at = new Date(Date.parse(at) + 1).toISOString();
  const key = localId(at);
  const s: SentInPlace = { key, thread: t.id ?? '', from, words, at, had: new Set((t.messages ?? []).map((m) => m.id)), height, pictures, count, state: 'waiting', ids: new Set([key]), ...(images?.length ? { images } : {}), ...(re ? { re } : {}), ...(replies ? { replies } : {}), ...(reply ? { reply } : {}), ...(drewTo ? { drewTo } : {}), ...(run ? { run } : {}), ...(asked ? { asked } : {}), ...(askId ? { askId } : {}), ...(leaves ? { leaves } : {}) };
  all.push(s);
  return s;
}

/**
 * The record of his answer `words` to the question `asked`: the one it has, drawn anew too. One the server never took (`waiting`),
 * to the same question, is over as he answers again: refused, his words were in the field again, and the message
 * stored now would be known as that one, his new words said by their field and by a box.
 */
export function answerNow(t: Parameters<typeof sentNow>[0], words: string, asked: string, pictures: boolean, askId?: string): SentInPlace {
  const mine = of(t.id ?? '').all.filter((s) => s.from === 'answer'), had = mine.find((s) => s.asked === asked && s.words === words);
  for (const s of mine) if (s !== had && s.state === 'waiting' && !s.filed && (askId && s.askId ? s.askId === askId : s.asked === asked)) settle(s, 'failed');
  return had ?? sentNow(t, words, { from: 'answer', asked, pictures, askId });
}

/** What became of it. One that did not go is no message of any card: his words are in the field again. */
export function settle(s: SentInPlace, state: 'taken' | 'failed'): void {
  s.state = state;
  if (state === 'failed') { const d = of(s.thread); d.all = d.all.filter((x) => x !== s); }
}

/** The server keeps very long words clipped: their start tells them. */
const startOf = (words: string) => words.trim().slice(0, 1000);
/** `m` says `words`: alone, or (`option`) under the option he picked with them (option-words.ts). Pure. */
export const saysWords = (m: Pick<OrgThreadMessage, 'text'>, words: string, option = false): boolean => {
  const same = (said: string) => startOf(said) === startOf(words) || flat(said) === flat(words);
  return same(m.text) || (option && !!words.trim() && same(optionAndWords(m.text).words));
};

/** `m` can be what `s` was filed as: an answer by the question both name, for it is kept in another form where a task asked ("Answer to ..."); else by its words. Pure. */
const canBe = (s: SentInPlace, m: Said): boolean => {
  const asked = s.askId && answeredAsk(m);
  return asked ? asked === s.askId : saysWords(m, s.words, s.from === 'answer');
};

/**
 * THE ONE PLACE that says which send of his message `m` of `thread` is: paired as it is first asked, for good. Of several with
 * its words it is the one that replied to the message `m` replies to, else the first he made with no message yet. The list's own
 * guess of his words (isLocalWords) is a send's too, never a message beside it.
 */
export function sendOf(thread: string, m: Said): SentInPlace | undefined {
  const all = sends.get(thread)?.all ?? [];
  const known = all.find((s) => s.ids.has(m.id));
  if (known || !all.length || !personsReply(m)) return known;
  const guess = isLocalWords(m), could = all.filter((s) => !s.had.has(m.id) && canBe(s, m));
  const free = could.filter((s) => (guess ? s.ids.size === 1 : !s.filed));
  const s = free.find((x) => x.re !== undefined && x.re === m.re) ?? free[0] ?? (guess ? could[could.length - 1] : undefined);
  if (!s) return undefined;
  s.ids.add(m.id);
  if (!guess) { s.filed = m.id; if (m.at) s.filedAt = m.at; }
  return s;
}
/** `messages` in their order, each with its send: the first of two with the same words is the first he sent. */
export const pairSends = (thread: string, messages: readonly Said[]): void => { if (sends.get(thread)?.all.length) for (const m of messages) sendOf(thread, m); };
/** `m` is what `s` was filed as. */
export const filedAs = (s: SentInPlace, m: Said): boolean => s.ids.has(m.id) || sendOf(s.thread, m) === s;

/** What he sent, as the message it is filed as (`m`), or will be. */
export const asSaid = (s: SentInPlace, m?: OrgThreadMessage): OrgThreadMessage => ({ id: m?.id ?? s.filed ?? s.key, at: m?.at ?? s.at, via: 'follow-up', text: s.words, ...(m?.reactions ? { reactions: m.reactions } : {}) });

/** What stands sent on a card that its place goes on saying: all of it where his words stay (`stays`: the Time view, a card drawn as Requests), elsewhere his answers to its decisions. One to the whole thread is its box's to say once that has more (`said`). Pure. */
export const standingOf = (sent: readonly SentInPlace[], stays: boolean, said: ReadonlySet<SentInPlace> = NONE_SAID): readonly SentInPlace[] =>
  (!sent.length ? sent : stays ? (said.size ? sent.filter((s) => s.from !== 'thread' || !said.has(s)) : sent) : sent.filter((s) => s.from === 'answer'));
/** A place of `standing` says `m` in full, for as long as it stands: the box `m` is in leaves its words out. */
export const saidInPlace = (standing: readonly SentInPlace[] | undefined, m: Said): boolean =>
  !!standing?.some((s) => s.from !== 'foot' && !s.pictures && filedAs(s, m));
/** `s` has no answer among `messages` yet: not filed, or filed with nothing on it. */
export const unansweredYet = (s: SentInPlace, messages: readonly OrgThreadMessage[]): boolean =>
  !messages.some((m) => filedAs(s, m) && (m.answer || saidUnder(m)));

/** The last sentence he sent from the card's foot that is a message of this Request. */
export const footIn = (run: ReadonlyArray<{ b: Pick<CardBox<OrgThreadMessage>, 'messages'> }>, sent: readonly SentInPlace[]): SentInPlace | undefined =>
  [...sent].reverse().find((s) => s.from === 'foot' && run.some(({ b }) => b.messages.some((m) => filedAs(s, m))));

/** Nothing but his words in it, waiting. */
const onlyWords = (b: CardBox<OrgThreadMessage>) => !b.text && !b.live && !b.handedTo?.length && b.waits !== false;

/** The boxes a card draws with `sent` standing on it, and those of `sent` a box says. `boxes` itself with none left out. */
export function boxesBesideSent(boxes: CardBoxes<OrgThreadMessage>, all: readonly SentInPlace[]): { boxes: CardBoxes<OrgThreadMessage>; said: ReadonlySet<SentInPlace> } {
  // Words from the card's own field are messages already.
  const sent = all.filter((s) => s.from !== 'foot');
  if (!sent.length) return { boxes, said: NONE_SAID };
  const said = new Set<SentInPlace>(), less = new Map<CardBox<OrgThreadMessage>, CardBox<OrgThreadMessage>[]>();
  for (const b of [...boxes.open, ...boxes.earlier]) {
    const of = b.messages.map((m) => sent.find((x) => filedAs(x, m)));
    if (!of.some(Boolean)) continue;
    // Questions in a row wait in one box: the last ones, each said by its place, are left out of it, and the box with them once nothing else is in it.
    let n = of.length;
    while (n && of[n - 1] && !of[n - 1]!.pictures) n--;
    if (onlyWords(b) && !of.slice(0, n).some(Boolean)) less.set(b, n ? [{ ...b, messages: b.messages.slice(0, n) }] : []);
    else for (const s of of) if (s) said.add(s);
  }
  const rest = (b: CardBox<OrgThreadMessage>) => less.get(b) ?? [b];
  return { said, boxes: less.size ? { ...boxes, open: boxes.open.flatMap(rest), earlier: boxes.earlier.flatMap(rest) } : boxes };
}
/** `t` as the card draws it: without the messages of his that a place says (`sent`, but for those a box says: `said`). `t` itself with none. */
export function withoutPlaced<T extends Pick<OrgThread, 'messages'>>(t: T, sent: readonly SentInPlace[], said: ReadonlySet<SentInPlace>): T {
  const placed = (m: OrgThreadMessage) => sent.some((s) => s.from !== 'foot' && !said.has(s) && filedAs(s, m));
  return t.messages.some(placed) ? { ...t, messages: t.messages.filter((m) => !placed(m)) } : t;
}
